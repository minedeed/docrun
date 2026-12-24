use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use hmac::Hmac;
use pbkdf2::pbkdf2;
use sha2::Sha256;
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::Path;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use docrun_reader::{
    EbookAnnotation, EbookAnnotationsState, EbookBookmark, EbookProgressState,
    HighlightAnnotation, RssFeed, RssItem, RssState, SavedArticle,
};
use docrun_vault::{clean_orphan_assets, find_orphan_assets, move_to_trash, record_note_revision};
use serde::{Deserialize, Serialize};

/// Conflict resolution strategy when both local and remote copies differ.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum SyncConflictStrategy {
    /// Default: compare file modification timestamps (`local_mtime` vs remote mtime).
    /// The newer file wins automatically; the superseded Markdown note is safely
    /// archived into local `.docrun/history/` so zero conflict clutter is created
    /// and nothing is permanently lost.
    #[default]
    NewestWins,
    /// Conservative mode: preserve a `.baidu-conflict-<ts>` / `.conflict-<ts>` copy
    /// alongside the local note (machine-generated `.docrun/` JSON metadata still
    /// resolves via `NewestWins`).
    KeepConflict,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TimestampWinner {
    Local,
    Remote,
}

/// Decide which side holds the newer version based on Unix modification timestamps (seconds).
/// Ties (or missing remote timestamp `0`) keep the local version to avoid surprising overwrites.
pub fn decide_timestamp_winner(local_mtime: u64, remote_mtime: u64) -> TimestampWinner {
    if remote_mtime > local_mtime {
        TimestampWinner::Remote
    } else {
        TimestampWinner::Local
    }
}

/// Detect legacy conflict copies (e.g. `note.baidu-conflict-1797850000.md`, `note.conflict-1797850000.md`)
/// so sync does not re-upload and replicate them across devices.
pub fn is_conflict_copy_path(rel: &str) -> bool {
    let filename = rel.rsplit('/').next().unwrap_or(rel);
    for marker in [".baidu-conflict-", ".s3-conflict-", ".conflict-"] {
        if let Some(pos) = filename.find(marker) {
            let after = &filename[pos + marker.len()..];
            let digits = after.split('.').next().unwrap_or("");
            if digits.len() >= 8 && digits.chars().all(|c| c.is_ascii_digit()) {
                return true;
            }
        }
    }
    false
}

/// Machine-generated metadata files under `.docrun/` (RSS cache, ebook progress/annotations, etc.)
/// should always resolve cleanly by smart JSON merge or newest timestamp rather than generating `.conflict-*.json` clutter.
pub fn is_auto_merge_metadata_path(rel: &str) -> bool {
    rel.starts_with(".docrun/") && rel.to_ascii_lowercase().ends_with(".json")
}

/// Unified authoritative filter deciding which vault-relative POSIX paths participate in
/// cloud sync and cloud backup across Baidu Netdisk, S3/R2, and WebDAV.
pub fn should_sync_rel_path(rel: &str, sync_ebook_files: bool) -> bool {
    if rel.is_empty() || is_conflict_copy_path(rel) {
        return false;
    }
    let filename = rel.rsplit('/').next().unwrap_or(rel);
    if filename.ends_with(".tmp") || filename.contains(".docrun.tmp.") {
        return false;
    }

    if rel == ".git"
        || rel.starts_with(".git/")
        || rel.starts_with(".docrun/backups/")
        || rel.starts_with(".docrun/trash/")
        || rel.starts_with(".docrun/history/")
        || rel.starts_with(".docrun/reader/images/")
        || rel == ".docrun/index.db"
        || rel == ".docrun/index.db-wal"
        || rel == ".docrun/index.db-shm"
        || rel == ".docrun/index.sqlite"
        || rel == ".docrun/index.sqlite-wal"
        || rel == ".docrun/index.sqlite-shm"
        || rel == ".docrun/webdav_sync_state.json"
        || rel == ".docrun/webdav_backup_state.json"
        || rel == ".docrun/baidu_pan_sync_state.json"
        || rel == ".docrun/baidu_pan_backup_state.json"
        || rel == ".docrun/s3_sync_state.json"
        || rel == ".docrun/s3_backup_state.json"
    {
        return false;
    }

    // Native bookshelf: `.docrun/books/<book_id>/...`
    if let Some(rest) = rel.strip_prefix(".docrun/books/") {
        if rest.starts_with('.') || rest.contains("/.") {
            return false;
        }
        // Always sync reading progress & bookmarks/annotations
        if rest.ends_with("/progress.json") || rest.ends_with("/annotations.json") {
            return true;
        }
        // Full book sync (manifest, cover, source binary, extracted chapters for TXT/AZW3/MOBI)
        if !sync_ebook_files {
            return false;
        }
        return rest.ends_with("/manifest.json")
            || rest.ends_with("/cover.jpg")
            || rest.ends_with("/cover.jpeg")
            || rest.ends_with("/cover.png")
            || rest.ends_with("/cover.webp")
            || rest.ends_with("/source.epub")
            || rest.ends_with("/source.azw3")
            || rest.ends_with("/source.mobi")
            || rest.ends_with("/source.txt")
            || rest.ends_with("/source.cbz")
            || rest.ends_with("/source.pdf")
            || (rest.contains("/chapters/") && rest.ends_with(".html"));
    }

    // Reader RSS subscriptions, saved clean web articles, and article highlights
    if let Some(rest) = rel.strip_prefix(".docrun/reader/") {
        if rest.starts_with("images/") || rest.starts_with('.') || rest.contains("/.") {
            return false;
        }
        return rest == "rss_feeds.json"
            || rest == "articles.json"
            || (!rest.contains('/') && (rest.ends_with(".html") || rest.ends_with(".highlights.json")));
    }

    // Custom language runners
    if rel.starts_with(".docrun/runners/") && rel.ends_with(".toml") {
        return true;
    }

    if rel.starts_with(".docrun/") {
        return false;
    }

    // Exclude any other hidden dot-files / dot-folders in the vault
    if rel.split('/').any(|seg| seg.starts_with('.')) {
        return false;
    }

    true
}

/// Guard against downloading orphan `progress.json` / `annotations.json` for books that do not
/// exist locally when `sync_ebook_files` is turned off.
pub fn should_download_book_rel_path(vault_root: &Path, rel: &str, sync_ebook_files: bool) -> bool {
    if sync_ebook_files {
        return true;
    }
    let Some(rest) = rel.strip_prefix(".docrun/books/") else {
        return true;
    };
    let Some((book_id, _)) = rest.split_once('/') else {
        return false;
    };
    vault_root
        .join(".docrun")
        .join("books")
        .join(book_id)
        .join("manifest.json")
        .is_file()
}

/// 3-way sync action decided per file using `(local, remote, previous_baseline)`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ThreeWayAction {
    Skip,
    UploadLocal,
    DownloadRemote,
    DeleteLocal,
    DeleteRemote,
    ResolveDiverged,
}

/// Safety guard: if a previously populated remote root suddenly reports 0 files while all
/// previously synced files (3+) still exist locally, refuse to mass-delete the local vault.
pub fn should_guard_remote_wipe(
    remote_count: usize,
    scoped_prev_count: usize,
    local_matching_prev_count: usize,
) -> bool {
    remote_count == 0 && scoped_prev_count >= 3 && local_matching_prev_count == scoped_prev_count
}

/// Pure 3-way decision function for a single path.
pub fn decide_three_way_action(
    has_local: bool,
    has_remote: bool,
    has_prev: bool,
    local_changed: bool,
    remote_changed: bool,
    guard_remote_wipe: bool,
) -> ThreeWayAction {
    match (has_local, has_remote) {
        (true, false) => {
            if has_prev && !guard_remote_wipe {
                if local_changed {
                    // Deleted on another device, but edited locally: preserve local edit
                    ThreeWayAction::UploadLocal
                } else {
                    // Deleted on another device and untouched locally: propagate deletion
                    ThreeWayAction::DeleteLocal
                }
            } else {
                ThreeWayAction::UploadLocal
            }
        }
        (false, true) => {
            if has_prev {
                if remote_changed {
                    // Deleted locally, but edited on another device: restore remote edit
                    ThreeWayAction::DownloadRemote
                } else {
                    // Deleted/renamed locally and untouched remotely: propagate deletion
                    ThreeWayAction::DeleteRemote
                }
            } else {
                ThreeWayAction::DownloadRemote
            }
        }
        (true, true) => match (local_changed, remote_changed) {
            (false, false) => ThreeWayAction::Skip,
            (true, false) => ThreeWayAction::UploadLocal,
            (false, true) => ThreeWayAction::DownloadRemote,
            (true, true) => ThreeWayAction::ResolveDiverged,
        },
        (false, false) => ThreeWayAction::Skip,
    }
}

/// Safely remove a locally synced file whose cloud counterpart was deleted on another device.
/// Markdown notes are moved to `.docrun/trash/` (recoverable via Recycle Bin); internal/asset
/// files are deleted directly and now-empty subdirectories are pruned cleanly.
pub fn safe_delete_local_synced_file(vault_root: &Path, rel: &str) -> Result<bool, String> {
    let full = vault_root.join(rel);
    if !full.is_file() {
        return Ok(false);
    }

    if !rel.starts_with(".docrun/") && rel.to_ascii_lowercase().ends_with(".md") {
        move_to_trash(vault_root, rel)
            .map_err(|e| format!("将远端已删除的笔记移入回收站失败 ({rel}): {e}"))?;
    } else {
        fs::remove_file(&full).map_err(|e| format!("删除本地同步文件失败 ({rel}): {e}"))?;
    }

    // Prune empty parent directories safely without touching protected roots
    let protected: [&Path; 6] = [
        vault_root,
        &vault_root.join(".docrun"),
        &vault_root.join(".docrun/books"),
        &vault_root.join(".docrun/reader"),
        &vault_root.join(".docrun/runners"),
        &vault_root.join("assets"),
    ];
    let mut cur = full.parent().map(|p| p.to_path_buf());
    while let Some(dir) = cur {
        if protected.iter().any(|p| *p == dir.as_path()) || !dir.starts_with(vault_root) {
            break;
        }
        let is_empty = fs::read_dir(&dir)
            .map(|mut it| it.next().is_none())
            .unwrap_or(false);
        if !is_empty {
            break;
        }
        if fs::remove_dir(&dir).is_err() {
            break;
        }
        cur = dir.parent().map(|p| p.to_path_buf());
    }

    Ok(true)
}

/// Smart semantic JSON merge for multi-device DocRun state files under `.docrun/` so concurrent
/// reading/subscribing/annotating on two devices merges cleanly without losing either side's state.
pub fn merge_docrun_metadata_json(
    rel: &str,
    local_bytes: &[u8],
    remote_bytes: &[u8],
) -> Option<Vec<u8>> {
    if rel == ".docrun/reader/rss_feeds.json" {
        return merge_rss_state_json(local_bytes, remote_bytes);
    }
    if rel.starts_with(".docrun/books/") && rel.ends_with("/progress.json") {
        return merge_ebook_progress_json(local_bytes, remote_bytes);
    }
    if rel.starts_with(".docrun/books/") && rel.ends_with("/annotations.json") {
        return merge_ebook_annotations_json(local_bytes, remote_bytes);
    }
    if rel == ".docrun/reader/articles.json" {
        return merge_saved_articles_json(local_bytes, remote_bytes);
    }
    if rel.starts_with(".docrun/reader/") && rel.ends_with(".highlights.json") {
        return merge_article_highlights_json(local_bytes, remote_bytes);
    }
    None
}

fn norm_url_key(url: &str) -> String {
    url.trim().trim_end_matches('/').to_ascii_lowercase()
}

fn merge_rss_state_json(local_bytes: &[u8], remote_bytes: &[u8]) -> Option<Vec<u8>> {
    let local: RssState = serde_json::from_slice(local_bytes).ok()?;
    let remote: RssState = serde_json::from_slice(remote_bytes).ok()?;

    // 1. Merge feeds by normalized feed URL (remapping duplicate IDs for the same feed URL)
    let mut feed_by_url: BTreeMap<String, RssFeed> = BTreeMap::new();
    let mut id_remap: HashMap<String, String> = HashMap::new();

    for feed in local.feeds.into_iter().chain(remote.feeds.into_iter()) {
        let url_key = norm_url_key(&feed.url);
        let key = if url_key.is_empty() {
            feed.id.clone()
        } else {
            url_key
        };
        if let Some(existing) = feed_by_url.get_mut(&key) {
            let canonical_id = existing.id.clone();
            if feed.id != canonical_id {
                id_remap.insert(feed.id.clone(), canonical_id.clone());
            }
            if feed.last_fetched_unix > existing.last_fetched_unix {
                let kept_category = feed.category.or_else(|| existing.category.clone());
                let kept_title = if feed.title.trim().is_empty() {
                    existing.title.clone()
                } else {
                    feed.title
                };
                existing.title = kept_title;
                existing.site_url = feed.site_url.or_else(|| existing.site_url.clone());
                existing.description = feed.description.or_else(|| existing.description.clone());
                existing.category = kept_category;
                existing.last_fetched_unix = feed.last_fetched_unix;
                existing.last_error = feed.last_error;
            } else if existing.category.is_none() && feed.category.is_some() {
                existing.category = feed.category;
            }
        } else {
            id_remap.insert(feed.id.clone(), feed.id.clone());
            feed_by_url.insert(key, feed);
        }
    }

    let valid_feed_ids: HashMap<String, String> = feed_by_url
        .values()
        .map(|f| (f.id.clone(), f.title.clone()))
        .collect();

    // 2. Merge items by (canonical_feed_id, normalized_link_or_id), OR-ing is_read & is_starred
    let mut items_map: HashMap<(String, String), RssItem> = HashMap::new();
    for mut item in local.items.into_iter().chain(remote.items.into_iter()) {
        let canonical_feed_id = id_remap
            .get(&item.feed_id)
            .cloned()
            .unwrap_or_else(|| item.feed_id.clone());
        if !valid_feed_ids.contains_key(&canonical_feed_id) {
            continue;
        }
        item.feed_id = canonical_feed_id.clone();
        if let Some(ft) = valid_feed_ids.get(&canonical_feed_id) {
            if item.feed_title.trim().is_empty() {
                item.feed_title = ft.clone();
            }
        }
        let dedup = if !item.link.trim().is_empty() {
            norm_url_key(&item.link)
        } else {
            item.id.clone()
        };
        let key = (canonical_feed_id, dedup);
        if let Some(existing) = items_map.get_mut(&key) {
            existing.is_read = existing.is_read || item.is_read;
            existing.is_starred = existing.is_starred || item.is_starred;
            if item.published_unix > existing.published_unix {
                existing.published_unix = item.published_unix;
                if item.published.is_some() {
                    existing.published = item.published;
                }
            }
            let new_html_len = item.content_html.as_deref().map(str::len).unwrap_or(0);
            let old_html_len = existing.content_html.as_deref().map(str::len).unwrap_or(0);
            if new_html_len > old_html_len {
                existing.content_html = item.content_html;
            }
            if item.summary.len() > existing.summary.len() {
                existing.summary = item.summary;
            }
        } else {
            items_map.insert(key, item);
        }
    }

    let mut all_items: Vec<RssItem> = items_map.into_values().collect();
    all_items.sort_by(|a, b| {
        b.published_unix
            .cmp(&a.published_unix)
            .then_with(|| a.title.cmp(&b.title))
    });

    // Cap per-feed items to 120 (always keeping starred items)
    let mut per_feed_count: HashMap<String, usize> = HashMap::new();
    let mut kept_items = Vec::with_capacity(all_items.len());
    for item in all_items {
        let c = per_feed_count.entry(item.feed_id.clone()).or_insert(0);
        if item.is_starred || *c < 120 {
            *c += 1;
            kept_items.push(item);
        }
    }

    let mut unread_counts: HashMap<String, usize> = HashMap::new();
    for item in &kept_items {
        if !item.is_read {
            *unread_counts.entry(item.feed_id.clone()).or_insert(0) += 1;
        }
    }

    let mut feeds: Vec<RssFeed> = feed_by_url
        .into_values()
        .map(|mut f| {
            f.unread_count = unread_counts.get(&f.id).copied().unwrap_or(0);
            f
        })
        .collect();
    feeds.sort_by(|a, b| a.title.cmp(&b.title).then_with(|| a.url.cmp(&b.url)));

    let merged = RssState {
        feeds,
        items: kept_items,
    };
    serde_json::to_vec_pretty(&merged).ok()
}

fn merge_ebook_progress_json(local_bytes: &[u8], remote_bytes: &[u8]) -> Option<Vec<u8>> {
    let local: EbookProgressState = serde_json::from_slice(local_bytes).ok()?;
    let remote: EbookProgressState = serde_json::from_slice(remote_bytes).ok()?;

    let mut winner = if remote.last_read_unix > local.last_read_unix {
        remote.clone()
    } else if local.last_read_unix > remote.last_read_unix {
        local.clone()
    } else if (remote.current_chapter, (remote.current_progress * 10000.0) as i64)
        > (local.current_chapter, (local.current_progress * 10000.0) as i64)
    {
        remote.clone()
    } else {
        local.clone()
    };
    winner.reading_secs = local.reading_secs.max(remote.reading_secs);
    serde_json::to_vec(&winner).ok()
}

fn merge_ebook_annotations_json(local_bytes: &[u8], remote_bytes: &[u8]) -> Option<Vec<u8>> {
    let local: EbookAnnotationsState = serde_json::from_slice(local_bytes).ok()?;
    let remote: EbookAnnotationsState = serde_json::from_slice(remote_bytes).ok()?;

    let mut bm_map: HashMap<String, EbookBookmark> = HashMap::new();
    for bm in local.bookmarks.into_iter().chain(remote.bookmarks.into_iter()) {
        let key = if bm.id.trim().is_empty() {
            format!("{}:{}", bm.chapter_index, bm.excerpt)
        } else {
            bm.id.clone()
        };
        bm_map
            .entry(key)
            .and_modify(|e| {
                if bm.created_at_unix > e.created_at_unix {
                    *e = bm.clone();
                }
            })
            .or_insert(bm);
    }
    let mut bookmarks: Vec<EbookBookmark> = bm_map.into_values().collect();
    bookmarks.sort_by(|a, b| {
        b.created_at_unix
            .cmp(&a.created_at_unix)
            .then_with(|| a.id.cmp(&b.id))
    });

    let mut an_map: HashMap<String, EbookAnnotation> = HashMap::new();
    for an in local.annotations.into_iter().chain(remote.annotations.into_iter()) {
        let key = if an.id.trim().is_empty() {
            format!("{}:{}", an.chapter_index, an.quote)
        } else {
            an.id.clone()
        };
        an_map
            .entry(key)
            .and_modify(|e| {
                if an.created_at_unix > e.created_at_unix
                    || (e.note.trim().is_empty() && !an.note.trim().is_empty())
                {
                    *e = an.clone();
                }
            })
            .or_insert(an);
    }
    let mut annotations: Vec<EbookAnnotation> = an_map.into_values().collect();
    annotations.sort_by(|a, b| {
        b.created_at_unix
            .cmp(&a.created_at_unix)
            .then_with(|| a.id.cmp(&b.id))
    });

    serde_json::to_vec_pretty(&EbookAnnotationsState {
        bookmarks,
        annotations,
    })
    .ok()
}

fn merge_saved_articles_json(local_bytes: &[u8], remote_bytes: &[u8]) -> Option<Vec<u8>> {
    let local: Vec<SavedArticle> = serde_json::from_slice(local_bytes).ok()?;
    let remote: Vec<SavedArticle> = serde_json::from_slice(remote_bytes).ok()?;

    let mut by_key: HashMap<String, SavedArticle> = HashMap::new();
    for art in local.into_iter().chain(remote.into_iter()) {
        let key = if !art.id.trim().is_empty() {
            art.id.clone()
        } else {
            norm_url_key(&art.source_url)
        };
        by_key
            .entry(key)
            .and_modify(|e| {
                if art.saved_at_unix > e.saved_at_unix {
                    *e = art.clone();
                }
            })
            .or_insert(art);
    }
    let mut merged: Vec<SavedArticle> = by_key.into_values().collect();
    merged.sort_by(|a, b| {
        b.saved_at_unix
            .cmp(&a.saved_at_unix)
            .then_with(|| a.id.cmp(&b.id))
    });
    serde_json::to_vec_pretty(&merged).ok()
}

fn merge_article_highlights_json(local_bytes: &[u8], remote_bytes: &[u8]) -> Option<Vec<u8>> {
    let local: Vec<HighlightAnnotation> = serde_json::from_slice(local_bytes).ok()?;
    let remote: Vec<HighlightAnnotation> = serde_json::from_slice(remote_bytes).ok()?;

    let mut by_id: HashMap<String, HighlightAnnotation> = HashMap::new();
    for hl in local.into_iter().chain(remote.into_iter()) {
        by_id
            .entry(hl.id.clone())
            .and_modify(|e| {
                if hl.created_at_unix > e.created_at_unix
                    || (e.note.is_none() && hl.note.is_some())
                {
                    *e = hl.clone();
                }
            })
            .or_insert(hl);
    }
    let mut merged: Vec<HighlightAnnotation> = by_id.into_values().collect();
    merged.sort_by(|a, b| {
        a.created_at_unix
            .cmp(&b.created_at_unix)
            .then_with(|| a.id.cmp(&b.id))
    });
    serde_json::to_vec_pretty(&merged).ok()
}

/// Set a downloaded file's filesystem `mtime` to match the remote timestamp (`unix_secs`),
/// preventing freshly downloaded files from looking "newer" than the original source.
/// Returns the resulting on-disk Unix mtime in seconds.
pub fn set_file_mtime_unix(path: &Path, unix_secs: u64) -> u64 {
    if unix_secs > 0 {
        if let Ok(file) = fs::OpenOptions::new().write(true).open(path) {
            let target_time = UNIX_EPOCH + Duration::from_secs(unix_secs);
            let _ = file.set_modified(target_time);
        }
    }
    fs::metadata(path)
        .ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(unix_secs)
}

/// Archive a superseded Markdown note version into `.docrun/history/` (visible in DocRun's
/// built-in Version History panel, never uploaded or shown as a conflict file in the Vault).
pub fn archive_overwritten_markdown(vault_root: &Path, rel: &str, bytes: &[u8]) -> bool {
    if rel.starts_with(".docrun/") || !rel.to_ascii_lowercase().ends_with(".md") {
        return false;
    }
    let Ok(text) = std::str::from_utf8(bytes) else {
        return false;
    };
    if text.is_empty() {
        return false;
    }
    matches!(record_note_revision(vault_root, rel, text, 0), Ok(Some(_)))
}

/// Parse an HTTP-date (`RFC 1123` / `IMF-fixdate`, e.g. `Mon, 21 Dec 2026 14:30:00 GMT`)
/// or ISO-8601 UTC timestamp (`2026-12-21T14:30:00Z`) into Unix epoch seconds.
pub fn parse_http_date_unix(raw: &str) -> Option<u64> {
    let s = raw.trim();
    if s.is_empty() {
        return None;
    }

    // ISO-8601 UTC: `YYYY-MM-DDTHH:MM:SSZ` or `YYYY-MM-DD HH:MM:SSZ` (with optional fractional secs)
    if s.len() >= 19
        && s.as_bytes().get(4) == Some(&b'-')
        && s.as_bytes().get(7) == Some(&b'-')
        && matches!(s.as_bytes().get(10), Some(b'T' | b't' | b' '))
    {
        let year: i64 = s.get(0..4)?.parse().ok()?;
        let month: u32 = s.get(5..7)?.parse().ok()?;
        let day: u32 = s.get(8..10)?.parse().ok()?;
        let hour: u32 = s.get(11..13)?.parse().ok()?;
        let min: u32 = s.get(14..16)?.parse().ok()?;
        let sec: u32 = s.get(17..19)?.parse().ok()?;
        return civil_utc_to_unix(year, month, day, hour, min, sec);
    }

    // RFC 1123 / IMF-fixdate: `Mon, 21 Dec 2026 14:30:00 GMT`
    // Also tolerates missing weekday (`21 Dec 2026 14:30:00 GMT`) or RFC 850 (`21-Dec-26 14:30:00 GMT`)
    let after_comma = s.split_once(',').map(|(_, r)| r.trim()).unwrap_or(s);
    let tokens: Vec<&str> = after_comma.split_whitespace().collect();
    if tokens.len() >= 4 {
        let day: u32 = tokens[0].parse().ok()?;
        let month = parse_month_abbr(tokens[1])?;
        let year: i64 = tokens[2].parse().ok()?;
        let (hour, min, sec) = parse_hms(tokens[3])?;
        return civil_utc_to_unix(year, month, day, hour, min, sec);
    }
    if tokens.len() >= 2 && tokens[0].contains('-') {
        let dparts: Vec<&str> = tokens[0].split('-').collect();
        if dparts.len() == 3 {
            let day: u32 = dparts[0].parse().ok()?;
            let month = parse_month_abbr(dparts[1])?;
            let raw_year: i64 = dparts[2].parse().ok()?;
            let year = if raw_year < 100 {
                if raw_year >= 70 { 1900 + raw_year } else { 2000 + raw_year }
            } else {
                raw_year
            };
            let (hour, min, sec) = parse_hms(tokens[1])?;
            return civil_utc_to_unix(year, month, day, hour, min, sec);
        }
    }

    None
}

fn parse_month_abbr(m: &str) -> Option<u32> {
    match m.to_ascii_lowercase().as_str() {
        "jan" => Some(1),
        "feb" => Some(2),
        "mar" => Some(3),
        "apr" => Some(4),
        "may" => Some(5),
        "jun" => Some(6),
        "jul" => Some(7),
        "aug" => Some(8),
        "sep" => Some(9),
        "oct" => Some(10),
        "nov" => Some(11),
        "dec" => Some(12),
        _ => None,
    }
}

fn parse_hms(hms: &str) -> Option<(u32, u32, u32)> {
    let mut parts = hms.split(':');
    let h: u32 = parts.next()?.parse().ok()?;
    let m: u32 = parts.next()?.parse().ok()?;
    let s: u32 = parts.next()?.parse().ok()?;
    Some((h, m, s))
}

/// Exact proleptic Gregorian calendar to Unix timestamp (Howard Hinnant algorithm).
fn civil_utc_to_unix(
    year: i64,
    month: u32,
    day: u32,
    hour: u32,
    min: u32,
    sec: u32,
) -> Option<u64> {
    if !(1970..=9999).contains(&year)
        || !(1..=12).contains(&month)
        || !(1..=31).contains(&day)
        || hour > 23
        || min > 59
        || sec > 60
    {
        return None;
    }
    let y = year - if month <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = (y - era * 400) as u64;
    let m = month as u64;
    let d = day as u64;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe as i64 - 719_468;
    if days < 0 {
        return None;
    }
    let secs = (days as u64)
        .checked_mul(86_400)?
        .checked_add((hour as u64) * 3600 + (min as u64) * 60 + (sec as u64))?;
    Some(secs)
}

/// Break a Unix epoch timestamp (UTC) into `(year, month, day, hour, min, sec)`.
pub fn unix_to_utc_parts(unix_secs: u64) -> (i64, u64, u64, u64, u64, u64) {
    let days = (unix_secs / 86_400) as i64;
    let secs_of_day = unix_secs % 86_400;
    let hour = secs_of_day / 3600;
    let min = (secs_of_day % 3600) / 60;
    let sec = secs_of_day % 60;

    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + if m <= 2 { 1 } else { 0 };
    (year, m, d, hour, min, sec)
}

/// Format a Unix epoch timestamp (UTC) as a sortable folder stamp `YYYYMMDD-HHMMSS`
/// for timestamped cloud backup snapshots.
pub fn format_utc_backup_stamp(unix_secs: u64) -> String {
    let (year, m, d, hour, min, sec) = unix_to_utc_parts(unix_secs);
    format!("{year:04}{m:02}{d:02}-{hour:02}{min:02}{sec:02}")
}

/// Summary of the post-sync orphan image/asset scan (runs ONLY after all remote/local notes are synced).
#[derive(Debug, Clone, Default)]
pub struct PostSyncOrphanSummary {
    /// Purely unreferenced orphan files detected (excluding trash-only & freshly pasted grace-window files).
    pub detected_count: usize,
    pub detected_bytes: u64,
    /// Relative paths cleaned locally when `auto_clean == true` (caller should also delete these remotely).
    pub cleaned_rel_paths: Vec<String>,
    pub cleaned_bytes: u64,
}

/// Format a byte count into a compact human-readable string (`512 B`, `42.5 KB`, `3.2 MB`).
pub fn format_compact_bytes(bytes: u64) -> String {
    if bytes < 1024 {
        format!("{bytes} B")
    } else if bytes < 1024 * 1024 {
        format!("{:.1} KB", (bytes as f64) / 1024.0)
    } else {
        format!("{:.2} MB", (bytes as f64) / (1024.0 * 1024.0))
    }
}

/// Scan vault for orphan images/assets AFTER a completed sync pass (so all notes from both sides exist locally).
/// - Always excludes files still referenced by `.docrun/trash/` (`in_trash_only == true`).
/// - Applies `min_age_secs` grace period so an in-flight screenshot paste is never falsely flagged or deleted.
/// - When `auto_clean == true`, removes those confirmed dead orphans locally and returns their paths so the
///   sync provider can immediately delete them from the cloud in the same sync pass.
pub fn evaluate_post_sync_orphans(
    vault_root: &Path,
    auto_clean: bool,
    min_age_secs: u64,
) -> PostSyncOrphanSummary {
    let Ok(orphans) = find_orphan_assets(vault_root) else {
        return PostSyncOrphanSummary::default();
    };
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);

    let candidates: Vec<_> = orphans
        .into_iter()
        .filter(|o| {
            !o.in_trash_only
                && (min_age_secs == 0
                    || o.modified_unix == 0
                    || now.saturating_sub(o.modified_unix) >= min_age_secs)
        })
        .collect();

    if candidates.is_empty() {
        return PostSyncOrphanSummary::default();
    }

    if !auto_clean {
        let detected_bytes: u64 = candidates.iter().map(|o| o.byte_size).sum();
        return PostSyncOrphanSummary {
            detected_count: candidates.len(),
            detected_bytes,
            cleaned_rel_paths: Vec::new(),
            cleaned_bytes: 0,
        };
    }

    let rels: Vec<String> = candidates.iter().map(|o| o.rel_path.clone()).collect();
    match clean_orphan_assets(vault_root, &rels) {
        Ok(res) => PostSyncOrphanSummary {
            detected_count: 0,
            detected_bytes: 0,
            cleaned_rel_paths: rels,
            cleaned_bytes: res.freed_bytes,
        },
        Err(_) => {
            let detected_bytes: u64 = candidates.iter().map(|o| o.byte_size).sum();
            PostSyncOrphanSummary {
                detected_count: candidates.len(),
                detected_bytes,
                cleaned_rel_paths: Vec::new(),
                cleaned_bytes: 0,
            }
        }
    }
}

/// Format a Unix epoch timestamp (UTC) as AWS SigV4 `(amz_date, date_stamp)`
/// e.g. `("20261221T143005Z", "20261221")`.
pub fn format_utc_amz_date_and_stamp(unix_secs: u64) -> (String, String) {
    let (year, m, d, hour, min, sec) = unix_to_utc_parts(unix_secs);
    let date_stamp = format!("{year:04}{m:02}{d:02}");
    let amz_date = format!("{date_stamp}T{hour:02}{min:02}{sec:02}Z");
    (amz_date, date_stamp)
}

#[cfg(test)]
mod tests {
    use super::*;
    use docrun_vault::list_note_history;

    #[test]
    fn test_conflict_copy_and_metadata_path_detection() {
        assert!(is_conflict_copy_path("note.baidu-conflict-1797850123.md"));
        assert!(is_conflict_copy_path("note.s3-conflict-1797850123.md"));
        assert!(is_conflict_copy_path("sub/doc.conflict-1797850123.md"));
        assert!(is_conflict_copy_path(
            ".docrun/reader/rss.baidu-conflict-1797850123.json"
        ));
        assert!(!is_conflict_copy_path("notes/conflict-resolution.md"));
        assert!(!is_conflict_copy_path("notes/2026-conflict.md"));

        assert!(is_auto_merge_metadata_path(".docrun/reader/rss.json"));
        assert!(is_auto_merge_metadata_path(
            ".docrun/reader/books/abc/progress.json"
        ));
        assert!(!is_auto_merge_metadata_path("notes/data.json"));
        assert!(!is_auto_merge_metadata_path("Welcome.md"));
    }

    #[test]
    fn test_timestamp_winner_and_http_date_parsing() {
        assert_eq!(decide_timestamp_winner(1000, 1005), TimestampWinner::Remote);
        assert_eq!(decide_timestamp_winner(1005, 1000), TimestampWinner::Local);
        assert_eq!(decide_timestamp_winner(1000, 1000), TimestampWinner::Local);
        assert_eq!(decide_timestamp_winner(1000, 0), TimestampWinner::Local);

        // Unix epoch & known UTC dates
        assert_eq!(parse_http_date_unix("Thu, 01 Jan 1970 00:00:00 GMT"), Some(0));
        assert_eq!(
            parse_http_date_unix("Sun, 06 Nov 1994 08:49:37 GMT"),
            Some(784_111_777)
        );
        assert_eq!(
            parse_http_date_unix("2026-12-21T14:30:00Z"),
            parse_http_date_unix("Mon, 21 Dec 2026 14:30:00 GMT")
        );
        assert_eq!(
            parse_http_date_unix("2024-02-29T12:00:00Z"),
            Some(1_709_208_000)
        );
        assert_eq!(format_utc_backup_stamp(1_709_208_000), "20240229-120000");
        assert_eq!(format_utc_backup_stamp(0), "19700101-000000");
        assert_eq!(parse_http_date_unix("not-a-date"), None);
    }

    #[test]
    fn test_set_file_mtime_and_archive_history() {
        let dir = std::env::temp_dir().join(format!(
            "docrun-sync-common-test-{}",
            uuid::Uuid::new_v4().simple()
        ));
        fs::create_dir_all(&dir).unwrap();
        let note = dir.join("demo.md");
        fs::write(&note, "# Old Version\nHello world").unwrap();

        let target_ts = 1_700_000_123u64;
        let actual_ts = set_file_mtime_unix(&note, target_ts);
        assert_eq!(actual_ts, target_ts);

        let archived =
            archive_overwritten_markdown(&dir, "demo.md", b"# Old Version\nHello world");
        assert!(archived);
        let hist = list_note_history(&dir, "demo.md").unwrap();
        assert_eq!(hist.len(), 1);
        assert!(hist[0].preview.contains("Old Version"));

        // Non-markdown metadata should not create markdown note history
        assert!(!archive_overwritten_markdown(
            &dir,
            ".docrun/reader/rss_feeds.json",
            b"{}"
        ));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_unified_should_sync_rel_path() {
        // Notes, assets, runners
        assert!(should_sync_rel_path("Welcome.md", false));
        assert!(should_sync_rel_path("notes/rust/async.md", false));
        assert!(should_sync_rel_path("assets/diagram.png", false));
        assert!(should_sync_rel_path(".docrun/runners/lua.toml", false));

        // Actual RSS, saved web articles & highlights paths
        assert!(should_sync_rel_path(".docrun/reader/rss_feeds.json", false));
        assert!(should_sync_rel_path(".docrun/reader/articles.json", false));
        assert!(should_sync_rel_path(".docrun/reader/abc-123.html", false));
        assert!(should_sync_rel_path(
            ".docrun/reader/abc-123.highlights.json",
            false
        ));
        assert!(!should_sync_rel_path(
            ".docrun/reader/images/cached.png",
            true
        ));

        // Actual bookshelf path (`.docrun/books/<id>/...`)
        assert!(should_sync_rel_path(
            ".docrun/books/book-1/progress.json",
            false
        ));
        assert!(should_sync_rel_path(
            ".docrun/books/book-1/annotations.json",
            false
        ));
        assert!(!should_sync_rel_path(
            ".docrun/books/book-1/manifest.json",
            false
        ));
        assert!(!should_sync_rel_path(
            ".docrun/books/book-1/source.epub",
            false
        ));
        assert!(should_sync_rel_path(
            ".docrun/books/book-1/manifest.json",
            true
        ));
        assert!(should_sync_rel_path(
            ".docrun/books/book-1/source.epub",
            true
        ));
        assert!(should_sync_rel_path(
            ".docrun/books/book-1/chapters/0001.html",
            true
        ));

        // Excluded caches, state files, conflict copies, temp files
        assert!(!should_sync_rel_path(".docrun/index.sqlite", true));
        assert!(!should_sync_rel_path(".docrun/baidu_pan_sync_state.json", true));
        assert!(!should_sync_rel_path(".docrun/s3_sync_state.json", true));
        assert!(!should_sync_rel_path(".docrun/webdav_sync_state.json", true));
        assert!(!should_sync_rel_path(".docrun/trash/abc/payload", true));
        assert!(!should_sync_rel_path(".docrun/history/abc.json", true));
        assert!(!should_sync_rel_path(".docrun/backups/snap.zip", true));
        assert!(!should_sync_rel_path(
            "notes/test.baidu-conflict-1797850123.md",
            true
        ));
        assert!(!should_sync_rel_path(".docrun/reader/rss_feeds.json.tmp", true));
        assert!(!should_sync_rel_path(".Welcome.md.docrun.tmp.123.1", true));
        assert!(!should_sync_rel_path(".git/HEAD", true));
    }

    #[test]
    fn test_three_way_decisions_and_wipe_guard() {
        // Brand new local / remote
        assert_eq!(
            decide_three_way_action(true, false, false, true, false, false),
            ThreeWayAction::UploadLocal
        );
        assert_eq!(
            decide_three_way_action(false, true, false, false, true, false),
            ThreeWayAction::DownloadRemote
        );

        // Local deleted, remote unchanged -> delete remote
        assert_eq!(
            decide_three_way_action(false, true, true, true, false, false),
            ThreeWayAction::DeleteRemote
        );
        // Local deleted, remote modified -> restore remote so other device's edit isn't lost
        assert_eq!(
            decide_three_way_action(false, true, true, true, true, false),
            ThreeWayAction::DownloadRemote
        );

        // Remote deleted, local unchanged -> delete local
        assert_eq!(
            decide_three_way_action(true, false, true, false, true, false),
            ThreeWayAction::DeleteLocal
        );
        // Remote deleted, local modified -> keep & re-upload local
        assert_eq!(
            decide_three_way_action(true, false, true, true, true, false),
            ThreeWayAction::UploadLocal
        );
        // Remote wipe guard active -> refuse to delete local, re-upload instead
        assert_eq!(
            decide_three_way_action(true, false, true, false, true, true),
            ThreeWayAction::UploadLocal
        );

        assert!(should_guard_remote_wipe(0, 5, 5));
        assert!(!should_guard_remote_wipe(1, 5, 4));
        assert!(!should_guard_remote_wipe(0, 2, 2));
    }

    #[test]
    fn test_safe_delete_local_moves_md_to_trash() {
        let dir = std::env::temp_dir().join(format!(
            "docrun-sync-del-test-{}",
            uuid::Uuid::new_v4().simple()
        ));
        fs::create_dir_all(dir.join("sub")).unwrap();
        fs::write(dir.join("sub/note.md"), "# Bye").unwrap();

        let removed = safe_delete_local_synced_file(&dir, "sub/note.md").unwrap();
        assert!(removed);
        assert!(!dir.join("sub/note.md").exists());
        assert!(!dir.join("sub").exists()); // empty folder pruned
        let trash = docrun_vault::list_trash_items(&dir).unwrap();
        assert_eq!(trash.len(), 1);
        assert_eq!(trash[0].original_rel_path, "sub/note.md");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_smart_json_merge_rss_and_ebook_progress() {
        let rss_a = RssState {
            feeds: vec![RssFeed {
                id: "f-local".into(),
                url: "https://example.com/feed.xml".into(),
                title: "Example".into(),
                site_url: None,
                description: None,
                category: Some("Tech".into()),
                last_fetched_unix: 100,
                last_error: None,
                unread_count: 1,
            }],
            items: vec![
                RssItem {
                    id: "i1".into(),
                    feed_id: "f-local".into(),
                    feed_title: "Example".into(),
                    title: "Post 1".into(),
                    link: "https://example.com/p1".into(),
                    author: None,
                    published: None,
                    published_unix: 200,
                    summary: "s1".into(),
                    content_html: None,
                    is_read: true,
                    is_starred: false,
                },
                RssItem {
                    id: "i2".into(),
                    feed_id: "f-local".into(),
                    feed_title: "Example".into(),
                    title: "Post 2".into(),
                    link: "https://example.com/p2".into(),
                    author: None,
                    published: None,
                    published_unix: 190,
                    summary: "s2".into(),
                    content_html: None,
                    is_read: false,
                    is_starred: false,
                },
            ],
        };
        let rss_b = RssState {
            feeds: vec![
                RssFeed {
                    id: "f-remote".into(),
                    url: "https://example.com/feed.xml/".into(),
                    title: "Example Blog".into(),
                    site_url: None,
                    description: None,
                    category: None,
                    last_fetched_unix: 200,
                    last_error: None,
                    unread_count: 1,
                },
                RssFeed {
                    id: "f-2".into(),
                    url: "https://rust-lang.org/feed.xml".into(),
                    title: "Rust".into(),
                    site_url: None,
                    description: None,
                    category: None,
                    last_fetched_unix: 150,
                    last_error: None,
                    unread_count: 0,
                },
            ],
            items: vec![RssItem {
                id: "i1-r".into(),
                feed_id: "f-remote".into(),
                feed_title: "Example Blog".into(),
                title: "Post 1".into(),
                link: "https://example.com/p1".into(),
                author: None,
                published: None,
                published_unix: 200,
                summary: "s1 longer".into(),
                content_html: Some("<p>full</p>".into()),
                is_read: false,
                is_starred: true,
            }],
        };

        let merged_bytes = merge_docrun_metadata_json(
            ".docrun/reader/rss_feeds.json",
            &serde_json::to_vec(&rss_a).unwrap(),
            &serde_json::to_vec(&rss_b).unwrap(),
        )
        .unwrap();
        let merged: RssState = serde_json::from_slice(&merged_bytes).unwrap();
        assert_eq!(merged.feeds.len(), 2);
        let p1 = merged.items.iter().find(|i| i.link == "https://example.com/p1").unwrap();
        assert!(p1.is_read);
        assert!(p1.is_starred);
        assert_eq!(p1.content_html.as_deref(), Some("<p>full</p>"));

        let prog_a = EbookProgressState {
            book_id: "b1".into(),
            current_chapter: 2,
            current_progress: 0.4,
            last_read_unix: 1000,
            reading_secs: 900,
        };
        let prog_b = EbookProgressState {
            book_id: "b1".into(),
            current_chapter: 4,
            current_progress: 0.7,
            last_read_unix: 1200,
            reading_secs: 600,
        };
        let merged_prog_bytes = merge_docrun_metadata_json(
            ".docrun/books/b1/progress.json",
            &serde_json::to_vec(&prog_a).unwrap(),
            &serde_json::to_vec(&prog_b).unwrap(),
        )
        .unwrap();
        let merged_prog: EbookProgressState = serde_json::from_slice(&merged_prog_bytes).unwrap();
        assert_eq!(merged_prog.current_chapter, 4);
        assert_eq!(merged_prog.reading_secs, 900);
    }

    #[test]
    fn test_evaluate_post_sync_orphans_respects_trash_and_grace_window() {
        let dir = std::env::temp_dir().join(format!(
            "docrun-sync-orphan-test-{}",
            uuid::Uuid::new_v4().simple()
        ));
        fs::create_dir_all(dir.join("assets")).unwrap();
        fs::create_dir_all(dir.join("clippings/assets/old-post")).unwrap();

        let used = dir.join("assets/used.png");
        let dead = dir.join("assets/dead.png");
        let fresh = dir.join("assets/fresh.png");
        let clip_dead = dir.join("clippings/assets/old-post/img-01.webp");
        let trash_img = dir.join("assets/in-trash.png");

        fs::write(&used, b"used-bytes").unwrap();
        fs::write(&dead, b"dead-bytes-12345").unwrap();
        fs::write(&fresh, b"fresh-paste").unwrap();
        fs::write(&clip_dead, b"clip-dead").unwrap();
        fs::write(&trash_img, b"trash-ref").unwrap();

        // Age `dead`, `clip_dead`, and `trash_img` back 1 hour; keep `fresh` at current timestamp
        let old_ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_secs()
            .saturating_sub(3600);
        set_file_mtime_unix(&dead, old_ts);
        set_file_mtime_unix(&clip_dead, old_ts);
        set_file_mtime_unix(&trash_img, old_ts);

        docrun_vault::write_note(&dir, "active.md", "![ok](assets/used.png)").unwrap();
        docrun_vault::write_note(&dir, "trashed.md", "![t](assets/in-trash.png)").unwrap();
        docrun_vault::move_to_trash(&dir, "trashed.md").unwrap();

        // 1. Scan-only mode (`auto_clean = false`, 15s grace): detects only `dead` & `clip_dead`
        let scan = evaluate_post_sync_orphans(&dir, false, 15);
        assert_eq!(scan.detected_count, 2);
        assert!(scan.cleaned_rel_paths.is_empty());
        assert!(dead.exists());
        assert!(clip_dead.exists());

        // 2. Auto-clean mode (`auto_clean = true`, 15s grace): cleans dead orphans, spares fresh & trash-ref & used
        let clean = evaluate_post_sync_orphans(&dir, true, 15);
        assert_eq!(clean.detected_count, 0);
        assert_eq!(clean.cleaned_rel_paths.len(), 2);
        assert!(!dead.exists());
        assert!(!clip_dead.exists());
        assert!(used.exists());
        assert!(fresh.exists());
        assert!(trash_img.exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_sync_cipher_e2ee_roundtrip_and_wrong_passphrase() {
        let mut enc = SyncCipher::new(Some("my-strong-passphrase")).unwrap();
        let plain = b"# Secret Markdown Note\nHello E2EE!";
        let ct = enc.encrypt(plain).unwrap();
        assert!(is_e2ee_payload(&ct));
        assert!(!String::from_utf8_lossy(&ct).contains("Secret Markdown"));

        let mut dec = SyncCipher::new(Some("my-strong-passphrase")).unwrap();
        assert_eq!(dec.decrypt(&ct).unwrap(), plain);

        // Plaintext remote files pass through untouched
        assert_eq!(dec.decrypt(b"plain text").unwrap(), b"plain text");

        // Wrong passphrase rejects cleanly
        let mut wrong = SyncCipher::new(Some("wrong-pass")).unwrap();
        assert!(wrong.decrypt(&ct).is_err());

        // Missing passphrase rejects encrypted payload cleanly
        assert!(decrypt_remote_bytes_opt(None, &ct).is_err());
        assert_eq!(decrypt_remote_bytes_opt(None, b"plain").unwrap(), b"plain");
    }
}

// ============================================================================
// Optional End-to-End Encryption (E2EE) for Cloud Sync (`DOCRUN_E2EE_V1`)
// ============================================================================

const E2EE_MAGIC: &[u8; 16] = b"DOCRUN_E2EE_V1\0\0";
const E2EE_PBKDF2_ROUNDS: u32 = 60_000;

pub fn is_e2ee_payload(bytes: &[u8]) -> bool {
    bytes.len() >= E2EE_MAGIC.len() + 16 + 12 + 16 && &bytes[..16] == E2EE_MAGIC
}

/// Session-scoped AES-256-GCM cipher with PBKDF2-HMAC-SHA256 key caching by salt.
/// Reuses one random 16-byte session salt for uploads while generating a fresh random
/// 12-byte nonce per file, so syncing hundreds of files stays millisecond-fast.
pub struct SyncCipher {
    passphrase: String,
    upload_salt: [u8; 16],
    key_cache: HashMap<[u8; 16], [u8; 32]>,
}

impl SyncCipher {
    pub fn new(passphrase: Option<&str>) -> Option<Self> {
        let clean = passphrase.map(str::trim).filter(|s| !s.is_empty())?;
        let mut upload_salt = [0u8; 16];
        if getrandom::getrandom(&mut upload_salt).is_err() {
            return None;
        }
        Some(Self {
            passphrase: clean.to_string(),
            upload_salt,
            key_cache: HashMap::new(),
        })
    }

    fn derive_key(&mut self, salt: [u8; 16]) -> [u8; 32] {
        if let Some(k) = self.key_cache.get(&salt) {
            return *k;
        }
        let mut key = [0u8; 32];
        let _ = pbkdf2::<Hmac<Sha256>>(
            self.passphrase.as_bytes(),
            &salt,
            E2EE_PBKDF2_ROUNDS,
            &mut key,
        );
        self.key_cache.insert(salt, key);
        key
    }

    pub fn encrypt(&mut self, plaintext: &[u8]) -> Result<Vec<u8>, String> {
        let salt = self.upload_salt;
        let key = self.derive_key(salt);
        let cipher = Aes256Gcm::new_from_slice(&key).map_err(|e| e.to_string())?;
        let mut nonce_bytes = [0u8; 12];
        getrandom::getrandom(&mut nonce_bytes)
            .map_err(|e| format!("生成 E2EE 随机 Nonce 失败: {e}"))?;
        let ct = cipher
            .encrypt(Nonce::from_slice(&nonce_bytes), plaintext)
            .map_err(|_| "E2EE 加密失败".to_string())?;
        let mut out = Vec::with_capacity(16 + 16 + 12 + ct.len());
        out.extend_from_slice(E2EE_MAGIC);
        out.extend_from_slice(&salt);
        out.extend_from_slice(&nonce_bytes);
        out.extend_from_slice(&ct);
        Ok(out)
    }

    pub fn decrypt(&mut self, data: &[u8]) -> Result<Vec<u8>, String> {
        if !is_e2ee_payload(data) {
            return Ok(data.to_vec());
        }
        let mut salt = [0u8; 16];
        salt.copy_from_slice(&data[16..32]);
        let nonce = Nonce::from_slice(&data[32..44]);
        let key = self.derive_key(salt);
        let cipher = Aes256Gcm::new_from_slice(&key).map_err(|e| e.to_string())?;
        cipher
            .decrypt(nonce, &data[44..])
            .map_err(|_| "E2EE 解密失败：加密口令不正确或云端文件已损坏".to_string())
    }
}

pub fn encrypt_upload_bytes_opt(
    cipher: Option<&mut SyncCipher>,
    plaintext: &[u8],
) -> Result<Vec<u8>, String> {
    match cipher {
        Some(c) => c.encrypt(plaintext),
        None => Ok(plaintext.to_vec()),
    }
}

pub fn decrypt_remote_bytes_opt(
    cipher: Option<&mut SyncCipher>,
    remote_bytes: &[u8],
) -> Result<Vec<u8>, String> {
    if !is_e2ee_payload(remote_bytes) {
        return Ok(remote_bytes.to_vec());
    }
    match cipher {
        Some(c) => c.decrypt(remote_bytes),
        None => Err("云端文件已启用端到端加密（E2EE），请先在同步设置中填写正确的加密口令".to_string()),
    }
}

fn e2ee_key_cache() -> &'static std::sync::Mutex<HashMap<([u8; 32], [u8; 16]), [u8; 32]>> {
    static CACHE: std::sync::OnceLock<std::sync::Mutex<HashMap<([u8; 32], [u8; 16]), [u8; 32]>>> =
        std::sync::OnceLock::new();
    CACHE.get_or_init(|| std::sync::Mutex::new(HashMap::new()))
}

fn process_upload_salt() -> [u8; 16] {
    static SALT: std::sync::OnceLock<[u8; 16]> = std::sync::OnceLock::new();
    *SALT.get_or_init(|| {
        let mut s = [0u8; 16];
        let _ = getrandom::getrandom(&mut s);
        s
    })
}

fn cached_derive_e2ee_key(passphrase: &str, salt: [u8; 16]) -> [u8; 32] {
    use sha2::Digest;
    let pass_hash: [u8; 32] = Sha256::digest(passphrase.as_bytes()).into();
    if let Ok(guard) = e2ee_key_cache().lock() {
        if let Some(k) = guard.get(&(pass_hash, salt)) {
            return *k;
        }
    }
    let mut key = [0u8; 32];
    let _ = pbkdf2::<Hmac<Sha256>>(passphrase.as_bytes(), &salt, E2EE_PBKDF2_ROUNDS, &mut key);
    if let Ok(mut guard) = e2ee_key_cache().lock() {
        if guard.len() > 64 {
            guard.clear();
        }
        guard.insert((pass_hash, salt), key);
    }
    key
}

/// Stateless 1-line helper for sync backends: encrypts upload payload if E2EE passphrase is set.
pub fn encrypt_for_sync(passphrase: Option<&str>, plaintext: &[u8]) -> Result<Vec<u8>, String> {
    let Some(clean) = passphrase.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(plaintext.to_vec());
    };
    let salt = process_upload_salt();
    let key = cached_derive_e2ee_key(clean, salt);
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|e| e.to_string())?;
    let mut nonce_bytes = [0u8; 12];
    getrandom::getrandom(&mut nonce_bytes)
        .map_err(|e| format!("生成 E2EE 随机 Nonce 失败: {e}"))?;
    let ct = cipher
        .encrypt(Nonce::from_slice(&nonce_bytes), plaintext)
        .map_err(|_| "E2EE 加密失败".to_string())?;
    let mut out = Vec::with_capacity(16 + 16 + 12 + ct.len());
    out.extend_from_slice(E2EE_MAGIC);
    out.extend_from_slice(&salt);
    out.extend_from_slice(&nonce_bytes);
    out.extend_from_slice(&ct);
    Ok(out)
}

/// Stateless 1-line helper for sync backends: decrypts downloaded payload if `DOCRUN_E2EE_V1` header is present.
pub fn decrypt_from_sync(passphrase: Option<&str>, remote_bytes: &[u8]) -> Result<Vec<u8>, String> {
    if !is_e2ee_payload(remote_bytes) {
        return Ok(remote_bytes.to_vec());
    }
    let Some(clean) = passphrase.map(str::trim).filter(|s| !s.is_empty()) else {
        return Err(
            "云端文件已启用端到端加密（E2EE），请先在同步设置中填写正确的加密口令".to_string(),
        );
    };
    let mut salt = [0u8; 16];
    salt.copy_from_slice(&remote_bytes[16..32]);
    let nonce = Nonce::from_slice(&remote_bytes[32..44]);
    let key = cached_derive_e2ee_key(clean, salt);
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|e| e.to_string())?;
    cipher
        .decrypt(nonce, &remote_bytes[44..])
        .map_err(|_| "E2EE 解密失败：加密口令不正确或云端文件已损坏".to_string())
}
