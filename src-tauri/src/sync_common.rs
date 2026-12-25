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

    // FSRS flashcard deck & review schedule (synced across desktop, mobile & DocRun Ink)
    if rel == ".docrun/srs_cards.json" {
        return true;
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
    if rel == ".docrun/srs_cards.json" {
        return merge_srs_cards_json(local_bytes, remote_bytes);
    }
    None
}

fn merge_srs_cards_json(local_bytes: &[u8], remote_bytes: &[u8]) -> Option<Vec<u8>> {
    let local: serde_json::Value = serde_json::from_slice(local_bytes).ok()?;
    let remote: serde_json::Value = serde_json::from_slice(remote_bytes).ok()?;
    let l_cards = local.get("cards")?.as_array()?;
    let r_cards = remote.get("cards")?.as_array()?;

    let mut card_map: BTreeMap<String, serde_json::Value> = BTreeMap::new();
    for card in l_cards.iter().chain(r_cards.iter()) {
        let Some(id) = card.get("id").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) else {
            continue;
        };
        let new_upd = card
            .get("updatedAt")
            .and_then(|v| v.as_u64())
            .unwrap_or(0);
        let new_reps = card.get("reps").and_then(|v| v.as_u64()).unwrap_or(0);
        match card_map.get(id) {
            Some(existing) => {
                let old_upd = existing
                    .get("updatedAt")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(0);
                let old_reps = existing.get("reps").and_then(|v| v.as_u64()).unwrap_or(0);
                if (new_upd, new_reps) > (old_upd, old_reps) {
                    card_map.insert(id.to_string(), card.clone());
                }
            }
            None => {
                card_map.insert(id.to_string(), card.clone());
            }
        }
    }

    let mut daily_counts: BTreeMap<String, u64> = BTreeMap::new();
    for root in [&local, &remote] {
        if let Some(obj) = root.get("dailyReviews").and_then(|v| v.as_object()) {
            for (day, cnt) in obj {
                if let Some(n) = cnt.as_u64() {
                    let entry = daily_counts.entry(day.clone()).or_insert(0);
                    if n > *entry {
                        *entry = n;
                    }
                }
            }
        }
    }

    let cards: Vec<serde_json::Value> = card_map.into_values().collect();
    let merged = serde_json::json!({
        "version": 1,
        "cards": cards,
        "dailyReviews": daily_counts,
    });
    serde_json::to_vec_pretty(&merged).ok()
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
        assert!(should_sync_rel_path(".docrun/srs_cards.json", false));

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

    #[test]
    fn test_three_way_decision_exhaustive_matrix() {
        for has_local in [false, true] {
            for has_remote in [false, true] {
                for has_prev in [false, true] {
                    for local_changed in [false, true] {
                        for remote_changed in [false, true] {
                            for guard_wipe in [false, true] {
                                let act = decide_three_way_action(
                                    has_local,
                                    has_remote,
                                    has_prev,
                                    local_changed,
                                    remote_changed,
                                    guard_wipe,
                                );

                                // Invariant 1: wipe guard MUST NEVER delete local files
                                if guard_wipe {
                                    assert_ne!(
                                        act,
                                        ThreeWayAction::DeleteLocal,
                                        "wipe guard violated for ({has_local},{has_remote},{has_prev},{local_changed},{remote_changed})"
                                    );
                                }
                                // Invariant 2: a locally modified file MUST NEVER be deleted locally
                                if has_local && local_changed {
                                    assert_ne!(act, ThreeWayAction::DeleteLocal);
                                }
                                // Invariant 3: a remotely modified file MUST NEVER be deleted remotely
                                if has_remote && remote_changed {
                                    assert_ne!(act, ThreeWayAction::DeleteRemote);
                                }
                                // Invariant 4: missing on both sides or unchanged on both sides -> Skip
                                if (!has_local && !has_remote)
                                    || (has_local && has_remote && !local_changed && !remote_changed)
                                {
                                    assert_eq!(act, ThreeWayAction::Skip);
                                }
                                // Invariant 5: brand-new file (no prev) MUST NEVER delete either side
                                if !has_prev {
                                    assert_ne!(act, ThreeWayAction::DeleteLocal);
                                    assert_ne!(act, ThreeWayAction::DeleteRemote);
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn test_remote_wipe_guard_and_book_orphan_download_guard() {
        // Remote wipe guard requires remote_count == 0, prev >= 3, and ALL prev files still present locally
        assert!(!should_guard_remote_wipe(0, 0, 0));
        assert!(!should_guard_remote_wipe(0, 1, 1));
        assert!(!should_guard_remote_wipe(0, 2, 2));
        assert!(should_guard_remote_wipe(0, 3, 3));
        assert!(should_guard_remote_wipe(0, 50, 50));
        assert!(!should_guard_remote_wipe(0, 50, 49));
        assert!(!should_guard_remote_wipe(1, 50, 50));

        // Book orphan download guard when `sync_ebook_files == false`
        let dir = std::env::temp_dir().join(format!(
            "docrun-sync-book-guard-{}",
            uuid::Uuid::new_v4().simple()
        ));
        fs::create_dir_all(dir.join(".docrun/books/installed-book")).unwrap();
        fs::write(
            dir.join(".docrun/books/installed-book/manifest.json"),
            b"{}",
        )
        .unwrap();

        assert!(should_download_book_rel_path(&dir, "notes/a.md", false));
        assert!(should_download_book_rel_path(
            &dir,
            ".docrun/books/installed-book/progress.json",
            false
        ));
        assert!(!should_download_book_rel_path(
            &dir,
            ".docrun/books/missing-book/progress.json",
            false
        ));
        assert!(!should_download_book_rel_path(
            &dir,
            ".docrun/books/missing-book/annotations.json",
            false
        ));
        assert!(should_download_book_rel_path(
            &dir,
            ".docrun/books/missing-book/progress.json",
            true
        ));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_smart_json_merge_annotations_articles_highlights_and_malformed() {
        // 1. Ebook annotations & bookmarks merge (commutativity + note upgrade + idempotence)
        let ann_a = EbookAnnotationsState {
            bookmarks: vec![EbookBookmark {
                id: "bm-1".into(),
                book_id: "b1".into(),
                chapter_index: 1,
                chapter_title: "Ch 1".into(),
                progress: 0.25,
                excerpt: "opening".into(),
                created_at_unix: 100,
            }],
            annotations: vec![
                EbookAnnotation {
                    id: "an-1".into(),
                    book_id: "b1".into(),
                    chapter_index: 1,
                    chapter_title: "Ch 1".into(),
                    quote: "important line".into(),
                    note: "".into(),
                    color: "amber".into(),
                    created_at_unix: 100,
                },
                EbookAnnotation {
                    id: "an-local".into(),
                    book_id: "b1".into(),
                    chapter_index: 2,
                    chapter_title: "Ch 2".into(),
                    quote: "local quote".into(),
                    note: "local note".into(),
                    color: "sky".into(),
                    created_at_unix: 120,
                },
            ],
        };
        let ann_b = EbookAnnotationsState {
            bookmarks: vec![EbookBookmark {
                id: "bm-2".into(),
                book_id: "b1".into(),
                chapter_index: 3,
                chapter_title: "Ch 3".into(),
                progress: 0.8,
                excerpt: "ending".into(),
                created_at_unix: 200,
            }],
            annotations: vec![
                EbookAnnotation {
                    id: "an-1".into(),
                    book_id: "b1".into(),
                    chapter_index: 1,
                    chapter_title: "Ch 1".into(),
                    quote: "important line".into(),
                    note: "added note on device B".into(),
                    color: "amber".into(),
                    created_at_unix: 100,
                },
                EbookAnnotation {
                    id: "an-remote".into(),
                    book_id: "b1".into(),
                    chapter_index: 4,
                    chapter_title: "Ch 4".into(),
                    quote: "remote quote".into(),
                    note: "remote note".into(),
                    color: "rose".into(),
                    created_at_unix: 150,
                },
            ],
        };
        let ba = serde_json::to_vec(&ann_a).unwrap();
        let bb = serde_json::to_vec(&ann_b).unwrap();
        let m_ab = merge_docrun_metadata_json(".docrun/books/b1/annotations.json", &ba, &bb).unwrap();
        let m_ba = merge_docrun_metadata_json(".docrun/books/b1/annotations.json", &bb, &ba).unwrap();
        assert_eq!(m_ab, m_ba, "annotations merge must be commutative");
        let m_idem = merge_docrun_metadata_json(".docrun/books/b1/annotations.json", &m_ab, &m_ab).unwrap();
        assert_eq!(m_ab, m_idem, "annotations merge must be idempotent");
        let parsed: EbookAnnotationsState = serde_json::from_slice(&m_ab).unwrap();
        assert_eq!(parsed.bookmarks.len(), 2);
        assert_eq!(parsed.annotations.len(), 3);
        let upgraded = parsed.annotations.iter().find(|a| a.id == "an-1").unwrap();
        assert_eq!(upgraded.note, "added note on device B");

        // 2. Saved articles merge
        let arts_a = vec![SavedArticle {
            id: "art-1".into(),
            source_url: "https://example.com/1".into(),
            title: "Old Title".into(),
            byline: None,
            site_name: Some("Ex".into()),
            saved_at_unix: 100,
            html_rel_path: "art-1.html".into(),
        }];
        let arts_b = vec![
            SavedArticle {
                id: "art-1".into(),
                source_url: "https://example.com/1".into(),
                title: "Updated Title".into(),
                byline: Some("Author".into()),
                site_name: Some("Ex".into()),
                saved_at_unix: 200,
                html_rel_path: "art-1.html".into(),
            },
            SavedArticle {
                id: "art-2".into(),
                source_url: "https://example.com/2".into(),
                title: "Second Article".into(),
                byline: None,
                site_name: None,
                saved_at_unix: 150,
                html_rel_path: "art-2.html".into(),
            },
        ];
        let merged_arts_bytes = merge_docrun_metadata_json(
            ".docrun/reader/articles.json",
            &serde_json::to_vec(&arts_a).unwrap(),
            &serde_json::to_vec(&arts_b).unwrap(),
        )
        .unwrap();
        let merged_arts: Vec<SavedArticle> = serde_json::from_slice(&merged_arts_bytes).unwrap();
        assert_eq!(merged_arts.len(), 2);
        assert_eq!(merged_arts[0].title, "Updated Title");

        // 3. Article highlights merge
        let hl_a = vec![HighlightAnnotation {
            id: "h1".into(),
            article_id: "art-1".into(),
            exact_quote: "quote 1".into(),
            prefix: "".into(),
            suffix: "".into(),
            color: "amber".into(),
            note: None,
            created_at_unix: 100,
        }];
        let hl_b = vec![
            HighlightAnnotation {
                id: "h1".into(),
                article_id: "art-1".into(),
                exact_quote: "quote 1".into(),
                prefix: "".into(),
                suffix: "".into(),
                color: "amber".into(),
                note: Some("thoughtful note".into()),
                created_at_unix: 100,
            },
            HighlightAnnotation {
                id: "h2".into(),
                article_id: "art-1".into(),
                exact_quote: "quote 2".into(),
                prefix: "".into(),
                suffix: "".into(),
                color: "emerald".into(),
                note: None,
                created_at_unix: 110,
            },
        ];
        let merged_hl_bytes = merge_docrun_metadata_json(
            ".docrun/reader/art-1.highlights.json",
            &serde_json::to_vec(&hl_a).unwrap(),
            &serde_json::to_vec(&hl_b).unwrap(),
        )
        .unwrap();
        let merged_hl: Vec<HighlightAnnotation> = serde_json::from_slice(&merged_hl_bytes).unwrap();
        assert_eq!(merged_hl.len(), 2);
        assert_eq!(merged_hl[0].note.as_deref(), Some("thoughtful note"));

        // 4. Malformed JSON & unknown paths safely return None
        assert!(merge_docrun_metadata_json(".docrun/reader/rss_feeds.json", b"{bad", b"{}").is_none());
        assert!(merge_docrun_metadata_json(".docrun/books/b1/progress.json", b"[]", b"{}").is_none());
        assert!(merge_docrun_metadata_json("notes/ordinary.md", b"a", b"b").is_none());

        // 4b. SRS flashcards merge (commutativity, newer updatedAt wins, dailyReviews max)
        let srs_a = serde_json::json!({
            "version": 1,
            "cards": [
                { "id": "c1", "front": "Q1", "back": "A1", "reps": 1, "updatedAt": 100 },
                { "id": "c2", "front": "Q2", "back": "A2", "reps": 0, "updatedAt": 120 }
            ],
            "dailyReviews": { "2026-12-25": 10 }
        });
        let srs_b = serde_json::json!({
            "version": 1,
            "cards": [
                { "id": "c1", "front": "Q1", "back": "A1", "reps": 2, "updatedAt": 200 },
                { "id": "c3", "front": "Q3", "back": "A3", "reps": 1, "updatedAt": 150 }
            ],
            "dailyReviews": { "2026-12-25": 14, "2026-12-24": 8 }
        });
        let sa = serde_json::to_vec(&srs_a).unwrap();
        let sb = serde_json::to_vec(&srs_b).unwrap();
        let s_ab = merge_docrun_metadata_json(".docrun/srs_cards.json", &sa, &sb).unwrap();
        let s_ba = merge_docrun_metadata_json(".docrun/srs_cards.json", &sb, &sa).unwrap();
        assert_eq!(s_ab, s_ba, "SRS flashcards merge must be commutative");
        let parsed_srs: serde_json::Value = serde_json::from_slice(&s_ab).unwrap();
        assert_eq!(parsed_srs["cards"].as_array().unwrap().len(), 3);
        assert_eq!(parsed_srs["dailyReviews"]["2026-12-25"], 14);
        assert_eq!(parsed_srs["dailyReviews"]["2026-12-24"], 8);

        // 5. RSS 120-item cap always keeps starred items even when older than top 120
        let mut many_items = Vec::new();
        for idx in 0..135i64 {
            many_items.push(RssItem {
                id: format!("item-{idx}"),
                feed_id: "feed-1".into(),
                feed_title: "Feed".into(),
                title: format!("Title {idx:03}"),
                link: format!("https://example.com/{idx}"),
                author: None,
                published: None,
                published_unix: 1000 + idx,
                summary: "sum".into(),
                content_html: None,
                is_read: false,
                is_starred: idx == 0 || idx == 1, // oldest 2 items are starred
            });
        }
        let rss_large = RssState {
            feeds: vec![RssFeed {
                id: "feed-1".into(),
                url: "https://example.com/rss".into(),
                title: "Feed".into(),
                site_url: None,
                description: None,
                category: None,
                last_fetched_unix: 2000,
                last_error: None,
                unread_count: 135,
            }],
            items: many_items,
        };
        let rss_empty = RssState {
            feeds: vec![],
            items: vec![],
        };
        let merged_rss_bytes = merge_docrun_metadata_json(
            ".docrun/reader/rss_feeds.json",
            &serde_json::to_vec(&rss_large).unwrap(),
            &serde_json::to_vec(&rss_empty).unwrap(),
        )
        .unwrap();
        let merged_rss: RssState = serde_json::from_slice(&merged_rss_bytes).unwrap();
        assert_eq!(merged_rss.items.len(), 122); // 120 recent + 2 old starred
        assert!(merged_rss.items.iter().any(|i| i.link == "https://example.com/0"));
        assert!(merged_rss.items.iter().any(|i| i.link == "https://example.com/1"));
    }

    #[test]
    fn test_e2ee_tamper_empty_large_and_cross_api_compat() {
        // Whitespace passphrase behaves as disabled
        assert!(SyncCipher::new(None).is_none());
        assert!(SyncCipher::new(Some("   ")).is_none());
        assert_eq!(encrypt_for_sync(Some("  "), b"plain").unwrap(), b"plain");

        // Empty payload roundtrip + cross-compatibility between SyncCipher and stateless helpers
        let mut session = SyncCipher::new(Some("  secret-pass  ")).unwrap();
        let ct_empty = session.encrypt(b"").unwrap();
        assert!(is_e2ee_payload(&ct_empty));
        assert_eq!(decrypt_from_sync(Some("secret-pass"), &ct_empty).unwrap(), b"");

        // Stateless encrypt -> SyncCipher decrypt with large 256 KB binary payload
        let large_plain: Vec<u8> = (0..(256 * 1024)).map(|i| ((i * 31 + 7) & 0xff) as u8).collect();
        let ct1 = encrypt_for_sync(Some("secret-pass"), &large_plain).unwrap();
        let ct2 = encrypt_for_sync(Some("secret-pass"), &large_plain).unwrap();
        assert_ne!(ct1, ct2, "fresh random nonce per encryption must produce distinct ciphertexts");
        assert_eq!(session.decrypt(&ct1).unwrap(), large_plain);
        assert_eq!(decrypt_from_sync(Some("secret-pass"), &ct2).unwrap(), large_plain);

        // 1-bit flip in salt, nonce, ciphertext, or GCM auth tag MUST fail decryption
        for flip_pos in [16usize, 32, 44, ct1.len() / 2, ct1.len() - 1] {
            let mut tampered = ct1.clone();
            tampered[flip_pos] ^= 0x01;
            assert!(
                decrypt_from_sync(Some("secret-pass"), &tampered).is_err(),
                "bit flip at byte {flip_pos} must be rejected"
            );
            assert!(
                session.decrypt(&tampered).is_err(),
                "SyncCipher must reject bit flip at byte {flip_pos}"
            );
        }

        // Truncated header / payload below minimum E2EE frame length never panics
        let truncated = &ct1[..44 + 15];
        assert!(!is_e2ee_payload(truncated));
        assert_eq!(decrypt_from_sync(Some("secret-pass"), truncated).unwrap(), truncated);
    }

    #[test]
    fn test_safe_delete_preserves_protected_roots_and_handles_missing() {
        let dir = std::env::temp_dir().join(format!(
            "docrun-sync-protected-del-{}",
            uuid::Uuid::new_v4().simple()
        ));
        fs::create_dir_all(dir.join("assets")).unwrap();
        fs::create_dir_all(dir.join(".docrun/books/book-x")).unwrap();
        fs::write(dir.join("assets/only.png"), b"png").unwrap();
        fs::write(dir.join(".docrun/books/book-x/progress.json"), b"{}").unwrap();

        // Missing path returns Ok(false)
        assert!(!safe_delete_local_synced_file(&dir, "does/not/exist.md").unwrap());

        // Asset deletion removes file directly and keeps protected `assets/` root
        assert!(safe_delete_local_synced_file(&dir, "assets/only.png").unwrap());
        assert!(!dir.join("assets/only.png").exists());
        assert!(dir.join("assets").is_dir());

        // Book file deletion prunes empty `book-x/` but keeps protected `.docrun/books/`
        assert!(
            safe_delete_local_synced_file(&dir, ".docrun/books/book-x/progress.json").unwrap()
        );
        assert!(!dir.join(".docrun/books/book-x").exists());
        assert!(dir.join(".docrun/books").is_dir());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_multi_device_three_way_sync_convergence_simulation() {
        #[derive(Clone)]
        struct RemoteEntry {
            bytes: Vec<u8>, // encrypted when E2EE enabled
            mtime: u64,
        }
        #[derive(Clone, Default)]
        struct DeviceState {
            prev: HashMap<String, (Vec<u8>, u64)>, // rel -> (plaintext_hash_or_bytes, mtime)
        }

        fn scan_local(root: &Path) -> BTreeMap<String, (Vec<u8>, u64)> {
            let mut out = BTreeMap::new();
            fn walk(base: &Path, cur: &Path, out: &mut BTreeMap<String, (Vec<u8>, u64)>) {
                let Ok(rd) = fs::read_dir(cur) else { return };
                for entry in rd.flatten() {
                    let path = entry.path();
                    let rel = path
                        .strip_prefix(base)
                        .unwrap()
                        .to_string_lossy()
                        .replace('\\', "/");
                    if path.is_dir() {
                        walk(base, &path, out);
                    } else if path.is_file() && should_sync_rel_path(&rel, false) {
                        let bytes = fs::read(&path).unwrap();
                        let mtime = fs::metadata(&path)
                            .unwrap()
                            .modified()
                            .unwrap()
                            .duration_since(UNIX_EPOCH)
                            .unwrap()
                            .as_secs();
                        out.insert(rel, (bytes, mtime));
                    }
                }
            }
            walk(root, root, &mut out);
            out
        }

        fn sync_device(
            vault: &Path,
            state: &mut DeviceState,
            cloud: &mut BTreeMap<String, RemoteEntry>,
            passphrase: Option<&str>,
            now_unix: u64,
        ) {
            let local_map = scan_local(vault);
            let local_matching_prev = state
                .prev
                .keys()
                .filter(|k| local_map.contains_key(*k))
                .count();
            let guard_wipe = should_guard_remote_wipe(
                cloud.len(),
                state.prev.len(),
                local_matching_prev,
            );

            let mut all_paths: std::collections::BTreeSet<String> = std::collections::BTreeSet::new();
            all_paths.extend(local_map.keys().cloned());
            all_paths.extend(cloud.keys().cloned());
            all_paths.extend(state.prev.keys().cloned());

            let mut next_prev = HashMap::new();

            for rel in all_paths {
                let loc = local_map.get(&rel);
                let rem = cloud.get(&rel);
                let prev = state.prev.get(&rel);

                let local_changed = match (loc, prev) {
                    (Some((lb, _)), Some((pb, _))) => lb != pb,
                    (Some(_), None) | (None, Some(_)) => true,
                    (None, None) => false,
                };
                let rem_plain = rem.map(|r| decrypt_from_sync(passphrase, &r.bytes).unwrap());
                let remote_changed = match (&rem_plain, prev) {
                    (Some(rb), Some((pb, _))) => rb != pb,
                    (Some(_), None) | (None, Some(_)) => true,
                    (None, None) => false,
                };

                match decide_three_way_action(
                    loc.is_some(),
                    rem.is_some(),
                    prev.is_some(),
                    local_changed,
                    remote_changed,
                    guard_wipe,
                ) {
                    ThreeWayAction::Skip => {
                        if let Some((lb, lm)) = loc {
                            next_prev.insert(rel, (lb.clone(), *lm));
                        }
                    }
                    ThreeWayAction::UploadLocal => {
                        let (lb, lm) = loc.unwrap();
                        let ct = encrypt_for_sync(passphrase, lb).unwrap();
                        cloud.insert(rel.clone(), RemoteEntry { bytes: ct, mtime: *lm });
                        next_prev.insert(rel, (lb.clone(), *lm));
                    }
                    ThreeWayAction::DownloadRemote => {
                        let rb = rem_plain.unwrap();
                        let rm = rem.unwrap().mtime;
                        let target = vault.join(&rel);
                        if let Some(p) = target.parent() {
                            fs::create_dir_all(p).unwrap();
                        }
                        fs::write(&target, &rb).unwrap();
                        let actual_m = set_file_mtime_unix(&target, rm);
                        next_prev.insert(rel, (rb, actual_m));
                    }
                    ThreeWayAction::DeleteLocal => {
                        safe_delete_local_synced_file(vault, &rel).unwrap();
                    }
                    ThreeWayAction::DeleteRemote => {
                        cloud.remove(&rel);
                    }
                    ThreeWayAction::ResolveDiverged => {
                        let (lb, lm) = loc.unwrap();
                        let rb = rem_plain.unwrap();
                        let rm = rem.unwrap().mtime;
                        if let Some(merged) = merge_docrun_metadata_json(&rel, lb, &rb) {
                            let target = vault.join(&rel);
                            fs::write(&target, &merged).unwrap();
                            let m = set_file_mtime_unix(&target, now_unix);
                            let ct = encrypt_for_sync(passphrase, &merged).unwrap();
                            cloud.insert(rel.clone(), RemoteEntry { bytes: ct, mtime: m });
                            next_prev.insert(rel, (merged, m));
                        } else if decide_timestamp_winner(*lm, rm) == TimestampWinner::Remote {
                            archive_overwritten_markdown(vault, &rel, lb);
                            let target = vault.join(&rel);
                            fs::write(&target, &rb).unwrap();
                            let actual_m = set_file_mtime_unix(&target, rm);
                            next_prev.insert(rel, (rb, actual_m));
                        } else {
                            let ct = encrypt_for_sync(passphrase, lb).unwrap();
                            cloud.insert(rel.clone(), RemoteEntry { bytes: ct, mtime: *lm });
                            next_prev.insert(rel, (lb.clone(), *lm));
                        }
                    }
                }
            }
            state.prev = next_prev;
        }

        let base = std::env::temp_dir().join(format!(
            "docrun-sync-sim-{}",
            uuid::Uuid::new_v4().simple()
        ));
        let dev_a = base.join("device-a");
        let dev_b = base.join("device-b");
        fs::create_dir_all(&dev_a).unwrap();
        fs::create_dir_all(&dev_b).unwrap();

        let pass = Some("vault-e2ee-key-2026");
        let mut cloud: BTreeMap<String, RemoteEntry> = BTreeMap::new();
        let mut state_a = DeviceState::default();
        let mut state_b = DeviceState::default();

        // Round 1: Device A creates 4 notes + ebook progress -> sync A -> sync B
        for (name, body) in [
            ("shared.md", "# Shared v1"),
            ("obsolete.md", "# Will Be Deleted"),
            ("resurrect.md", "# Initial"),
            ("keep.md", "# Keep Forever"),
        ] {
            let p = dev_a.join(name);
            fs::write(&p, body).unwrap();
            set_file_mtime_unix(&p, 1_700_000_100);
        }
        fs::create_dir_all(dev_a.join(".docrun/books/b1")).unwrap();
        fs::write(
            dev_a.join(".docrun/books/b1/progress.json"),
            serde_json::to_vec(&EbookProgressState {
                book_id: "b1".into(),
                current_chapter: 1,
                current_progress: 0.2,
                last_read_unix: 100,
                reading_secs: 300,
            })
            .unwrap(),
        )
        .unwrap();
        set_file_mtime_unix(&dev_a.join(".docrun/books/b1/progress.json"), 1_700_000_100);

        sync_device(&dev_a, &mut state_a, &mut cloud, pass, 1_700_000_100);
        // Verify cloud payloads are encrypted on the wire
        assert!(is_e2ee_payload(&cloud.get("shared.md").unwrap().bytes));
        sync_device(&dev_b, &mut state_b, &mut cloud, pass, 1_700_000_105);
        assert_eq!(fs::read_to_string(dev_b.join("shared.md")).unwrap(), "# Shared v1");

        // Round 2: Concurrent divergent edit on `shared.md` (B newer) & `progress.json`
        fs::write(dev_a.join("shared.md"), "# Shared from A (older)").unwrap();
        set_file_mtime_unix(&dev_a.join("shared.md"), 1_700_000_200);
        fs::write(dev_b.join("shared.md"), "# Shared from B (newer)").unwrap();
        set_file_mtime_unix(&dev_b.join("shared.md"), 1_700_000_250);

        fs::write(
            dev_a.join(".docrun/books/b1/progress.json"),
            serde_json::to_vec(&EbookProgressState {
                book_id: "b1".into(),
                current_chapter: 2,
                current_progress: 0.5,
                last_read_unix: 200,
                reading_secs: 900,
            })
            .unwrap(),
        )
        .unwrap();
        set_file_mtime_unix(&dev_a.join(".docrun/books/b1/progress.json"), 1_700_000_200);
        fs::write(
            dev_b.join(".docrun/books/b1/progress.json"),
            serde_json::to_vec(&EbookProgressState {
                book_id: "b1".into(),
                current_chapter: 3,
                current_progress: 0.8,
                last_read_unix: 260,
                reading_secs: 600,
            })
            .unwrap(),
        )
        .unwrap();
        set_file_mtime_unix(&dev_b.join(".docrun/books/b1/progress.json"), 1_700_000_260);

        sync_device(&dev_b, &mut state_b, &mut cloud, pass, 1_700_000_270);
        sync_device(&dev_a, &mut state_a, &mut cloud, pass, 1_700_000_280);
        sync_device(&dev_b, &mut state_b, &mut cloud, pass, 1_700_000_290);

        assert_eq!(
            fs::read_to_string(dev_a.join("shared.md")).unwrap(),
            "# Shared from B (newer)"
        );
        // Device A's superseded edit MUST be safely archived in local version history
        let hist_a = list_note_history(&dev_a, "shared.md").unwrap();
        assert!(!hist_a.is_empty());
        assert!(hist_a[0].preview.contains("Shared from A"));
        // Merged progress retains B's newer chapter 3 AND A's max reading_secs 900 on both devices
        let pa: EbookProgressState =
            serde_json::from_slice(&fs::read(dev_a.join(".docrun/books/b1/progress.json")).unwrap())
                .unwrap();
        let pb: EbookProgressState =
            serde_json::from_slice(&fs::read(dev_b.join(".docrun/books/b1/progress.json")).unwrap())
                .unwrap();
        assert_eq!(pa.current_chapter, 3);
        assert_eq!(pa.reading_secs, 900);
        assert_eq!(pb.current_chapter, 3);
        assert_eq!(pb.reading_secs, 900);

        // Round 3: Delete propagation (`obsolete.md` deleted on A -> moved to trash on B)
        fs::remove_file(dev_a.join("obsolete.md")).unwrap();
        sync_device(&dev_a, &mut state_a, &mut cloud, pass, 1_700_000_300);
        assert!(!cloud.contains_key("obsolete.md"));
        sync_device(&dev_b, &mut state_b, &mut cloud, pass, 1_700_000_310);
        assert!(!dev_b.join("obsolete.md").exists());
        assert!(docrun_vault::list_trash_items(&dev_b)
            .unwrap()
            .iter()
            .any(|t| t.original_rel_path == "obsolete.md"));

        // Round 4: Delete vs Edit conflict (`resurrect.md` deleted on A, edited on B -> edit wins)
        fs::remove_file(dev_a.join("resurrect.md")).unwrap();
        fs::write(dev_b.join("resurrect.md"), "# Saved by B").unwrap();
        set_file_mtime_unix(&dev_b.join("resurrect.md"), 1_700_000_400);
        sync_device(&dev_b, &mut state_b, &mut cloud, pass, 1_700_000_410);
        sync_device(&dev_a, &mut state_a, &mut cloud, pass, 1_700_000_420);
        assert_eq!(
            fs::read_to_string(dev_a.join("resurrect.md")).unwrap(),
            "# Saved by B"
        );

        // Round 5: Sudden remote wipe (cloud becomes empty) -> wipe guard protects Device A & re-uploads
        cloud.clear();
        sync_device(&dev_a, &mut state_a, &mut cloud, pass, 1_700_000_500);
        assert!(dev_a.join("keep.md").is_file());
        assert!(dev_a.join("shared.md").is_file());
        assert!(cloud.contains_key("keep.md"));
        assert!(cloud.contains_key("shared.md"));

        let _ = fs::remove_dir_all(&base);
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
