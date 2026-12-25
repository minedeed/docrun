use std::collections::HashMap;
use std::path::PathBuf;
#[cfg(not(mobile))]
use std::sync::atomic::{AtomicU64, Ordering};
#[cfg(not(mobile))]
use std::sync::Mutex;
use std::sync::Arc;
#[cfg(not(mobile))]
use std::time::{Duration, Instant};

use docrun_reader::{
    add_book_annotation, add_book_bookmark, add_highlight, delete_book_annotation,
    delete_book_bookmark, delete_book_from_shelf, delete_highlight, delete_saved_article,
    export_opml_feeds, fetch_and_cache_image, fetch_webpage, get_book_chapter,
    import_book_file_to_shelf, import_book_to_shelf, import_ebook_file_to_reader,
    import_ebook_to_reader, import_opml_feeds, list_all_highlights, list_book_annotations,
    list_books_on_shelf, list_rss_state, list_saved_articles, load_saved_article,
    lookup_or_translate_text, mark_rss_read, prune_unannotated_articles, read_book_pdf_bytes,
    refresh_all_rss_feeds, refresh_rss_feed, save_article_snapshot, save_remote_image_to_vault_dir,
    search_book_text, set_rss_starred, subscribe_rss_feed, unsubscribe_rss_feed,
    update_book_annotation_note, update_book_progress_with_time, update_highlight_note,
    update_rss_feed, upsert_reading_note_in_vault, CachedImage, EbookAnnotationsState,
    EbookBookMeta, EbookChapterPayload, EbookProgressState, EbookSearchHit, FetchedPage,
    HighlightAnnotation, ImportedEbookResult, LoadedArticle, ReadingNoteSyncResult, RssState,
    SavedArticle, TextLookupResult, UnifiedHighlightItem,
};
#[cfg(not(mobile))]
use docrun_reader::detect_verification_reason;
use docrun_vault::{create_note, index_single_note, read_note};
#[cfg(not(mobile))]
use serde::Deserialize;
use serde::Serialize;
use tauri::ipc::Response;
#[cfg(not(mobile))]
use tauri::webview::PageLoadEvent;
#[cfg(not(mobile))]
use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
#[cfg(mobile)]
use tauri::AppHandle;
use tauri::State;
#[cfg(not(mobile))]
use tokio::sync::Notify;

use crate::state::{active_vault_root, mark_internal_write, AppState};


#[tauri::command]
pub async fn reader_fetch_url(url: String) -> Result<FetchedPage, String> {
    fetch_webpage(&url).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn reader_save_article(
    state: State<'_, AppState>,
    source_url: String,
    title: String,
    byline: Option<String>,
    site_name: Option<String>,
    cleaned_html: String,
) -> Result<LoadedArticle, String> {
    let root = active_vault_root(&state)?;
    tokio::task::spawn_blocking(move || {
        save_article_snapshot(&root, source_url, title, byline, site_name, cleaned_html)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("reader_save_article task failed: {e}"))?
}

#[tauri::command]
pub async fn reader_list_articles(state: State<'_, AppState>) -> Result<Vec<SavedArticle>, String> {
    let root = active_vault_root(&state)?;
    tokio::task::spawn_blocking(move || list_saved_articles(&root).map_err(|e| e.to_string()))
        .await
        .map_err(|e| format!("reader_list_articles task failed: {e}"))?
}

#[tauri::command]
pub async fn reader_load_article(
    state: State<'_, AppState>,
    article_id: String,
) -> Result<LoadedArticle, String> {
    let root = active_vault_root(&state)?;
    tokio::task::spawn_blocking(move || {
        load_saved_article(&root, &article_id).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("reader_load_article task failed: {e}"))?
}

#[tauri::command]
pub fn reader_delete_article(state: State<'_, AppState>, article_id: String) -> Result<(), String> {
    let root = active_vault_root(&state)?;
    delete_saved_article(&root, &article_id).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn reader_prune_unannotated_articles(state: State<'_, AppState>) -> Result<usize, String> {
    let root = active_vault_root(&state)?;
    tokio::task::spawn_blocking(move || {
        prune_unannotated_articles(&root).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("reader_prune_unannotated_articles task failed: {e}"))?
}

#[tauri::command]
pub fn reader_add_highlight(
    state: State<'_, AppState>,
    article_id: String,
    exact_quote: String,
    prefix: String,
    suffix: String,
    color: String,
    note: Option<String>,
) -> Result<HighlightAnnotation, String> {
    let root = active_vault_root(&state)?;
    add_highlight(
        &root,
        &article_id,
        exact_quote,
        prefix,
        suffix,
        color,
        note,
    )
    .map_err(|e| e.to_string())
}

#[cfg(not(mobile))]
const READER_WEBVIEW_LABEL: &str = "docrun-reader-web";

#[derive(Debug, Clone, Serialize)]
pub struct WebviewFetchResult {
    /// "extracted" (headless succeeded) or "needs_verification" (visible window opened)
    pub status: &'static str,
    pub final_url: String,
    pub html: String,
    pub reason: Option<String>,
}

#[cfg(not(mobile))]
#[derive(Debug, Clone, Deserialize)]
struct WebviewDomSnapshot {
    #[serde(default)]
    url: String,
    #[serde(default)]
    ready: String,
    #[serde(default, rename = "textLen")]
    text_len: usize,
    #[serde(default, rename = "textSample")]
    text_sample: String,
    #[serde(default)]
    html: String,
}

#[cfg(not(mobile))]
fn ensure_reader_webview(
    app: &AppHandle,
    load_seq: Arc<AtomicU64>,
    finished_notify: Arc<Notify>,
    parsed: Url,
    visible: bool,
) -> Result<WebviewWindow, String> {
    if let Some(existing) = app.get_webview_window(READER_WEBVIEW_LABEL) {
        if visible {
            let _ = existing.unminimize();
            let _ = existing.show();
            let _ = existing.set_focus();
        } else {
            let _ = existing.hide();
        }
        existing
            .navigate(parsed)
            .map_err(|e| format!("无法导航内置浏览窗口: {e}"))?;
        return Ok(existing);
    }

    // Use each platform's authentic native WebView engine UA (WebKitGTK / WKWebView / WebView2)
    // instead of spoofing a mismatched Chrome UA string, so interactive verification widgets
    // see an honest, consistent browser environment.
    WebviewWindowBuilder::new(app, READER_WEBVIEW_LABEL, WebviewUrl::External(parsed))
        .title("DocRun 原网页浏览")
        .inner_size(980.0, 780.0)
        .decorations(true)
        .visible(visible)
        .on_page_load(move |_win, payload| {
            if matches!(payload.event(), PageLoadEvent::Finished) {
                load_seq.fetch_add(1, Ordering::SeqCst);
                finished_notify.notify_waiters();
            }
        })
        .build()
        .map_err(|e| format!("无法打开内置浏览窗口: {e}"))
}

#[cfg(not(mobile))]
async fn eval_reader_snapshot(win: &WebviewWindow) -> Option<WebviewDomSnapshot> {
    let (tx, rx) = tokio::sync::oneshot::channel::<String>();
    let tx_slot = Arc::new(Mutex::new(Some(tx)));
    let script = r#"(function(){try{var u=location.href||"";var r=document.readyState||"";var b=document.body;var t=b&&b.innerText?b.innerText.trim():"";var h=document.documentElement?document.documentElement.outerHTML:"";return {url:u,ready:r,textLen:t.length,textSample:t.slice(0,1200),html:h};}catch(e){return {url:"",ready:"",textLen:0,textSample:"",html:""};}})()"#;

    if win
        .eval_with_callback(script, move |raw| {
            if let Ok(mut guard) = tx_slot.lock() {
                if let Some(sender) = guard.take() {
                    let _ = sender.send(raw);
                }
            }
        })
        .is_err()
    {
        return None;
    }

    let raw = tokio::time::timeout(Duration::from_millis(1600), rx)
        .await
        .ok()?
        .ok()?;
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed == "null" || trimmed == "undefined" {
        return None;
    }

    if let Ok(snap) = serde_json::from_str::<WebviewDomSnapshot>(trimmed) {
        return Some(snap);
    }
    if let Ok(inner) = serde_json::from_str::<String>(trimmed) {
        if let Ok(snap) = serde_json::from_str::<WebviewDomSnapshot>(&inner) {
            return Some(snap);
        }
    }
    None
}

#[tauri::command]
pub fn reader_open_webview(
    app: AppHandle,
    state: State<'_, AppState>,
    url: String,
) -> Result<(), String> {
    let trimmed = url.trim();
    let parsed = Url::parse(trimmed).map_err(|_| format!("无效的网页链接: {trimmed}"))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("仅支持打开 http/https 网页链接".to_string());
    }

    #[cfg(not(mobile))]
    {
        let _ = ensure_reader_webview(
            &app,
            Arc::clone(&state.reader_webview_load_seq),
            Arc::clone(&state.reader_webview_finished),
            parsed,
            true,
        )?;
        Ok(())
    }
    #[cfg(mobile)]
    {
        let _ = (app, state);
        Err("移动端不支持独立桌面弹窗，请使用内置阅读器或系统浏览器打开".to_string())
    }
}

/// Headless-first fetch using a hidden native WebView with Chrome UA:
/// - If the page renders cleanly without verification -> keeps window hidden and returns rendered HTML.
/// - If a verification / CAPTCHA / login gate is detected -> reveals the visible window for the user.
#[tauri::command]
pub async fn reader_webview_fetch(
    app: AppHandle,
    state: State<'_, AppState>,
    url: String,
) -> Result<WebviewFetchResult, String> {
    let trimmed = url.trim();
    let parsed = Url::parse(trimmed).map_err(|_| format!("无效的网页链接: {trimmed}"))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("仅支持抓取 http/https 网页链接".to_string());
    }

    #[cfg(mobile)]
    {
        let _ = (app, state, parsed);
        return Ok(WebviewFetchResult {
            status: "needs_verification",
            final_url: trimmed.to_string(),
            html: String::new(),
            reason: Some("移动端暂不支持隐藏多窗口抓取，请直接使用系统浏览器打开原文".to_string()),
        });
    }

    #[cfg(not(mobile))]
    {
    let lock = Arc::clone(&state.reader_webview_lock);
    let _guard = lock.lock().await;

    let load_seq = Arc::clone(&state.reader_webview_load_seq);
    let finished_notify = Arc::clone(&state.reader_webview_finished);
    let start_seq = load_seq.load(Ordering::SeqCst);

    let win = ensure_reader_webview(
        &app,
        Arc::clone(&load_seq),
        Arc::clone(&finished_notify),
        parsed,
        false,
    )?;

    // Wait up to 2.2s for initial PageLoadEvent::Finished; if subresources or a challenge
    // iframe stall load completion, begin DOM inspection early so verification pops promptly.
    let wait_deadline = Instant::now() + Duration::from_millis(2200);
    while load_seq.load(Ordering::SeqCst) == start_seq {
        let now = Instant::now();
        if now >= wait_deadline {
            break;
        }
        let remaining = wait_deadline.saturating_duration_since(now);
        let _ = tokio::time::timeout(
            remaining.min(Duration::from_millis(300)),
            finished_notify.notified(),
        )
        .await;
    }

    // Give client-side JS / immediate redirects a brief moment to settle
    tokio::time::sleep(Duration::from_millis(250)).await;

    let mut last_snap: Option<WebviewDomSnapshot> = None;
    let mut waited_short_settle = false;

    for _attempt in 0..12 {
        if let Some(snap) = eval_reader_snapshot(&win).await {
            let valid_url = !snap.url.is_empty() && !snap.url.starts_with("about:");
            if valid_url {
                if let Some(reason) =
                    detect_verification_reason(&snap.url, &snap.text_sample, &snap.html)
                {
                    let _ = win.unminimize();
                    let _ = win.show();
                    let _ = win.set_focus();
                    return Ok(WebviewFetchResult {
                        status: "needs_verification",
                        final_url: snap.url,
                        html: String::new(),
                        reason: Some(reason.to_string()),
                    });
                }

                if snap.ready == "complete" && snap.text_len >= 120 {
                    if snap.text_len < 280 && !waited_short_settle {
                        waited_short_settle = true;
                        last_snap = Some(snap);
                        tokio::time::sleep(Duration::from_millis(350)).await;
                        continue;
                    }
                    let _ = win.hide();
                    return Ok(WebviewFetchResult {
                        status: "extracted",
                        final_url: snap.url,
                        html: snap.html,
                        reason: None,
                    });
                }

                last_snap = Some(snap);
            }
        }
        tokio::time::sleep(Duration::from_millis(350)).await;
    }

    if let Some(snap) = last_snap {
        if let Some(reason) = detect_verification_reason(&snap.url, &snap.text_sample, &snap.html)
        {
            let _ = win.unminimize();
            let _ = win.show();
            let _ = win.set_focus();
            return Ok(WebviewFetchResult {
                status: "needs_verification",
                final_url: snap.url,
                html: String::new(),
                reason: Some(reason.to_string()),
            });
        }
        if snap.text_len >= 80 && !snap.html.is_empty() {
            let _ = win.hide();
            return Ok(WebviewFetchResult {
                status: "extracted",
                final_url: snap.url,
                html: snap.html,
                reason: None,
            });
        }
    }

    // Couldn't confirm clean article headlessly -> open visible window so user can view/verify directly
    let _ = win.unminimize();
    let _ = win.show();
    let _ = win.set_focus();
    let current_url = win
        .url()
        .map(|u| u.to_string())
        .unwrap_or_else(|_| trimmed.to_string());
    Ok(WebviewFetchResult {
        status: "needs_verification",
        final_url: current_url,
        html: String::new(),
        reason: Some("页面需要验证、登录或较长加载，已自动打开可视浏览窗口".to_string()),
    })
    }
}

/// Capture the currently rendered DOM from the open native Reader WebView window
/// (e.g. after the user manually finishes verification and sees the article).
#[tauri::command]
pub async fn reader_webview_capture(app: AppHandle) -> Result<WebviewFetchResult, String> {
    #[cfg(mobile)]
    {
        let _ = app;
        return Err("移动端不支持独立浏览窗口正文提取".to_string());
    }
    #[cfg(not(mobile))]
    {
    let Some(win) = app.get_webview_window(READER_WEBVIEW_LABEL) else {
        return Err("内置浏览窗口尚未打开，请先打开原网页窗口".to_string());
    };

    let Some(snap) = eval_reader_snapshot(&win).await else {
        return Err("暂时无法读取浏览窗口内容，请等待页面加载完成后重试".to_string());
    };

    if let Some(reason) = detect_verification_reason(&snap.url, &snap.text_sample, &snap.html) {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        return Ok(WebviewFetchResult {
            status: "needs_verification",
            final_url: snap.url,
            html: String::new(),
            reason: Some(reason.to_string()),
        });
    }

    let _ = win.hide();
    Ok(WebviewFetchResult {
        status: "extracted",
        final_url: snap.url,
        html: snap.html,
        reason: None,
    })
    }
}

#[tauri::command]
pub fn reader_delete_highlight(
    state: State<'_, AppState>,
    article_id: String,
    highlight_id: String,
) -> Result<(), String> {
    let root = active_vault_root(&state)?;
    delete_highlight(&root, &article_id, &highlight_id).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn reader_update_highlight_note(
    state: State<'_, AppState>,
    article_id: String,
    highlight_id: String,
    note: Option<String>,
) -> Result<HighlightAnnotation, String> {
    let root = active_vault_root(&state)?;
    update_highlight_note(&root, &article_id, &highlight_id, note).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn reader_fetch_image(
    state: State<'_, AppState>,
    image_url: String,
    referer_url: Option<String>,
) -> Result<CachedImage, String> {
    let root = active_vault_root(&state)?;
    fetch_and_cache_image(&root, &image_url, referer_url.as_deref())
        .await
        .map_err(|e| e.to_string())
}

#[derive(Debug, Serialize)]
pub struct LocalizedImagesResult {
    /// Map from original remote URL -> saved filename inside `target_dir_rel`.
    pub saved: HashMap<String, String>,
    pub failed: usize,
}

/// Download all remote images of an article into `<vault>/<target_dir_rel>/` concurrently
/// (reusing `.docrun/reader/images/` cache when available) so clipped notes are 100% self-contained.
#[tauri::command]
pub async fn reader_localize_images(
    state: State<'_, AppState>,
    target_dir_rel: String,
    image_urls: Vec<String>,
    referer_url: Option<String>,
) -> Result<LocalizedImagesResult, String> {
    let root = active_vault_root(&state)?;
    let sem = Arc::new(tokio::sync::Semaphore::new(6));
    let mut handles = Vec::new();
    let mut unique_urls = Vec::new();
    let mut seen = std::collections::HashSet::new();

    for u in image_urls {
        let trimmed = u.trim().to_string();
        if (trimmed.starts_with("http://") || trimmed.starts_with("https://"))
            && seen.insert(trimmed.clone())
        {
            unique_urls.push(trimmed);
        }
    }

    for (idx, url) in unique_urls.into_iter().enumerate() {
        let sem_clone = Arc::clone(&sem);
        let root_clone = root.clone();
        let dir_clone = target_dir_rel.clone();
        let ref_clone = referer_url.clone();
        handles.push(tokio::spawn(async move {
            let _permit = sem_clone.acquire_owned().await;
            let res = save_remote_image_to_vault_dir(
                &root_clone,
                &dir_clone,
                &url,
                ref_clone.as_deref(),
                idx + 1,
            )
            .await;
            (url, res)
        }));
    }

    let mut saved = HashMap::new();
    let mut failed = 0usize;
    for h in handles {
        match h.await {
            Ok((url, Ok(filename))) => {
                saved.insert(url, filename);
            }
            _ => {
                failed += 1;
            }
        }
    }

    Ok(LocalizedImagesResult { saved, failed })
}

#[derive(Debug, Clone, Serialize)]
pub struct EbookImportResponse {
    pub format: String,
    pub title: String,
    pub author: Option<String>,
    pub chapter_count: usize,
    pub article: LoadedArticle,
    pub saved_note_rel_path: Option<String>,
}

pub(crate) fn finalize_ebook_import(
    root: &std::path::Path,
    imported: ImportedEbookResult,
    save_markdown_note: bool,
) -> Result<EbookImportResponse, String> {
    let mut saved_note_rel_path = None;
    if save_markdown_note {
        let safe_title: String = imported
            .title
            .chars()
            .map(|c| match c {
                '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
                _ => c,
            })
            .take(64)
            .collect();
        let clean_title = safe_title.trim().trim_matches('.');
        let file_stem = if clean_title.is_empty() {
            "电子书笔记"
        } else {
            clean_title
        };
        let mut rel_path = format!("books/{file_stem}.md");
        if create_note(root, &rel_path, &imported.markdown).is_err() {
            let stamp = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0);
            rel_path = format!("books/{file_stem}-{stamp}.md");
            create_note(root, &rel_path, &imported.markdown).map_err(|e| e.to_string())?;
        }
        let _ = index_single_note(root, &rel_path, &imported.markdown);
        saved_note_rel_path = Some(rel_path);
    }

    Ok(EbookImportResponse {
        format: imported.format,
        title: imported.title,
        author: imported.author,
        chapter_count: imported.chapter_count,
        article: imported.article,
        saved_note_rel_path,
    })
}

#[tauri::command]
pub async fn reader_import_ebook(
    state: State<'_, AppState>,
    file_path: String,
    save_markdown_note: Option<bool>,
) -> Result<EbookImportResponse, String> {
    let root = active_vault_root(&state)?;
    let also_md = save_markdown_note.unwrap_or(false);
    mark_internal_write(&state);
    tokio::task::spawn_blocking(move || {
        let imported =
            import_ebook_file_to_reader(&root, PathBuf::from(&file_path).as_path())
                .map_err(|e| e.to_string())?;
        finalize_ebook_import(&root, imported, also_md)
    })
    .await
    .map_err(|e| format!("导入电子书任务失败: {e}"))?
}

#[tauri::command]
pub async fn reader_import_ebook_bytes(
    state: State<'_, AppState>,
    file_name: String,
    bytes: Vec<u8>,
    save_markdown_note: Option<bool>,
) -> Result<EbookImportResponse, String> {
    let root = active_vault_root(&state)?;
    let also_md = save_markdown_note.unwrap_or(false);
    mark_internal_write(&state);
    tokio::task::spawn_blocking(move || {
        let imported =
            import_ebook_to_reader(&root, &bytes, &file_name).map_err(|e| e.to_string())?;
        finalize_ebook_import(&root, imported, also_md)
    })
    .await
    .map_err(|e| format!("解析电子书任务失败: {e}"))?
}

// --- Native Non-Destructive E-Book Bookshelf & On-Demand Chapter Commands ---

#[tauri::command]
pub fn ebook_list_books(state: State<'_, AppState>) -> Result<Vec<EbookBookMeta>, String> {
    let root = active_vault_root(&state)?;
    list_books_on_shelf(&root).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn ebook_import_file(
    state: State<'_, AppState>,
    file_path: String,
) -> Result<EbookBookMeta, String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    tokio::task::spawn_blocking(move || {
        import_book_file_to_shelf(&root, PathBuf::from(&file_path).as_path())
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("导入电子书失败: {e}"))?
}

#[tauri::command]
pub async fn ebook_import_bytes(
    state: State<'_, AppState>,
    file_name: String,
    bytes: Vec<u8>,
) -> Result<EbookBookMeta, String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    tokio::task::spawn_blocking(move || {
        import_book_to_shelf(&root, &bytes, &file_name).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("导入电子书失败: {e}"))?
}

#[tauri::command]
pub async fn ebook_get_chapter(
    state: State<'_, AppState>,
    book_id: String,
    chapter_index: usize,
) -> Result<EbookChapterPayload, String> {
    let root = active_vault_root(&state)?;
    tokio::task::spawn_blocking(move || {
        get_book_chapter(&root, &book_id, chapter_index).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("读取章节失败: {e}"))?
}

#[tauri::command]
pub fn ebook_update_progress(
    state: State<'_, AppState>,
    book_id: String,
    chapter_index: usize,
    progress: f64,
    add_reading_secs: Option<u64>,
) -> Result<EbookProgressState, String> {
    let root = active_vault_root(&state)?;
    update_book_progress_with_time(
        &root,
        &book_id,
        chapter_index,
        progress,
        add_reading_secs.unwrap_or(0),
    )
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn ebook_read_pdf_bytes(
    state: State<'_, AppState>,
    book_id: String,
) -> Result<Response, String> {
    let root = active_vault_root(&state)?;
    let bytes = tokio::task::spawn_blocking(move || {
        read_book_pdf_bytes(&root, &book_id).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("读取 PDF 失败: {e}"))??;
    Ok(Response::new(bytes))
}

#[tauri::command]
pub fn ebook_delete_book(state: State<'_, AppState>, book_id: String) -> Result<(), String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    delete_book_from_shelf(&root, &book_id).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn ebook_list_annotations(
    state: State<'_, AppState>,
    book_id: String,
) -> Result<EbookAnnotationsState, String> {
    let root = active_vault_root(&state)?;
    list_book_annotations(&root, &book_id).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn ebook_add_bookmark(
    state: State<'_, AppState>,
    book_id: String,
    chapter_index: usize,
    chapter_title: String,
    progress: f64,
    excerpt: String,
) -> Result<EbookAnnotationsState, String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    add_book_bookmark(&root, &book_id, chapter_index, &chapter_title, progress, &excerpt)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn ebook_delete_bookmark(
    state: State<'_, AppState>,
    book_id: String,
    bookmark_id: String,
) -> Result<EbookAnnotationsState, String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    delete_book_bookmark(&root, &book_id, &bookmark_id).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn ebook_add_annotation(
    state: State<'_, AppState>,
    book_id: String,
    chapter_index: usize,
    chapter_title: String,
    quote: String,
    note: String,
    color: String,
) -> Result<EbookAnnotationsState, String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    add_book_annotation(&root, &book_id, chapter_index, &chapter_title, &quote, &note, &color)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn ebook_update_annotation_note(
    state: State<'_, AppState>,
    book_id: String,
    annotation_id: String,
    note: String,
) -> Result<EbookAnnotationsState, String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    update_book_annotation_note(&root, &book_id, &annotation_id, &note).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn ebook_delete_annotation(
    state: State<'_, AppState>,
    book_id: String,
    annotation_id: String,
) -> Result<EbookAnnotationsState, String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    delete_book_annotation(&root, &book_id, &annotation_id).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn ebook_search_text(
    state: State<'_, AppState>,
    book_id: String,
    query: String,
    max_hits: Option<usize>,
) -> Result<Vec<EbookSearchHit>, String> {
    let root = active_vault_root(&state)?;
    tokio::task::spawn_blocking(move || {
        search_book_text(&root, &book_id, &query, max_hits.unwrap_or(80))
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("ebook_search_text failed: {e}"))?
}

// --- RSS / Atom Subscription Commands ---

#[tauri::command]
pub fn rss_list_state(state: State<'_, AppState>) -> Result<RssState, String> {
    let root = active_vault_root(&state)?;
    list_rss_state(&root).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn rss_subscribe(
    state: State<'_, AppState>,
    url: String,
    category: Option<String>,
) -> Result<RssState, String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    subscribe_rss_feed(&root, &url, category)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn rss_refresh_feed(
    state: State<'_, AppState>,
    feed_id: String,
) -> Result<RssState, String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    refresh_rss_feed(&root, &feed_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn rss_refresh_all(state: State<'_, AppState>) -> Result<RssState, String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    refresh_all_rss_feeds(&root)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn rss_unsubscribe(state: State<'_, AppState>, feed_id: String) -> Result<RssState, String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    unsubscribe_rss_feed(&root, &feed_id).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn rss_mark_read(
    state: State<'_, AppState>,
    item_id: Option<String>,
    feed_id: Option<String>,
    read: bool,
) -> Result<RssState, String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    mark_rss_read(&root, item_id.as_deref(), feed_id.as_deref(), read).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn rss_set_starred(
    state: State<'_, AppState>,
    item_id: String,
    starred: bool,
) -> Result<RssState, String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    set_rss_starred(&root, &item_id, starred).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn rss_update_feed(
    state: State<'_, AppState>,
    feed_id: String,
    title: Option<String>,
    category: Option<String>,
    update_category: Option<bool>,
) -> Result<RssState, String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    let cat_arg = if update_category.unwrap_or(false) {
        Some(category.as_deref())
    } else {
        None
    };
    update_rss_feed(&root, &feed_id, title.as_deref(), cat_arg).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn rss_import_opml(
    state: State<'_, AppState>,
    opml_xml: String,
) -> Result<RssState, String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    import_opml_feeds(&root, &opml_xml)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn rss_export_opml(state: State<'_, AppState>) -> Result<String, String> {
    let root = active_vault_root(&state)?;
    export_opml_feeds(&root).map_err(|e| e.to_string())
}


#[tauri::command]
pub async fn reader_list_all_highlights(
    state: State<'_, AppState>,
) -> Result<Vec<UnifiedHighlightItem>, String> {
    let root = active_vault_root(&state)?;
    tokio::task::spawn_blocking(move || list_all_highlights(&root).map_err(|e| e.to_string()))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn reader_sync_reading_note(
    source_kind: String,
    source_id: String,
    state: State<'_, AppState>,
) -> Result<ReadingNoteSyncResult, String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    tokio::task::spawn_blocking(move || {
        let res = upsert_reading_note_in_vault(&root, &source_kind, &source_id)
            .map_err(|e| e.to_string())?;
        if let Ok(content) = read_note(&root, &res.rel_path) {
            let _ = index_single_note(&root, &res.rel_path, &content);
        }
        Ok(res)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn reader_lookup_text(
    text: String,
    target_lang: Option<String>,
) -> Result<TextLookupResult, String> {
    lookup_or_translate_text(&text, target_lang.as_deref())
        .await
        .map_err(|e| e.to_string())
}

