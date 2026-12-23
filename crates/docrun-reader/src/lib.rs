use std::collections::hash_map::DefaultHasher;
use std::fs;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use reqwest::header::{ACCEPT, ACCEPT_LANGUAGE, REFERER, USER_AGENT};
use serde::{Deserialize, Serialize};
use thiserror::Error;
use url::Url;
use uuid::Uuid;

pub mod ebook;
pub mod rss;
pub use ebook::{
    add_book_annotation, add_book_bookmark, delete_book_annotation, delete_book_bookmark,
    delete_book_from_shelf, get_book_chapter, import_book_base64_to_shelf,
    import_book_file_to_shelf, import_book_to_shelf, import_ebook_base64_to_reader,
    import_ebook_file_to_reader, import_ebook_to_reader, list_book_annotations,
    list_books_on_shelf, parse_ebook_bytes, read_book_pdf_bytes, search_book_text,
    update_book_annotation_note, update_book_progress, update_book_progress_with_time,
    EbookAnnotation, EbookAnnotationsState, EbookBookMeta, EbookBookmark, EbookChapter,
    EbookChapterPayload, EbookProgressState, EbookSearchHit, EbookTocEntry, ImportedEbookResult,
    ParsedEbook,
};
pub use rss::{
    discover_feed_url_from_html, export_opml_feeds, import_opml_feeds, list_rss_state,
    mark_rss_read, parse_feed_xml, refresh_all_rss_feeds, refresh_rss_feed, set_rss_starred,
    subscribe_rss_feed, unsubscribe_rss_feed, update_rss_feed, RssFeed, RssItem, RssState,
};

pub const CHROME_USER_AGENT: &str = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36";

#[derive(Debug, Error)]
pub enum ReaderError {
    #[error("invalid URL (only http/https supported): {0}")]
    InvalidUrl(String),
    #[error("http fetch failed: {0}")]
    Http(String),
    #[error("article not found: {0}")]
    NotFound(String),
    #[error("ebook parse error: {0}")]
    InvalidEbook(String),
    #[error("rss feed error: {0}")]
    InvalidFeed(String),
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),
}

/// Raw HTML page fetched by Rust backend (bypassing WebView CORS restrictions).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FetchedPage {
    pub final_url: String,
    pub html: String,
    pub content_type: Option<String>,
    pub status_code: u16,
    /// True when response headers (`X-Frame-Options` or `CSP frame-ancestors`) forbid iframe embedding.
    pub frame_blocked: bool,
}

/// Metadata for a saved clean-reading article (SimpRead-style snapshot).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SavedArticle {
    pub id: String,
    pub source_url: String,
    pub title: String,
    pub byline: Option<String>,
    pub site_name: Option<String>,
    pub saved_at_unix: i64,
    /// Relative POSIX path to cleaned HTML inside `.docrun/reader/`.
    pub html_rel_path: String,
}

/// Persistent highlight/annotation anchored with TextQuote + prefix/suffix context.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HighlightAnnotation {
    pub id: String,
    pub article_id: String,
    pub exact_quote: String,
    pub prefix: String,
    pub suffix: String,
    pub color: String,
    pub note: Option<String>,
    pub created_at_unix: i64,
}

/// Loaded offline article along with its cleaned HTML and saved highlights.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LoadedArticle {
    pub meta: SavedArticle,
    pub html: String,
    pub highlights: Vec<HighlightAnnotation>,
}

/// Fetched and locally cached image payload for bypassing anti-hotlink / CORS.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CachedImage {
    pub mime: String,
    pub bytes: Vec<u8>,
}

fn now_unix() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn validate_http_url(raw: &str) -> Result<Url, ReaderError> {
    let parsed = Url::parse(raw.trim()).map_err(|_| ReaderError::InvalidUrl(raw.to_string()))?;
    match parsed.scheme() {
        "http" | "https" => Ok(parsed),
        _ => Err(ReaderError::InvalidUrl(raw.to_string())),
    }
}

fn build_client() -> Result<reqwest::Client, ReaderError> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(18))
        .redirect(reqwest::redirect::Policy::limited(8))
        .build()
        .map_err(|e| ReaderError::Http(e.to_string()))
}

/// Detect whether a rendered webpage URL + visible text / HTML is an anti-bot or verification gate
/// (e.g. WeChat `wappoc_appmsgcaptcha` "环境异常", Cloudflare Turnstile, generic CAPTCHA checks).
/// Short-text guards ensure long technical articles discussing CAPTCHA never false-positive.
pub fn detect_verification_reason(
    final_url: &str,
    visible_text: &str,
    raw_html: &str,
) -> Option<&'static str> {
    let url_lower = final_url.to_ascii_lowercase();
    if url_lower.contains("mp.weixin.qq.com/mp/wappoc_appmsgcaptcha")
        || url_lower.contains("mp.weixin.qq.com/mp/secitptpage")
        || url_lower.contains("mp.weixin.qq.com/mp/verify")
    {
        return Some("检测到微信环境安全验证，已自动打开浏览窗口");
    }
    if url_lower.contains("/cdn-cgi/challenge-platform") || url_lower.contains("__cf_chl_") {
        return Some("检测到 Cloudflare 安全验证，已自动打开浏览窗口");
    }
    for marker in [
        "wappoc_appmsgcaptcha",
        "appmsgcaptcha",
        "sec_verify",
        "antispider",
        "robotcheck",
        "botcheck",
        "verify_captcha",
        "/punish?",
        "/captcha/",
        "/human-verify",
    ] {
        if url_lower.contains(marker) {
            return Some("检测到站点反爬安全验证，已自动打开浏览窗口");
        }
    }

    let trimmed_text = visible_text.trim();
    let char_count = trimmed_text.chars().count();
    if char_count <= 900 {
        if trimmed_text.contains("当前环境异常")
            || (trimmed_text.contains("环境异常")
                && (trimmed_text.contains("完成验证") || trimmed_text.contains("去验证")))
        {
            return Some("检测到微信环境安全验证，已自动打开浏览窗口");
        }

        for zh in [
            "安全验证",
            "人机验证",
            "滑动验证",
            "行为验证",
            "请完成安全验证",
            "访问验证",
            "完成验证后即可继续访问",
            "请完成验证",
            "操作过于频繁",
        ] {
            if trimmed_text.contains(zh) {
                return Some("检测到站点安全验证，已自动打开浏览窗口");
            }
        }

        let text_lower = trimmed_text.to_ascii_lowercase();
        for en in [
            "just a moment",
            "verify you are human",
            "checking your browser",
            "enable javascript and cookies to continue",
            "ddos protection by",
            "attention required! | cloudflare",
        ] {
            if text_lower.contains(en) {
                return Some("检测到站点人机验证，已自动打开浏览窗口");
            }
        }

        if char_count <= 500 {
            let html_lower = raw_html.to_ascii_lowercase();
            for widget in [
                "cf-turnstile",
                "cf-challenge",
                "h-captcha",
                "g-recaptcha",
                "wappoc_appmsgcaptcha",
                "sec_verify",
            ] {
                if html_lower.contains(widget) {
                    return Some("检测到站点验证码拦截，已自动打开浏览窗口");
                }
            }
        }
    }

    None
}

fn detect_frame_blocked(headers: &reqwest::header::HeaderMap) -> bool {
    if let Some(xfo) = headers
        .get("x-frame-options")
        .and_then(|v| v.to_str().ok())
    {
        let lower = xfo.trim().to_ascii_lowercase();
        if lower.contains("deny") || lower.contains("sameorigin") {
            return true;
        }
    }

    for csp in headers
        .get_all("content-security-policy")
        .iter()
        .filter_map(|v| v.to_str().ok())
    {
        for directive in csp.split(';') {
            let trimmed = directive.trim().to_ascii_lowercase();
            if let Some(rest) = trimmed.strip_prefix("frame-ancestors") {
                let value = rest.trim();
                if !value.is_empty() && value != "*" {
                    return true;
                }
            }
        }
    }

    false
}

/// Fetch a remote webpage HTML using Rust `reqwest`.
pub async fn fetch_webpage(raw_url: &str) -> Result<FetchedPage, ReaderError> {
    let parsed = validate_http_url(raw_url)?;
    let client = build_client()?;

    let resp = client
        .get(parsed.as_str())
        .header(USER_AGENT, CHROME_USER_AGENT)
        .header(
            ACCEPT,
            "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        )
        .header(ACCEPT_LANGUAGE, "zh-CN,zh;q=0.9,en;q=0.8")
        .send()
        .await
        .map_err(|e| ReaderError::Http(e.to_string()))?;

    let status = resp.status();
    let status_code = status.as_u16();
    // Allow 403/429/503 challenge pages through so the Reader can detect verification gates
    // and gracefully fall back to normal webpage display instead of throwing a raw error.
    let is_challenge_status = matches!(status_code, 403 | 429 | 503);
    if !status.is_success() && !is_challenge_status {
        return Err(ReaderError::Http(format!("HTTP {status} for {parsed}")));
    }

    let final_url = resp.url().to_string();
    let frame_blocked = detect_frame_blocked(resp.headers());
    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());

    let html = resp
        .text()
        .await
        .map_err(|e| ReaderError::Http(e.to_string()))?;

    Ok(FetchedPage {
        final_url,
        html,
        content_type,
        status_code,
        frame_blocked,
    })
}

/// Fetch a remote image (with optional article referer to bypass anti-hotlink) and cache it inside `.docrun/reader/images/`.
pub async fn fetch_and_cache_image(
    vault_root: &Path,
    image_url: &str,
    referer_url: Option<&str>,
) -> Result<CachedImage, ReaderError> {
    let parsed = validate_http_url(image_url)?;
    let images_dir = reader_storage_dir(vault_root).join("images");
    fs::create_dir_all(&images_dir)?;

    let mut hasher = DefaultHasher::new();
    parsed.as_str().hash(&mut hasher);
    let key = format!("{:016x}", hasher.finish());

    let meta_path = images_dir.join(format!("{key}.mime"));
    let data_path = images_dir.join(format!("{key}.bin"));

    if meta_path.is_file() && data_path.is_file() {
        let mime = fs::read_to_string(&meta_path).unwrap_or_else(|_| "image/png".into());
        let bytes = fs::read(&data_path)?;
        return Ok(CachedImage { mime, bytes });
    }

    let client = build_client()?;
    let mut req = client
        .get(parsed.as_str())
        .header(USER_AGENT, CHROME_USER_AGENT)
        .header(ACCEPT, "image/avif,image/webp,image/apng,image/*,*/*;q=0.8");

    if let Some(r) = referer_url {
        if let Ok(ref_url) = validate_http_url(r) {
            req = req.header(REFERER, ref_url.as_str());
        }
    }

    let resp = req
        .send()
        .await
        .map_err(|e| ReaderError::Http(e.to_string()))?;

    if !resp.status().is_success() {
        return Err(ReaderError::Http(format!(
            "HTTP {} fetching image {}",
            resp.status(),
            parsed
        )));
    }

    let mime = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.split(';').next().unwrap_or("image/png").trim().to_string())
        .unwrap_or_else(|| "image/png".to_string());

    let bytes = resp
        .bytes()
        .await
        .map_err(|e| ReaderError::Http(e.to_string()))?
        .to_vec();

    // Limit single cached image to 15 MiB for safety
    if bytes.len() <= 15 * 1024 * 1024 {
        let _ = fs::write(&meta_path, &mime);
        let _ = fs::write(&data_path, &bytes);
    }

    Ok(CachedImage { mime, bytes })
}

fn mime_to_ext(mime: &str, url: &str) -> &'static str {
    let m = mime.to_lowercase();
    if m.contains("webp") {
        return "webp";
    }
    if m.contains("png") {
        return "png";
    }
    if m.contains("jpeg") || m.contains("jpg") {
        return "jpg";
    }
    if m.contains("gif") {
        return "gif";
    }
    if m.contains("svg") {
        return "svg";
    }
    if m.contains("avif") {
        return "avif";
    }
    let path_lower = url.split('?').next().unwrap_or(url).to_lowercase();
    if path_lower.ends_with(".webp") {
        "webp"
    } else if path_lower.ends_with(".jpg") || path_lower.ends_with(".jpeg") {
        "jpg"
    } else if path_lower.ends_with(".gif") {
        "gif"
    } else if path_lower.ends_with(".svg") {
        "svg"
    } else if path_lower.ends_with(".avif") {
        "avif"
    } else {
        "png"
    }
}

/// Download (or reuse cached) remote image and save it directly into a safe relative folder
/// inside the user's Vault (e.g. `clippings/assets/<article-slug>/`) so images travel with the Vault.
/// Returns the created filename (e.g. `img-01-a1b2c3d4.webp`).
pub async fn save_remote_image_to_vault_dir(
    vault_root: &Path,
    target_dir_rel: &str,
    image_url: &str,
    referer_url: Option<&str>,
    index: usize,
) -> Result<String, ReaderError> {
    // Reject any path traversal in target_dir_rel
    let mut dest_dir = vault_root.to_path_buf();
    for part in target_dir_rel.split('/') {
        let p = part.trim();
        if p.is_empty() || p == "." {
            continue;
        }
        if p == ".." || p.contains('\\') || p.contains(':') {
            return Err(ReaderError::InvalidUrl(format!(
                "invalid vault asset directory: {target_dir_rel}"
            )));
        }
        dest_dir.push(p);
    }

    let cached = fetch_and_cache_image(vault_root, image_url, referer_url).await?;
    fs::create_dir_all(&dest_dir)?;

    let mut hasher = DefaultHasher::new();
    image_url.hash(&mut hasher);
    let short_hash = format!("{:08x}", (hasher.finish() & 0xffff_ffff) as u32);
    let ext = mime_to_ext(&cached.mime, image_url);
    let filename = format!("img-{:02}-{short_hash}.{ext}", index);

    let full_path = dest_dir.join(&filename);
    if !full_path.is_file() {
        fs::write(&full_path, &cached.bytes)?;
    }

    Ok(filename)
}

/// Resolve `.docrun/reader` storage directory inside a vault root.
pub fn reader_storage_dir(vault_root: &Path) -> PathBuf {
    vault_root.join(".docrun").join("reader")
}

fn index_file(vault_root: &Path) -> PathBuf {
    reader_storage_dir(vault_root).join("articles.json")
}

fn highlights_file(vault_root: &Path, article_id: &str) -> PathBuf {
    reader_storage_dir(vault_root).join(format!("{article_id}.highlights.json"))
}

fn sanitize_id(id: &str) -> Result<String, ReaderError> {
    let clean: String = id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    if clean.is_empty() || clean != id {
        return Err(ReaderError::NotFound(id.to_string()));
    }
    Ok(clean)
}

pub fn list_saved_articles(vault_root: &Path) -> Result<Vec<SavedArticle>, ReaderError> {
    let path = index_file(vault_root);
    if !path.is_file() {
        return Ok(Vec::new());
    }
    let raw = fs::read_to_string(path)?;
    let mut items: Vec<SavedArticle> = serde_json::from_str(&raw)?;
    items.sort_by(|a, b| b.saved_at_unix.cmp(&a.saved_at_unix));
    Ok(items)
}

fn write_index(vault_root: &Path, items: &[SavedArticle]) -> Result<(), ReaderError> {
    let dir = reader_storage_dir(vault_root);
    fs::create_dir_all(&dir)?;
    let raw = serde_json::to_string_pretty(items)?;
    fs::write(index_file(vault_root), raw)?;
    Ok(())
}

/// Save (or update by matching `source_url`) a cleaned article snapshot offline inside `.docrun/reader/`.
pub fn save_article_snapshot(
    vault_root: &Path,
    source_url: String,
    title: String,
    byline: Option<String>,
    site_name: Option<String>,
    cleaned_html: String,
) -> Result<LoadedArticle, ReaderError> {
    let dir = reader_storage_dir(vault_root);
    fs::create_dir_all(&dir)?;

    let mut items = list_saved_articles(vault_root)?;
    let existing_id = items
        .iter()
        .find(|a| a.source_url == source_url)
        .map(|a| a.id.clone());

    let id = existing_id.unwrap_or_else(|| Uuid::new_v4().to_string());
    let html_filename = format!("{id}.html");
    fs::write(dir.join(&html_filename), &cleaned_html)?;

    let meta = SavedArticle {
        id: id.clone(),
        source_url,
        title,
        byline,
        site_name,
        saved_at_unix: now_unix(),
        html_rel_path: html_filename,
    };

    items.retain(|a| a.id != id);
    items.insert(0, meta.clone());
    write_index(vault_root, &items)?;

    let highlights = load_highlights(vault_root, &id)?;
    Ok(LoadedArticle {
        meta,
        html: cleaned_html,
        highlights,
    })
}

pub fn load_saved_article(
    vault_root: &Path,
    article_id: &str,
) -> Result<LoadedArticle, ReaderError> {
    let id = sanitize_id(article_id)?;
    let items = list_saved_articles(vault_root)?;
    let meta = items
        .into_iter()
        .find(|a| a.id == id)
        .ok_or_else(|| ReaderError::NotFound(id.clone()))?;

    let html_path = reader_storage_dir(vault_root).join(&meta.html_rel_path);
    if !html_path.is_file() {
        return Err(ReaderError::NotFound(id));
    }
    let html = fs::read_to_string(html_path)?;
    let highlights = load_highlights(vault_root, &meta.id)?;
    Ok(LoadedArticle {
        meta,
        html,
        highlights,
    })
}

pub fn delete_saved_article(vault_root: &Path, article_id: &str) -> Result<(), ReaderError> {
    let id = sanitize_id(article_id)?;
    let mut items = list_saved_articles(vault_root)?;
    items.retain(|a| a.id != id);
    write_index(vault_root, &items)?;

    let dir = reader_storage_dir(vault_root);
    let _ = fs::remove_file(dir.join(format!("{id}.html")));
    let _ = fs::remove_file(highlights_file(vault_root, &id));
    Ok(())
}

pub fn load_highlights(
    vault_root: &Path,
    article_id: &str,
) -> Result<Vec<HighlightAnnotation>, ReaderError> {
    let id = sanitize_id(article_id)?;
    let path = highlights_file(vault_root, &id);
    if !path.is_file() {
        return Ok(Vec::new());
    }
    let raw = fs::read_to_string(path)?;
    Ok(serde_json::from_str(&raw)?)
}

pub fn add_highlight(
    vault_root: &Path,
    article_id: &str,
    exact_quote: String,
    prefix: String,
    suffix: String,
    color: String,
    note: Option<String>,
) -> Result<HighlightAnnotation, ReaderError> {
    let id = sanitize_id(article_id)?;
    let mut highlights = load_highlights(vault_root, &id)?;
    let norm_quote = exact_quote.trim();

    // Avoid stacking duplicate highlights on the exact same quote/context (update color & note in place)
    if let Some(existing) = highlights.iter_mut().find(|h| {
        h.exact_quote.trim() == norm_quote
            && (h.prefix == prefix || h.prefix.is_empty() || prefix.is_empty())
            && (h.suffix == suffix || h.suffix.is_empty() || suffix.is_empty())
    }) {
        existing.color = color;
        if let Some(n) = note.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
            existing.note = Some(n);
        }
        if !prefix.is_empty() {
            existing.prefix = prefix;
        }
        if !suffix.is_empty() {
            existing.suffix = suffix;
        }
        let cloned = existing.clone();
        fs::create_dir_all(reader_storage_dir(vault_root))?;
        fs::write(
            highlights_file(vault_root, &id),
            serde_json::to_string_pretty(&highlights)?,
        )?;
        return Ok(cloned);
    }

    let item = HighlightAnnotation {
        id: Uuid::new_v4().to_string(),
        article_id: id.clone(),
        exact_quote,
        prefix,
        suffix,
        color,
        note: note.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()),
        created_at_unix: now_unix(),
    };
    highlights.push(item.clone());
    fs::create_dir_all(reader_storage_dir(vault_root))?;
    fs::write(
        highlights_file(vault_root, &id),
        serde_json::to_string_pretty(&highlights)?,
    )?;
    Ok(item)
}

pub fn delete_highlight(
    vault_root: &Path,
    article_id: &str,
    highlight_id: &str,
) -> Result<(), ReaderError> {
    let id = sanitize_id(article_id)?;
    let mut highlights = load_highlights(vault_root, &id)?;
    highlights.retain(|h| h.id != highlight_id);
    fs::write(
        highlights_file(vault_root, &id),
        serde_json::to_string_pretty(&highlights)?,
    )?;
    Ok(())
}

pub fn update_highlight_note(
    vault_root: &Path,
    article_id: &str,
    highlight_id: &str,
    note: Option<String>,
) -> Result<HighlightAnnotation, ReaderError> {
    let id = sanitize_id(article_id)?;
    let mut highlights = load_highlights(vault_root, &id)?;
    let clean_note = note
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let mut updated = None;
    for hl in &mut highlights {
        if hl.id == highlight_id {
            hl.note = clean_note.clone();
            updated = Some(hl.clone());
            break;
        }
    }
    let result = updated.ok_or_else(|| ReaderError::NotFound(highlight_id.to_string()))?;
    fs::write(
        highlights_file(vault_root, &id),
        serde_json::to_string_pretty(&highlights)?,
    )?;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn test_reader_snapshot_and_highlights_persistence() {
        let dir = TempDir::new().unwrap();
        let saved = save_article_snapshot(
            dir.path(),
            "https://example.com/python-guide".into(),
            "Python 教程".into(),
            Some("DocRun".into()),
            Some("Example".into()),
            "<article><p>Hello Python</p></article>".into(),
        )
        .unwrap();

        assert_eq!(list_saved_articles(dir.path()).unwrap().len(), 1);

        let hl = add_highlight(
            dir.path(),
            &saved.meta.id,
            "Hello Python".into(),
            "".into(),
            "".into(),
            "amber".into(),
            Some("第一段重点".into()),
        )
        .unwrap();

        let reloaded = load_saved_article(dir.path(), &saved.meta.id).unwrap();
        assert_eq!(reloaded.highlights.len(), 1);
        assert_eq!(reloaded.highlights[0].id, hl.id);
        assert_eq!(reloaded.highlights[0].note.as_deref(), Some("第一段重点"));

        let updated = update_highlight_note(
            dir.path(),
            &saved.meta.id,
            &hl.id,
            Some("更新后的思考".into()),
        )
        .unwrap();
        assert_eq!(updated.note.as_deref(), Some("更新后的思考"));

        // Re-highlighting the exact same quote should update in place instead of stacking duplicates
        let dedup = add_highlight(
            dir.path(),
            &saved.meta.id,
            "Hello Python".into(),
            "".into(),
            "".into(),
            "sky".into(),
            None,
        )
        .unwrap();
        assert_eq!(dedup.id, hl.id);
        assert_eq!(dedup.color, "sky");
        assert_eq!(dedup.note.as_deref(), Some("更新后的思考"));
        assert_eq!(load_highlights(dir.path(), &saved.meta.id).unwrap().len(), 1);

        delete_highlight(dir.path(), &saved.meta.id, &hl.id).unwrap();
        assert!(load_highlights(dir.path(), &saved.meta.id).unwrap().is_empty());

        delete_saved_article(dir.path(), &saved.meta.id).unwrap();
        assert!(list_saved_articles(dir.path()).unwrap().is_empty());
    }

    #[test]
    fn test_validate_http_url_rejects_file_and_javascript() {
        assert!(validate_http_url("https://docrun.ink/docs").is_ok());
        assert!(validate_http_url("file:///etc/passwd").is_err());
        assert!(validate_http_url("javascript:alert(1)").is_err());
    }

    #[test]
    fn test_detect_verification_reason_wechat_and_no_false_positive() {
        let wechat = detect_verification_reason(
            "https://mp.weixin.qq.com/mp/wappoc_appmsgcaptcha?poc_token=abc",
            "环境异常 当前环境异常，完成验证后即可继续访问。去验证",
            "<html><body>环境异常</body></html>",
        );
        assert!(wechat.is_some());

        let long_article = "这是一篇关于浏览器指纹、安全验证与微信环境异常原理的深度技术教程。".repeat(40);
        let clean = detect_verification_reason(
            "https://blog.example.com/security-post",
            &long_article,
            &format!("<article>{long_article}</article>"),
        );
        assert!(clean.is_none());
    }
}
