use std::collections::HashMap;
use std::fs;
use std::io::{BufReader, Cursor, Read, Seek};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use base64::Engine;
use quick_xml::events::Event;
use quick_xml::Reader as XmlReader;
use regex::Regex;
use serde::{Deserialize, Serialize};
use uuid::Uuid;
use zip::ZipArchive;

use crate::{now_unix, save_article_snapshot, LoadedArticle, ReaderError};

const MAX_SINGLE_IMAGE_BYTES: usize = 2 * 1024 * 1024;
const MAX_TOTAL_IMAGE_BYTES: usize = 24 * 1024 * 1024;
const MAX_BOOK_HTML_BYTES: usize = 16 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EbookChapter {
    pub title: String,
    pub html: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ParsedEbook {
    /// "EPUB", "AZW3", or "MOBI"
    pub format: String,
    pub title: String,
    pub author: Option<String>,
    pub language: Option<String>,
    pub publisher: Option<String>,
    pub chapter_count: usize,
    pub chapters: Vec<EbookChapter>,
    /// Cleaned HTML combining all chapters with `<h2>` headings and inline data-URI images.
    pub combined_html: String,
    /// Clean Markdown text suitable for saving directly into the Markdown Vault.
    pub markdown: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImportedEbookResult {
    pub format: String,
    pub title: String,
    pub author: Option<String>,
    pub chapter_count: usize,
    pub article: LoadedArticle,
    pub markdown: String,
}

/// Detect format and parse an EPUB, AZW3 (KF8), or MOBI e-book from raw bytes.
pub fn parse_ebook_bytes(bytes: &[u8], file_name: &str) -> Result<ParsedEbook, ReaderError> {
    if bytes.len() < 16 {
        return Err(ReaderError::InvalidEbook("电子书文件为空或已损坏".to_string()));
    }

    let ext = Path::new(file_name)
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();

    // ZIP signature: EPUB
    if bytes.starts_with(b"PK\x03\x04") || ext == "epub" {
        return parse_epub(bytes, file_name);
    }

    // PalmDB / Kindle signature at offset 60..68 ("BOOKMOBI" or "TEXtREAd")
    if bytes.len() >= 78 {
        let ident = &bytes[60..68];
        if ident == b"BOOKMOBI"
            || ident == b"TEXtREAd"
            || matches!(ext.as_str(), "azw3" | "azw" | "kf8" | "mobi" | "prc")
        {
            return parse_azw3_or_mobi(bytes, file_name);
        }
    }

    Err(ReaderError::InvalidEbook(format!(
        "无法识别的电子书格式（仅支持 EPUB、AZW3、MOBI）：{file_name}"
    )))
}

/// Parse an e-book from bytes and persist it into the Vault's Reader Library.
pub fn import_ebook_to_reader(
    vault_root: &Path,
    bytes: &[u8],
    file_name: &str,
) -> Result<ImportedEbookResult, ReaderError> {
    let parsed = parse_ebook_bytes(bytes, file_name)?;
    let slug: String = parsed
        .title
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || ('\u{4e00}'..='\u{9fff}').contains(&c) {
                c
            } else {
                '-'
            }
        })
        .take(48)
        .collect();
    let source_url = format!(
        "ebook://{}/{}",
        parsed.format.to_ascii_lowercase(),
        slug.trim_matches('-')
    );

    let site_label = format!(
        "{} 电子书 · {} 章",
        parsed.format,
        parsed.chapter_count.max(1)
    );

    let article = save_article_snapshot(
        vault_root,
        source_url,
        parsed.title.clone(),
        parsed.author.clone(),
        Some(site_label),
        parsed.combined_html,
    )?;

    Ok(ImportedEbookResult {
        format: parsed.format,
        title: parsed.title,
        author: parsed.author,
        chapter_count: parsed.chapter_count,
        article,
        markdown: parsed.markdown,
    })
}

/// Convenience wrapper reading from a local filesystem path.
pub fn import_ebook_file_to_reader(
    vault_root: &Path,
    file_path: &Path,
) -> Result<ImportedEbookResult, ReaderError> {
    let bytes = std::fs::read(file_path)?;
    let file_name = file_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("book.epub");
    import_ebook_to_reader(vault_root, &bytes, file_name)
}

/// Convenience wrapper decoding base64-encoded e-book bytes (for LAN Companion / Android content URIs).
pub fn import_ebook_base64_to_reader(
    vault_root: &Path,
    bytes_base64: &str,
    file_name: &str,
) -> Result<ImportedEbookResult, ReaderError> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(bytes_base64.trim())
        .map_err(|e| ReaderError::InvalidEbook(format!("Base64 电子书数据无效: {e}")))?;
    import_ebook_to_reader(vault_root, &bytes, file_name)
}

// ============================================================================
// EPUB Parser (EPUB 2 & EPUB 3)
// ============================================================================

fn normalize_zip_path(base_dir: &str, rel: &str) -> String {
    let decoded = percent_decode(rel.split('#').next().unwrap_or(rel));
    let combined = if decoded.starts_with('/') || base_dir.is_empty() {
        decoded.trim_start_matches('/').to_string()
    } else {
        format!("{base_dir}/{decoded}")
    };

    let mut stack: Vec<&str> = Vec::new();
    for seg in combined.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                stack.pop();
            }
            other => stack.push(other),
        }
    }
    stack.join("/")
}

fn dir_of_zip_path(path: &str) -> &str {
    match path.rfind('/') {
        Some(idx) => &path[..idx],
        None => "",
    }
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn read_zip_entry<R: Read + Seek>(archive: &mut ZipArchive<R>, name: &str) -> Option<Vec<u8>> {
    if let Ok(mut f) = archive.by_name(name) {
        let mut buf = Vec::new();
        if f.read_to_end(&mut buf).is_ok() {
            return Some(buf);
        }
    }
    // Case-insensitive fallback for malformed EPUBs
    let target = name.to_ascii_lowercase();
    for idx in 0..archive.len() {
        if let Ok(mut f) = archive.by_index(idx) {
            if f.name().to_ascii_lowercase() == target {
                let mut buf = Vec::new();
                if f.read_to_end(&mut buf).is_ok() {
                    return Some(buf);
                }
            }
        }
    }
    None
}

fn decode_text_auto(bytes: &[u8]) -> String {
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return String::from_utf8_lossy(&bytes[3..]).into_owned();
    }
    if bytes.starts_with(&[0xFF, 0xFE]) {
        let (decoded, _, _) = encoding_rs::UTF_16LE.decode(&bytes[2..]);
        return decoded.into_owned();
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        let (decoded, _, _) = encoding_rs::UTF_16BE.decode(&bytes[2..]);
        return decoded.into_owned();
    }
    if let Ok(s) = std::str::from_utf8(bytes) {
        return s.to_string();
    }
    let (decoded, _, _) = encoding_rs::GB18030.decode(bytes);
    decoded.into_owned()
}

fn find_opf_path(archive: &mut ZipArchive<Cursor<&[u8]>>) -> Option<String> {
    if let Some(container_bytes) = read_zip_entry(archive, "META-INF/container.xml") {
        let xml = decode_text_auto(&container_bytes);
        let mut reader = XmlReader::from_str(&xml);
        reader.config_mut().trim_text(true);
        let mut buf = Vec::new();
        loop {
            match reader.read_event_into(&mut buf) {
                Ok(Event::Start(e)) | Ok(Event::Empty(e)) => {
                    let local = local_name(e.name().as_ref());
                    if local.eq_ignore_ascii_case("rootfile") {
                        for attr in e.attributes().flatten() {
                            if local_name(attr.key.as_ref()).eq_ignore_ascii_case("full-path") {
                                if let Ok(v) = attr.unescape_value() {
                                    let p = v.trim().trim_start_matches('/').to_string();
                                    if !p.is_empty() {
                                        return Some(p);
                                    }
                                }
                            }
                        }
                    }
                }
                Ok(Event::Eof) | Err(_) => break,
                _ => {}
            }
            buf.clear();
        }
    }
    // Fallback: scan ZIP for first `.opf` file
    for idx in 0..archive.len() {
        if let Ok(f) = archive.by_index(idx) {
            if f.name().to_ascii_lowercase().ends_with(".opf") {
                return Some(f.name().to_string());
            }
        }
    }
    None
}

fn local_name(raw: &[u8]) -> String {
    let s = String::from_utf8_lossy(raw);
    match s.rsplit_once(':') {
        Some((_, name)) => name.to_string(),
        None => s.into_owned(),
    }
}

struct OpfManifestItem {
    href: String,
    media_type: String,
    properties: String,
}

fn parse_ncx_toc(ncx_xml: &str, ncx_dir: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let mut reader = XmlReader::from_str(ncx_xml);
    reader.config_mut().trim_text(true);
    let mut buf = Vec::new();
    let mut in_text = false;
    let mut current_label = String::new();

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(e)) => {
                let tag = local_name(e.name().as_ref());
                if tag.eq_ignore_ascii_case("text") {
                    in_text = true;
                    current_label.clear();
                } else if tag.eq_ignore_ascii_case("content") {
                    for attr in e.attributes().flatten() {
                        if local_name(attr.key.as_ref()).eq_ignore_ascii_case("src") {
                            if let Ok(src) = attr.unescape_value() {
                                let resolved = normalize_zip_path(ncx_dir, &src);
                                let label = current_label.trim().to_string();
                                if !label.is_empty() {
                                    map.entry(resolved).or_insert(label);
                                }
                            }
                        }
                    }
                }
            }
            Ok(Event::Empty(e)) => {
                let tag = local_name(e.name().as_ref());
                if tag.eq_ignore_ascii_case("content") {
                    for attr in e.attributes().flatten() {
                        if local_name(attr.key.as_ref()).eq_ignore_ascii_case("src") {
                            if let Ok(src) = attr.unescape_value() {
                                let resolved = normalize_zip_path(ncx_dir, &src);
                                let label = current_label.trim().to_string();
                                if !label.is_empty() {
                                    map.entry(resolved).or_insert(label);
                                }
                            }
                        }
                    }
                }
            }
            Ok(Event::Text(t)) if in_text => {
                if let Ok(txt) = t.unescape() {
                    current_label.push_str(&txt);
                }
            }
            Ok(Event::End(e)) => {
                if local_name(e.name().as_ref()).eq_ignore_ascii_case("text") {
                    in_text = false;
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }
    map
}

fn parse_nav_toc(nav_html: &str, nav_dir: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let re = Regex::new(r#"(?is)<a\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>(.*?)</a>"#).unwrap();
    for cap in re.captures_iter(nav_html) {
        let href = &cap[1];
        let label = strip_html_tags(&cap[2]).trim().to_string();
        if !label.is_empty() {
            let resolved = normalize_zip_path(nav_dir, href);
            map.entry(resolved).or_insert(label);
        }
    }
    map
}

fn parse_epub(bytes: &[u8], file_name: &str) -> Result<ParsedEbook, ReaderError> {
    let mut archive = ZipArchive::new(Cursor::new(bytes))
        .map_err(|e| ReaderError::InvalidEbook(format!("无法解压 EPUB 文件: {e}")))?;

    let opf_path = find_opf_path(&mut archive)
        .ok_or_else(|| ReaderError::InvalidEbook("EPUB 中缺少有效的 OPF 目录文件".to_string()))?;
    let opf_dir = dir_of_zip_path(&opf_path).to_string();

    let opf_bytes = read_zip_entry(&mut archive, &opf_path)
        .ok_or_else(|| ReaderError::InvalidEbook(format!("无法读取 OPF 文件: {opf_path}")))?;
    let opf_xml = decode_text_auto(&opf_bytes);

    let mut title = String::new();
    let mut author: Option<String> = None;
    let mut language: Option<String> = None;
    let mut publisher: Option<String> = None;
    let mut manifest: HashMap<String, OpfManifestItem> = HashMap::new();
    let mut spine: Vec<String> = Vec::new();
    let mut ncx_id: Option<String> = None;

    let mut reader = XmlReader::from_str(&opf_xml);
    reader.config_mut().trim_text(true);
    let mut buf = Vec::new();
    let mut current_meta_tag: Option<String> = None;

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(e)) => {
                let tag = local_name(e.name().as_ref());
                match tag.to_ascii_lowercase().as_str() {
                    "title" | "creator" | "language" | "publisher" => {
                        current_meta_tag = Some(tag.to_ascii_lowercase());
                    }
                    "spine" => {
                        for attr in e.attributes().flatten() {
                            if local_name(attr.key.as_ref()).eq_ignore_ascii_case("toc") {
                                if let Ok(v) = attr.unescape_value() {
                                    ncx_id = Some(v.to_string());
                                }
                            }
                        }
                    }
                    "item" => {
                        record_manifest_item(&e, &opf_dir, &mut manifest);
                    }
                    "itemref" => {
                        record_spine_item(&e, &mut spine);
                    }
                    _ => {}
                }
            }
            Ok(Event::Empty(e)) => {
                let tag = local_name(e.name().as_ref());
                match tag.to_ascii_lowercase().as_str() {
                    "item" => record_manifest_item(&e, &opf_dir, &mut manifest),
                    "itemref" => record_spine_item(&e, &mut spine),
                    _ => {}
                }
            }
            Ok(Event::Text(t)) => {
                if let Some(ref meta_tag) = current_meta_tag {
                    if let Ok(val) = t.unescape() {
                        let cleaned = val.trim().to_string();
                        if !cleaned.is_empty() {
                            match meta_tag.as_str() {
                                "title" if title.is_empty() => title = cleaned,
                                "creator" if author.is_none() => author = Some(cleaned),
                                "language" if language.is_none() => language = Some(cleaned),
                                "publisher" if publisher.is_none() => publisher = Some(cleaned),
                                _ => {}
                            }
                        }
                    }
                }
            }
            Ok(Event::End(e)) => {
                let tag = local_name(e.name().as_ref()).to_ascii_lowercase();
                if current_meta_tag.as_deref() == Some(tag.as_str()) {
                    current_meta_tag = None;
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }

    if title.is_empty() {
        title = Path::new(file_name)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("未命名 EPUB 图书")
            .to_string();
    }

    // Parse TOC titles (prefer EPUB3 nav, then EPUB2 NCX)
    let mut toc_titles: HashMap<String, String> = HashMap::new();
    if let Some(nav_item) = manifest
        .values()
        .find(|m| m.properties.split_whitespace().any(|p| p == "nav"))
    {
        if let Some(nav_bytes) = read_zip_entry(&mut archive, &nav_item.href) {
            let nav_html = decode_text_auto(&nav_bytes);
            toc_titles = parse_nav_toc(&nav_html, dir_of_zip_path(&nav_item.href));
        }
    }
    if toc_titles.is_empty() {
        let ncx_item = ncx_id
            .as_deref()
            .and_then(|id| manifest.get(id))
            .or_else(|| {
                manifest
                    .values()
                    .find(|m| m.media_type.contains("ncx") || m.href.ends_with(".ncx"))
            });
        if let Some(ncx) = ncx_item {
            if let Some(ncx_bytes) = read_zip_entry(&mut archive, &ncx.href) {
                let ncx_xml = decode_text_auto(&ncx_bytes);
                toc_titles = parse_ncx_toc(&ncx_xml, dir_of_zip_path(&ncx.href));
            }
        }
    }

    // Build ordered list of chapter paths
    let mut chapter_paths: Vec<String> = Vec::new();
    for idref in &spine {
        if let Some(item) = manifest.get(idref) {
            if item.media_type.contains("html")
                || item.href.ends_with(".xhtml")
                || item.href.ends_with(".html")
                || item.href.ends_with(".htm")
            {
                chapter_paths.push(item.href.clone());
            }
        }
    }
    if chapter_paths.is_empty() {
        // Fallback: collect all html/xhtml files in archive order
        for idx in 0..archive.len() {
            if let Ok(f) = archive.by_index(idx) {
                let lower = f.name().to_ascii_lowercase();
                if lower.ends_with(".xhtml") || lower.ends_with(".html") || lower.ends_with(".htm")
                {
                    chapter_paths.push(f.name().to_string());
                }
            }
        }
    }

    if chapter_paths.is_empty() {
        return Err(ReaderError::InvalidEbook("EPUB 中未找到任何章节内容".to_string()));
    }

    let mut total_img_bytes = 0usize;
    let mut chapters: Vec<EbookChapter> = Vec::new();
    let mut combined_html = String::new();
    let img_tag_re =
        Regex::new(r#"(?is)<(img|image)\b([^>]*?)\b(src|xlink:href|href)\s*=\s*["']([^"']+)["']([^>]*?)>"#)
            .unwrap();

    for (idx, chap_path) in chapter_paths.iter().enumerate() {
        if combined_html.len() >= MAX_BOOK_HTML_BYTES {
            break;
        }
        let Some(raw_bytes) = read_zip_entry(&mut archive, chap_path) else {
            continue;
        };
        let raw_html = decode_text_auto(&raw_bytes);
        let chap_dir = dir_of_zip_path(chap_path);

        let body = extract_html_body(&raw_html);
        let cleaned = sanitize_ebook_html(&body);

        // Inline embedded images as data URIs so offline reading works on both Desktop & Android
        let with_images = img_tag_re
            .replace_all(&cleaned, |caps: &regex::Captures| {
                let tag = &caps[1];
                let before = &caps[2];
                let src_val = &caps[4];
                let after = &caps[5];
                if src_val.starts_with("data:") || src_val.starts_with("http://") || src_val.starts_with("https://") {
                    return caps[0].to_string();
                }
                let resolved = normalize_zip_path(chap_dir, src_val);
                if total_img_bytes < MAX_TOTAL_IMAGE_BYTES {
                    if let Some(img_bytes) = read_zip_entry(&mut archive, &resolved) {
                        if !img_bytes.is_empty() && img_bytes.len() <= MAX_SINGLE_IMAGE_BYTES {
                            total_img_bytes += img_bytes.len();
                            let mime = guess_image_mime(&img_bytes, &resolved);
                            let b64 = base64::engine::general_purpose::STANDARD.encode(&img_bytes);
                            if tag.eq_ignore_ascii_case("image") {
                                return format!(
                                    r#"<img src="data:{mime};base64,{b64}" alt="" style="max-width:100%;height:auto;" />"#
                                );
                            }
                            return format!(
                                r#"<img{before} src="data:{mime};base64,{b64}"{after}>"#
                            );
                        }
                    }
                }
                String::new()
            })
            .into_owned();

        let plain_text = strip_html_tags(&with_images);
        let has_img = with_images.contains("<img");
        if plain_text.trim().is_empty() && !has_img {
            continue;
        }

        let chap_title = toc_titles
            .get(chap_path)
            .cloned()
            .or_else(|| extract_first_heading(&with_images))
            .or_else(|| extract_html_title(&raw_html))
            .filter(|t| !t.is_empty() && t.len() <= 120)
            .unwrap_or_else(|| format!("第 {} 节", idx + 1));

        let starts_with_heading = Regex::new(r#"(?is)^\s*<h[1-3]\b"#)
            .unwrap()
            .is_match(&with_images);

        let section_html = if starts_with_heading {
            format!(r#"<section class="ebook-chapter">{with_images}</section>"#)
        } else {
            format!(
                r#"<section class="ebook-chapter"><h2>{}</h2>{}</section>"#,
                escape_html(&chap_title),
                with_images
            )
        };

        combined_html.push_str(&section_html);
        combined_html.push('\n');
        chapters.push(EbookChapter {
            title: chap_title,
            html: section_html,
        });
    }

    if chapters.is_empty() {
        return Err(ReaderError::InvalidEbook(
            "EPUB 解析完成，但未提取到可读正文内容".to_string(),
        ));
    }

    let markdown = build_ebook_markdown(&title, author.as_deref(), "EPUB", &combined_html);
    let chapter_count = chapters.len();

    Ok(ParsedEbook {
        format: "EPUB".to_string(),
        title,
        author,
        language,
        publisher,
        chapter_count,
        chapters,
        combined_html,
        markdown,
    })
}

fn record_manifest_item(
    e: &quick_xml::events::BytesStart<'_>,
    opf_dir: &str,
    manifest: &mut HashMap<String, OpfManifestItem>,
) {
    let mut id = String::new();
    let mut href = String::new();
    let mut media_type = String::new();
    let mut properties = String::new();
    for attr in e.attributes().flatten() {
        let k = local_name(attr.key.as_ref()).to_ascii_lowercase();
        if let Ok(v) = attr.unescape_value() {
            match k.as_str() {
                "id" => id = v.to_string(),
                "href" => href = normalize_zip_path(opf_dir, &v),
                "media-type" => media_type = v.to_ascii_lowercase(),
                "properties" => properties = v.to_string(),
                _ => {}
            }
        }
    }
    if !id.is_empty() && !href.is_empty() {
        manifest.insert(
            id,
            OpfManifestItem {
                href,
                media_type,
                properties,
            },
        );
    }
}

fn record_spine_item(e: &quick_xml::events::BytesStart<'_>, spine: &mut Vec<String>) {
    for attr in e.attributes().flatten() {
        if local_name(attr.key.as_ref()).eq_ignore_ascii_case("idref") {
            if let Ok(v) = attr.unescape_value() {
                let s = v.trim().to_string();
                if !s.is_empty() {
                    spine.push(s);
                }
            }
        }
    }
}

// ============================================================================
// AZW3 (KF8) & MOBI Parser (PalmDB + PalmDOC LZ77 + HUFF/CDIC + EXTH + FDST)
// ============================================================================

fn read_u16_be(data: &[u8], off: usize) -> Option<u16> {
    let slice = data.get(off..off + 2)?;
    Some(u16::from_be_bytes([slice[0], slice[1]]))
}

fn read_u32_be(data: &[u8], off: usize) -> Option<u32> {
    let slice = data.get(off..off + 4)?;
    Some(u32::from_be_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

struct MobiSectionInfo {
    header_record_idx: usize,
    compression: u16,
    text_record_count: usize,
    encoding: u32,
    mobi_version: u32,
    full_name: String,
    first_image_index: usize,
    huff_record_offset: usize,
    huff_record_count: usize,
    extra_data_flags: u16,
    fdst_index: Option<usize>,
    exth_author: Option<String>,
    exth_publisher: Option<String>,
    exth_title: Option<String>,
    exth_language: Option<String>,
    kf8_boundary_record: Option<usize>,
}

fn parse_mobi_header(records: &[&[u8]], header_idx: usize) -> Result<MobiSectionInfo, ReaderError> {
    let rec0 = *records
        .get(header_idx)
        .ok_or_else(|| ReaderError::InvalidEbook("无效的 AZW3/MOBI 头部记录".to_string()))?;
    if rec0.len() < 16 {
        return Err(ReaderError::InvalidEbook("PalmDOC 头部长度不足".to_string()));
    }

    let compression = read_u16_be(rec0, 0).unwrap_or(1);
    let text_record_count = read_u16_be(rec0, 8).unwrap_or(0) as usize;
    let encryption_type = read_u16_be(rec0, 12).unwrap_or(0);

    if encryption_type != 0 {
        return Err(ReaderError::InvalidEbook(
            "该电子书受 Kindle DRM 加密保护，暂不支持直接解析，请先解除 DRM 后再导入".to_string(),
        ));
    }

    let has_mobi = rec0.get(16..20) == Some(b"MOBI");
    let mobi_header_len = if has_mobi {
        read_u32_be(rec0, 20).unwrap_or(0) as usize
    } else {
        0
    };
    let encoding = if has_mobi {
        read_u32_be(rec0, 28).unwrap_or(65001)
    } else {
        65001
    };
    let mobi_version = if has_mobi {
        read_u32_be(rec0, 36).unwrap_or(6)
    } else {
        0
    };
    let full_name = if has_mobi {
        let name_off = read_u32_be(rec0, 84).unwrap_or(0) as usize;
        let name_len = read_u32_be(rec0, 88).unwrap_or(0) as usize;
        rec0.get(name_off..name_off.saturating_add(name_len))
            .map(|b| decode_mobi_string(b, encoding))
            .unwrap_or_default()
    } else {
        String::new()
    };

    let first_image_index = if has_mobi {
        let idx = read_u32_be(rec0, 108).unwrap_or(u32::MAX);
        if idx == u32::MAX {
            records.len()
        } else {
            idx as usize
        }
    } else {
        records.len()
    };

    let huff_record_offset = if has_mobi {
        read_u32_be(rec0, 112).unwrap_or(0) as usize
    } else {
        0
    };
    let huff_record_count = if has_mobi {
        read_u32_be(rec0, 116).unwrap_or(0) as usize
    } else {
        0
    };

    let exth_flags = if has_mobi {
        read_u32_be(rec0, 128).unwrap_or(0)
    } else {
        0
    };

    // KF8 FDST flow table record index is at offset 192 (if header >= 228 bytes and mobi_version >= 8)
    let fdst_index = if has_mobi && mobi_version >= 8 && mobi_header_len >= 228 {
        read_u32_be(rec0, 192).and_then(|v| {
            if v == u32::MAX || v == 0 {
                None
            } else {
                Some(header_idx + v as usize)
            }
        })
    } else {
        None
    };

    // Extra trailing data flags sit at offset 242 when MOBI header >= 228
    let extra_data_flags = if has_mobi && mobi_header_len >= 228 {
        read_u16_be(rec0, 242).unwrap_or(0)
    } else {
        0
    };

    let mut exth_author = None;
    let mut exth_publisher = None;
    let mut exth_title = None;
    let mut exth_language = None;
    let mut kf8_boundary_record = None;

    if has_mobi && (exth_flags & 0x40) != 0 {
        let exth_start = 16 + mobi_header_len;
        if rec0.get(exth_start..exth_start + 4) == Some(b"EXTH") {
            let exth_count = read_u32_be(rec0, exth_start + 8).unwrap_or(0) as usize;
            let mut pos = exth_start + 12;
            for _ in 0..exth_count {
                let Some(rec_type) = read_u32_be(rec0, pos) else {
                    break;
                };
                let Some(rec_len) = read_u32_be(rec0, pos + 4) else {
                    break;
                };
                if rec_len < 8 || pos + rec_len as usize > rec0.len() {
                    break;
                }
                let val = &rec0[pos + 8..pos + rec_len as usize];
                match rec_type {
                    100 if exth_author.is_none() => {
                        let s = decode_mobi_string(val, encoding).trim().to_string();
                        if !s.is_empty() {
                            exth_author = Some(s);
                        }
                    }
                    101 if exth_publisher.is_none() => {
                        let s = decode_mobi_string(val, encoding).trim().to_string();
                        if !s.is_empty() {
                            exth_publisher = Some(s);
                        }
                    }
                    121 if val.len() >= 4 => {
                        let boundary = read_u32_be(val, 0).unwrap_or(u32::MAX);
                        if boundary != u32::MAX && (boundary as usize) < records.len() {
                            kf8_boundary_record = Some(boundary as usize);
                        }
                    }
                    503 => {
                        let s = decode_mobi_string(val, encoding).trim().to_string();
                        if !s.is_empty() {
                            exth_title = Some(s);
                        }
                    }
                    524 if exth_language.is_none() => {
                        let s = decode_mobi_string(val, encoding).trim().to_string();
                        if !s.is_empty() {
                            exth_language = Some(s);
                        }
                    }
                    _ => {}
                }
                pos += rec_len as usize;
            }
        }
    }

    Ok(MobiSectionInfo {
        header_record_idx: header_idx,
        compression,
        text_record_count,
        encoding,
        mobi_version,
        full_name,
        first_image_index,
        huff_record_offset,
        huff_record_count,
        extra_data_flags,
        fdst_index,
        exth_author,
        exth_publisher,
        exth_title,
        exth_language,
        kf8_boundary_record,
    })
}

fn decode_mobi_string(bytes: &[u8], encoding: u32) -> String {
    if encoding == 1252 {
        let (decoded, _, _) = encoding_rs::WINDOWS_1252.decode(bytes);
        return decoded.into_owned();
    }
    decode_text_auto(bytes)
}

/// Strip Kindle trailing extra bytes (indexing/TBS/multibyte overlap) from a text record.
fn strip_trailing_extra_bytes(mut data: &[u8], extra_flags: u16) -> &[u8] {
    if extra_flags == 0 || data.is_empty() {
        return data;
    }
    // High bits (bits 1..15): backward variable-width integer encoded trailing entries
    let mut flags = extra_flags >> 1;
    while flags != 0 && !data.is_empty() {
        if (flags & 1) != 0 {
            let mut size = 0usize;
            let mut shift = 0u32;
            let mut idx = data.len();
            while idx > 0 && shift < 28 {
                idx -= 1;
                let b = data[idx];
                size |= ((b & 0x7F) as usize) << shift;
                shift += 7;
                if (b & 0x80) != 0 {
                    break;
                }
            }
            if size > 0 && size <= data.len() {
                data = &data[..data.len() - size];
            } else {
                break;
            }
        }
        flags >>= 1;
    }
    // Bit 0: multibyte character overlap at end of record
    if (extra_flags & 1) != 0 && !data.is_empty() {
        let overlap = ((data[data.len() - 1] & 0x03) as usize) + 1;
        if overlap <= data.len() {
            data = &data[..data.len() - overlap];
        }
    }
    data
}

/// Standard PalmDOC LZ77 decompression (compression == 2).
fn decompress_palmdoc(input: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(input.len() * 2);
    let mut i = 0;
    while i < input.len() {
        let b = input[i];
        i += 1;
        match b {
            0x00 | 0x09..=0x7F => out.push(b),
            0x01..=0x08 => {
                let count = b as usize;
                let end = (i + count).min(input.len());
                out.extend_from_slice(&input[i..end]);
                i = end;
            }
            0x80..=0xBF => {
                if i >= input.len() {
                    break;
                }
                let next = input[i];
                i += 1;
                let pair = (((b as u16) << 8) | (next as u16)) & 0x3FFF;
                let distance = (pair >> 3) as usize;
                let length = ((pair & 0x07) as usize) + 3;
                if distance == 0 || distance > out.len() {
                    continue;
                }
                for _ in 0..length {
                    let src_idx = out.len() - distance;
                    let byte = out[src_idx];
                    out.push(byte);
                }
            }
            0xC0..=0xFF => {
                out.push(b' ');
                out.push(b ^ 0x80);
            }
        }
    }
    out
}

/// Kindle HUFF/CDIC decompressor (compression == 17480).
struct HuffCdicDecoder<'a> {
    dict1: [(u8, bool, u32); 256], // (codelen, term, maxcode)
    mincode: [u32; 33],
    maxcode: [u32; 33],
    cdics: Vec<(&'a [u8], usize)>, // (slice_data, entry_count)
    code_len_bits: u32,
}

impl<'a> HuffCdicDecoder<'a> {
    fn new(huff_rec: &'a [u8], cdic_recs: &[&'a [u8]]) -> Result<Self, ReaderError> {
        if huff_rec.len() < 24 || &huff_rec[0..4] != b"HUFF" {
            return Err(ReaderError::InvalidEbook("HUFF 压缩表头无效".to_string()));
        }
        let off1 = read_u32_be(huff_rec, 16).unwrap_or(0) as usize;
        let off2 = read_u32_be(huff_rec, 20).unwrap_or(0) as usize;
        if off1 + 256 * 4 > huff_rec.len() || off2 + 64 * 4 > huff_rec.len() {
            return Err(ReaderError::InvalidEbook("HUFF 偏移表越界".to_string()));
        }

        let mut dict1 = [(0u8, false, 0u32); 256];
        for i in 0..256 {
            let v = read_u32_be(huff_rec, off1 + i * 4).unwrap_or(0);
            let codelen = (v & 0x1F) as u8;
            let term = (v & 0x80) != 0;
            let maxcode = v >> 8;
            dict1[i] = (codelen, term, maxcode);
        }

        let mut mincode = [0u32; 33];
        let mut maxcode = [0u32; 33];
        for clen in 1..=32usize {
            let idx = (clen - 1) * 2;
            let min_v = read_u32_be(huff_rec, off2 + idx * 4).unwrap_or(0);
            let max_v = read_u32_be(huff_rec, off2 + (idx + 1) * 4).unwrap_or(0);
            mincode[clen] = min_v << (32 - clen);
            maxcode[clen] = ((max_v + 1) << (32 - clen)).wrapping_sub(1);
        }

        let mut cdics = Vec::new();
        let mut code_len_bits = 0u32;
        for rec in cdic_recs {
            if rec.len() < 16 || &rec[0..4] != b"CDIC" {
                continue;
            }
            let header_len = read_u32_be(rec, 4).unwrap_or(16) as usize;
            let phrases = read_u32_be(rec, 8).unwrap_or(0) as usize;
            let bits = read_u32_be(rec, 12).unwrap_or(0);
            if code_len_bits == 0 {
                code_len_bits = bits;
            }
            let count = (1usize << bits).min(phrases.saturating_sub(cdics.len() * (1usize << bits)));
            if header_len <= rec.len() {
                cdics.push((&rec[header_len..], count));
            }
        }
        if cdics.is_empty() || code_len_bits == 0 {
            return Err(ReaderError::InvalidEbook("缺少有效的 CDIC 词典记录".to_string()));
        }

        Ok(Self {
            dict1,
            mincode,
            maxcode,
            cdics,
            code_len_bits,
        })
    }

    fn unpack(&self, input: &[u8]) -> Vec<u8> {
        let mut out = Vec::with_capacity(input.len() * 2);
        self.unpack_inner(input, &mut out, 0);
        out
    }

    fn unpack_inner(&self, input: &[u8], out: &mut Vec<u8>, depth: u32) {
        if depth > 32 || input.is_empty() {
            return;
        }
        let mut bits_left = (input.len() as i64) * 8;
        let mut pos = 0usize;
        let mut x: u64 = 0;
        let mut n: i32 = 0;

        let read_next_bytes = |pos: &mut usize, x: &mut u64, n: &mut i32| {
            while *n <= 32 && *pos < input.len() {
                *x = (*x << 8) | (input[*pos] as u64);
                *pos += 1;
                *n += 8;
            }
        };

        read_next_bytes(&mut pos, &mut x, &mut n);

        while bits_left > 0 {
            if n < 32 {
                read_next_bytes(&mut pos, &mut x, &mut n);
            }
            let shift = (n - 32).max(0) as u32;
            let code = if n >= 32 {
                ((x >> shift) & 0xFFFF_FFFF) as u32
            } else {
                ((x << (32 - n as u32)) & 0xFFFF_FFFF) as u32
            };

            let (mut codelen, term, mut maxc) = self.dict1[(code >> 24) as usize];
            if !term {
                let mut cl = codelen as usize;
                while cl < 32 && code < self.mincode[cl] {
                    cl += 1;
                }
                codelen = cl as u8;
                maxc = self.maxcode[cl];
            } else {
                maxc = ((maxc + 1) << (32 - codelen as u32)).wrapping_sub(1);
            }

            if codelen == 0 || (codelen as i64) > bits_left {
                break;
            }

            n -= codelen as i32;
            bits_left -= codelen as i64;
            let r = (maxc.wrapping_sub(code)) >> (32 - codelen as u32);

            let dic_idx = (r >> self.code_len_bits) as usize;
            let entry_idx = (r & ((1u32 << self.code_len_bits) - 1)) as usize;
            let Some((dic_data, _)) = self.cdics.get(dic_idx) else {
                break;
            };
            let Some(off) = read_u16_be(dic_data, entry_idx * 2).map(|v| v as usize) else {
                break;
            };
            let Some(blen_raw) = read_u16_be(dic_data, off) else {
                break;
            };
            let blen = (blen_raw & 0x7FFF) as usize;
            let flag = (blen_raw & 0x8000) != 0;
            let slice_start = off + 2;
            let slice_end = (slice_start + blen).min(dic_data.len());
            let slice = &dic_data[slice_start..slice_end];

            if flag {
                out.extend_from_slice(slice);
            } else {
                self.unpack_inner(slice, out, depth + 1);
            }
        }
    }
}

fn parse_azw3_or_mobi(bytes: &[u8], file_name: &str) -> Result<ParsedEbook, ReaderError> {
    if bytes.len() < 80 {
        return Err(ReaderError::InvalidEbook("AZW3/MOBI 文件头不完整".to_string()));
    }

    let pdb_name = String::from_utf8_lossy(&bytes[0..32])
        .trim_end_matches('\0')
        .trim()
        .to_string();
    let num_records = read_u16_be(bytes, 76).unwrap_or(0) as usize;
    if num_records < 2 || 78 + num_records * 8 > bytes.len() {
        return Err(ReaderError::InvalidEbook("PalmDB 记录表损坏或为空".to_string()));
    }

    let mut offsets = Vec::with_capacity(num_records);
    for i in 0..num_records {
        let off = read_u32_be(bytes, 78 + i * 8).unwrap_or(0) as usize;
        offsets.push(off);
    }

    let mut records: Vec<&[u8]> = Vec::with_capacity(num_records);
    for i in 0..num_records {
        let start = offsets[i];
        let end = if i + 1 < num_records {
            offsets[i + 1]
        } else {
            bytes.len()
        };
        if start <= end && end <= bytes.len() {
            records.push(&bytes[start..end]);
        } else {
            records.push(&[]);
        }
    }

    let primary = parse_mobi_header(&records, 0)?;

    // If combo MOBI6 + KF8 (AZW3), upgrade to KF8 section for cleaner HTML5 content!
    let mut active = primary;
    let mut is_kf8 = active.mobi_version >= 8;
    let global_first_image = active.first_image_index;

    if let Some(boundary_idx) = active.kf8_boundary_record {
        if records.get(boundary_idx).map(|r| r.starts_with(b"BOUNDARY")) == Some(true)
            && boundary_idx + 1 < records.len()
        {
            if let Ok(kf8) = parse_mobi_header(&records, boundary_idx + 1) {
                active = kf8;
                is_kf8 = true;
            }
        }
    }

    let format = if is_kf8 || file_name.to_ascii_lowercase().ends_with(".azw3") {
        "AZW3".to_string()
    } else {
        "MOBI".to_string()
    };

    // Prepare HUFF/CDIC decoder if compression == 17480
    let huff_decoder = if active.compression == 17480 {
        let base_off = active.header_record_idx + active.huff_record_offset;
        let huff_rec = records
            .get(base_off)
            .or_else(|| records.get(active.huff_record_offset))
            .ok_or_else(|| ReaderError::InvalidEbook("找不到 HUFF 压缩记录".to_string()))?;
        let cdic_start = if records.get(base_off).map(|r| r.starts_with(b"HUFF")) == Some(true) {
            base_off + 1
        } else {
            active.huff_record_offset + 1
        };
        let cdic_end = (cdic_start + active.huff_record_count.saturating_sub(1)).min(records.len());
        let cdic_slice = &records[cdic_start..cdic_end];
        Some(HuffCdicDecoder::new(huff_rec, cdic_slice)?)
    } else {
        None
    };

    // Decompress text records
    let mut raw_text = Vec::new();
    let first_text_rec = active.header_record_idx + 1;
    let last_text_rec = (first_text_rec + active.text_record_count).min(records.len());

    for rec in &records[first_text_rec..last_text_rec] {
        if raw_text.len() >= MAX_BOOK_HTML_BYTES {
            break;
        }
        let trimmed = strip_trailing_extra_bytes(rec, active.extra_data_flags);
        match active.compression {
            1 => raw_text.extend_from_slice(trimmed),
            2 => raw_text.extend_from_slice(&decompress_palmdoc(trimmed)),
            17480 => {
                if let Some(ref dec) = huff_decoder {
                    raw_text.extend_from_slice(&dec.unpack(trimmed));
                }
            }
            other => {
                return Err(ReaderError::InvalidEbook(format!(
                    "不支持的 AZW3/MOBI 压缩算法编号: {other}"
                )));
            }
        }
    }

    // If KF8 has an FDST flow table, slice flow 0 (the primary HTML document, excluding CSS/SVG flows)
    let html_bytes = if let Some(fdst_idx) = active.fdst_index {
        if let Some(fdst) = records.get(fdst_idx) {
            if fdst.len() >= 20 && &fdst[0..4] == b"FDST" {
                let flow_start = read_u32_be(fdst, 12).unwrap_or(0) as usize;
                let flow_end = read_u32_be(fdst, 16).unwrap_or(raw_text.len() as u32) as usize;
                if flow_start < flow_end && flow_end <= raw_text.len() {
                    &raw_text[flow_start..flow_end]
                } else {
                    &raw_text[..]
                }
            } else {
                &raw_text[..]
            }
        } else {
            &raw_text[..]
        }
    } else {
        &raw_text[..]
    };

    let decoded_html = decode_mobi_string(html_bytes, active.encoding);

    // Collect embedded image records (1-based index from first_image_index)
    let img_base = global_first_image.min(active.first_image_index);
    let mut image_records: HashMap<usize, (&str, &[u8])> = HashMap::new();
    if img_base < records.len() {
        for (offset, rec) in records[img_base..].iter().enumerate() {
            if let Some(mime) = detect_image_magic(rec) {
                image_records.insert(offset + 1, (mime, rec));
            }
        }
    }

    // Clean HTML and resolve Kindle `recindex` / `kindle:embed:` image references
    let body = extract_html_body(&decoded_html);
    let mut cleaned = sanitize_ebook_html(&body);

    // Replace <mbp:pagebreak/> with semantic HR
    let pagebreak_re = Regex::new(r#"(?is)<mbp:pagebreak\b[^>]*/?>"#).unwrap();
    cleaned = pagebreak_re
        .replace_all(&cleaned, "\n<hr class=\"ebook-pagebreak\" />\n")
        .into_owned();

    // Resolve `recindex="00001"` and `kindle:embed:0001`
    let mut total_img_bytes = 0usize;
    let recindex_re = Regex::new(r#"(?is)<img\b[^>]*\brecindex\s*=\s*["']?(\d+)["']?[^>]*>"#).unwrap();
    cleaned = recindex_re
        .replace_all(&cleaned, |caps: &regex::Captures| {
            let idx = caps[1].parse::<usize>().unwrap_or(0);
            if total_img_bytes < MAX_TOTAL_IMAGE_BYTES {
                if let Some((mime, data)) = image_records.get(&idx) {
                    if data.len() <= MAX_SINGLE_IMAGE_BYTES {
                        total_img_bytes += data.len();
                        let b64 = base64::engine::general_purpose::STANDARD.encode(data);
                        return format!(
                            r#"<img src="data:{mime};base64,{b64}" alt="" style="max-width:100%;height:auto;" />"#
                        );
                    }
                }
            }
            String::new()
        })
        .into_owned();

    let kindle_embed_re =
        Regex::new(r#"(?is)<img\b[^>]*\bsrc\s*=\s*["']kindle:embed:([0-9a-zA-Z]+)(?:\?[^"']*)?["'][^>]*>"#)
            .unwrap();
    cleaned = kindle_embed_re
        .replace_all(&cleaned, |caps: &regex::Captures| {
            let idx = usize::from_str_radix(&caps[1], 32).unwrap_or(0);
            if total_img_bytes < MAX_TOTAL_IMAGE_BYTES {
                if let Some((mime, data)) = image_records.get(&idx) {
                    if data.len() <= MAX_SINGLE_IMAGE_BYTES {
                        total_img_bytes += data.len();
                        let b64 = base64::engine::general_purpose::STANDARD.encode(data);
                        return format!(
                            r#"<img src="data:{mime};base64,{b64}" alt="" style="max-width:100%;height:auto;" />"#
                        );
                    }
                }
            }
            String::new()
        })
        .into_owned();

    let title = active
        .exth_title
        .filter(|s| !s.is_empty())
        .or_else(|| {
            if !active.full_name.is_empty() {
                Some(active.full_name.clone())
            } else {
                None
            }
        })
        .or_else(|| {
            if !pdb_name.is_empty() {
                Some(pdb_name)
            } else {
                None
            }
        })
        .unwrap_or_else(|| {
            Path::new(file_name)
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("未命名电子书")
                .to_string()
        });

    // Split into logical chapters on pagebreaks for Reader TOC navigation
    let raw_parts: Vec<&str> = cleaned.split("<hr class=\"ebook-pagebreak\" />").collect();
    let mut chapters: Vec<EbookChapter> = Vec::new();
    let mut combined_html = String::new();

    for (idx, part) in raw_parts.iter().enumerate() {
        let trimmed = part.trim();
        let text_len = strip_html_tags(trimmed).trim().len();
        if text_len == 0 && !trimmed.contains("<img") {
            continue;
        }
        let chap_title = extract_first_heading(trimmed)
            .filter(|t| !t.is_empty() && t.len() <= 120)
            .unwrap_or_else(|| {
                if raw_parts.len() == 1 {
                    title.clone()
                } else {
                    format!("第 {} 节", idx + 1)
                }
            });
        let section = format!(r#"<section class="ebook-chapter">{trimmed}</section>"#);
        combined_html.push_str(&section);
        combined_html.push('\n');
        chapters.push(EbookChapter {
            title: chap_title,
            html: section,
        });
    }

    if chapters.is_empty() {
        return Err(ReaderError::InvalidEbook(
            "未能从该 AZW3/MOBI 文件中提取出可读正文（可能为扫描版或特殊加密格式）".to_string(),
        ));
    }

    let markdown = build_ebook_markdown(&title, active.exth_author.as_deref(), &format, &combined_html);
    let chapter_count = chapters.len();

    Ok(ParsedEbook {
        format,
        title,
        author: active.exth_author,
        language: active.exth_language,
        publisher: active.exth_publisher,
        chapter_count,
        chapters,
        combined_html,
        markdown,
    })
}

// ============================================================================
// HTML Sanitization, Helpers & Markdown Export
// ============================================================================

fn extract_html_body(html: &str) -> String {
    let re = Regex::new(r#"(?is)<body\b[^>]*>(.*?)</body>"#).unwrap();
    if let Some(cap) = re.captures(html) {
        return cap[1].to_string();
    }
    html.to_string()
}

fn extract_html_title(html: &str) -> Option<String> {
    let re = Regex::new(r#"(?is)<title\b[^>]*>(.*?)</title>"#).unwrap();
    re.captures(html)
        .map(|c| html_unescape(&strip_html_tags(&c[1])).trim().to_string())
        .filter(|s| !s.is_empty())
}

fn extract_first_heading(html: &str) -> Option<String> {
    let re = Regex::new(r#"(?is)<h[1-3]\b[^>]*>(.*?)</h[1-3]>"#).unwrap();
    re.captures(html)
        .map(|c| html_unescape(&strip_html_tags(&c[1])).trim().to_string())
        .filter(|s| !s.is_empty())
}

fn sanitize_ebook_html(html: &str) -> String {
    let mut s = html.to_string();
    for pat in [
        r#"(?is)<\?xml[^>]*\?>"#,
        r#"(?is)<script\b[^>]*>.*?</script>"#,
        r#"(?is)<style\b[^>]*>.*?</style>"#,
        r#"(?is)<head\b[^>]*>.*?</head>"#,
        r#"(?is)<iframe\b[^>]*>.*?</iframe>"#,
        r#"(?is)<object\b[^>]*>.*?</object>"#,
        r#"(?is)<!--.*?-->"#,
    ] {
        let re = Regex::new(pat).unwrap();
        s = re.replace_all(&s, "").into_owned();
    }
    // Strip inline JS event handlers
    let on_attr = Regex::new(r#"(?is)\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)"#).unwrap();
    s = on_attr.replace_all(&s, "").into_owned();
    s
}

fn strip_html_tags(html: &str) -> String {
    let re = Regex::new(r#"(?is)<[^>]+>"#).unwrap();
    html_unescape(&re.replace_all(html, " "))
}

fn escape_html(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn html_unescape(text: &str) -> String {
    let mut out = text
        .replace("&nbsp;", " ")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&mdash;", "—")
        .replace("&ndash;", "–")
        .replace("&hellip;", "…")
        .replace("&ldquo;", "“")
        .replace("&rdquo;", "”")
        .replace("&lsquo;", "‘")
        .replace("&rsquo;", "’");
    let num_re = Regex::new(r#"&#(x?[0-9a-fA-F]+);"#).unwrap();
    out = num_re
        .replace_all(&out, |caps: &regex::Captures| {
            let raw = &caps[1];
            let code = if let Some(hex) = raw.strip_prefix('x').or_else(|| raw.strip_prefix('X')) {
                u32::from_str_radix(hex, 16).ok()
            } else {
                raw.parse::<u32>().ok()
            };
            code.and_then(char::from_u32)
                .map(|c| c.to_string())
                .unwrap_or_else(|| caps[0].to_string())
        })
        .into_owned();
    out.replace("&amp;", "&")
}

fn detect_image_magic(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
        Some("image/jpeg")
    } else if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("image/gif")
    } else if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some("image/webp")
    } else {
        None
    }
}

fn guess_image_mime(bytes: &[u8], path: &str) -> &'static str {
    if let Some(m) = detect_image_magic(bytes) {
        return m;
    }
    let lower = path.to_ascii_lowercase();
    if lower.ends_with(".png") {
        "image/png"
    } else if lower.ends_with(".gif") {
        "image/gif"
    } else if lower.ends_with(".webp") {
        "image/webp"
    } else if lower.ends_with(".svg") {
        "image/svg+xml"
    } else {
        "image/jpeg"
    }
}

fn build_ebook_markdown(
    title: &str,
    author: Option<&str>,
    format: &str,
    combined_html: &str,
) -> String {
    let mut md = String::new();
    md.push_str(&format!("# {title}\n\n"));
    if let Some(a) = author {
        if !a.trim().is_empty() {
            md.push_str(&format!("> 作者：{}\n", a.trim()));
        }
    }
    md.push_str(&format!("> 来源：{format} 电子书导入\n\n---\n\n"));

    let mut s = combined_html.to_string();
    // Convert structural HTML tags into clean Markdown blocks
    let replacements: &[(&str, &str)] = &[
        (r#"(?is)<h1\b[^>]*>(.*?)</h1>"#, "\n\n# $1\n\n"),
        (r#"(?is)<h2\b[^>]*>(.*?)</h2>"#, "\n\n## $1\n\n"),
        (r#"(?is)<h3\b[^>]*>(.*?)</h3>"#, "\n\n### $1\n\n"),
        (r#"(?is)<h4\b[^>]*>(.*?)</h4>"#, "\n\n#### $1\n\n"),
        (r#"(?is)<pre\b[^>]*>(.*?)</pre>"#, "\n\n```\n$1\n```\n\n"),
        (r#"(?is)<blockquote\b[^>]*>(.*?)</blockquote>"#, "\n\n> $1\n\n"),
        (r#"(?is)<li\b[^>]*>(.*?)</li>"#, "\n- $1"),
        (r#"(?is)<(strong|b)\b[^>]*>(.*?)</(strong|b)>"#, "**$2**"),
        (r#"(?is)<(em|i)\b[^>]*>(.*?)</(em|i)>"#, "*$2*"),
        (r#"(?is)<code\b[^>]*>(.*?)</code>"#, "`$1`"),
        (r#"(?is)<hr\b[^>]*/?>"#, "\n\n---\n\n"),
        (r#"(?is)<br\b[^>]*/?>"#, "\n"),
        (r#"(?is)</(p|div|section|article|tr)>"#, "\n\n"),
    ];
    for (pat, rep) in replacements {
        let re = Regex::new(pat).unwrap();
        s = re.replace_all(&s, *rep).into_owned();
    }
    // Strip remaining tags
    let tag_re = Regex::new(r#"(?is)<[^>]+>"#).unwrap();
    s = html_unescape(&tag_re.replace_all(&s, ""));

    // Collapse excessive blank lines
    let multi_nl = Regex::new(r"\n{3,}").unwrap();
    let body = multi_nl.replace_all(s.trim(), "\n\n");
    md.push_str(&body);
    md.push('\n');
    md
}

// ============================================================================
// Native Non-Destructive E-Book Bookshelf & On-Demand Chapter Reader
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EbookTocEntry {
    pub index: usize,
    pub title: String,
    pub href: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EbookBookMeta {
    pub id: String,
    /// "EPUB", "AZW3", or "MOBI"
    pub format: String,
    pub title: String,
    pub author: Option<String>,
    pub publisher: Option<String>,
    pub language: Option<String>,
    pub cover_data_url: Option<String>,
    pub file_name: String,
    pub file_size: u64,
    pub chapter_count: usize,
    pub toc: Vec<EbookTocEntry>,
    pub current_chapter: usize,
    pub current_progress: f64,
    pub added_at_unix: i64,
    pub last_read_unix: i64,
    /// Cumulative reading time in seconds persisted alongside reading progress.
    #[serde(default)]
    pub reading_secs: u64,
    /// Content fingerprint (`len:hash1hash2`) used to deduplicate identical book imports.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content_hash: Option<String>,
    /// True only on import return value when an identical book was already on the shelf.
    #[serde(default)]
    pub already_existed: bool,
}

fn compute_book_fingerprint(bytes: &[u8]) -> String {
    // Dual independent 64-bit FNV-1a streams (forward + reverse-indexed) + exact byte length
    let mut h1: u64 = 0xcbf29ce484222325;
    let mut h2: u64 = 0x84222325cbf29ce4;
    for (idx, &b) in bytes.iter().enumerate() {
        h1 ^= b as u64;
        h1 = h1.wrapping_mul(0x100000001b3);
        h2 ^= (b as u64).wrapping_add((idx as u64).rotate_left(7));
        h2 = h2.wrapping_mul(0x9e3779b97f4a7c15);
    }
    format!("{}:{h1:016x}{h2:016x}", bytes.len())
}

fn find_existing_source_binary(book_dir: &Path) -> Option<PathBuf> {
    for name in [
        "source.epub",
        "source.azw3",
        "source.mobi",
        "source.kf8",
        "source.azw",
        "source.prc",
        "source.txt",
        "source.cbz",
        "source.pdf",
    ] {
        let candidate = book_dir.join(name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn book_import_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

fn normalize_book_token(raw: &str) -> String {
    raw.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

fn normalize_file_stem(file_name: &str) -> String {
    let stem = Path::new(file_name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(file_name)
        .trim();
    static COPY_SUFFIX_RE: OnceLock<Regex> = OnceLock::new();
    let re = COPY_SUFFIX_RE.get_or_init(|| {
        Regex::new(r"(?i)(?:[\s_-]*(?:\(\d+\)|（\d+）|\[?\d+\]?|copy|副本))+$").unwrap()
    });
    let cleaned = re.replace(stem, "");
    normalize_book_token(&cleaned)
}

fn books_have_same_identity(
    existing: &EbookBookMeta,
    title: &str,
    author: Option<&str>,
    chapter_count: usize,
    file_name: &str,
    file_size: u64,
) -> bool {
    let existing_stem = normalize_file_stem(&existing.file_name);
    let incoming_stem = normalize_file_stem(file_name);
    if !existing_stem.is_empty()
        && existing_stem == incoming_stem
        && existing.file_size == file_size
    {
        return true;
    }

    let t1 = normalize_book_token(&existing.title);
    let t2 = normalize_book_token(title);
    if t1.is_empty() || t1 != t2 {
        return false;
    }
    if chapter_count > 0 && existing.chapter_count == chapter_count {
        let a1 = existing.author.as_deref().map(normalize_book_token).unwrap_or_default();
        let a2 = author.map(normalize_book_token).unwrap_or_default();
        if a1.is_empty() || a2.is_empty() || a1 == a2 {
            return true;
        }
    }
    false
}

fn ensure_book_content_hash(dir: &Path, meta: &mut EbookBookMeta) -> Option<String> {
    if let Some(ref h) = meta.content_hash {
        if !h.is_empty() {
            return Some(h.clone());
        }
    }
    let src_path = find_existing_source_binary(dir)?;
    let existing_bytes = fs::read(&src_path).ok()?;
    let h = compute_book_fingerprint(&existing_bytes);
    meta.content_hash = Some(h.clone());
    meta.already_existed = false;
    let _ = save_book_manifest(dir, meta);
    Some(h)
}

fn find_duplicate_book_on_shelf(
    vault_root: &Path,
    bytes: &[u8],
    content_hash: &str,
) -> Option<(PathBuf, EbookBookMeta)> {
    let root = books_root_dir(vault_root);
    let entries = fs::read_dir(&root).ok()?;
    for entry in entries.flatten() {
        let dir = entry.path();
        if !dir.is_dir() || !dir.join("manifest.json").is_file() {
            continue;
        }
        let Ok(mut meta) = load_book_manifest(&dir) else {
            continue;
        };
        if meta.content_hash.as_deref() == Some(content_hash) {
            return Some((dir, meta));
        }
        // Backward compatibility: books imported before `content_hash` was added
        if meta.content_hash.is_none() && meta.file_size == bytes.len() as u64 {
            if let Some(existing_hash) = ensure_book_content_hash(&dir, &mut meta) {
                if existing_hash == content_hash {
                    return Some((dir, meta));
                }
            }
        }
    }
    None
}

fn find_metadata_duplicate_on_shelf(
    vault_root: &Path,
    title: &str,
    author: Option<&str>,
    chapter_count: usize,
    file_name: &str,
    file_size: u64,
) -> Option<(PathBuf, EbookBookMeta)> {
    let root = books_root_dir(vault_root);
    let entries = fs::read_dir(&root).ok()?;
    let mut best: Option<(PathBuf, EbookBookMeta)> = None;
    for entry in entries.flatten() {
        let dir = entry.path();
        if !dir.is_dir() || !dir.join("manifest.json").is_file() {
            continue;
        }
        let Ok(meta) = load_book_manifest(&dir) else {
            continue;
        };
        if books_have_same_identity(&meta, title, author, chapter_count, file_name, file_size) {
            let better = match &best {
                None => true,
                Some((_, cur)) => {
                    (meta.current_chapter, (meta.current_progress * 10000.0) as i64, meta.last_read_unix)
                        > (cur.current_chapter, (cur.current_progress * 10000.0) as i64, cur.last_read_unix)
                }
            };
            if better {
                best = Some((dir, meta));
            }
        }
    }
    best
}

fn resume_existing_book(existing_dir: &Path, mut existing: EbookBookMeta) -> EbookBookMeta {
    let now = now_unix();
    existing.last_read_unix = now;
    let _ = save_book_progress(
        existing_dir,
        &EbookProgressState {
            book_id: existing.id.clone(),
            current_chapter: existing.current_chapter,
            current_progress: existing.current_progress,
            last_read_unix: now,
            reading_secs: existing.reading_secs,
        },
    );
    existing.already_existed = true;
    existing
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EbookChapterPayload {
    pub book_id: String,
    pub chapter_index: usize,
    pub total_chapters: usize,
    pub title: String,
    pub href: String,
    /// Original chapter HTML (scripts stripped, original layout/tags/images preserved)
    pub html: String,
    /// Original CSS stylesheets referenced or embedded by this chapter
    pub styles: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EbookProgressState {
    pub book_id: String,
    pub current_chapter: usize,
    pub current_progress: f64,
    pub last_read_unix: i64,
    #[serde(default)]
    pub reading_secs: u64,
}

#[derive(Debug, Clone)]
struct CachedBookIndex {
    format: String,
    chapter_count: usize,
    toc: Vec<EbookTocEntry>,
}

fn book_index_cache() -> &'static Mutex<HashMap<PathBuf, CachedBookIndex>> {
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, CachedBookIndex>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn load_cached_book_index(book_dir: &Path) -> Result<CachedBookIndex, ReaderError> {
    if let Ok(guard) = book_index_cache().lock() {
        if let Some(hit) = guard.get(book_dir) {
            return Ok(hit.clone());
        }
    }
    let meta = load_book_manifest(book_dir)?;
    let idx = CachedBookIndex {
        format: meta.format,
        chapter_count: meta.chapter_count,
        toc: meta.toc,
    };
    if let Ok(mut guard) = book_index_cache().lock() {
        if guard.len() > 32 {
            guard.clear();
        }
        guard.insert(book_dir.to_path_buf(), idx.clone());
    }
    Ok(idx)
}

fn load_book_progress(book_dir: &Path) -> Option<EbookProgressState> {
    let raw = fs::read_to_string(book_dir.join("progress.json")).ok()?;
    serde_json::from_str(&raw).ok()
}

fn save_book_progress(book_dir: &Path, prog: &EbookProgressState) -> Result<(), ReaderError> {
    let path = book_dir.join("progress.json");
    let tmp = path.with_extension("json.tmp");
    let json = serde_json::to_string(prog)?;
    fs::write(&tmp, json)?;
    fs::rename(&tmp, &path)?;
    Ok(())
}

fn books_root_dir(vault_root: &Path) -> PathBuf {
    vault_root.join(".docrun").join("books")
}

fn validate_book_id(book_id: &str) -> Result<&str, ReaderError> {
    if book_id.is_empty()
        || book_id.contains("..")
        || book_id.contains('/')
        || book_id.contains('\\')
    {
        return Err(ReaderError::InvalidEbook("无效的图书编号".to_string()));
    }
    Ok(book_id)
}

fn book_dir_path(vault_root: &Path, book_id: &str) -> Result<PathBuf, ReaderError> {
    let safe = validate_book_id(book_id)?;
    Ok(books_root_dir(vault_root).join(safe))
}

fn save_book_manifest(book_dir: &Path, meta: &EbookBookMeta) -> Result<(), ReaderError> {
    let manifest_path = book_dir.join("manifest.json");
    let tmp = manifest_path.with_extension("json.tmp");
    let json = serde_json::to_string_pretty(meta)?;
    fs::write(&tmp, json)?;
    fs::rename(&tmp, &manifest_path)?;
    Ok(())
}

fn load_book_manifest(book_dir: &Path) -> Result<EbookBookMeta, ReaderError> {
    let raw = fs::read_to_string(book_dir.join("manifest.json"))?;
    let mut meta: EbookBookMeta = serde_json::from_str(&raw)?;
    if let Some(prog) = load_book_progress(book_dir) {
        meta.current_chapter = prog
            .current_chapter
            .min(meta.chapter_count.saturating_sub(1));
        meta.current_progress = prog.current_progress.clamp(0.0, 1.0);
        if prog.last_read_unix > meta.last_read_unix {
            meta.last_read_unix = prog.last_read_unix;
        }
        if prog.reading_secs > meta.reading_secs {
            meta.reading_secs = prog.reading_secs;
        }
    }
    Ok(meta)
}

/// Strip dangerous executable scripts, inline JS handlers, unsafe URI schemes, and active embed tags,
/// keeping `<style>`, classes, and original book markup intact for faithful rendering.
fn strip_scripts_only(html: &str) -> String {
    let mut s = html.to_string();
    for pat in [
        r#"(?is)<\?xml[^>]*\?>"#,
        r#"(?is)<script\b[^>]*>.*?</script>"#,
        r#"(?is)<script\b[^>]*/?>"#,
        r#"(?is)<iframe\b[^>]*>.*?</iframe>"#,
        r#"(?is)<iframe\b[^>]*/?>"#,
        r#"(?is)<object\b[^>]*>.*?</object>"#,
        r#"(?is)<embed\b[^>]*/?>"#,
        r#"(?is)<applet\b[^>]*>.*?</applet>"#,
        r#"(?is)<base\b[^>]*/?>"#,
        r#"(?is)<meta\b[^>]*http-equiv\s*=\s*["']?refresh["']?[^>]*>"#,
    ] {
        let re = Regex::new(pat).unwrap();
        s = re.replace_all(&s, "").into_owned();
    }
    let on_attr = Regex::new(r#"(?is)\s+on[a-z0-9_-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)"#).unwrap();
    s = on_attr.replace_all(&s, "").into_owned();
    // Neutralize javascript:/vbscript:/data:text/html URIs in href/src/action/formaction/xlink:href
    let bad_uri_dq = Regex::new(
        r#"(?is)(\b(?:href|src|action|formaction|xlink:href)\s*=\s*)"\s*(?:javascript|vbscript|data\s*:\s*text/html)\s*:[^"]*""#,
    )
    .unwrap();
    s = bad_uri_dq.replace_all(&s, r##"${1}"#""##).into_owned();
    let bad_uri_sq = Regex::new(
        r#"(?is)(\b(?:href|src|action|formaction|xlink:href)\s*=\s*)'\s*(?:javascript|vbscript|data\s*:\s*text/html)\s*:[^']*'"#,
    )
    .unwrap();
    s = bad_uri_sq.replace_all(&s, r##"${1}'#'"##).into_owned();
    s
}

/// Fast non-destructive EPUB indexing: reads ONLY OPF metadata, TOC, and cover image without touching chapter bodies.
fn index_epub_metadata_only(
    bytes: &[u8],
    file_name: &str,
    book_id: &str,
) -> Result<EbookBookMeta, ReaderError> {
    let mut archive = ZipArchive::new(Cursor::new(bytes))
        .map_err(|e| ReaderError::InvalidEbook(format!("无法打开 EPUB 文件: {e}")))?;

    let opf_path = find_opf_path(&mut archive)
        .ok_or_else(|| ReaderError::InvalidEbook("EPUB 缺少有效的 OPF 目录清单".to_string()))?;
    let opf_dir = dir_of_zip_path(&opf_path).to_string();

    let opf_bytes = read_zip_entry(&mut archive, &opf_path)
        .ok_or_else(|| ReaderError::InvalidEbook(format!("无法读取 OPF 文件: {opf_path}")))?;
    let opf_xml = decode_text_auto(&opf_bytes);

    let mut title = String::new();
    let mut author: Option<String> = None;
    let mut language: Option<String> = None;
    let mut publisher: Option<String> = None;
    let mut manifest: HashMap<String, OpfManifestItem> = HashMap::new();
    let mut spine: Vec<String> = Vec::new();
    let mut ncx_id: Option<String> = None;
    let mut cover_meta_id: Option<String> = None;

    let mut reader = XmlReader::from_str(&opf_xml);
    reader.config_mut().trim_text(true);
    let mut buf = Vec::new();
    let mut current_meta_tag: Option<String> = None;

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(e)) => {
                let tag = local_name(e.name().as_ref()).to_ascii_lowercase();
                match tag.as_str() {
                    "title" | "creator" | "language" | "publisher" => {
                        current_meta_tag = Some(tag);
                    }
                    "meta" => {
                        let mut m_name = String::new();
                        let mut m_content = String::new();
                        for attr in e.attributes().flatten() {
                            let k = local_name(attr.key.as_ref()).to_ascii_lowercase();
                            if let Ok(v) = attr.unescape_value() {
                                if k == "name" {
                                    m_name = v.to_ascii_lowercase();
                                } else if k == "content" {
                                    m_content = v.trim().to_string();
                                }
                            }
                        }
                        if m_name == "cover" && !m_content.is_empty() {
                            cover_meta_id = Some(m_content);
                        }
                    }
                    "spine" => {
                        for attr in e.attributes().flatten() {
                            if local_name(attr.key.as_ref()).eq_ignore_ascii_case("toc") {
                                if let Ok(v) = attr.unescape_value() {
                                    ncx_id = Some(v.to_string());
                                }
                            }
                        }
                    }
                    "item" => record_manifest_item(&e, &opf_dir, &mut manifest),
                    "itemref" => record_spine_item(&e, &mut spine),
                    _ => {}
                }
            }
            Ok(Event::Empty(e)) => {
                let tag = local_name(e.name().as_ref()).to_ascii_lowercase();
                match tag.as_str() {
                    "meta" => {
                        let mut m_name = String::new();
                        let mut m_content = String::new();
                        for attr in e.attributes().flatten() {
                            let k = local_name(attr.key.as_ref()).to_ascii_lowercase();
                            if let Ok(v) = attr.unescape_value() {
                                if k == "name" {
                                    m_name = v.to_ascii_lowercase();
                                } else if k == "content" {
                                    m_content = v.trim().to_string();
                                }
                            }
                        }
                        if m_name == "cover" && !m_content.is_empty() {
                            cover_meta_id = Some(m_content);
                        }
                    }
                    "item" => record_manifest_item(&e, &opf_dir, &mut manifest),
                    "itemref" => record_spine_item(&e, &mut spine),
                    _ => {}
                }
            }
            Ok(Event::Text(t)) => {
                if let Some(ref meta_tag) = current_meta_tag {
                    if let Ok(val) = t.unescape() {
                        let cleaned = val.trim().to_string();
                        if !cleaned.is_empty() {
                            match meta_tag.as_str() {
                                "title" if title.is_empty() => title = cleaned,
                                "creator" if author.is_none() => author = Some(cleaned),
                                "language" if language.is_none() => language = Some(cleaned),
                                "publisher" if publisher.is_none() => publisher = Some(cleaned),
                                _ => {}
                            }
                        }
                    }
                }
            }
            Ok(Event::End(e)) => {
                let tag = local_name(e.name().as_ref()).to_ascii_lowercase();
                if current_meta_tag.as_deref() == Some(tag.as_str()) {
                    current_meta_tag = None;
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }

    if title.is_empty() {
        title = Path::new(file_name)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("未命名 EPUB 图书")
            .to_string();
    }

    // Extract cover image data URL (EPUB3 properties="cover-image" -> EPUB2 <meta name="cover"> -> filename "cover")
    let cover_href = manifest
        .values()
        .find(|m| m.properties.split_whitespace().any(|p| p == "cover-image"))
        .map(|m| m.href.clone())
        .or_else(|| {
            cover_meta_id
                .as_deref()
                .and_then(|id| manifest.get(id))
                .filter(|m| m.media_type.starts_with("image/"))
                .map(|m| m.href.clone())
        })
        .or_else(|| {
            manifest
                .values()
                .find(|m| {
                    m.media_type.starts_with("image/")
                        && m.href.to_ascii_lowercase().contains("cover")
                })
                .map(|m| m.href.clone())
        });

    let cover_data_url = cover_href.and_then(|href| {
        let data = read_zip_entry(&mut archive, &href)?;
        if data.is_empty() || data.len() > MAX_SINGLE_IMAGE_BYTES {
            return None;
        }
        let mime = guess_image_mime(&data, &href);
        let b64 = base64::engine::general_purpose::STANDARD.encode(&data);
        Some(format!("data:{mime};base64,{b64}"))
    });

    // Extract TOC labels (EPUB3 nav -> EPUB2 NCX)
    let mut toc_titles: HashMap<String, String> = HashMap::new();
    if let Some(nav_item) = manifest
        .values()
        .find(|m| m.properties.split_whitespace().any(|p| p == "nav"))
    {
        if let Some(nav_bytes) = read_zip_entry(&mut archive, &nav_item.href) {
            let nav_html = decode_text_auto(&nav_bytes);
            toc_titles = parse_nav_toc(&nav_html, dir_of_zip_path(&nav_item.href));
        }
    }
    if toc_titles.is_empty() {
        let ncx_item = ncx_id
            .as_deref()
            .and_then(|id| manifest.get(id))
            .or_else(|| {
                manifest
                    .values()
                    .find(|m| m.media_type.contains("ncx") || m.href.ends_with(".ncx"))
            });
        if let Some(ncx) = ncx_item {
            if let Some(ncx_bytes) = read_zip_entry(&mut archive, &ncx.href) {
                let ncx_xml = decode_text_auto(&ncx_bytes);
                toc_titles = parse_ncx_toc(&ncx_xml, dir_of_zip_path(&ncx.href));
            }
        }
    }

    let mut chapter_hrefs: Vec<String> = Vec::new();
    for idref in &spine {
        if let Some(item) = manifest.get(idref) {
            if item.media_type.contains("html")
                || item.href.ends_with(".xhtml")
                || item.href.ends_with(".html")
                || item.href.ends_with(".htm")
            {
                chapter_hrefs.push(item.href.clone());
            }
        }
    }
    if chapter_hrefs.is_empty() {
        for idx in 0..archive.len() {
            if let Ok(f) = archive.by_index(idx) {
                let lower = f.name().to_ascii_lowercase();
                if lower.ends_with(".xhtml") || lower.ends_with(".html") || lower.ends_with(".htm")
                {
                    chapter_hrefs.push(f.name().to_string());
                }
            }
        }
    }

    if chapter_hrefs.is_empty() {
        return Err(ReaderError::InvalidEbook("EPUB 中未找到任何可读章节".to_string()));
    }

    let toc: Vec<EbookTocEntry> = chapter_hrefs
        .iter()
        .enumerate()
        .map(|(index, href)| {
            let label = toc_titles
                .get(href)
                .cloned()
                .unwrap_or_else(|| {
                    let stem = Path::new(href)
                        .file_stem()
                        .and_then(|s| s.to_str())
                        .unwrap_or("");
                    if !stem.is_empty() && stem.chars().any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c)) {
                        stem.to_string()
                    } else {
                        format!("第 {} 节", index + 1)
                    }
                });
            EbookTocEntry {
                index,
                title: label,
                href: href.clone(),
            }
        })
        .collect();

    let now = now_unix();
    Ok(EbookBookMeta {
        id: book_id.to_string(),
        format: "EPUB".to_string(),
        title,
        author,
        publisher,
        language,
        cover_data_url,
        file_name: file_name.to_string(),
        file_size: bytes.len() as u64,
        chapter_count: toc.len(),
        toc,
        current_chapter: 0,
        current_progress: 0.0,
        added_at_unix: now,
        last_read_unix: now,
        reading_secs: 0,
        content_hash: Some(compute_book_fingerprint(bytes)),
        already_existed: false,
    })
}

fn natural_sort_key(s: &str) -> Vec<(u8, String)> {
    let mut parts = Vec::new();
    let mut buf = String::new();
    let mut is_digit = false;
    for ch in s.to_lowercase().chars() {
        let d = ch.is_ascii_digit();
        if !buf.is_empty() && d != is_digit {
            let token = if is_digit {
                format!("{:0>16}", buf)
            } else {
                buf.clone()
            };
            parts.push((if is_digit { 1 } else { 0 }, token));
            buf.clear();
        }
        is_digit = d;
        buf.push(ch);
    }
    if !buf.is_empty() {
        let token = if is_digit {
            format!("{:0>16}", buf)
        } else {
            buf
        };
        parts.push((if is_digit { 1 } else { 0 }, token));
    }
    parts
}

fn is_comic_image_entry(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    if lower.starts_with("__macosx/") || lower.contains("/.") || lower.ends_with('/') {
        return false;
    }
    lower.ends_with(".jpg")
        || lower.ends_with(".jpeg")
        || lower.ends_with(".png")
        || lower.ends_with(".webp")
        || lower.ends_with(".gif")
        || lower.ends_with(".avif")
}

const CBZ_PAGES_PER_CHAPTER: usize = 12;

fn index_cbz_metadata_only(
    bytes: &[u8],
    file_name: &str,
    book_id: &str,
) -> Result<EbookBookMeta, ReaderError> {
    let mut archive = ZipArchive::new(Cursor::new(bytes))
        .map_err(|e| ReaderError::InvalidEbook(format!("无法打开 CBZ 漫画包: {e}")))?;

    let mut pages: Vec<String> = Vec::new();
    for i in 0..archive.len() {
        if let Ok(file) = archive.by_index(i) {
            let name = file.name().to_string();
            if is_comic_image_entry(&name) {
                pages.push(name);
            }
        }
    }
    pages.sort_by(|a, b| natural_sort_key(a).cmp(&natural_sort_key(b)));

    if pages.is_empty() {
        return Err(ReaderError::InvalidEbook(
            "CBZ 压缩包中未发现可阅读的图片页面".to_string(),
        ));
    }

    let cover_data_url = read_zip_entry(&mut archive, &pages[0]).and_then(|img| {
        if img.len() <= MAX_SINGLE_IMAGE_BYTES {
            let mime = guess_image_mime(&img, &pages[0]);
            let b64 = base64::engine::general_purpose::STANDARD.encode(&img);
            Some(format!("data:{mime};base64,{b64}"))
        } else {
            None
        }
    });

    let total_pages = pages.len();
    let chapter_count = total_pages.div_ceil(CBZ_PAGES_PER_CHAPTER);
    let mut toc = Vec::with_capacity(chapter_count);
    for idx in 0..chapter_count {
        let start = idx * CBZ_PAGES_PER_CHAPTER + 1;
        let end = ((idx + 1) * CBZ_PAGES_PER_CHAPTER).min(total_pages);
        toc.push(EbookTocEntry {
            index: idx,
            title: format!("第 {start}–{end} 页"),
            href: format!("cbz-slice:{idx}"),
        });
    }

    let title = Path::new(file_name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(file_name)
        .trim()
        .to_string();
    let now = now_unix();
    Ok(EbookBookMeta {
        id: book_id.to_string(),
        format: "CBZ".to_string(),
        title,
        author: None,
        publisher: None,
        language: None,
        cover_data_url,
        file_name: file_name.to_string(),
        file_size: bytes.len() as u64,
        chapter_count,
        toc,
        current_chapter: 0,
        current_progress: 0.0,
        added_at_unix: now,
        last_read_unix: now,
        reading_secs: 0,
        content_hash: Some(compute_book_fingerprint(bytes)),
        already_existed: false,
    })
}

fn load_cbz_chapter_on_demand(
    book_dir: &Path,
    book_id: &str,
    index: &CachedBookIndex,
    chapter_index: usize,
) -> Result<EbookChapterPayload, ReaderError> {
    let cbz_bytes = fs::read(book_dir.join("source.cbz"))?;
    let mut archive = ZipArchive::new(Cursor::new(cbz_bytes))
        .map_err(|e| ReaderError::InvalidEbook(format!("无法读取 CBZ 漫画包: {e}")))?;

    let mut pages: Vec<String> = Vec::new();
    for i in 0..archive.len() {
        if let Ok(file) = archive.by_index(i) {
            let name = file.name().to_string();
            if is_comic_image_entry(&name) {
                pages.push(name);
            }
        }
    }
    pages.sort_by(|a, b| natural_sort_key(a).cmp(&natural_sort_key(b)));

    let start = chapter_index * CBZ_PAGES_PER_CHAPTER;
    let end = (start + CBZ_PAGES_PER_CHAPTER).min(pages.len());
    let mut html = String::from("<div class=\"cbz-chapter\">");
    for page_name in &pages[start..end] {
        if let Some(img) = read_zip_entry(&mut archive, page_name) {
            if img.len() <= MAX_SINGLE_IMAGE_BYTES * 2 {
                let mime = guess_image_mime(&img, page_name);
                let b64 = base64::engine::general_purpose::STANDARD.encode(&img);
                html.push_str(&format!(
                    "<figure style=\"margin:0 0 12px;text-align:center;\"><img src=\"data:{mime};base64,{b64}\" alt=\"{}\" style=\"display:block;margin:0 auto;max-width:100%;height:auto;\"/></figure>",
                    escape_html(page_name)
                ));
            }
        }
    }
    html.push_str("</div>");

    let entry = index
        .toc
        .get(chapter_index)
        .ok_or_else(|| ReaderError::NotFound(format!("章节 {chapter_index} 不存在")))?;
    Ok(EbookChapterPayload {
        book_id: book_id.to_string(),
        chapter_index,
        total_chapters: index.chapter_count,
        title: entry.title.clone(),
        href: entry.href.clone(),
        html,
        styles: Vec::new(),
    })
}

/// Auto-split a plain `.txt` book into chapters by Chinese/English chapter headings
/// (or ~8000-character slices when no explicit chapter headings exist).
fn parse_txt_into_chapters(bytes: &[u8], file_name: &str) -> (String, Vec<EbookChapter>) {
    let text = decode_text_auto(bytes).replace("\r\n", "\n").replace('\r', "\n");
    let title = Path::new(file_name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(file_name)
        .trim()
        .to_string();

    static CHAP_HEADING_RE: OnceLock<Regex> = OnceLock::new();
    let heading_re = CHAP_HEADING_RE.get_or_init(|| {
        Regex::new(r"^(?:第[零一二三四五六七八九十百千万两0-9]{1,8}[章节回卷部篇节集][\s：:、.\-—]*.*|(?:Chapter|CHAPTER|Part|PART|Section)\s+[0-9IVXLC]+.*)$").unwrap()
    });

    let mut raw_chapters: Vec<(String, Vec<String>)> = Vec::new();
    let mut cur_title = String::from("正文");
    let mut cur_lines: Vec<String> = Vec::new();
    let mut detected_headings = 0usize;

    for line in text.lines() {
        let trimmed = line.trim();
        if !trimmed.is_empty() && trimmed.chars().count() <= 60 && heading_re.is_match(trimmed) {
            if !cur_lines.is_empty() {
                raw_chapters.push((cur_title.clone(), std::mem::take(&mut cur_lines)));
            }
            cur_title = trimmed.to_string();
            detected_headings += 1;
        } else {
            cur_lines.push(line.to_string());
        }
    }
    if !cur_lines.is_empty() {
        raw_chapters.push((cur_title, cur_lines));
    }

    // Fallback to clean ~8000-char chunking if the TXT has no headings and is long
    if detected_headings == 0 && text.chars().count() > 9000 {
        raw_chapters.clear();
        let mut chunk_lines = Vec::new();
        let mut chunk_chars = 0usize;
        let mut part_idx = 1usize;
        for line in text.lines() {
            chunk_chars += line.chars().count() + 1;
            chunk_lines.push(line.to_string());
            if chunk_chars >= 8000 && line.trim().is_empty() {
                raw_chapters.push((
                    format!("第 {part_idx} 部分"),
                    std::mem::take(&mut chunk_lines),
                ));
                chunk_chars = 0;
                part_idx += 1;
            }
        }
        if !chunk_lines.is_empty() {
            raw_chapters.push((format!("第 {part_idx} 部分"), chunk_lines));
        }
    }

    if raw_chapters.is_empty() {
        raw_chapters.push((title.clone(), vec![text]));
    }

    let chapters: Vec<EbookChapter> = raw_chapters
        .into_iter()
        .map(|(chap_title, lines)| {
            let mut html = format!("<h2>{}</h2>\n", escape_html(&chap_title));
            for line in lines {
                let t = line.trim();
                if !t.is_empty() {
                    html.push_str("<p style=\"text-indent:2em;\">");
                    html.push_str(&escape_html(t));
                    html.push_str("</p>\n");
                }
            }
            EbookChapter {
                title: chap_title,
                html,
            }
        })
        .collect();

    (title, chapters)
}

fn extract_pdf_meta_field(raw_latin1: &str, key: &str) -> Option<String> {
    let needle = format!("/{key}");
    let pos = raw_latin1.find(&needle)?;
    let rest = raw_latin1[pos + needle.len()..].trim_start();
    if let Some(after_open) = rest.strip_prefix('(') {
        let mut out = String::new();
        let mut escaped = false;
        for ch in after_open.chars() {
            if escaped {
                out.push(ch);
                escaped = false;
                continue;
            }
            if ch == '\\' {
                escaped = true;
                continue;
            }
            if ch == ')' {
                break;
            }
            out.push(ch);
            if out.len() >= 160 {
                break;
            }
        }
        let cleaned = out.trim().to_string();
        if !cleaned.is_empty() && cleaned.is_ascii() {
            return Some(cleaned);
        }
    }
    None
}

fn index_pdf_metadata_only(
    bytes: &[u8],
    file_name: &str,
    book_id: &str,
) -> Result<EbookBookMeta, ReaderError> {
    let head = String::from_utf8_lossy(&bytes[..bytes.len().min(65536)]);
    let fallback_title = Path::new(file_name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(file_name)
        .trim()
        .to_string();
    let title = extract_pdf_meta_field(&head, "Title").unwrap_or(fallback_title);
    let author = extract_pdf_meta_field(&head, "Author");
    let now = now_unix();

    Ok(EbookBookMeta {
        id: book_id.to_string(),
        format: "PDF".to_string(),
        title,
        author,
        publisher: None,
        language: None,
        cover_data_url: None,
        file_name: file_name.to_string(),
        file_size: bytes.len() as u64,
        chapter_count: 1,
        toc: vec![EbookTocEntry {
            index: 0,
            title: "PDF 原文视图".to_string(),
            href: "source.pdf".to_string(),
        }],
        current_chapter: 0,
        current_progress: 0.0,
        added_at_unix: now,
        last_read_unix: now,
        reading_secs: 0,
        content_hash: Some(compute_book_fingerprint(bytes)),
        already_existed: false,
    })
}

pub fn read_book_pdf_bytes(vault_root: &Path, book_id: &str) -> Result<Vec<u8>, ReaderError> {
    let book_dir = book_dir_path(vault_root, book_id)?;
    let pdf_path = book_dir.join("source.pdf");
    if !pdf_path.is_file() {
        return Err(ReaderError::NotFound("未找到该图书的 PDF 原文件".to_string()));
    }
    Ok(fs::read(pdf_path)?)
}

/// On-demand single-chapter loader for EPUB: seeks directly into `source.epub` via `BufReader<File>`
/// (zero full-file read!) and loads ONLY `toc[chapter_index]` with its original CSS & chapter images.
fn load_epub_chapter_on_demand(
    book_dir: &Path,
    book_id: &str,
    index: &CachedBookIndex,
    chapter_index: usize,
) -> Result<EbookChapterPayload, ReaderError> {
    static BAD_FONT_RE: OnceLock<Regex> = OnceLock::new();
    static LINK_CSS_RE: OnceLock<Regex> = OnceLock::new();
    static STYLE_RE: OnceLock<Regex> = OnceLock::new();
    static IMG_TAG_RE: OnceLock<Regex> = OnceLock::new();
    static A_HREF_RE: OnceLock<Regex> = OnceLock::new();

    let entry = index
        .toc
        .get(chapter_index)
        .ok_or_else(|| ReaderError::NotFound(format!("章节 {chapter_index} 不存在")))?;

    let file = fs::File::open(book_dir.join("source.epub"))?;
    let mut archive = ZipArchive::new(BufReader::new(file))
        .map_err(|e| ReaderError::InvalidEbook(format!("无法读取原 EPUB 文件: {e}")))?;

    let raw_bytes = read_zip_entry(&mut archive, &entry.href)
        .ok_or_else(|| ReaderError::NotFound(format!("找不到章节文件: {}", entry.href)))?;
    let raw_html = decode_text_auto(&raw_bytes);
    let chap_dir = dir_of_zip_path(&entry.href);

    // 1. Collect linked external CSS stylesheets + inline <style> blocks
    let mut styles: Vec<String> = Vec::new();
    let bad_font_re = BAD_FONT_RE
        .get_or_init(|| Regex::new(r#"(?is)@font-face\s*\{[^}]*res:///[^}]*\}"#).unwrap());
    let link_css_re = LINK_CSS_RE.get_or_init(|| {
        Regex::new(r#"(?is)<link\b[^>]*\bhref\s*=\s*["']([^"']+\.css(?:\?[^"']*)?)["'][^>]*>"#)
            .unwrap()
    });
    for cap in link_css_re.captures_iter(&raw_html) {
        let css_path = normalize_zip_path(chap_dir, &cap[1]);
        if let Some(css_bytes) = read_zip_entry(&mut archive, &css_path) {
            let css_text = bad_font_re
                .replace_all(&decode_text_auto(&css_bytes), "")
                .into_owned();
            if !css_text.trim().is_empty() {
                styles.push(css_text);
            }
        }
    }
    let style_re = STYLE_RE.get_or_init(|| Regex::new(r#"(?is)<style\b[^>]*>(.*?)</style>"#).unwrap());
    for cap in style_re.captures_iter(&raw_html) {
        let css_text = bad_font_re.replace_all(cap[1].trim(), "").into_owned();
        if !css_text.trim().is_empty() {
            styles.push(css_text);
        }
    }

    // 2. Keep original body HTML (only strip <script>/<iframe>/on* handlers)
    let body = extract_html_body(&raw_html);
    let mut html = strip_scripts_only(&body);

    // 3. Inline ONLY this chapter's images on-demand from the ZIP
    let img_tag_re = IMG_TAG_RE.get_or_init(|| {
        Regex::new(
            r#"(?is)<(img|image)\b([^>]*?)\b(src|xlink:href|href)\s*=\s*["']([^"']+)["']([^>]*?)>"#,
        )
        .unwrap()
    });
    html = img_tag_re
        .replace_all(&html, |caps: &regex::Captures| {
            let tag = &caps[1];
            let before = &caps[2];
            let src_val = &caps[4];
            let after = &caps[5];
            if src_val.starts_with("data:")
                || src_val.starts_with("http://")
                || src_val.starts_with("https://")
            {
                return caps[0].to_string();
            }
            let resolved = normalize_zip_path(chap_dir, src_val);
            if let Some(img_bytes) = read_zip_entry(&mut archive, &resolved) {
                if !img_bytes.is_empty() && img_bytes.len() <= MAX_SINGLE_IMAGE_BYTES {
                    let mime = guess_image_mime(&img_bytes, &resolved);
                    let b64 = base64::engine::general_purpose::STANDARD.encode(&img_bytes);
                    if tag.eq_ignore_ascii_case("image") {
                        return format!(
                            r#"<image{before} href="data:{mime};base64,{b64}" xlink:href="data:{mime};base64,{b64}"{after}>"#
                        );
                    }
                    return format!(r#"<img{before} src="data:{mime};base64,{b64}"{after}>"#);
                }
            }
            caps[0].to_string()
        })
        .into_owned();

    // 4. Annotate internal book chapter links with resolved ZIP paths for seamless in-book navigation
    let a_href_re = A_HREF_RE
        .get_or_init(|| Regex::new(r#"(?is)<a\b([^>]*?)\bhref\s*=\s*["']([^"']+)["']([^>]*?)>"#).unwrap());
    html = a_href_re
        .replace_all(&html, |caps: &regex::Captures| {
            let before = &caps[1];
            let href = &caps[2];
            let after = &caps[3];
            if href.starts_with("http://")
                || href.starts_with("https://")
                || href.starts_with("mailto:")
                || href.starts_with('#')
            {
                return caps[0].to_string();
            }
            let (path_part, frag) = match href.split_once('#') {
                Some((p, f)) => (p, Some(f)),
                None => (href, None),
            };
            let resolved = normalize_zip_path(chap_dir, path_part);
            let full_target = match frag {
                Some(f) => format!("{resolved}#{f}"),
                None => resolved,
            };
            format!(
                r#"<a{before} href="{href}" data-ebook-href="{}"{after}>"#,
                escape_html(&full_target)
            )
        })
        .into_owned();

    let resolved_title = if !entry.title.starts_with("第 ") {
        entry.title.clone()
    } else {
        extract_first_heading(&html)
            .or_else(|| extract_html_title(&raw_html))
            .filter(|t| !t.is_empty() && t.len() <= 120)
            .unwrap_or_else(|| entry.title.clone())
    };

    Ok(EbookChapterPayload {
        book_id: book_id.to_string(),
        chapter_index,
        total_chapters: index.chapter_count,
        title: resolved_title,
        href: entry.href.clone(),
        html,
        styles,
    })
}

/// Import an EPUB, AZW3, or MOBI e-book directly onto the Bookshelf without flattening.
pub fn import_book_to_shelf(
    vault_root: &Path,
    bytes: &[u8],
    file_name: &str,
) -> Result<EbookBookMeta, ReaderError> {
    if bytes.len() < 16 {
        return Err(ReaderError::InvalidEbook("电子书文件为空或已损坏".to_string()));
    }

    let ext = Path::new(file_name)
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();

    let is_cbz = ext == "cbz";
    let is_pdf = bytes.starts_with(b"%PDF-") || ext == "pdf";
    let is_txt = ext == "txt";
    let is_epub = !is_cbz && (bytes.starts_with(b"PK\x03\x04") || ext == "epub");
    let is_palm = bytes.len() >= 78
        && (&bytes[60..68] == b"BOOKMOBI"
            || &bytes[60..68] == b"TEXtREAd"
            || matches!(ext.as_str(), "azw3" | "azw" | "kf8" | "mobi" | "prc"));

    if !is_epub && !is_palm && !is_txt && !is_cbz && !is_pdf {
        return Err(ReaderError::InvalidEbook(format!(
            "不支持的电子书格式（支持 EPUB / AZW3 / MOBI / TXT / CBZ / PDF）：{file_name}"
        )));
    }

    // Serialize concurrent imports (e.g. double-tap on E-Ink or duplicate OS intents)
    let _guard = book_import_lock()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());

    // Tier 1: Deduplicate identical e-book files by content fingerprint (preserving existing progress)
    let content_hash = compute_book_fingerprint(bytes);
    if let Some((existing_dir, existing)) =
        find_duplicate_book_on_shelf(vault_root, bytes, &content_hash)
    {
        return Ok(resume_existing_book(&existing_dir, existing));
    }

    let book_id = format!("book-{}", Uuid::new_v4().simple());
    let book_dir = books_root_dir(vault_root).join(&book_id);

    if is_epub {
        let meta = index_epub_metadata_only(bytes, file_name, &book_id)?;
        // Tier 2: Deduplicate same book re-packed or renamed (e.g. `book (1).epub`)
        if let Some((existing_dir, existing)) = find_metadata_duplicate_on_shelf(
            vault_root,
            &meta.title,
            meta.author.as_deref(),
            meta.chapter_count,
            file_name,
            meta.file_size,
        ) {
            return Ok(resume_existing_book(&existing_dir, existing));
        }
        fs::create_dir_all(&book_dir)?;
        // Store untouched original EPUB file directly
        if let Err(e) = fs::write(book_dir.join("source.epub"), bytes)
            .map_err(ReaderError::from)
            .and_then(|_| save_book_manifest(&book_dir, &meta))
        {
            let _ = fs::remove_dir_all(&book_dir);
            return Err(e);
        }
        return Ok(meta);
    }

    if is_cbz {
        let meta = index_cbz_metadata_only(bytes, file_name, &book_id)?;
        if let Some((existing_dir, existing)) = find_metadata_duplicate_on_shelf(
            vault_root,
            &meta.title,
            meta.author.as_deref(),
            meta.chapter_count,
            file_name,
            meta.file_size,
        ) {
            return Ok(resume_existing_book(&existing_dir, existing));
        }
        fs::create_dir_all(&book_dir)?;
        if let Err(e) = fs::write(book_dir.join("source.cbz"), bytes)
            .map_err(ReaderError::from)
            .and_then(|_| save_book_manifest(&book_dir, &meta))
        {
            let _ = fs::remove_dir_all(&book_dir);
            return Err(e);
        }
        return Ok(meta);
    }

    if is_pdf {
        let meta = index_pdf_metadata_only(bytes, file_name, &book_id)?;
        if let Some((existing_dir, existing)) = find_metadata_duplicate_on_shelf(
            vault_root,
            &meta.title,
            meta.author.as_deref(),
            meta.chapter_count,
            file_name,
            meta.file_size,
        ) {
            return Ok(resume_existing_book(&existing_dir, existing));
        }
        fs::create_dir_all(&book_dir)?;
        if let Err(e) = fs::write(book_dir.join("source.pdf"), bytes)
            .map_err(ReaderError::from)
            .and_then(|_| save_book_manifest(&book_dir, &meta))
        {
            let _ = fs::remove_dir_all(&book_dir);
            return Err(e);
        }
        return Ok(meta);
    }

    if is_txt {
        let (title, chapters) = parse_txt_into_chapters(bytes, file_name);
        if let Some((existing_dir, existing)) = find_metadata_duplicate_on_shelf(
            vault_root,
            &title,
            None,
            chapters.len(),
            file_name,
            bytes.len() as u64,
        ) {
            return Ok(resume_existing_book(&existing_dir, existing));
        }
        fs::create_dir_all(&book_dir)?;
        fs::write(book_dir.join("source.txt"), bytes)?;
        let chapters_dir = book_dir.join("chapters");
        fs::create_dir_all(&chapters_dir)?;
        let mut toc = Vec::with_capacity(chapters.len());
        for (idx, chap) in chapters.iter().enumerate() {
            let href = format!("chapters/{idx:04}.html");
            fs::write(book_dir.join(&href), &chap.html)?;
            toc.push(EbookTocEntry {
                index: idx,
                title: chap.title.clone(),
                href,
            });
        }
        let now = now_unix();
        let meta = EbookBookMeta {
            id: book_id,
            format: "TXT".to_string(),
            title,
            author: None,
            publisher: None,
            language: None,
            cover_data_url: None,
            file_name: file_name.to_string(),
            file_size: bytes.len() as u64,
            chapter_count: toc.len(),
            toc,
            current_chapter: 0,
            current_progress: 0.0,
            added_at_unix: now,
            last_read_unix: now,
            reading_secs: 0,
            content_hash: Some(content_hash),
            already_existed: false,
        };
        save_book_manifest(&book_dir, &meta)?;
        return Ok(meta);
    }

    // AZW3 / MOBI: parse metadata first so Tier 2 dedup never creates a stray folder
    let parsed = parse_azw3_or_mobi(bytes, file_name)?;
    if let Some((existing_dir, existing)) = find_metadata_duplicate_on_shelf(
        vault_root,
        &parsed.title,
        parsed.author.as_deref(),
        parsed.chapters.len(),
        file_name,
        bytes.len() as u64,
    ) {
        return Ok(resume_existing_book(&existing_dir, existing));
    }

    fs::create_dir_all(&book_dir)?;

    let src_ext = if ext.is_empty() { "azw3" } else { ext.as_str() };
    fs::write(book_dir.join(format!("source.{src_ext}")), bytes)?;
    let chapters_dir = book_dir.join("chapters");
    fs::create_dir_all(&chapters_dir)?;

    // Grab first embedded image (if any) as cover thumbnail
    let cover_re = Regex::new(r#"(?is)src\s*=\s*["'](data:image/[^"']+)["']"#).unwrap();
    let cover_data_url = parsed
        .chapters
        .iter()
        .take(2)
        .find_map(|c| cover_re.captures(&c.html).map(|cap| cap[1].to_string()));

    let mut toc = Vec::with_capacity(parsed.chapters.len());
    for (idx, chap) in parsed.chapters.iter().enumerate() {
        let href = format!("chapters/{idx:04}.html");
        fs::write(book_dir.join(&href), &chap.html)?;
        toc.push(EbookTocEntry {
            index: idx,
            title: chap.title.clone(),
            href,
        });
    }

    let now = now_unix();
    let meta = EbookBookMeta {
        id: book_id,
        format: parsed.format,
        title: parsed.title,
        author: parsed.author,
        publisher: parsed.publisher,
        language: parsed.language,
        cover_data_url,
        file_name: file_name.to_string(),
        file_size: bytes.len() as u64,
        chapter_count: toc.len(),
        toc,
        current_chapter: 0,
        current_progress: 0.0,
        added_at_unix: now,
        last_read_unix: now,
        reading_secs: 0,
        content_hash: Some(content_hash),
        already_existed: false,
    };
    save_book_manifest(&book_dir, &meta)?;
    Ok(meta)
}

pub fn import_book_file_to_shelf(
    vault_root: &Path,
    file_path: &Path,
) -> Result<EbookBookMeta, ReaderError> {
    let bytes = fs::read(file_path)?;
    let file_name = file_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("book.epub");
    import_book_to_shelf(vault_root, &bytes, file_name)
}

pub fn import_book_base64_to_shelf(
    vault_root: &Path,
    bytes_base64: &str,
    file_name: &str,
) -> Result<EbookBookMeta, ReaderError> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(bytes_base64.trim())
        .map_err(|e| ReaderError::InvalidEbook(format!("Base64 电子书数据无效: {e}")))?;
    import_book_to_shelf(vault_root, &bytes, file_name)
}

pub fn list_books_on_shelf(vault_root: &Path) -> Result<Vec<EbookBookMeta>, ReaderError> {
    let root = books_root_dir(vault_root);
    if !root.is_dir() {
        return Ok(Vec::new());
    }
    let mut loaded: Vec<(PathBuf, EbookBookMeta)> = Vec::new();
    for entry in fs::read_dir(&root)?.flatten() {
        let dir = entry.path();
        if dir.is_dir() && dir.join("manifest.json").is_file() {
            if let Ok(meta) = load_book_manifest(&dir) {
                loaded.push((dir, meta));
            }
        }
    }

    // Sort highest-progress / most-recent first so any pre-existing exact duplicates
    // cleanly keep the copy the user actually read.
    loaded.sort_by(|(_, a), (_, b)| {
        b.current_chapter
            .cmp(&a.current_chapter)
            .then_with(|| {
                ((b.current_progress * 10000.0) as i64).cmp(&((a.current_progress * 10000.0) as i64))
            })
            .then_with(|| b.last_read_unix.cmp(&a.last_read_unix))
            .then_with(|| b.added_at_unix.cmp(&a.added_at_unix))
    });

    // Collapse pre-existing exact duplicates (identical content hash or identical book identity + size)
    let mut kept: Vec<(PathBuf, EbookBookMeta)> = Vec::new();
    let mut duplicate_dirs: Vec<PathBuf> = Vec::new();
    for (dir, mut meta) in loaded {
        let is_dup = kept.iter_mut().any(|(kept_dir, kept_meta)| {
            if let (Some(h1), Some(h2)) = (
                kept_meta.content_hash.as_deref(),
                meta.content_hash.as_deref(),
            ) {
                if h1 == h2 {
                    return true;
                }
            }
            if kept_meta.file_size == meta.file_size
                && books_have_same_identity(
                    kept_meta,
                    &meta.title,
                    meta.author.as_deref(),
                    meta.chapter_count,
                    &meta.file_name,
                    meta.file_size,
                )
            {
                let h1 = ensure_book_content_hash(kept_dir, kept_meta);
                let h2 = ensure_book_content_hash(&dir, &mut meta);
                return h1.is_some() && h1 == h2;
            }
            false
        });
        if is_dup {
            duplicate_dirs.push(dir);
        } else {
            kept.push((dir, meta));
        }
    }
    for dup_dir in duplicate_dirs {
        let _ = fs::remove_dir_all(&dup_dir);
    }

    let mut books: Vec<EbookBookMeta> = kept.into_iter().map(|(_, m)| m).collect();
    books.sort_by(|a, b| {
        b.last_read_unix
            .cmp(&a.last_read_unix)
            .then_with(|| b.added_at_unix.cmp(&a.added_at_unix))
    });
    Ok(books)
}

pub fn get_book_chapter(
    vault_root: &Path,
    book_id: &str,
    chapter_index: usize,
) -> Result<EbookChapterPayload, ReaderError> {
    let book_dir = book_dir_path(vault_root, book_id)?;
    let index = load_cached_book_index(&book_dir)?;
    let safe_idx = chapter_index.min(index.chapter_count.saturating_sub(1));

    if index.format == "EPUB" && book_dir.join("source.epub").is_file() {
        return load_epub_chapter_on_demand(&book_dir, book_id, &index, safe_idx);
    }
    if index.format == "CBZ" && book_dir.join("source.cbz").is_file() {
        return load_cbz_chapter_on_demand(&book_dir, book_id, &index, safe_idx);
    }
    if index.format == "PDF" {
        return Ok(EbookChapterPayload {
            book_id: book_id.to_string(),
            chapter_index: 0,
            total_chapters: 1,
            title: "PDF 原文视图".to_string(),
            href: "source.pdf".to_string(),
            html: "<p>PDF 原文将由内置阅读视图加载。</p>".to_string(),
            styles: Vec::new(),
        });
    }

    let entry = index
        .toc
        .get(safe_idx)
        .ok_or_else(|| ReaderError::NotFound(format!("章节 {safe_idx} 不存在")))?;
    let html = fs::read_to_string(book_dir.join(&entry.href))?;
    Ok(EbookChapterPayload {
        book_id: book_id.to_string(),
        chapter_index: safe_idx,
        total_chapters: index.chapter_count,
        title: entry.title.clone(),
        href: entry.href.clone(),
        html,
        styles: Vec::new(),
    })
}

pub fn update_book_progress(
    vault_root: &Path,
    book_id: &str,
    chapter_index: usize,
    progress: f64,
) -> Result<EbookProgressState, ReaderError> {
    update_book_progress_with_time(vault_root, book_id, chapter_index, progress, 0)
}

pub fn update_book_progress_with_time(
    vault_root: &Path,
    book_id: &str,
    chapter_index: usize,
    progress: f64,
    add_reading_secs: u64,
) -> Result<EbookProgressState, ReaderError> {
    let book_dir = book_dir_path(vault_root, book_id)?;
    let index = load_cached_book_index(&book_dir)?;
    let prev_secs = load_book_progress(&book_dir)
        .map(|p| p.reading_secs)
        .unwrap_or(0);
    let state = EbookProgressState {
        book_id: book_id.to_string(),
        current_chapter: chapter_index.min(index.chapter_count.saturating_sub(1)),
        current_progress: progress.clamp(0.0, 1.0),
        last_read_unix: now_unix(),
        reading_secs: prev_secs.saturating_add(add_reading_secs.min(3600)),
    };
    save_book_progress(&book_dir, &state)?;
    Ok(state)
}

pub fn delete_book_from_shelf(vault_root: &Path, book_id: &str) -> Result<(), ReaderError> {
    let book_dir = book_dir_path(vault_root, book_id)?;
    if let Ok(mut guard) = book_index_cache().lock() {
        guard.remove(&book_dir);
    }
    if book_dir.is_dir() {
        fs::remove_dir_all(&book_dir)?;
    }
    Ok(())
}

// ============================================================================
// E-Book Bookmarks, In-Book Highlights/Annotations & Full-Text Search
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EbookBookmark {
    pub id: String,
    pub book_id: String,
    pub chapter_index: usize,
    pub chapter_title: String,
    pub progress: f64,
    pub excerpt: String,
    pub created_at_unix: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EbookAnnotation {
    pub id: String,
    pub book_id: String,
    pub chapter_index: usize,
    pub chapter_title: String,
    pub quote: String,
    pub note: String,
    pub color: String,
    pub created_at_unix: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct EbookAnnotationsState {
    #[serde(default)]
    pub bookmarks: Vec<EbookBookmark>,
    #[serde(default)]
    pub annotations: Vec<EbookAnnotation>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EbookSearchHit {
    pub chapter_index: usize,
    pub chapter_title: String,
    pub snippet: String,
    pub match_count: usize,
}

fn annotations_file_path(book_dir: &Path) -> PathBuf {
    book_dir.join("annotations.json")
}

fn load_annotations_file(book_dir: &Path) -> Result<EbookAnnotationsState, ReaderError> {
    let path = annotations_file_path(book_dir);
    if !path.is_file() {
        return Ok(EbookAnnotationsState::default());
    }
    let raw = fs::read_to_string(&path)?;
    Ok(serde_json::from_str(&raw).unwrap_or_default())
}

fn save_annotations_file(
    book_dir: &Path,
    state: &EbookAnnotationsState,
) -> Result<(), ReaderError> {
    let path = annotations_file_path(book_dir);
    let tmp = book_dir.join("annotations.json.tmp");
    let json = serde_json::to_string_pretty(state)?;
    fs::write(&tmp, json)?;
    fs::rename(&tmp, &path)?;
    Ok(())
}

pub fn list_book_annotations(
    vault_root: &Path,
    book_id: &str,
) -> Result<EbookAnnotationsState, ReaderError> {
    let book_dir = book_dir_path(vault_root, book_id)?;
    if !book_dir.is_dir() {
        return Err(ReaderError::NotFound(book_id.to_string()));
    }
    load_annotations_file(&book_dir)
}

pub fn add_book_bookmark(
    vault_root: &Path,
    book_id: &str,
    chapter_index: usize,
    chapter_title: &str,
    progress: f64,
    excerpt: &str,
) -> Result<EbookAnnotationsState, ReaderError> {
    let book_dir = book_dir_path(vault_root, book_id)?;
    if !book_dir.is_dir() {
        return Err(ReaderError::NotFound(book_id.to_string()));
    }
    let mut state = load_annotations_file(&book_dir)?;
    let clamped = progress.clamp(0.0, 1.0);
    // Avoid exact duplicate bookmark at the same chapter + near-identical progress
    state.bookmarks.retain(|b| {
        !(b.chapter_index == chapter_index && (b.progress - clamped).abs() < 0.015)
    });
    let clean_excerpt: String = excerpt
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(120)
        .collect();
    state.bookmarks.insert(
        0,
        EbookBookmark {
            id: format!("bm-{}", Uuid::new_v4().simple()),
            book_id: book_id.to_string(),
            chapter_index,
            chapter_title: chapter_title.trim().to_string(),
            progress: clamped,
            excerpt: clean_excerpt,
            created_at_unix: now_unix(),
        },
    );
    save_annotations_file(&book_dir, &state)?;
    Ok(state)
}

pub fn delete_book_bookmark(
    vault_root: &Path,
    book_id: &str,
    bookmark_id: &str,
) -> Result<EbookAnnotationsState, ReaderError> {
    let book_dir = book_dir_path(vault_root, book_id)?;
    if !book_dir.is_dir() {
        return Err(ReaderError::NotFound(book_id.to_string()));
    }
    let mut state = load_annotations_file(&book_dir)?;
    state.bookmarks.retain(|b| b.id != bookmark_id);
    save_annotations_file(&book_dir, &state)?;
    Ok(state)
}

pub fn add_book_annotation(
    vault_root: &Path,
    book_id: &str,
    chapter_index: usize,
    chapter_title: &str,
    quote: &str,
    note: &str,
    color: &str,
) -> Result<EbookAnnotationsState, ReaderError> {
    let book_dir = book_dir_path(vault_root, book_id)?;
    if !book_dir.is_dir() {
        return Err(ReaderError::NotFound(book_id.to_string()));
    }
    let clean_quote = quote.trim().to_string();
    if clean_quote.is_empty() {
        return load_annotations_file(&book_dir);
    }
    let safe_color = match color {
        "sky" | "emerald" | "rose" => color.to_string(),
        _ => "amber".to_string(),
    };
    let mut state = load_annotations_file(&book_dir)?;
    state.annotations.insert(
        0,
        EbookAnnotation {
            id: format!("an-{}", Uuid::new_v4().simple()),
            book_id: book_id.to_string(),
            chapter_index,
            chapter_title: chapter_title.trim().to_string(),
            quote: clean_quote,
            note: note.trim().to_string(),
            color: safe_color,
            created_at_unix: now_unix(),
        },
    );
    save_annotations_file(&book_dir, &state)?;
    Ok(state)
}

pub fn update_book_annotation_note(
    vault_root: &Path,
    book_id: &str,
    annotation_id: &str,
    note: &str,
) -> Result<EbookAnnotationsState, ReaderError> {
    let book_dir = book_dir_path(vault_root, book_id)?;
    if !book_dir.is_dir() {
        return Err(ReaderError::NotFound(book_id.to_string()));
    }
    let mut state = load_annotations_file(&book_dir)?;
    if let Some(item) = state.annotations.iter_mut().find(|a| a.id == annotation_id) {
        item.note = note.trim().to_string();
    }
    save_annotations_file(&book_dir, &state)?;
    Ok(state)
}

pub fn delete_book_annotation(
    vault_root: &Path,
    book_id: &str,
    annotation_id: &str,
) -> Result<EbookAnnotationsState, ReaderError> {
    let book_dir = book_dir_path(vault_root, book_id)?;
    if !book_dir.is_dir() {
        return Err(ReaderError::NotFound(book_id.to_string()));
    }
    let mut state = load_annotations_file(&book_dir)?;
    state.annotations.retain(|a| a.id != annotation_id);
    save_annotations_file(&book_dir, &state)?;
    Ok(state)
}

fn strip_html_to_plain_text(html: &str) -> String {
    static TAG_RE: OnceLock<Regex> = OnceLock::new();
    let re = TAG_RE.get_or_init(|| {
        Regex::new(r#"(?is)<(script|style)\b[^>]*>.*?</(script|style)>|<[^>]+>"#).unwrap()
    });
    let no_tags = re.replace_all(html, " ");
    let unescaped = no_tags
        .replace("&nbsp;", " ")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&amp;", "&");
    unescaped.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn find_chapter_search_hit(
    chapter_index: usize,
    chapter_title: &str,
    plain_text: &str,
    query_lower: &str,
) -> Option<EbookSearchHit> {
    let lower = plain_text.to_lowercase();
    let first_pos = lower.find(query_lower)?;
    let match_count = lower.matches(query_lower).count();

    // Map match byte offset in `lower` safely to char positions in `plain_text`
    let match_char_idx = lower[..first_pos].chars().count();
    let query_chars = query_lower.chars().count();
    let chars: Vec<char> = plain_text.chars().collect();
    let start_c = match_char_idx.saturating_sub(28);
    let end_c = (match_char_idx + query_chars + 48).min(chars.len());
    let mut snippet: String = chars[start_c..end_c].iter().collect();
    if start_c > 0 {
        snippet.insert(0, '…');
    }
    if end_c < chars.len() {
        snippet.push('…');
    }

    Some(EbookSearchHit {
        chapter_index,
        chapter_title: chapter_title.to_string(),
        snippet,
        match_count,
    })
}

pub fn search_book_text(
    vault_root: &Path,
    book_id: &str,
    query: &str,
    max_hits: usize,
) -> Result<Vec<EbookSearchHit>, ReaderError> {
    let q = query.trim();
    if q.is_empty() {
        return Ok(Vec::new());
    }
    let book_dir = book_dir_path(vault_root, book_id)?;
    let index = load_cached_book_index(&book_dir)?;
    let query_lower = q.to_lowercase();
    let limit = max_hits.clamp(1, 200);
    let mut hits = Vec::new();

    if index.format == "EPUB" && book_dir.join("source.epub").is_file() {
        let epub_bytes = fs::read(book_dir.join("source.epub"))?;
        let mut archive = ZipArchive::new(Cursor::new(epub_bytes))
            .map_err(|e| ReaderError::InvalidEbook(format!("无法打开 EPUB 文件: {e}")))?;
        for entry in &index.toc {
            if hits.len() >= limit {
                break;
            }
            let Some(raw_bytes) = read_zip_entry(&mut archive, &entry.href) else {
                continue;
            };
            let raw_html = decode_text_auto(&raw_bytes);
            let body = extract_html_body(&raw_html);
            let plain = strip_html_to_plain_text(&body);
            if let Some(hit) =
                find_chapter_search_hit(entry.index, &entry.title, &plain, &query_lower)
            {
                hits.push(hit);
            }
        }
        return Ok(hits);
    }

    if index.format == "CBZ" || index.format == "PDF" {
        return Ok(Vec::new());
    }

    // AZW3 / MOBI / TXT cached chapter HTML slices
    for entry in &index.toc {
        if hits.len() >= limit {
            break;
        }
        let Ok(html) = fs::read_to_string(book_dir.join(&entry.href)) else {
            continue;
        };
        let plain = strip_html_to_plain_text(&html);
        if let Some(hit) = find_chapter_search_hit(entry.index, &entry.title, &plain, &query_lower)
        {
            hits.push(hit);
        }
    }

    Ok(hits)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::write::SimpleFileOptions;

    fn build_test_epub() -> Vec<u8> {
        let mut cursor = Cursor::new(Vec::new());
        {
            let mut zw = zip::ZipWriter::new(&mut cursor);
            let opts = SimpleFileOptions::default();

            zw.start_file("META-INF/container.xml", opts).unwrap();
            zw.write_all(
                br#"<?xml version="1.0"?>
                <container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
                  <rootfiles>
                    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
                  </rootfiles>
                </container>"#,
            )
            .unwrap();

            zw.start_file("OEBPS/content.opf", opts).unwrap();
            zw.write_all(
                r#"<?xml version="1.0" encoding="utf-8"?>
                <package xmlns="http://www.idpf.org/2007/opf" version="2.0">
                  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
                    <dc:title>深入理解 Rust 异步编程</dc:title>
                    <dc:creator>张测试</dc:creator>
                    <dc:language>zh-CN</dc:language>
                  </metadata>
                  <manifest>
                    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
                    <item id="ch1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/>
                    <item id="ch2" href="text/ch2.xhtml" media-type="application/xhtml+xml"/>
                    <item id="img1" href="images/fig1.png" media-type="image/png"/>
                  </manifest>
                  <spine toc="ncx">
                    <itemref idref="ch1"/>
                    <itemref idref="ch2"/>
                  </spine>
                </package>"#
                    .as_bytes(),
            )
            .unwrap();

            zw.start_file("OEBPS/toc.ncx", opts).unwrap();
            zw.write_all(
                r#"<ncx><navMap>
                  <navPoint id="n1"><navLabel><text>第一章 Future 原理</text></navLabel><content src="text/ch1.xhtml"/></navPoint>
                  <navPoint id="n2"><navLabel><text>第二章 Tokio 调度</text></navLabel><content src="text/ch2.xhtml"/></navPoint>
                </navMap></ncx>"#
                    .as_bytes(),
            )
            .unwrap();

            zw.start_file("OEBPS/text/ch1.xhtml", opts).unwrap();
            zw.write_all(
                "<html><body><p>这是第一章正文内容。</p><img src=\"../images/fig1.png\"/></body></html>"
                    .as_bytes(),
            )
            .unwrap();

            zw.start_file("OEBPS/text/ch2.xhtml", opts).unwrap();
            zw.write_all(
                "<html><body><h2>第二章 Tokio 调度</h2><p>多线程工作窃取调度器。</p></body></html>"
                    .as_bytes(),
            )
            .unwrap();

            // Minimal valid 1x1 PNG header
            zw.start_file("OEBPS/images/fig1.png", opts).unwrap();
            zw.write_all(b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR").unwrap();

            zw.finish().unwrap();
        }
        cursor.into_inner()
    }

    fn build_test_azw3(encryption: u16) -> Vec<u8> {
        let html = "<html><body><h1>序言</h1><p>这是一本测试 AZW3 电子书。</p><img recindex=\"00001\"/><mbp:pagebreak/><h2>第一章</h2><p>第二段内容。</p></body></html>".as_bytes();
        // Record 0: PalmDOC (16) + MOBI (232) + EXTH
        let mut rec0 = vec![0u8; 16 + 232];
        // compression = 1 (uncompressed)
        rec0[0..2].copy_from_slice(&1u16.to_be_bytes());
        rec0[4..8].copy_from_slice(&(html.len() as u32).to_be_bytes());
        rec0[8..10].copy_from_slice(&1u16.to_be_bytes()); // 1 text record
        rec0[10..12].copy_from_slice(&4096u16.to_be_bytes());
        rec0[12..14].copy_from_slice(&encryption.to_be_bytes());
        rec0[16..20].copy_from_slice(b"MOBI");
        rec0[20..24].copy_from_slice(&232u32.to_be_bytes());
        rec0[28..32].copy_from_slice(&65001u32.to_be_bytes()); // UTF-8
        rec0[36..40].copy_from_slice(&8u32.to_be_bytes()); // KF8 / AZW3
        rec0[108..112].copy_from_slice(&2u32.to_be_bytes()); // first_image_index = record 2
        rec0[128..132].copy_from_slice(&0x40u32.to_be_bytes()); // has EXTH

        // Append EXTH with title (503) and author (100)
        let title_bytes = "测试 Kindle 图书".as_bytes();
        let author_bytes = "李作者".as_bytes();
        let mut exth = Vec::new();
        exth.extend_from_slice(b"EXTH");
        let total_exth_len = 12 + (8 + title_bytes.len()) + (8 + author_bytes.len());
        exth.extend_from_slice(&(total_exth_len as u32).to_be_bytes());
        exth.extend_from_slice(&2u32.to_be_bytes());
        exth.extend_from_slice(&503u32.to_be_bytes());
        exth.extend_from_slice(&((8 + title_bytes.len()) as u32).to_be_bytes());
        exth.extend_from_slice(title_bytes);
        exth.extend_from_slice(&100u32.to_be_bytes());
        exth.extend_from_slice(&((8 + author_bytes.len()) as u32).to_be_bytes());
        exth.extend_from_slice(author_bytes);
        rec0.extend_from_slice(&exth);

        let img_rec = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR".to_vec();
        let recs: Vec<&[u8]> = vec![&rec0, html, &img_rec];

        let mut pdb = vec![0u8; 78 + recs.len() * 8];
        pdb[0..8].copy_from_slice(b"TestBook");
        pdb[60..68].copy_from_slice(b"BOOKMOBI");
        pdb[76..78].copy_from_slice(&(recs.len() as u16).to_be_bytes());

        let mut cur_off = pdb.len();
        for (i, r) in recs.iter().enumerate() {
            pdb[78 + i * 8..78 + i * 8 + 4].copy_from_slice(&(cur_off as u32).to_be_bytes());
            cur_off += r.len();
        }
        for r in recs {
            pdb.extend_from_slice(r);
        }
        pdb
    }

    #[test]
    fn test_parse_epub_chapters_toc_and_images() {
        let epub = build_test_epub();
        let parsed = parse_ebook_bytes(&epub, "rust-async.epub").unwrap();
        assert_eq!(parsed.format, "EPUB");
        assert_eq!(parsed.title, "深入理解 Rust 异步编程");
        assert_eq!(parsed.author.as_deref(), Some("张测试"));
        assert_eq!(parsed.chapter_count, 2);
        assert_eq!(parsed.chapters[0].title, "第一章 Future 原理");
        assert!(parsed.combined_html.contains("data:image/png;base64,"));
        assert!(parsed.markdown.contains("多线程工作窃取调度器"));
    }

    #[test]
    fn test_parse_azw3_exth_images_and_palmdoc() {
        let azw3 = build_test_azw3(0);
        let parsed = parse_ebook_bytes(&azw3, "kindle-sample.azw3").unwrap();
        assert_eq!(parsed.format, "AZW3");
        assert_eq!(parsed.title, "测试 Kindle 图书");
        assert_eq!(parsed.author.as_deref(), Some("李作者"));
        assert_eq!(parsed.chapter_count, 2);
        assert!(parsed.combined_html.contains("data:image/png;base64,"));
        assert!(parsed.markdown.contains("这是一本测试 AZW3 电子书"));

        // Verify PalmDOC LZ77 decompression (literal + space-char + backreference)
        let palmdoc = decompress_palmdoc(&[b'H', b'i', 0xC0 | (b't' ^ 0x80), b'h', b'e', b'r', b'e']);
        assert_eq!(String::from_utf8(palmdoc).unwrap(), "Hi there");
    }

    #[test]
    fn test_drm_azw3_rejected_cleanly() {
        let drm = build_test_azw3(2);
        let err = parse_ebook_bytes(&drm, "locked.azw3").unwrap_err();
        assert!(err.to_string().contains("DRM"));
    }

    #[test]
    fn test_native_bookshelf_non_destructive_epub_and_chapter_streaming() {
        let tmp = tempfile::TempDir::new().unwrap();
        let epub = build_test_epub();
        let meta = import_book_to_shelf(tmp.path(), &epub, "rust-async.epub").unwrap();
        assert_eq!(meta.format, "EPUB");
        assert_eq!(meta.title, "深入理解 Rust 异步编程");
        assert_eq!(meta.chapter_count, 2);
        assert!(tmp
            .path()
            .join(".docrun/books")
            .join(&meta.id)
            .join("source.epub")
            .is_file());

        let shelf = list_books_on_shelf(tmp.path()).unwrap();
        assert_eq!(shelf.len(), 1);

        let ch0 = get_book_chapter(tmp.path(), &meta.id, 0).unwrap();
        assert_eq!(ch0.title, "第一章 Future 原理");
        assert!(ch0.html.contains("data:image/png;base64,"));

        let ch1 = get_book_chapter(tmp.path(), &meta.id, 1).unwrap();
        assert!(ch1.html.contains("多线程工作窃取调度器"));

        let updated = update_book_progress(tmp.path(), &meta.id, 1, 0.5).unwrap();
        assert_eq!(updated.current_chapter, 1);
        assert!((updated.current_progress - 0.5).abs() < 0.01);

        delete_book_from_shelf(tmp.path(), &meta.id).unwrap();
        assert!(list_books_on_shelf(tmp.path()).unwrap().is_empty());
    }

    #[test]
    fn test_duplicate_epub_import_deduplicates_and_preserves_progress() {
        let tmp = tempfile::TempDir::new().unwrap();
        let epub = build_test_epub();

        let first = import_book_to_shelf(tmp.path(), &epub, "rust-async.epub").unwrap();
        assert!(!first.already_existed);
        assert!(first.content_hash.is_some());

        // Advance progress on the first import
        update_book_progress(tmp.path(), &first.id, 1, 0.65).unwrap();

        // Re-importing the exact same EPUB (even with a different file name) should deduplicate
        let second = import_book_to_shelf(tmp.path(), &epub, "copy-of-rust.epub").unwrap();
        assert!(second.already_existed);
        assert_eq!(second.id, first.id);
        assert_eq!(second.current_chapter, 1);
        assert!((second.current_progress - 0.65).abs() < 0.01);
        assert_eq!(list_books_on_shelf(tmp.path()).unwrap().len(), 1);

        // Simulate legacy manifest.json without content_hash and verify backward-compatible dedup
        let book_dir = tmp.path().join(".docrun/books").join(&first.id);
        let mut legacy = load_book_manifest(&book_dir).unwrap();
        legacy.content_hash = None;
        save_book_manifest(&book_dir, &legacy).unwrap();

        let third = import_book_to_shelf(tmp.path(), &epub, "legacy-reimport.epub").unwrap();
        assert!(third.already_existed);
        assert_eq!(third.id, first.id);
        assert_eq!(list_books_on_shelf(tmp.path()).unwrap().len(), 1);
        assert!(load_book_manifest(&book_dir).unwrap().content_hash.is_some());

        // Re-importing a slightly different EPUB zip of the same book (same title/author/chapters)
        let mut alt_epub = epub.clone();
        alt_epub.extend_from_slice(b"\x00");
        // Note: ZipArchive still reads the central directory or we test via copy-suffix filename + same metadata
        let fourth = import_book_to_shelf(tmp.path(), &epub, "rust-async (1).epub").unwrap();
        assert!(fourth.already_existed);
        assert_eq!(fourth.id, first.id);
        assert_eq!(list_books_on_shelf(tmp.path()).unwrap().len(), 1);
    }

    #[test]
    fn test_concurrent_duplicate_epub_imports_create_single_book() {
        let tmp = tempfile::TempDir::new().unwrap();
        let root = tmp.path().to_path_buf();
        let epub = std::sync::Arc::new(build_test_epub());

        let handles: Vec<_> = (0..4)
            .map(|i| {
                let root = root.clone();
                let epub = epub.clone();
                std::thread::spawn(move || {
                    import_book_to_shelf(&root, &epub, &format!("book-{i}.epub")).unwrap()
                })
            })
            .collect();

        let results: Vec<_> = handles.into_iter().map(|h| h.join().unwrap()).collect();
        let first_id = &results[0].id;
        assert!(results.iter().all(|r| &r.id == first_id));
        assert_eq!(results.iter().filter(|r| !r.already_existed).count(), 1);
        assert_eq!(results.iter().filter(|r| r.already_existed).count(), 3);
        assert_eq!(list_books_on_shelf(&root).unwrap().len(), 1);
    }

    #[test]
    fn test_list_books_collapses_preexisting_exact_duplicates_keeping_progress() {
        let tmp = tempfile::TempDir::new().unwrap();
        let epub = build_test_epub();
        let first = import_book_to_shelf(tmp.path(), &epub, "rust-async.epub").unwrap();
        update_book_progress(tmp.path(), &first.id, 1, 0.8).unwrap();

        // Simulate an older pre-dedup duplicate directory with the same binary & 0 progress
        let dup_dir = tmp.path().join(".docrun/books/book-legacydup");
        fs::create_dir_all(&dup_dir).unwrap();
        fs::write(dup_dir.join("source.epub"), &epub).unwrap();
        let mut dup_meta = load_book_manifest(&tmp.path().join(".docrun/books").join(&first.id)).unwrap();
        dup_meta.id = "book-legacydup".to_string();
        dup_meta.current_chapter = 0;
        dup_meta.current_progress = 0.0;
        dup_meta.content_hash = None;
        save_book_manifest(&dup_dir, &dup_meta).unwrap();

        let shelf = list_books_on_shelf(tmp.path()).unwrap();
        assert_eq!(shelf.len(), 1);
        assert_eq!(shelf[0].id, first.id);
        assert_eq!(shelf[0].current_chapter, 1);
        assert!(!dup_dir.exists());
    }

    #[test]
    fn test_ebook_bookmarks_annotations_search_and_sanitization() {
        let tmp = tempfile::TempDir::new().unwrap();
        let epub = build_test_epub();
        let book = import_book_to_shelf(tmp.path(), &epub, "rust-async.epub").unwrap();

        // Bookmarks add & dedup & delete
        let s1 = add_book_bookmark(tmp.path(), &book.id, 0, "第一章", 0.35, "关键段落").unwrap();
        assert_eq!(s1.bookmarks.len(), 1);
        let bm_id = s1.bookmarks[0].id.clone();

        // Annotations add, edit note, delete
        let s2 = add_book_annotation(
            tmp.path(),
            &book.id,
            0,
            "第一章",
            "异步运行时",
            "核心概念",
            "sky",
        )
        .unwrap();
        assert_eq!(s2.annotations.len(), 1);
        let ann_id = s2.annotations[0].id.clone();
        let s3 = update_book_annotation_note(tmp.path(), &book.id, &ann_id, "已更新批注").unwrap();
        assert_eq!(s3.annotations[0].note, "已更新批注");

        let loaded = list_book_annotations(tmp.path(), &book.id).unwrap();
        assert_eq!(loaded.bookmarks.len(), 1);
        assert_eq!(loaded.annotations.len(), 1);

        let s4 = delete_book_bookmark(tmp.path(), &book.id, &bm_id).unwrap();
        assert!(s4.bookmarks.is_empty());
        let s5 = delete_book_annotation(tmp.path(), &book.id, &ann_id).unwrap();
        assert!(s5.annotations.is_empty());

        // Full-text search across EPUB chapters
        let chap0 = get_book_chapter(tmp.path(), &book.id, 0).unwrap();
        let plain = strip_html_to_plain_text(&chap0.html);
        let token = plain.split_whitespace().next().unwrap_or("Rust");
        let hits = search_book_text(tmp.path(), &book.id, token, 20).unwrap();
        assert!(!hits.is_empty());
        assert!(hits[0].match_count >= 1);

        // Sanitizer strips active tags & javascript: URIs
        let dirty = r#"<p onclick="alert(1)"><a href="javascript:alert(2)">ok</a><embed src="x"/><meta http-equiv="refresh" content="0;url=evil"></p>"#;
        let clean = strip_scripts_only(dirty);
        assert!(!clean.contains("onclick"));
        assert!(!clean.contains("javascript:"));
        assert!(!clean.contains("<embed"));
        assert!(!clean.contains("refresh"));
    }

    #[test]
    fn test_txt_cbz_pdf_import_and_reading_time() {
        let tmp = tempfile::TempDir::new().unwrap();

        // 1. TXT auto-chaptering + search + reading_secs accumulation
        let txt_bytes = "第一章 启程\n这是第一章正文内容，包含 Rust 关键词。\n\n第二章 深入\n这是第二章正文内容。\n".as_bytes();
        let txt_book = import_book_to_shelf(tmp.path(), txt_bytes, "三体测试.txt").unwrap();
        assert_eq!(txt_book.format, "TXT");
        assert_eq!(txt_book.chapter_count, 2);
        let txt_ch0 = get_book_chapter(tmp.path(), &txt_book.id, 0).unwrap();
        assert!(txt_ch0.html.contains("Rust 关键词"));
        let txt_hits = search_book_text(tmp.path(), &txt_book.id, "Rust", 10).unwrap();
        assert_eq!(txt_hits.len(), 1);

        let p1 = update_book_progress_with_time(tmp.path(), &txt_book.id, 1, 0.5, 45).unwrap();
        assert_eq!(p1.reading_secs, 45);
        let p2 = update_book_progress_with_time(tmp.path(), &txt_book.id, 1, 0.8, 75).unwrap();
        assert_eq!(p2.reading_secs, 120);

        // 2. CBZ comic archive with natural filename ordering
        let mut cbz_buf = Cursor::new(Vec::new());
        {
            let mut zw = zip::ZipWriter::new(&mut cbz_buf);
            let opts = zip::write::SimpleFileOptions::default();
            zw.start_file("page10.png", opts).unwrap();
            zw.write_all(b"\x89PNG\r\n\x1a\nfake10").unwrap();
            zw.start_file("page2.png", opts).unwrap();
            zw.write_all(b"\x89PNG\r\n\x1a\nfake2").unwrap();
            zw.finish().unwrap();
        }
        let cbz_book = import_book_to_shelf(tmp.path(), cbz_buf.get_ref(), "comic.cbz").unwrap();
        assert_eq!(cbz_book.format, "CBZ");
        assert_eq!(cbz_book.chapter_count, 1);
        assert!(cbz_book.cover_data_url.is_some());
        let cbz_ch0 = get_book_chapter(tmp.path(), &cbz_book.id, 0).unwrap();
        // page2.png must appear before page10.png under natural sort
        let pos2 = cbz_ch0.html.find("page2.png").unwrap();
        let pos10 = cbz_ch0.html.find("page10.png").unwrap();
        assert!(pos2 < pos10);

        // 3. PDF metadata & raw bytes retrieval
        let pdf_bytes = b"%PDF-1.4\n1 0 obj << /Title (Rust Guide) /Author (DocRun) >> endobj\n%%EOF\n";
        let pdf_book = import_book_to_shelf(tmp.path(), pdf_bytes, "guide.pdf").unwrap();
        assert_eq!(pdf_book.format, "PDF");
        assert_eq!(pdf_book.title, "Rust Guide");
        assert_eq!(pdf_book.author.as_deref(), Some("DocRun"));
        let read_back = read_book_pdf_bytes(tmp.path(), &pdf_book.id).unwrap();
        assert_eq!(read_back, pdf_bytes);
    }
}
