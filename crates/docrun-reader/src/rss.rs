use std::collections::hash_map::DefaultHasher;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use quick_xml::events::Event;
use quick_xml::Reader as XmlReader;
use regex::Regex;
use reqwest::header::{ACCEPT, USER_AGENT};
use serde::{Deserialize, Serialize};
use url::Url;
use uuid::Uuid;

use crate::{build_client, now_unix, validate_http_url, ReaderError, CHROME_USER_AGENT};

const MAX_ITEMS_PER_FEED: usize = 120;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RssFeed {
    pub id: String,
    pub url: String,
    pub title: String,
    pub site_url: Option<String>,
    pub description: Option<String>,
    pub category: Option<String>,
    pub last_fetched_unix: i64,
    pub last_error: Option<String>,
    pub unread_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RssItem {
    pub id: String,
    pub feed_id: String,
    pub feed_title: String,
    pub title: String,
    pub link: String,
    pub author: Option<String>,
    pub published: Option<String>,
    pub published_unix: i64,
    pub summary: String,
    pub content_html: Option<String>,
    pub is_read: bool,
    #[serde(default)]
    pub is_starred: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct RssState {
    pub feeds: Vec<RssFeed>,
    pub items: Vec<RssItem>,
}

#[derive(Debug, Clone)]
pub struct ParsedFeed {
    pub feed_url: String,
    pub title: String,
    pub site_url: Option<String>,
    pub description: Option<String>,
    pub entries: Vec<ParsedFeedEntry>,
}

#[derive(Debug, Clone)]
pub struct ParsedFeedEntry {
    pub guid: String,
    pub title: String,
    pub link: String,
    pub author: Option<String>,
    pub published: Option<String>,
    pub published_unix: i64,
    pub summary: String,
    pub content_html: Option<String>,
}

fn rss_store_path(vault_root: &Path) -> PathBuf {
    vault_root.join(".docrun").join("reader").join("rss_feeds.json")
}

fn load_store(vault_root: &Path) -> Result<RssState, ReaderError> {
    let path = rss_store_path(vault_root);
    if !path.is_file() {
        return Ok(RssState::default());
    }
    let raw = fs::read_to_string(&path)?;
    let mut state: RssState = serde_json::from_str(&raw).unwrap_or_default();
    recompute_unread_counts(&mut state);
    Ok(state)
}

fn save_store(vault_root: &Path, state: &mut RssState) -> Result<(), ReaderError> {
    recompute_unread_counts(state);
    state.items.sort_by(|a, b| {
        b.published_unix
            .cmp(&a.published_unix)
            .then_with(|| a.title.cmp(&b.title))
    });
    let path = rss_store_path(vault_root);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension("json.tmp");
    let json = serde_json::to_string_pretty(state)?;
    fs::write(&tmp, json)?;
    fs::rename(&tmp, &path)?;
    Ok(())
}

fn recompute_unread_counts(state: &mut RssState) {
    let mut counts: HashMap<&str, usize> = HashMap::new();
    for item in &state.items {
        if !item.is_read {
            *counts.entry(item.feed_id.as_str()).or_insert(0) += 1;
        }
    }
    for feed in &mut state.feeds {
        feed.unread_count = counts.get(feed.id.as_str()).copied().unwrap_or(0);
    }
}

fn stable_item_id(feed_id: &str, guid: &str, link: &str, title: &str) -> String {
    let mut h = DefaultHasher::new();
    feed_id.hash(&mut h);
    if !guid.trim().is_empty() {
        guid.trim().hash(&mut h);
    } else if !link.trim().is_empty() {
        link.trim().hash(&mut h);
    } else {
        title.trim().hash(&mut h);
    }
    format!("rss-{:016x}", h.finish())
}

fn local_name(raw: &[u8]) -> String {
    let s = String::from_utf8_lossy(raw);
    match s.rsplit_once(':') {
        Some((_, n)) => n.to_ascii_lowercase(),
        None => s.to_ascii_lowercase(),
    }
}

fn full_name_lower(raw: &[u8]) -> String {
    String::from_utf8_lossy(raw).to_ascii_lowercase()
}

fn strip_html_summary(raw: &str, max_chars: usize) -> String {
    let tag_re = Regex::new(r#"(?is)<(script|style)\b[^>]*>.*?</(script|style)>|<[^>]+>"#).unwrap();
    let no_tags = tag_re.replace_all(raw, " ");
    let unescaped = no_tags
        .replace("&nbsp;", " ")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&amp;", "&");
    let collapsed = unescaped
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let mut out: String = collapsed.chars().take(max_chars).collect();
    if collapsed.chars().count() > max_chars {
        out.push('…');
    }
    out
}

fn looks_like_html_markup(s: &str) -> bool {
    let lower = s.to_ascii_lowercase();
    lower.contains("<p")
        || lower.contains("<div")
        || lower.contains("<br")
        || lower.contains("<img")
        || lower.contains("<h1")
        || lower.contains("<h2")
        || lower.contains("<ul")
        || lower.contains("<pre")
}

/// Lightweight RFC 3339 (ISO 8601) and RFC 2822 timestamp parser -> Unix seconds.
pub fn parse_feed_date_unix(raw: &str) -> i64 {
    let s = raw.trim();
    if s.is_empty() {
        return 0;
    }

    // Try ISO-8601 / RFC 3339: YYYY-MM-DD[T ]HH:MM:SS[Z|±HH:MM]
    let iso_re = Regex::new(
        r"^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?)?",
    )
    .unwrap();
    if let Some(c) = iso_re.captures(s) {
        let y: i32 = c[1].parse().unwrap_or(1970);
        let mo: u32 = c[2].parse().unwrap_or(1);
        let d: u32 = c[3].parse().unwrap_or(1);
        let hh: u32 = c.get(4).and_then(|m| m.as_str().parse().ok()).unwrap_or(0);
        let mm: u32 = c.get(5).and_then(|m| m.as_str().parse().ok()).unwrap_or(0);
        let ss: u32 = c.get(6).and_then(|m| m.as_str().parse().ok()).unwrap_or(0);
        let tz_off = c
            .get(7)
            .map(|m| parse_tz_offset_secs(m.as_str()))
            .unwrap_or(0);
        return ymd_hms_to_unix(y, mo, d, hh, mm, ss) - tz_off;
    }

    // Try RFC 2822: [Day, ]DD Mon YYYY HH:MM[:SS] [TZ]
    let rfc_re = Regex::new(
        r"(?i)(?:[a-z]{3},\s*)?(\d{1,2})\s+([a-z]{3})\s+(\d{2,4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s+([+-]\d{4}|GMT|UTC|EST|EDT|PST|PDT|CST))?",
    )
    .unwrap();
    if let Some(c) = rfc_re.captures(s) {
        let d: u32 = c[1].parse().unwrap_or(1);
        let mo = match c[2].to_ascii_lowercase().as_str() {
            "jan" => 1,
            "feb" => 2,
            "mar" => 3,
            "apr" => 4,
            "may" => 5,
            "jun" => 6,
            "jul" => 7,
            "aug" => 8,
            "sep" => 9,
            "oct" => 10,
            "nov" => 11,
            "dec" => 12,
            _ => 1,
        };
        let mut y: i32 = c[3].parse().unwrap_or(1970);
        if y < 100 {
            y += 2000;
        }
        let hh: u32 = c[4].parse().unwrap_or(0);
        let mm: u32 = c[5].parse().unwrap_or(0);
        let ss: u32 = c.get(6).and_then(|m| m.as_str().parse().ok()).unwrap_or(0);
        let tz_off = c
            .get(7)
            .map(|m| parse_tz_offset_secs(m.as_str()))
            .unwrap_or(0);
        return ymd_hms_to_unix(y, mo, d, hh, mm, ss) - tz_off;
    }

    0
}

fn parse_tz_offset_secs(tz: &str) -> i64 {
    let upper = tz.trim().to_ascii_uppercase();
    match upper.as_str() {
        "Z" | "UTC" | "GMT" => 0,
        "CST" => 8 * 3600,
        "EST" => -5 * 3600,
        "EDT" => -4 * 3600,
        "PST" => -8 * 3600,
        "PDT" => -7 * 3600,
        _ => {
            let clean: String = upper.chars().filter(|c| *c != ':').collect();
            if clean.len() == 5 && (clean.starts_with('+') || clean.starts_with('-')) {
                let sign = if clean.starts_with('-') { -1 } else { 1 };
                let h: i64 = clean[1..3].parse().unwrap_or(0);
                let m: i64 = clean[3..5].parse().unwrap_or(0);
                sign * (h * 3600 + m * 60)
            } else {
                0
            }
        }
    }
}

/// Howard Hinnant's civil-from-days inverse: UTC (Y, M, D, h, m, s) -> Unix seconds.
fn ymd_hms_to_unix(year: i32, month: u32, day: u32, h: u32, m: u32, s: u32) -> i64 {
    let m_i = month as i32;
    let y = year - if m_i <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = (y - era * 400) as u32;
    let mp = if m_i > 2 { m_i - 3 } else { m_i + 9 } as u32;
    let doy = (153 * mp + 2) / 5 + day.saturating_sub(1);
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = (era as i64) * 146097 + (doe as i64) - 719468;
    days * 86400 + (h as i64) * 3600 + (m as i64) * 60 + (s as i64)
}

/// Discover an RSS/Atom `<link rel="alternate" ...>` href inside an HTML webpage.
pub fn discover_feed_url_from_html(html: &str, base_url: &str) -> Option<String> {
    let base = Url::parse(base_url).ok()?;
    let link_re = Regex::new(r#"(?is)<link\b[^>]+>"#).unwrap();
    let type_re = Regex::new(
        r#"(?i)\btype\s*=\s*["'](application/rss\+xml|application/atom\+xml|application/xml|text/xml)["']"#,
    )
    .unwrap();
    let rel_re = Regex::new(r#"(?i)\brel\s*=\s*["'][^"']*alternate[^"']*["']"#).unwrap();
    let href_re = Regex::new(r#"(?i)\bhref\s*=\s*["']([^"']+)["']"#).unwrap();

    for m in link_re.find_iter(html) {
        let tag = m.as_str();
        if rel_re.is_match(tag) && type_re.is_match(tag) {
            if let Some(cap) = href_re.captures(tag) {
                if let Ok(resolved) = base.join(cap[1].trim()) {
                    if matches!(resolved.scheme(), "http" | "https") {
                        return Some(resolved.to_string());
                    }
                }
            }
        }
    }
    None
}

/// Parse RSS 2.0, Atom 1.0, or RSS 1.0 (RDF) XML string into normalized `ParsedFeed`.
pub fn parse_feed_xml(xml: &str, feed_url: &str) -> Result<ParsedFeed, ReaderError> {
    let trimmed = xml.trim_start_matches('\u{feff}').trim();
    if trimmed.is_empty() {
        return Err(ReaderError::InvalidFeed("订阅源返回内容为空".to_string()));
    }

    let base_url = Url::parse(feed_url).ok();
    let mut reader = XmlReader::from_str(trimmed);
    reader.config_mut().trim_text(false);
    reader.config_mut().check_end_names = false;

    let mut buf = Vec::new();
    let mut root_kind = ""; // "rss" | "atom" | "rdf"
    let mut in_item = false;
    let mut in_author = false;
    let mut active_tag: Option<String> = None;
    let mut text_acc = String::new();

    let mut feed_title = String::new();
    let mut feed_link: Option<String> = None;
    let mut feed_desc: Option<String> = None;

    let mut entries: Vec<ParsedFeedEntry> = Vec::new();
    let mut cur_guid = String::new();
    let mut cur_title = String::new();
    let mut cur_link = String::new();
    let mut cur_author: Option<String> = None;
    let mut cur_pub: Option<String> = None;
    let mut cur_desc = String::new();
    let mut cur_content = String::new();

    let resolve_href = |raw: &str| -> String {
        let t = raw.trim();
        if t.starts_with("http://") || t.starts_with("https://") {
            return t.to_string();
        }
        if let Some(ref b) = base_url {
            if let Ok(joined) = b.join(t) {
                return joined.to_string();
            }
        }
        t.to_string()
    };

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(e)) => {
                let lname = local_name(e.name().as_ref());
                let fname = full_name_lower(e.name().as_ref());

                if root_kind.is_empty() {
                    match lname.as_str() {
                        "rss" => root_kind = "rss",
                        "feed" => root_kind = "atom",
                        "rdf" => root_kind = "rdf",
                        _ => {}
                    }
                }

                if lname == "item" || lname == "entry" {
                    in_item = true;
                    in_author = false;
                    cur_guid.clear();
                    cur_title.clear();
                    cur_link.clear();
                    cur_author = None;
                    cur_pub = None;
                    cur_desc.clear();
                    cur_content.clear();
                    active_tag = None;
                    text_acc.clear();
                } else if in_item {
                    if lname == "author" {
                        in_author = true;
                        active_tag = Some("author".to_string());
                        text_acc.clear();
                    } else if lname == "link" {
                        // Atom <link href="..." rel="alternate"/>
                        let mut href = None;
                        let mut rel = String::new();
                        for attr in e.attributes().flatten() {
                            let k = local_name(attr.key.as_ref());
                            if let Ok(v) = attr.unescape_value() {
                                if k == "href" {
                                    href = Some(v.to_string());
                                } else if k == "rel" {
                                    rel = v.to_ascii_lowercase();
                                }
                            }
                        }
                        if let Some(h) = href {
                            if cur_link.is_empty() || rel.is_empty() || rel == "alternate" {
                                cur_link = resolve_href(&h);
                            }
                        }
                        active_tag = Some("link".to_string());
                        text_acc.clear();
                    } else {
                        let key = if fname == "content:encoded" {
                            "content:encoded".to_string()
                        } else {
                            lname
                        };
                        active_tag = Some(key);
                        text_acc.clear();
                    }
                } else {
                    // Feed-level metadata
                    if lname == "link" {
                        let mut href = None;
                        let mut rel = String::new();
                        for attr in e.attributes().flatten() {
                            let k = local_name(attr.key.as_ref());
                            if let Ok(v) = attr.unescape_value() {
                                if k == "href" {
                                    href = Some(v.to_string());
                                } else if k == "rel" {
                                    rel = v.to_ascii_lowercase();
                                }
                            }
                        }
                        if let Some(h) = href {
                            if feed_link.is_none() && (rel.is_empty() || rel == "alternate") {
                                feed_link = Some(resolve_href(&h));
                            }
                        }
                    }
                    if matches!(lname.as_str(), "title" | "link" | "description" | "subtitle") {
                        active_tag = Some(lname);
                        text_acc.clear();
                    }
                }
            }
            Ok(Event::Empty(e)) => {
                let lname = local_name(e.name().as_ref());
                if lname == "link" {
                    let mut href = None;
                    let mut rel = String::new();
                    for attr in e.attributes().flatten() {
                        let k = local_name(attr.key.as_ref());
                        if let Ok(v) = attr.unescape_value() {
                            if k == "href" {
                                href = Some(v.to_string());
                            } else if k == "rel" {
                                rel = v.to_ascii_lowercase();
                            }
                        }
                    }
                    if let Some(h) = href {
                        if in_item {
                            if cur_link.is_empty() || rel.is_empty() || rel == "alternate" {
                                cur_link = resolve_href(&h);
                            }
                        } else if feed_link.is_none() && (rel.is_empty() || rel == "alternate") {
                            feed_link = Some(resolve_href(&h));
                        }
                    }
                }
            }
            Ok(Event::Text(t)) => {
                if active_tag.is_some() {
                    if let Ok(txt) = t.unescape() {
                        text_acc.push_str(&txt);
                    }
                }
            }
            Ok(Event::CData(c)) => {
                if active_tag.is_some() {
                    text_acc.push_str(&String::from_utf8_lossy(c.as_ref()));
                }
            }
            Ok(Event::End(e)) => {
                let lname = local_name(e.name().as_ref());
                let fname = full_name_lower(e.name().as_ref());

                if lname == "item" || lname == "entry" {
                    if in_item {
                        let title_clean = strip_html_summary(&cur_title, 200);
                        let raw_html = if !cur_content.trim().is_empty() {
                            cur_content.trim().to_string()
                        } else {
                            cur_desc.trim().to_string()
                        };
                        let summary = strip_html_summary(&raw_html, 180);
                        let content_html = if !raw_html.is_empty()
                            && (looks_like_html_markup(&raw_html) || raw_html.chars().count() >= 180)
                        {
                            Some(raw_html)
                        } else {
                            None
                        };
                        let published_unix = cur_pub
                            .as_deref()
                            .map(parse_feed_date_unix)
                            .unwrap_or(0);

                        if !title_clean.is_empty() || !cur_link.is_empty() {
                            entries.push(ParsedFeedEntry {
                                guid: cur_guid.trim().to_string(),
                                title: if title_clean.is_empty() {
                                    cur_link.clone()
                                } else {
                                    title_clean
                                },
                                link: cur_link.trim().to_string(),
                                author: cur_author.take(),
                                published: cur_pub.take(),
                                published_unix,
                                summary,
                                content_html,
                            });
                        }
                    }
                    in_item = false;
                    in_author = false;
                    active_tag = None;
                    text_acc.clear();
                } else if in_item {
                    let val = text_acc.trim().to_string();
                    if in_author && lname == "name" {
                        if !val.is_empty() && cur_author.is_none() {
                            cur_author = Some(val);
                        }
                    } else if lname == "author" {
                        if !val.is_empty() && cur_author.is_none() {
                            cur_author = Some(val);
                        }
                        in_author = false;
                    } else if let Some(ref tag) = active_tag {
                        let key = if fname == "content:encoded" {
                            "content:encoded"
                        } else {
                            lname.as_str()
                        };
                        if tag == key && !val.is_empty() {
                            match key {
                                "title" if cur_title.is_empty() => cur_title = val,
                                "link" if cur_link.is_empty() => cur_link = resolve_href(&val),
                                "guid" | "id" if cur_guid.is_empty() => cur_guid = val,
                                "creator" if cur_author.is_none() => cur_author = Some(val),
                                "pubdate" | "published" | "updated" | "date"
                                    if cur_pub.is_none() =>
                                {
                                    cur_pub = Some(val)
                                }
                                "description" | "summary" if cur_desc.is_empty() => cur_desc = val,
                                "content:encoded" | "content" => cur_content = val,
                                _ => {}
                            }
                        }
                    }
                    active_tag = None;
                    text_acc.clear();
                } else {
                    let val = text_acc.trim().to_string();
                    if let Some(ref tag) = active_tag {
                        if tag == &lname && !val.is_empty() {
                            match lname.as_str() {
                                "title" if feed_title.is_empty() => {
                                    feed_title = strip_html_summary(&val, 120)
                                }
                                "link" if feed_link.is_none() => {
                                    feed_link = Some(resolve_href(&val))
                                }
                                "description" | "subtitle" if feed_desc.is_none() => {
                                    feed_desc = Some(strip_html_summary(&val, 240))
                                }
                                _ => {}
                            }
                        }
                    }
                    active_tag = None;
                    text_acc.clear();
                }
            }
            Ok(Event::Eof) => break,
            Err(_) => break,
            _ => {}
        }
        buf.clear();
    }

    if root_kind.is_empty() && entries.is_empty() {
        return Err(ReaderError::InvalidFeed(
            "目标地址不是有效的 RSS 或 Atom 订阅源".to_string(),
        ));
    }

    if feed_title.is_empty() {
        feed_title = Url::parse(feed_url)
            .ok()
            .and_then(|u| u.host_str().map(|s| s.to_string()))
            .unwrap_or_else(|| feed_url.to_string());
    }

    Ok(ParsedFeed {
        feed_url: feed_url.to_string(),
        title: feed_title,
        site_url: feed_link,
        description: feed_desc,
        entries,
    })
}

/// Decode raw RSS/Atom/HTML HTTP response bytes respecting BOM, XML `encoding="..."`,
/// HTTP `Content-Type` charset, and GB18030 fallback for legacy Chinese feeds.
pub fn decode_feed_bytes(bytes: &[u8], content_type: Option<&str>) -> String {
    if bytes.is_empty() {
        return String::new();
    }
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

    // XML prolog encoding="..." takes priority over generic HTTP headers (e.g. ZOL GB2312 RSS).
    let head = String::from_utf8_lossy(&bytes[..bytes.len().min(512)]);
    let xml_enc_re =
        Regex::new(r#"(?i)<\?xml\b[^>]*\bencoding\s*=\s*["']([^"'\s]+)["']"#).unwrap();
    if let Some(cap) = xml_enc_re.captures(&head) {
        let label = cap[1].trim();
        if let Some(enc) = encoding_rs::Encoding::for_label(label.as_bytes()) {
            let (decoded, _, _) = enc.decode(bytes);
            return decoded.into_owned();
        }
    }

    // Fall back to HTTP Content-Type charset=...
    if let Some(ct) = content_type {
        let ct_re = Regex::new(r#"(?i)\bcharset\s*=\s*["']?([^"';\s]+)"#).unwrap();
        if let Some(cap) = ct_re.captures(ct) {
            let label = cap[1].trim();
            if let Some(enc) = encoding_rs::Encoding::for_label(label.as_bytes()) {
                let (decoded, _, _) = enc.decode(bytes);
                return decoded.into_owned();
            }
        }
    }

    if let Ok(s) = std::str::from_utf8(bytes) {
        return s.to_string();
    }

    let (gb_decoded, _, had_errors) = encoding_rs::GB18030.decode(bytes);
    if !had_errors {
        return gb_decoded.into_owned();
    }

    String::from_utf8_lossy(bytes).into_owned()
}

async fn fetch_and_parse_feed(raw_url: &str) -> Result<ParsedFeed, ReaderError> {
    let parsed_url = validate_http_url(raw_url)?;
    let client = build_client()?;

    let resp = client
        .get(parsed_url.as_str())
        .header(USER_AGENT, CHROME_USER_AGENT)
        .header(
            ACCEPT,
            "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, text/html;q=0.5, */*;q=0.2",
        )
        .send()
        .await
        .map_err(|e| ReaderError::Http(e.to_string()))?;

    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());
    let final_url = resp.url().to_string();
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| ReaderError::Http(e.to_string()))?;
    let body = decode_feed_bytes(&bytes, content_type.as_deref());

    // Try direct RSS/Atom parse first
    if let Ok(feed) = parse_feed_xml(&body, &final_url) {
        return Ok(feed);
    }

    // Auto-discover RSS/Atom link from HTML homepage
    if let Some(discovered_url) = discover_feed_url_from_html(&body, &final_url) {
        let resp2 = client
            .get(&discovered_url)
            .header(USER_AGENT, CHROME_USER_AGENT)
            .header(
                ACCEPT,
                "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.2",
            )
            .send()
            .await
            .map_err(|e| ReaderError::Http(e.to_string()))?;
        let ct2 = resp2
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .map(|s| s.to_string());
        let final2 = resp2.url().to_string();
        let bytes2 = resp2
            .bytes()
            .await
            .map_err(|e| ReaderError::Http(e.to_string()))?;
        let body2 = decode_feed_bytes(&bytes2, ct2.as_deref());
        return parse_feed_xml(&body2, &final2);
    }

    Err(ReaderError::InvalidFeed(
        "未能解析该地址为 RSS/Atom 订阅源，也未在网页中发现 RSS 链接".to_string(),
    ))
}

fn merge_parsed_feed_into_state(
    state: &mut RssState,
    feed_id: &str,
    parsed: ParsedFeed,
    category: Option<String>,
) {
    let now = now_unix();

    // Preserve read & starred state of existing items in this feed
    let existing_flags: HashMap<String, (bool, bool)> = state
        .items
        .iter()
        .filter(|i| i.feed_id == feed_id)
        .map(|i| (i.id.clone(), (i.is_read, i.is_starred)))
        .collect();

    // Update or insert feed metadata
    if let Some(existing) = state.feeds.iter_mut().find(|f| f.id == feed_id) {
        existing.url = parsed.feed_url.clone();
        existing.title = parsed.title.clone();
        if parsed.site_url.is_some() {
            existing.site_url = parsed.site_url.clone();
        }
        if parsed.description.is_some() {
            existing.description = parsed.description.clone();
        }
        if category.is_some() {
            existing.category = category;
        }
        existing.last_fetched_unix = now;
        existing.last_error = None;
    } else {
        state.feeds.push(RssFeed {
            id: feed_id.to_string(),
            url: parsed.feed_url.clone(),
            title: parsed.title.clone(),
            site_url: parsed.site_url.clone(),
            description: parsed.description.clone(),
            category,
            last_fetched_unix: now,
            last_error: None,
            unread_count: 0,
        });
    }

    // Build merged items for this feed (keep recent items + preserve old ones up to cap)
    let mut seen_ids: HashSet<String> = HashSet::new();
    let mut new_feed_items: Vec<RssItem> = Vec::new();
    for entry in parsed.entries.into_iter().take(MAX_ITEMS_PER_FEED) {
        let id = stable_item_id(feed_id, &entry.guid, &entry.link, &entry.title);
        if !seen_ids.insert(id.clone()) {
            continue;
        }
        let (is_read, is_starred) = existing_flags.get(&id).copied().unwrap_or((false, false));
        let pub_unix = if entry.published_unix > 0 {
            entry.published_unix
        } else {
            now
        };
        new_feed_items.push(RssItem {
            id,
            feed_id: feed_id.to_string(),
            feed_title: parsed.title.clone(),
            title: entry.title,
            link: entry.link,
            author: entry.author,
            published: entry.published,
            published_unix: pub_unix,
            summary: entry.summary,
            content_html: entry.content_html,
            is_read,
            is_starred,
        });
    }

    // Keep previous items not in the latest XML window up to MAX_ITEMS_PER_FEED
    let mut old_items: Vec<RssItem> = state
        .items
        .iter()
        .filter(|i| i.feed_id == feed_id && !seen_ids.contains(&i.id))
        .cloned()
        .collect();
    old_items.sort_by(|a, b| b.published_unix.cmp(&a.published_unix));
    let remaining = MAX_ITEMS_PER_FEED.saturating_sub(new_feed_items.len());
    new_feed_items.extend(old_items.into_iter().take(remaining));

    state.items.retain(|i| i.feed_id != feed_id);
    state.items.extend(new_feed_items);
}

pub fn list_rss_state(vault_root: &Path) -> Result<RssState, ReaderError> {
    load_store(vault_root)
}

pub async fn subscribe_rss_feed(
    vault_root: &Path,
    raw_url: &str,
    category: Option<String>,
) -> Result<RssState, ReaderError> {
    let parsed = fetch_and_parse_feed(raw_url).await?;
    let mut state = load_store(vault_root)?;
    let existing_id = state
        .feeds
        .iter()
        .find(|f| f.url.eq_ignore_ascii_case(&parsed.feed_url))
        .map(|f| f.id.clone());
    let feed_id = existing_id.unwrap_or_else(|| format!("feed-{}", Uuid::new_v4().simple()));
    merge_parsed_feed_into_state(&mut state, &feed_id, parsed, category);
    save_store(vault_root, &mut state)?;
    Ok(state)
}

pub async fn refresh_rss_feed(vault_root: &Path, feed_id: &str) -> Result<RssState, ReaderError> {
    let mut state = load_store(vault_root)?;
    let feed_url = state
        .feeds
        .iter()
        .find(|f| f.id == feed_id)
        .map(|f| f.url.clone())
        .ok_or_else(|| ReaderError::NotFound(feed_id.to_string()))?;

    match fetch_and_parse_feed(&feed_url).await {
        Ok(parsed) => {
            merge_parsed_feed_into_state(&mut state, feed_id, parsed, None);
        }
        Err(e) => {
            if let Some(f) = state.feeds.iter_mut().find(|f| f.id == feed_id) {
                f.last_error = Some(e.to_string());
                f.last_fetched_unix = now_unix();
            }
        }
    }
    save_store(vault_root, &mut state)?;
    Ok(state)
}

pub async fn refresh_all_rss_feeds(vault_root: &Path) -> Result<RssState, ReaderError> {
    let mut state = load_store(vault_root)?;
    let targets: Vec<(String, String)> = state
        .feeds
        .iter()
        .map(|f| (f.id.clone(), f.url.clone()))
        .collect();

    // Limit concurrency to avoid overwhelming servers or hitting rate limits on large feed lists
    let semaphore = Arc::new(tokio::sync::Semaphore::new(6));
    let mut handles = Vec::new();
    for (id, url) in targets {
        let sem = Arc::clone(&semaphore);
        handles.push(tokio::spawn(async move {
            let _permit = sem.acquire_owned().await;
            let res = fetch_and_parse_feed(&url).await;
            (id, res)
        }));
    }

    for h in handles {
        if let Ok((id, res)) = h.await {
            match res {
                Ok(parsed) => merge_parsed_feed_into_state(&mut state, &id, parsed, None),
                Err(e) => {
                    if let Some(f) = state.feeds.iter_mut().find(|f| f.id == id) {
                        f.last_error = Some(e.to_string());
                        f.last_fetched_unix = now_unix();
                    }
                }
            }
        }
    }

    save_store(vault_root, &mut state)?;
    Ok(state)
}

pub fn unsubscribe_rss_feed(vault_root: &Path, feed_id: &str) -> Result<RssState, ReaderError> {
    let mut state = load_store(vault_root)?;
    state.feeds.retain(|f| f.id != feed_id);
    state.items.retain(|i| i.feed_id != feed_id);
    save_store(vault_root, &mut state)?;
    Ok(state)
}

pub fn mark_rss_read(
    vault_root: &Path,
    item_id: Option<&str>,
    feed_id: Option<&str>,
    read: bool,
) -> Result<RssState, ReaderError> {
    let mut state = load_store(vault_root)?;
    for item in &mut state.items {
        if let Some(target_item) = item_id {
            if item.id == target_item {
                item.is_read = read;
            }
        } else if let Some(target_feed) = feed_id {
            if item.feed_id == target_feed {
                item.is_read = read;
            }
        } else {
            item.is_read = read;
        }
    }
    save_store(vault_root, &mut state)?;
    Ok(state)
}

pub fn set_rss_starred(
    vault_root: &Path,
    item_id: &str,
    starred: bool,
) -> Result<RssState, ReaderError> {
    let mut state = load_store(vault_root)?;
    for item in &mut state.items {
        if item.id == item_id {
            item.is_starred = starred;
        }
    }
    save_store(vault_root, &mut state)?;
    Ok(state)
}

/// Rename a subscribed RSS feed and/or update its category folder.
pub fn update_rss_feed(
    vault_root: &Path,
    feed_id: &str,
    title: Option<&str>,
    category: Option<Option<&str>>,
) -> Result<RssState, ReaderError> {
    let mut state = load_store(vault_root)?;
    let mut new_title_applied: Option<String> = None;
    {
        let feed = state
            .feeds
            .iter_mut()
            .find(|f| f.id == feed_id)
            .ok_or_else(|| ReaderError::NotFound(feed_id.to_string()))?;
        if let Some(t) = title.map(str::trim).filter(|s| !s.is_empty()) {
            feed.title = t.to_string();
            new_title_applied = Some(t.to_string());
        }
        if let Some(cat_opt) = category {
            feed.category = cat_opt
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string());
        }
    }
    if let Some(nt) = new_title_applied {
        for item in &mut state.items {
            if item.feed_id == feed_id {
                item.feed_title = nt.clone();
            }
        }
    }
    save_store(vault_root, &mut state)?;
    Ok(state)
}

/// Extract `(title, xmlUrl, category)` entries from an OPML 1.0/2.0 document.
pub fn parse_opml_outlines(opml_xml: &str) -> Vec<(String, String, Option<String>)> {
    let mut out = Vec::new();
    let mut reader = XmlReader::from_str(opml_xml);
    reader.config_mut().trim_text(true);
    reader.config_mut().check_end_names = false;
    let mut buf = Vec::new();
    let mut cat_stack: Vec<String> = Vec::new();

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(e)) => {
                if local_name(e.name().as_ref()) == "outline" {
                    let (title, xml_url) = extract_opml_attrs(&e);
                    if let Some(u) = xml_url {
                        out.push((title, u, cat_stack.last().cloned()));
                        cat_stack.push(String::new());
                    } else {
                        cat_stack.push(title);
                    }
                }
            }
            Ok(Event::Empty(e)) => {
                if local_name(e.name().as_ref()) == "outline" {
                    let (title, xml_url) = extract_opml_attrs(&e);
                    if let Some(u) = xml_url {
                        let cat = cat_stack.iter().rev().find(|s| !s.is_empty()).cloned();
                        out.push((title, u, cat));
                    }
                }
            }
            Ok(Event::End(e)) => {
                if local_name(e.name().as_ref()) == "outline" {
                    cat_stack.pop();
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }
    out
}

fn extract_opml_attrs(e: &quick_xml::events::BytesStart<'_>) -> (String, Option<String>) {
    let mut title = String::new();
    let mut text = String::new();
    let mut xml_url = None;
    for attr in e.attributes().flatten() {
        let k = local_name(attr.key.as_ref());
        if let Ok(v) = attr.unescape_value() {
            match k.as_str() {
                "title" => title = v.trim().to_string(),
                "text" => text = v.trim().to_string(),
                "xmlurl" => {
                    let u = v.trim().to_string();
                    if u.starts_with("http://") || u.starts_with("https://") {
                        xml_url = Some(u);
                    }
                }
                _ => {}
            }
        }
    }
    let label = if !title.is_empty() { title } else { text };
    (label, xml_url)
}

pub async fn import_opml_feeds(vault_root: &Path, opml_xml: &str) -> Result<RssState, ReaderError> {
    let outlines = parse_opml_outlines(opml_xml);
    if outlines.is_empty() {
        return Err(ReaderError::InvalidFeed(
            "OPML 文件中未找到任何有效的订阅源链接".to_string(),
        ));
    }

    let mut state = load_store(vault_root)?;
    let existing_urls: HashSet<String> = state
        .feeds
        .iter()
        .map(|f| f.url.to_ascii_lowercase())
        .collect();

    let mut to_add = Vec::new();
    for (title, url, cat) in outlines {
        if !existing_urls.contains(&url.to_ascii_lowercase()) {
            let id = format!("feed-{}", Uuid::new_v4().simple());
            state.feeds.push(RssFeed {
                id: id.clone(),
                url: url.clone(),
                title: if title.is_empty() { url.clone() } else { title },
                site_url: None,
                description: None,
                category: cat.clone(),
                last_fetched_unix: 0,
                last_error: None,
                unread_count: 0,
            });
            to_add.push((id, url, cat));
        }
    }
    save_store(vault_root, &mut state)?;

    // Fetch up to 12 newly imported feeds immediately
    let mut handles = Vec::new();
    for (id, url, cat) in to_add.into_iter().take(12) {
        handles.push(tokio::spawn(async move {
            let res = fetch_and_parse_feed(&url).await;
            (id, cat, res)
        }));
    }
    for h in handles {
        if let Ok((id, cat, res)) = h.await {
            match res {
                Ok(parsed) => merge_parsed_feed_into_state(&mut state, &id, parsed, cat),
                Err(e) => {
                    if let Some(f) = state.feeds.iter_mut().find(|f| f.id == id) {
                        f.last_error = Some(e.to_string());
                    }
                }
            }
        }
    }

    save_store(vault_root, &mut state)?;
    Ok(state)
}

pub fn export_opml_feeds(vault_root: &Path) -> Result<String, ReaderError> {
    let state = load_store(vault_root)?;
    let mut xml = String::from(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<opml version=\"2.0\">\n  <head>\n    <title>DocRun RSS Subscriptions</title>\n  </head>\n  <body>\n",
    );
    let mut uncategorized: Vec<&RssFeed> = Vec::new();
    let mut grouped: BTreeMap<String, Vec<&RssFeed>> = BTreeMap::new();
    for f in &state.feeds {
        if let Some(cat) = f
            .category
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            grouped.entry(cat.to_string()).or_default().push(f);
        } else {
            uncategorized.push(f);
        }
    }

    let push_feed_outline = |buf: &mut String, indent: &str, f: &RssFeed| {
        let esc_title = xml_escape(&f.title);
        let esc_url = xml_escape(&f.url);
        let site_attr = f
            .site_url
            .as_deref()
            .map(|u| format!(" htmlUrl=\"{}\"", xml_escape(u)))
            .unwrap_or_default();
        buf.push_str(&format!(
            "{indent}<outline type=\"rss\" text=\"{esc_title}\" title=\"{esc_title}\" xmlUrl=\"{esc_url}\"{site_attr} />\n"
        ));
    };

    for (cat, feeds) in grouped {
        let esc_cat = xml_escape(&cat);
        xml.push_str(&format!(
            "    <outline text=\"{esc_cat}\" title=\"{esc_cat}\">\n"
        ));
        for f in feeds {
            push_feed_outline(&mut xml, "      ", f);
        }
        xml.push_str("    </outline>\n");
    }
    for f in uncategorized {
        push_feed_outline(&mut xml, "    ", f);
    }
    xml.push_str("  </body>\n</opml>\n");
    Ok(xml)
}

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_rss2_and_atom1_and_discovery() {
        let rss2 = r#"<?xml version="1.0" encoding="UTF-8"?>
        <rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/">
          <channel>
            <title>技术周刊</title>
            <link>https://example.com</link>
            <description>每周精选文章</description>
            <item>
              <title><![CDATA[Rust 异步实战指南]]></title>
              <link>https://example.com/rust-async</link>
              <guid>post-1</guid>
              <pubDate>Thu, 17 Dec 2026 08:00:00 +0800</pubDate>
              <description>简介</description>
              <content:encoded><![CDATA[<p>这是一篇完整的 <b>Rust</b> 异步技术长文，内容非常详细。</p>]]></content:encoded>
            </item>
          </channel>
        </rss>"#;

        let parsed = parse_feed_xml(rss2, "https://example.com/feed.xml").unwrap();
        assert_eq!(parsed.title, "技术周刊");
        assert_eq!(parsed.entries.len(), 1);
        assert_eq!(parsed.entries[0].title, "Rust 异步实战指南");
        assert!(parsed.entries[0].published_unix > 1_700_000_000);
        assert!(parsed.entries[0]
            .content_html
            .as_deref()
            .unwrap()
            .contains("<b>Rust</b>"));

        let atom = r#"<?xml version="1.0" encoding="utf-8"?>
        <feed xmlns="http://www.w3.org/2005/Atom">
          <title>Rust Blog</title>
          <link href="https://blog.rust-lang.org/" rel="alternate"/>
          <entry>
            <title>Announcing Rust 1.90</title>
            <link href="/2026/12/17/rust.html" rel="alternate"/>
            <id>urn:rust:190</id>
            <updated>2026-12-17T06:30:00Z</updated>
            <author><name>Rust Team</name></author>
            <summary>Release highlights.</summary>
          </entry>
        </feed>"#;

        let atom_parsed = parse_feed_xml(atom, "https://blog.rust-lang.org/feed.xml").unwrap();
        assert_eq!(atom_parsed.title, "Rust Blog");
        assert_eq!(atom_parsed.entries.len(), 1);
        assert_eq!(
            atom_parsed.entries[0].link,
            "https://blog.rust-lang.org/2026/12/17/rust.html"
        );
        assert_eq!(atom_parsed.entries[0].author.as_deref(), Some("Rust Team"));

        let html = r#"<html><head><link rel="alternate" type="application/rss+xml" title="RSS" href="/rss.xml"></head></html>"#;
        assert_eq!(
            discover_feed_url_from_html(html, "https://notes.dev/blog/"),
            Some("https://notes.dev/rss.xml".to_string())
        );
    }

    #[test]
    fn test_opml_parse_and_store_roundtrip() {
        let opml = r#"<opml version="2.0"><body>
          <outline text="Tech">
            <outline type="rss" text="阮一峰" xmlUrl="https://www.ruanyifeng.com/blog/atom.xml"/>
          </outline>
        </body></opml>"#;
        let outlines = parse_opml_outlines(opml);
        assert_eq!(outlines.len(), 1);
        assert_eq!(outlines[0].0, "阮一峰");
        assert_eq!(outlines[0].2.as_deref(), Some("Tech"));

        let tmp = tempfile::TempDir::new().unwrap();
        let mut st = RssState::default();
        let parsed = ParsedFeed {
            feed_url: "https://example.com/rss".into(),
            title: "示例源".into(),
            site_url: Some("https://example.com".into()),
            description: None,
            entries: vec![ParsedFeedEntry {
                guid: "g1".into(),
                title: "文章一".into(),
                link: "https://example.com/1".into(),
                author: None,
                published: None,
                published_unix: 1_700_000_000,
                summary: "摘要".into(),
                content_html: None,
            }],
        };
        merge_parsed_feed_into_state(&mut st, "f1", parsed, None);
        save_store(tmp.path(), &mut st).unwrap();

        let loaded = list_rss_state(tmp.path()).unwrap();
        assert_eq!(loaded.feeds[0].unread_count, 1);
        let item_id = loaded.items[0].id.clone();

        let marked = mark_rss_read(tmp.path(), Some(&item_id), None, true).unwrap();
        assert_eq!(marked.feeds[0].unread_count, 0);

        let starred = set_rss_starred(tmp.path(), &item_id, true).unwrap();
        assert!(starred.items[0].is_starred);

        // Verify category grouping is preserved when exporting OPML
        let mut categorized = load_store(tmp.path()).unwrap();
        categorized.feeds[0].category = Some("Tech".to_string());
        save_store(tmp.path(), &mut categorized).unwrap();

        let exported = export_opml_feeds(tmp.path()).unwrap();
        assert!(exported.contains("https://example.com/rss"));
        assert!(exported.contains("<outline text=\"Tech\""));
        let reparsed = parse_opml_outlines(&exported);
        assert_eq!(reparsed.len(), 1);
        assert_eq!(reparsed[0].2.as_deref(), Some("Tech"));

        // Verify feed rename & category editing updates both feed and item titles
        let updated = update_rss_feed(tmp.path(), "f1", Some("精选技术源"), Some(Some("编程"))).unwrap();
        assert_eq!(updated.feeds[0].title, "精选技术源");
        assert_eq!(updated.feeds[0].category.as_deref(), Some("编程"));
        assert_eq!(updated.items[0].feed_title, "精选技术源");

        // Clearing category to None
        let cleared = update_rss_feed(tmp.path(), "f1", None, Some(None)).unwrap();
        assert_eq!(cleared.feeds[0].category, None);
    }

    #[test]
    fn test_decode_feed_bytes_gb2312_and_utf8_bom() {
        // GB2312 XML prolog (like ZOL RSS) with generic application/xml header
        let xml_utf8 = "<?xml version=\"1.0\" encoding=\"gb2312\"?><rss version=\"2.0\"><channel><title>中关村在线新闻</title><item><title>科技快讯</title><link>https://news.zol.com.cn/1.html</link><pubDate>2026-12-23 10:20:18</pubDate></item></channel></rss>";
        let (gb_bytes, _, _) = encoding_rs::GB18030.encode(xml_utf8);
        let decoded = decode_feed_bytes(&gb_bytes, Some("application/xml"));
        let parsed = parse_feed_xml(&decoded, "https://rss.zol.com.cn/news.xml").unwrap();
        assert_eq!(parsed.title, "中关村在线新闻");
        assert_eq!(parsed.entries.len(), 1);
        assert_eq!(parsed.entries[0].title, "科技快讯");
        assert!(parsed.entries[0].published_unix > 1_700_000_000);

        // UTF-8 BOM (like cnblogs Atom)
        let mut bom_bytes = vec![0xEF, 0xBB, 0xBF];
        bom_bytes.extend_from_slice(
            r#"<?xml version="1.0" encoding="utf-8"?><feed xmlns="http://www.w3.org/2005/Atom"><title>博客园</title></feed>"#.as_bytes(),
        );
        let bom_decoded = decode_feed_bytes(&bom_bytes, Some("application/xml"));
        let atom = parse_feed_xml(&bom_decoded, "https://feed.cnblogs.com/blog/sitehome/rss").unwrap();
        assert_eq!(atom.title, "博客园");
    }
}
