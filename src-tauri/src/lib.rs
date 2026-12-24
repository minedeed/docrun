use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::AtomicU64;
#[cfg(not(mobile))]
use std::sync::atomic::Ordering;
use std::sync::mpsc as std_mpsc;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

pub mod ai;
pub mod baidu_pan;
pub mod companion;
pub mod s3_backup;
pub mod secure_store;
pub mod sync_common;
pub mod updater;
pub mod webdav;

use ai::{list_ai_models, stream_chat_completion, AiChatRequest, AiStreamEvent};

use s3_backup::{
    backup_vault_s3, sync_vault_s3, test_s3_connection, S3BackupConfig, S3BackupReport,
    S3SyncReport, S3TestResult,
};
use sync_common::SyncConflictStrategy;

use baidu_pan::{
    backup_vault_baidu_pan, build_baidu_auth_url, check_baidu_relay_health,
    exchange_baidu_auth_code, get_baidu_builtin_defaults, parse_baidu_oauth_callback_url,
    parse_baidu_relay_callback_url, poll_baidu_device_token, refresh_baidu_access_token,
    request_baidu_device_code, resolve_effective_app_key, resolve_effective_secret_key,
    sync_vault_baidu_pan, test_baidu_pan_connection, BaiduDeviceCodeResult,
    BaiduDeviceTokenPollResult, BaiduOAuthCallbackParsed, BaiduOAuthSuccessEvent,
    BaiduPanBuiltinDefaults, BaiduPanConfig, BaiduPanSyncReport, BaiduPanTokenResult,
    BaiduPanUserInfo, DEFAULT_BAIDU_OAUTH_RELAY_URL,
};

use companion::{
    start_companion_server, CompanionHandle, CompanionStatus, DEFAULT_COMPANION_PORT,
};
use updater::{
    check_github_update, download_update_asset, open_downloaded_file, AppUpdateDownloadResult,
    AppUpdateInfo, AppUpdateInstallResult,
};
use webdav::{
    backup_vault_webdav, sync_vault_webdav, test_webdav_connection, WebDavConfig,
    WebDavSyncReport, WebDavTestResult,
};

use docrun_reader::{
    add_book_annotation, add_book_bookmark, add_highlight, delete_book_annotation,
    delete_book_bookmark, delete_book_from_shelf, delete_highlight, delete_saved_article,
    export_opml_feeds, fetch_and_cache_image, fetch_webpage, get_book_chapter,
    import_book_file_to_shelf, import_book_to_shelf, import_ebook_file_to_reader,
    import_ebook_to_reader, import_opml_feeds, list_all_highlights, list_book_annotations,
    list_books_on_shelf, list_rss_state, list_saved_articles, load_saved_article,
    lookup_or_translate_text, mark_rss_read, prune_unannotated_articles, read_book_pdf_bytes,
    refresh_all_rss_feeds,
    refresh_rss_feed, save_article_snapshot, save_remote_image_to_vault_dir, search_book_text,
    set_rss_starred, subscribe_rss_feed, unsubscribe_rss_feed, update_book_annotation_note,
    update_book_progress_with_time, update_highlight_note, update_rss_feed,
    upsert_reading_note_in_vault, CachedImage, EbookAnnotationsState, EbookBookMeta,
    EbookChapterPayload, EbookProgressState, EbookSearchHit, FetchedPage, HighlightAnnotation,
    ImportedEbookResult, LoadedArticle, ReadingNoteSyncResult, RssState, SavedArticle,
    TextLookupResult, UnifiedHighlightItem,
};
#[cfg(not(mobile))]
use docrun_reader::{detect_verification_reason, CHROME_USER_AGENT};
use docrun_runner::{
    delete_custom_runner_toml, execute_snippet_with_stdin, list_custom_runner_files,
    save_custom_runner_toml, CustomRunnerFile, RunOptions, RunnerInfo, RunnerRegistry,
};
use docrun_sandbox::{default_backend, RunEvent, SandboxCapability};
use docrun_vault::{
    base64_to_binary_file, binary_file_to_base64, clean_orphan_assets,
    compute_vault_activity_stats, create_folder, create_note, create_vault_backup, delete_folder,
    delete_vault_backup, empty_trash, ensure_starter_vault, find_orphan_assets, get_note_backlinks,
    get_vault_graph, git_vault_init, git_vault_set_remote, git_vault_status, git_vault_sync,
    index_single_note, inspect_base64_payload, inspect_large_file, list_note_history,
    list_sync_conflicts, list_trash_items, list_vault_backups, list_vault_tags, merge_large_files,
    move_to_trash, open_vault, purge_trash_item, read_large_file_chunk, read_note,
    read_note_revision, rebuild_vault_index, record_note_revision, remove_note_from_index,
    rename_folder, rename_note, resolve_vault_path, resolve_wikilink, restore_trash_item,
    restore_vault_backup, rewrite_wikilinks_on_rename, save_image_asset, search_large_file,
    search_vault, split_large_file, transform_large_file, vault_find_replace, write_note,
    BacklinkItem, BackupSnapshot, Base64InspectResult, Base64ToBinaryResult, BinaryToBase64Result,
    GitSyncResult, GitVaultStatus, LargeFileChunk, LargeFileInfo, LargeFileSearchResult,
    LargeFileSplitResult, LargeFileTransformOp, LargeFileTransformResult, NoteEntry, NoteRevision,
    OrphanAssetInfo, OrphanCleanResult, SearchHit, SyncConflictPair, TagSummary, TrashItem,
    VaultActivityStats, VaultGraph, VaultReplaceReport, VaultSnapshot,
};
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
#[cfg(not(mobile))]
use serde::Deserialize;
use serde::Serialize;
use tauri::ipc::{Channel, Response};
#[cfg(not(mobile))]
use tauri::webview::PageLoadEvent;
#[cfg(not(mobile))]
use tauri::{WebviewUrl, WebviewWindowBuilder};
use tauri::{AppHandle, Emitter, Manager, State, Url, WebviewWindow};
use tokio::sync::{mpsc, Notify};
use tokio_util::sync::CancellationToken;

enum SaveJob {
    Write {
        root: PathBuf,
        rel_path: String,
        content: String,
        ack: Option<tokio::sync::oneshot::Sender<Result<(), String>>>,
    },
    Flush {
        ack: tokio::sync::oneshot::Sender<()>,
    },
}

/// Dedicated single-threaded background save worker (`docrun-save-worker`).
/// Guarantees:
/// 1. Zero file I/O or SQLite indexing on the UI / Tauri main thread.
/// 2. Strict per-file write ordering & automatic write coalescing under burst saves.
/// 3. Zero SQLite lock contention because indexing runs sequentially on this thread.
struct SaveWorker {
    tx: Mutex<std_mpsc::Sender<SaveJob>>,
}

impl SaveWorker {
    fn spawn(last_internal_write: Arc<Mutex<Instant>>) -> Self {
        let (tx, rx) = std_mpsc::channel::<SaveJob>();
        let _ = std::thread::Builder::new()
            .name("docrun-save-worker".to_string())
            .spawn(move || {
                while let Ok(first) = rx.recv() {
                    let mut pending_batch = vec![first];
                    while let Ok(more) = rx.try_recv() {
                        pending_batch.push(more);
                    }

                    // Coalesce consecutive writes targeting the same (root, rel_path) while preserving order
                    let mut order: Vec<(PathBuf, String)> = Vec::new();
                    let mut coalesced: HashMap<
                        (PathBuf, String),
                        (String, Vec<tokio::sync::oneshot::Sender<Result<(), String>>>),
                    > = HashMap::new();
                    let mut flushes: Vec<tokio::sync::oneshot::Sender<()>> = Vec::new();

                    for job in pending_batch {
                        match job {
                            SaveJob::Write {
                                root,
                                rel_path,
                                content,
                                ack,
                            } => {
                                let key = (root, rel_path);
                                if let Some(entry) = coalesced.get_mut(&key) {
                                    entry.0 = content;
                                    if let Some(ch) = ack {
                                        entry.1.push(ch);
                                    }
                                } else {
                                    order.push(key.clone());
                                    let mut acks = Vec::new();
                                    if let Some(ch) = ack {
                                        acks.push(ch);
                                    }
                                    coalesced.insert(key, (content, acks));
                                }
                            }
                            SaveJob::Flush { ack } => {
                                flushes.push(ack);
                            }
                        }
                    }

                    for key in order {
                        let Some((content, acks)) = coalesced.remove(&key) else {
                            continue;
                        };
                        let (root, rel_path) = key;
                        if let Ok(mut guard) = last_internal_write.lock() {
                            *guard = Instant::now();
                        }
                        let write_res = write_note(&root, &rel_path, &content)
                            .map_err(|e| e.to_string());
                        if let Ok(mut guard) = last_internal_write.lock() {
                            *guard = Instant::now();
                        }

                        // Notify callers immediately once the atomic disk write completes
                        for ch in acks {
                            let _ = ch.send(write_res.clone());
                        }

                        if write_res.is_ok() {
                            let _ = index_single_note(&root, &rel_path, &content);
                            // Record throttled note revision snapshot (every 3 minutes or large edits)
                            let _ = record_note_revision(&root, &rel_path, &content, 180);
                        }
                    }

                    for flush_ack in flushes {
                        let _ = flush_ack.send(());
                    }
                }
            });

        Self { tx: Mutex::new(tx) }
    }

    fn enqueue(&self, job: SaveJob) -> Result<(), String> {
        let tx = self.tx.lock().map_err(|e| e.to_string())?;
        tx.send(job)
            .map_err(|e| format!("background save worker stopped: {e}"))
    }
}

pub struct AppState {
    active_runs: Arc<Mutex<HashMap<String, CancellationToken>>>,
    active_stdin: Arc<Mutex<HashMap<String, mpsc::Sender<String>>>>,
    active_ai: Arc<Mutex<HashMap<String, CancellationToken>>>,
    current_vault: Arc<Mutex<Option<PathBuf>>>,
    companion: Mutex<Option<CompanionHandle>>,
    vault_watcher: Mutex<Option<RecommendedWatcher>>,
    last_internal_write: Arc<Mutex<Instant>>,
    save_worker: SaveWorker,
    pending_open_files: Mutex<Vec<String>>,
    #[allow(dead_code)]
    saved_window_bounds: Mutex<Option<(tauri::PhysicalPosition<i32>, tauri::PhysicalSize<u32>)>>,
    #[allow(dead_code)]
    reader_webview_load_seq: Arc<AtomicU64>,
    #[allow(dead_code)]
    reader_webview_finished: Arc<Notify>,
    #[allow(dead_code)]
    reader_webview_lock: Arc<tokio::sync::Mutex<()>>,
}

impl Default for AppState {
    fn default() -> Self {
        let last_internal_write =
            Arc::new(Mutex::new(Instant::now() - Duration::from_secs(10)));
        let save_worker = SaveWorker::spawn(Arc::clone(&last_internal_write));
        let initial_open_files = extract_openable_paths(std::env::args().skip(1));
        Self {
            active_runs: Arc::new(Mutex::new(HashMap::new())),
            active_stdin: Arc::new(Mutex::new(HashMap::new())),
            active_ai: Arc::new(Mutex::new(HashMap::new())),
            current_vault: Arc::new(Mutex::new(None)),
            companion: Mutex::new(None),
            vault_watcher: Mutex::new(None),
            last_internal_write,
            save_worker,
            pending_open_files: Mutex::new(initial_open_files),
            saved_window_bounds: Mutex::new(None),
            reader_webview_load_seq: Arc::new(AtomicU64::new(0)),
            reader_webview_finished: Arc::new(Notify::new()),
            reader_webview_lock: Arc::new(tokio::sync::Mutex::new(())),
        }
    }
}

fn mark_internal_write(state: &State<'_, AppState>) {
    if let Ok(mut guard) = state.last_internal_write.lock() {
        *guard = Instant::now();
    }
}

/// Watch the active Vault directory so external edits (e.g. VSCode / git pull)
/// emit a debounced `"vault-changed"` event to refresh the UI automatically,
/// while strictly ignoring DocRun's own internal saves to avoid stutter/feedback loops.
fn start_vault_watcher(app: &AppHandle, state: &State<'_, AppState>, root: &PathBuf) {
    let app_handle = app.clone();
    let root_clone = root.clone();
    let last_emit = Arc::new(Mutex::new(Instant::now() - Duration::from_secs(5)));
    let last_internal = Arc::clone(&state.last_internal_write);

    let watcher = notify::recommended_watcher(move |res: Result<Event, notify::Error>| {
        let Ok(event) = res else { return };
        if !matches!(
            event.kind,
            EventKind::Create(_) | EventKind::Modify(_) | EventKind::Remove(_)
        ) {
            return;
        }
        // Ignore filesystem notifications caused by DocRun's own recent save/create/rename/delete
        if let Ok(internal_ts) = last_internal.lock() {
            if internal_ts.elapsed() < Duration::from_secs(2) {
                return;
            }
        }
        let is_user_file = event.paths.iter().any(|p| {
            let rel = p.strip_prefix(&root_clone).unwrap_or(p);
            let first_comp = rel
                .components()
                .next()
                .map(|c| c.as_os_str().to_string_lossy().into_owned())
                .unwrap_or_default();
            let file_name = p
                .file_name()
                .map(|c| c.to_string_lossy().into_owned())
                .unwrap_or_default();
            if first_comp.starts_with('.') || file_name.starts_with('.') {
                return false;
            }
            p.is_dir()
                || p.extension()
                    .and_then(|e| e.to_str())
                    .map(|e| e.eq_ignore_ascii_case("md"))
                    .unwrap_or(false)
        });
        if !is_user_file {
            return;
        }

        if let Ok(mut last) = last_emit.lock() {
            if last.elapsed() < Duration::from_millis(800) {
                return;
            }
            *last = Instant::now();
        }
        let root_bg = root_clone.clone();
        let app_bg = app_handle.clone();
        std::thread::spawn(move || {
            let _ = rebuild_vault_index(&root_bg);
            let _ = app_bg.emit("vault-changed", ());
        });
    });

    if let Ok(mut w) = watcher {
        if w.watch(root, RecursiveMode::Recursive).is_ok() {
            if let Ok(mut guard) = state.vault_watcher.lock() {
                *guard = Some(w);
            }
        }
    }
}

#[derive(Debug, Serialize)]
pub struct AppStatus {
    pub app: &'static str,
    pub version: &'static str,
    pub homepage: &'static str,
    pub sandbox: SandboxCapability,
}

fn locate_runners_dir(app: &AppHandle) -> PathBuf {
    if let Ok(res_dir) = app.path().resource_dir() {
        let bundled = res_dir.join("runners");
        if bundled.is_dir() {
            return bundled;
        }
    }
    let candidates = [PathBuf::from("runners"), PathBuf::from("../runners")];
    candidates
        .into_iter()
        .find(|p| p.is_dir())
        .unwrap_or_else(|| PathBuf::from("runners"))
}

fn load_runner_registry(
    app: &AppHandle,
    state: &State<'_, AppState>,
) -> Result<RunnerRegistry, String> {
    let mut registry =
        RunnerRegistry::load_from_dir(&locate_runners_dir(app)).map_err(|e| e.to_string())?;
    if let Ok(guard) = state.current_vault.lock() {
        if let Some(vault_root) = guard.as_ref() {
            let custom_dir = vault_root.join(".docrun").join("runners");
            let _ = registry.load_overlay_dir(&custom_dir);
        }
    }
    Ok(registry)
}

fn locate_web_dist_dir(app: &AppHandle) -> Option<PathBuf> {
    if let Ok(res_dir) = app.path().resource_dir() {
        let bundled = res_dir.join("frontend-dist");
        if bundled.join("index.html").is_file() {
            return Some(bundled);
        }
    }
    let candidates = [
        PathBuf::from("frontend/dist"),
        PathBuf::from("../frontend/dist"),
    ];
    candidates
        .into_iter()
        .find(|p| p.join("index.html").is_file())
}

fn default_vault_dir(app: &AppHandle) -> PathBuf {
    #[cfg(mobile)]
    {
        if let Ok(data_dir) = app.path().app_local_data_dir() {
            return data_dir.join("DocRunVault");
        }
        if let Ok(data_dir) = app.path().app_data_dir() {
            return data_dir.join("DocRunVault");
        }
    }
    if let Ok(doc_dir) = app.path().document_dir() {
        return doc_dir.join("DocRunVault");
    }
    if let Ok(data_dir) = app.path().app_local_data_dir() {
        return data_dir.join("vault");
    }
    PathBuf::from("DocRunVault")
}

fn active_vault_root(state: &State<'_, AppState>) -> Result<PathBuf, String> {
    let guard = state.current_vault.lock().map_err(|e| e.to_string())?;
    guard
        .clone()
        .ok_or_else(|| "No vault is currently open".to_string())
}

#[tauri::command]
async fn ping() -> AppStatus {
    let sandbox = tokio::task::spawn_blocking(docrun_sandbox::probe_capability)
        .await
        .unwrap_or_else(|_| docrun_sandbox::probe_capability());
    AppStatus {
        app: "DocRun",
        version: env!("CARGO_PKG_VERSION"),
        homepage: "https://docrun.ink",
        sandbox,
    }
}

#[tauri::command]
async fn list_runners(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<RunnerInfo>, String> {
    let runners_dir = locate_runners_dir(&app);
    let vault_root = state
        .current_vault
        .lock()
        .ok()
        .and_then(|g| g.clone());
    tokio::task::spawn_blocking(move || {
        let mut registry =
            RunnerRegistry::load_from_dir(&runners_dir).map_err(|e| e.to_string())?;
        if let Some(root) = vault_root {
            let custom_dir = root.join(".docrun").join("runners");
            let _ = registry.load_overlay_dir(&custom_dir);
        }
        Ok(registry.list_with_status())
    })
    .await
    .map_err(|e| format!("list_runners task failed: {e}"))?
}

#[tauri::command]
fn list_custom_runners(state: State<'_, AppState>) -> Result<Vec<CustomRunnerFile>, String> {
    let root = active_vault_root(&state)?;
    Ok(list_custom_runner_files(&root))
}

#[tauri::command]
fn save_custom_runner(
    state: State<'_, AppState>,
    toml_content: String,
) -> Result<CustomRunnerFile, String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    save_custom_runner_toml(&root, &toml_content)
}

#[tauri::command]
fn delete_custom_runner(state: State<'_, AppState>, id: String) -> Result<bool, String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    delete_custom_runner_toml(&root, &id)
}

// --- Vault Commands ---

#[tauri::command]
async fn vault_open_default(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<VaultSnapshot, String> {
    let dir = default_vault_dir(&app);
    let snapshot = tokio::task::spawn_blocking(move || {
        ensure_starter_vault(&dir).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("vault_open_default task failed: {e}"))??;
    let root = PathBuf::from(&snapshot.root);
    start_vault_watcher(&app, &state, &root);
    {
        let mut guard = state.current_vault.lock().map_err(|e| e.to_string())?;
        *guard = Some(root.clone());
    }
    // Rebuild SQLite index asynchronously on a background thread so initial open is instantaneous
    std::thread::spawn(move || {
        let _ = rebuild_vault_index(&root);
    });
    Ok(snapshot)
}

#[tauri::command]
async fn vault_open(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<VaultSnapshot, String> {
    let snapshot = tokio::task::spawn_blocking(move || {
        open_vault(&PathBuf::from(path)).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("vault_open task failed: {e}"))??;
    let root = PathBuf::from(&snapshot.root);
    start_vault_watcher(&app, &state, &root);
    {
        let mut guard = state.current_vault.lock().map_err(|e| e.to_string())?;
        *guard = Some(root.clone());
    }
    std::thread::spawn(move || {
        let _ = rebuild_vault_index(&root);
    });
    Ok(snapshot)
}

#[tauri::command]
async fn vault_refresh(state: State<'_, AppState>) -> Result<VaultSnapshot, String> {
    let root = active_vault_root(&state)?;
    let root_idx = root.clone();
    let snapshot = tokio::task::spawn_blocking(move || {
        open_vault(&root).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("vault_refresh task failed: {e}"))??;
    std::thread::spawn(move || {
        let _ = rebuild_vault_index(&root_idx);
    });
    Ok(snapshot)
}

#[tauri::command]
async fn vault_read_note(state: State<'_, AppState>, rel_path: String) -> Result<String, String> {
    let root = active_vault_root(&state)?;
    tokio::task::spawn_blocking(move || read_note(&root, &rel_path).map_err(|e| e.to_string()))
        .await
        .map_err(|e| format!("read task failed: {e}"))?
}

#[tauri::command]
async fn vault_write_note(
    state: State<'_, AppState>,
    rel_path: String,
    content: String,
) -> Result<(), String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    let (ack_tx, ack_rx) = tokio::sync::oneshot::channel();
    state.save_worker.enqueue(SaveJob::Write {
        root,
        rel_path,
        content,
        ack: Some(ack_tx),
    })?;
    ack_rx
        .await
        .map_err(|_| "background save worker closed unexpectedly".to_string())?
}

#[tauri::command]
async fn vault_flush_saves(state: State<'_, AppState>) -> Result<(), String> {
    let (ack_tx, ack_rx) = tokio::sync::oneshot::channel();
    state.save_worker.enqueue(SaveJob::Flush { ack: ack_tx })?;
    let _ = ack_rx.await;
    Ok(())
}

#[tauri::command]
fn vault_create_note(
    state: State<'_, AppState>,
    rel_path: String,
    initial_content: Option<String>,
) -> Result<NoteEntry, String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    let title = PathBuf::from(&rel_path)
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "Untitled".to_string());
    let content = initial_content.unwrap_or_else(|| format!("# {title}\n\n"));
    let entry = create_note(&root, &rel_path, &content).map_err(|e| e.to_string())?;
    let _ = index_single_note(&root, &entry.rel_path, &content);
    Ok(entry)
}

#[tauri::command]
fn vault_rename_note(
    state: State<'_, AppState>,
    old_rel_path: String,
    new_rel_path: String,
) -> Result<String, String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    let new_path = rename_note(&root, &old_rel_path, &new_rel_path).map_err(|e| e.to_string())?;
    let _ = remove_note_from_index(&root, &old_rel_path);
    if let Ok(content) = read_note(&root, &new_path) {
        let _ = index_single_note(&root, &new_path, &content);
    }
    let _ = rewrite_wikilinks_on_rename(&root, &old_rel_path, &new_path);
    Ok(new_path)
}

#[tauri::command]
fn vault_delete_note(state: State<'_, AppState>, rel_path: String) -> Result<(), String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    // Move safely into `.docrun/trash` so accidental deletes are always recoverable
    move_to_trash(&root, &rel_path).map_err(|e| e.to_string())?;
    let _ = remove_note_from_index(&root, &rel_path);
    Ok(())
}

// --- Vault Backups, Trash, Version History, Git Sync & Global Replace ---

#[tauri::command]
async fn vault_create_backup(
    state: State<'_, AppState>,
    label: Option<String>,
    max_backups: Option<usize>,
) -> Result<BackupSnapshot, String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    tokio::task::spawn_blocking(move || {
        create_vault_backup(&root, label.as_deref(), max_backups.unwrap_or(10))
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("vault_create_backup failed: {e}"))?
}

#[tauri::command]
async fn vault_list_backups(state: State<'_, AppState>) -> Result<Vec<BackupSnapshot>, String> {
    let root = active_vault_root(&state)?;
    tokio::task::spawn_blocking(move || list_vault_backups(&root).map_err(|e| e.to_string()))
        .await
        .map_err(|e| format!("vault_list_backups failed: {e}"))?
}

#[tauri::command]
async fn vault_restore_backup(
    state: State<'_, AppState>,
    backup_id: String,
) -> Result<BackupSnapshot, String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    tokio::task::spawn_blocking(move || {
        restore_vault_backup(&root, &backup_id).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("vault_restore_backup failed: {e}"))?
}

#[tauri::command]
async fn vault_delete_backup(
    state: State<'_, AppState>,
    backup_id: String,
) -> Result<(), String> {
    let root = active_vault_root(&state)?;
    tokio::task::spawn_blocking(move || {
        delete_vault_backup(&root, &backup_id).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("vault_delete_backup failed: {e}"))?
}

#[tauri::command]
async fn vault_list_trash(state: State<'_, AppState>) -> Result<Vec<TrashItem>, String> {
    let root = active_vault_root(&state)?;
    tokio::task::spawn_blocking(move || list_trash_items(&root).map_err(|e| e.to_string()))
        .await
        .map_err(|e| format!("vault_list_trash failed: {e}"))?
}

#[tauri::command]
async fn vault_restore_trash(
    state: State<'_, AppState>,
    trash_id: String,
) -> Result<String, String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    tokio::task::spawn_blocking(move || {
        restore_trash_item(&root, &trash_id).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("vault_restore_trash failed: {e}"))?
}

#[tauri::command]
async fn vault_purge_trash(
    state: State<'_, AppState>,
    trash_id: String,
) -> Result<(), String> {
    let root = active_vault_root(&state)?;
    tokio::task::spawn_blocking(move || {
        purge_trash_item(&root, &trash_id).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("vault_purge_trash failed: {e}"))?
}

#[tauri::command]
async fn vault_empty_trash(state: State<'_, AppState>) -> Result<usize, String> {
    let root = active_vault_root(&state)?;
    tokio::task::spawn_blocking(move || empty_trash(&root).map_err(|e| e.to_string()))
        .await
        .map_err(|e| format!("vault_empty_trash failed: {e}"))?
}

#[tauri::command]
async fn vault_list_history(
    state: State<'_, AppState>,
    rel_path: String,
) -> Result<Vec<NoteRevision>, String> {
    let root = active_vault_root(&state)?;
    tokio::task::spawn_blocking(move || {
        list_note_history(&root, &rel_path).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("vault_list_history failed: {e}"))?
}

#[tauri::command]
async fn vault_read_revision(
    state: State<'_, AppState>,
    rel_path: String,
    rev_id: String,
) -> Result<String, String> {
    let root = active_vault_root(&state)?;
    tokio::task::spawn_blocking(move || {
        read_note_revision(&root, &rel_path, &rev_id).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("vault_read_revision failed: {e}"))?
}

#[tauri::command]
async fn vault_git_status(state: State<'_, AppState>) -> Result<GitVaultStatus, String> {
    let root = active_vault_root(&state)?;
    tokio::task::spawn_blocking(move || git_vault_status(&root))
        .await
        .map_err(|e| format!("vault_git_status failed: {e}"))
}

#[tauri::command]
async fn vault_git_init(state: State<'_, AppState>) -> Result<GitSyncResult, String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    tokio::task::spawn_blocking(move || git_vault_init(&root))
        .await
        .map_err(|e| format!("vault_git_init failed: {e}"))?
}

#[tauri::command]
async fn vault_git_sync(
    state: State<'_, AppState>,
    commit_message: String,
    do_pull: bool,
    do_push: bool,
) -> Result<GitSyncResult, String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    tokio::task::spawn_blocking(move || git_vault_sync(&root, &commit_message, do_pull, do_push))
        .await
        .map_err(|e| format!("vault_git_sync failed: {e}"))?
}

#[tauri::command]
async fn vault_git_set_remote(
    state: State<'_, AppState>,
    remote_url: String,
) -> Result<GitSyncResult, String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    tokio::task::spawn_blocking(move || git_vault_set_remote(&root, &remote_url))
        .await
        .map_err(|e| format!("vault_git_set_remote failed: {e}"))?
}

#[tauri::command]
async fn vault_find_orphan_assets(
    state: State<'_, AppState>,
) -> Result<Vec<OrphanAssetInfo>, String> {
    let root = active_vault_root(&state)?;
    tokio::task::spawn_blocking(move || find_orphan_assets(&root))
        .await
        .map_err(|e| format!("vault_find_orphan_assets failed: {e}"))?
}

#[tauri::command]
async fn vault_clean_orphan_assets(
    state: State<'_, AppState>,
    rel_paths: Vec<String>,
) -> Result<OrphanCleanResult, String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    tokio::task::spawn_blocking(move || clean_orphan_assets(&root, &rel_paths))
        .await
        .map_err(|e| format!("vault_clean_orphan_assets failed: {e}"))?
}

#[tauri::command]
async fn vault_webdav_test(config: WebDavConfig) -> Result<WebDavTestResult, String> {
    test_webdav_connection(&config).await
}

#[tauri::command]
async fn vault_webdav_sync(
    state: State<'_, AppState>,
    config: WebDavConfig,
) -> Result<WebDavSyncReport, String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    sync_vault_webdav(&root, &config).await
}

#[tauri::command]
async fn vault_webdav_backup(
    state: State<'_, AppState>,
    config: WebDavConfig,
    backup_root: String,
    timestamped_subfolder: Option<bool>,
) -> Result<WebDavSyncReport, String> {
    let root = active_vault_root(&state)?;
    backup_vault_webdav(
        &root,
        &config,
        &backup_root,
        timestamped_subfolder.unwrap_or(false),
    )
    .await
}

#[tauri::command]
async fn vault_s3_test(config: S3BackupConfig) -> Result<S3TestResult, String> {
    test_s3_connection(&config).await
}

#[tauri::command]
async fn vault_s3_sync(
    state: State<'_, AppState>,
    config: S3BackupConfig,
    sync_prefix: Option<String>,
) -> Result<S3SyncReport, String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    sync_vault_s3(&root, &config, sync_prefix.as_deref().unwrap_or("DocRunVault")).await
}

#[tauri::command]
async fn vault_s3_backup(
    state: State<'_, AppState>,
    config: S3BackupConfig,
    timestamped_subfolder: Option<bool>,
) -> Result<S3BackupReport, String> {
    let root = active_vault_root(&state)?;
    backup_vault_s3(&root, &config, timestamped_subfolder.unwrap_or(false)).await
}

#[cfg(not(mobile))]
const BAIDU_OAUTH_WINDOW_LABEL: &str = "docrun-baidu-oauth";
#[cfg(not(mobile))]
static BAIDU_OAUTH_POLL_GEN: AtomicU64 = AtomicU64::new(0);

#[cfg(not(mobile))]
async fn read_oauth_window_href_and_oob_code(win: &WebviewWindow) -> Option<(String, String)> {
    let (tx, rx) = tokio::sync::oneshot::channel::<String>();
    let tx_slot = Arc::new(Mutex::new(Some(tx)));
    let script = r#"(function(){try{var href=location.href||"";var oobCode="";var bodyText=(document.body&&document.body.innerText)?document.body.innerText:"";var isOobPage=bodyText.indexOf("\u590d\u5236\u6388\u6743\u7801")>=0||bodyText.indexOf("\u672c\u6388\u6743\u7801\u4e00\u6b21\u6027\u6709\u6548")>=0||href.indexOf("login_success")>=0;if(isOobPage){var el=document.getElementById("Verifier")||document.querySelector("input[name='code']")||document.querySelector(".oauth-code");if(el){oobCode=(el.value||el.textContent||"").trim();}if(!oobCode){var inputs=document.querySelectorAll("input, textarea");for(var i=0;i<inputs.length;i++){var v=(inputs[i].value||"").trim();if(/^[0-9a-fA-F]{20,64}$/.test(v)){oobCode=v;break;}}}}return JSON.stringify({href:href,oobCode:oobCode});}catch(e){return JSON.stringify({href:"",oobCode:""});}})()"#;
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
    let raw = tokio::time::timeout(Duration::from_millis(1200), rx)
        .await
        .ok()?
        .ok()?;
    let trimmed = raw.trim();
    let parsed: serde_json::Value = serde_json::from_str::<serde_json::Value>(trimmed)
        .ok()
        .and_then(|v| {
            if let Some(s) = v.as_str() {
                serde_json::from_str::<serde_json::Value>(s).ok()
            } else {
                Some(v)
            }
        })?;
    let href = parsed
        .get("href")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let oob_code = parsed
        .get("oobCode")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    Some((href, oob_code))
}

#[tauri::command]
fn vault_baidu_builtin_defaults() -> BaiduPanBuiltinDefaults {
    get_baidu_builtin_defaults()
}

#[tauri::command]
fn vault_baidu_auth_url(app_key: String, use_implicit: Option<bool>) -> Result<String, String> {
    build_baidu_auth_url(&app_key, use_implicit.unwrap_or(false))
}

#[tauri::command]
async fn vault_baidu_device_code(app_key: String) -> Result<BaiduDeviceCodeResult, String> {
    request_baidu_device_code(&app_key).await
}

#[tauri::command]
async fn vault_baidu_device_token(
    app_key: String,
    secret_key: String,
    device_code: String,
) -> Result<BaiduDeviceTokenPollResult, String> {
    poll_baidu_device_token(&app_key, &secret_key, &device_code).await
}

#[tauri::command]
async fn vault_baidu_complete_oauth_callback(
    callback_url: String,
    app_key: String,
    secret_key: String,
    relay_url: Option<String>,
) -> Result<BaiduOAuthSuccessEvent, String> {
    let trimmed = callback_url.trim();
    if trimmed.starts_with("docrun://oauth/baidu") || trimmed.contains("refresh_token=") {
        let (token, app_name) = parse_baidu_relay_callback_url(trimmed, None)?;
        let relay = relay_url
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| DEFAULT_BAIDU_OAUTH_RELAY_URL.to_string());
        let remote_root = app_name
            .as_deref()
            .map(|n| format!("/apps/{n}/Vault"))
            .unwrap_or_else(|| "/apps/docrun/Vault".to_string());
        let test_cfg = BaiduPanConfig {
            oauth_relay_url: relay.clone(),
            app_key: String::new(),
            secret_key: String::new(),
            access_token: token.access_token.clone(),
            refresh_token: token.refresh_token.clone(),
            expires_at_unix: token.expires_at_unix,
            remote_root,
            sync_ebook_files: false,
            conflict_strategy: SyncConflictStrategy::default(),
            auto_clean_orphans: false,
            e2ee_passphrase: None,
        };
        let user = test_baidu_pan_connection(&test_cfg).await.ok();
        return Ok(BaiduOAuthSuccessEvent {
            mode: "relay".to_string(),
            token,
            user,
            app_name,
            oauth_relay_url: Some(relay),
        });
    }

    let eff_key = resolve_effective_app_key(&app_key);
    let eff_secret = resolve_effective_secret_key(&secret_key);
    let parsed = parse_baidu_oauth_callback_url(trimmed)
        .ok_or_else(|| "未在回调链接中解析到 code 或 access_token".to_string())?;
    complete_baidu_oauth_parsed(parsed, &eff_key, &eff_secret).await
}

/// Zero-config 1-click Baidu Netdisk OAuth login via `https://docrun.ink/oauth/baidu/*` Cloudflare Worker.
/// - Desktop: binds an ephemeral loopback listener (`127.0.0.1:<free_port>`), opens DocRun's built-in
///   isolated OAuth WebView window, verifies CSRF `nonce`, fetches user info/quota, emits
///   `"baidu-pan://oauth-success"`, closes the login window, and focuses DocRun.
/// - Mobile: returns the Android relay start URL for the in-app OAuth WebView / Deep Link (`docrun://oauth/baidu`).
#[tauri::command]
async fn vault_baidu_relay_login(
    app: AppHandle,
    relay_url: Option<String>,
) -> Result<String, String> {
    let relay = relay_url
        .map(|s| s.trim().trim_end_matches('/').to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| DEFAULT_BAIDU_OAUTH_RELAY_URL.to_string());

    // Pre-flight check so users get an instant, clear message if Worker is not yet deployed/configured
    let _ = check_baidu_relay_health(&relay).await?;
    let nonce = uuid::Uuid::new_v4().simple().to_string();

    #[cfg(mobile)]
    {
        let _ = app;
        return Ok(format!("{relay}/start?platform=android&nonce={nonce}"));
    }

    #[cfg(not(mobile))]
    {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .map_err(|e| format!("无法绑定本地 OAuth 回调端口: {e}"))?;
        let port = listener
            .local_addr()
            .map_err(|e| format!("无法获取本地回调端口: {e}"))?
            .port();
        let start_url = format!("{relay}/start?platform=desktop&port={port}&nonce={nonce}");

        let parsed_start = Url::parse(&start_url)
            .map_err(|e| format!("无效的百度授权链接: {e}"))?;

        if let Some(existing) = app.get_webview_window(BAIDU_OAUTH_WINDOW_LABEL) {
            let _ = existing.unminimize();
            let _ = existing.show();
            let _ = existing.set_focus();
            let _ = existing.navigate(parsed_start);
        } else {
            WebviewWindowBuilder::new(
                &app,
                BAIDU_OAUTH_WINDOW_LABEL,
                WebviewUrl::External(parsed_start),
            )
            .title("登录百度网盘 — DocRun")
            .user_agent(CHROME_USER_AGENT)
            .inner_size(900.0, 680.0)
            .incognito(true)
            .decorations(true)
            .visible(true)
            .build()
            .map_err(|e| format!("无法打开应用内百度网盘登录窗口: {e}"))?;
        }

        let gen = BAIDU_OAUTH_POLL_GEN.fetch_add(1, Ordering::SeqCst) + 1;
        let app_clone = app.clone();
        let relay_clone = relay.clone();
        let nonce_clone = nonce.clone();

        tokio::spawn(async move {
            let deadline = tokio::time::Instant::now() + Duration::from_secs(300);
            loop {
                if BAIDU_OAUTH_POLL_GEN.load(Ordering::SeqCst) != gen {
                    break;
                }
                if app_clone.get_webview_window(BAIDU_OAUTH_WINDOW_LABEL).is_none() {
                    break;
                }
                let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
                if remaining.is_zero() {
                    break;
                }
                let accept_res = tokio::time::timeout(
                    remaining.min(Duration::from_millis(800)),
                    listener.accept(),
                )
                .await;
                let Ok(Ok((mut stream, _addr))) = accept_res else {
                    continue;
                };

                let mut buf = vec![0u8; 8192];
                let n = match tokio::time::timeout(Duration::from_secs(3), stream.read(&mut buf)).await {
                    Ok(Ok(n)) if n > 0 => n,
                    _ => continue,
                };
                let req_str = String::from_utf8_lossy(&buf[..n]);
                let first_line = req_str.lines().next().unwrap_or("");
                let target_path = first_line.split_whitespace().nth(1).unwrap_or("/");

                if target_path == "/favicon.ico" {
                    let _ = stream
                        .write_all(b"HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n")
                        .await;
                    continue;
                }

                let full_url = format!("http://127.0.0.1:{port}{target_path}");
                match parse_baidu_relay_callback_url(&full_url, Some(&nonce_clone)) {
                    Ok((token, app_name)) => {
                        let html = "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"/><title>授权成功 — DocRun</title></head><body style=\"margin:0;background:#0f172a;color:#38bdf8;font-family:sans-serif;display:flex;min-height:100vh;align-items:center;justify-content:center\"><div>✓ 百度网盘授权成功，正在返回 DocRun...</div></body></html>";
                        let resp = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{}",
                            html.len(),
                            html
                        );
                        let _ = stream.write_all(resp.as_bytes()).await;
                        let _ = stream.shutdown().await;

                        let remote_root = app_name
                            .as_deref()
                            .map(|n| format!("/apps/{n}/Vault"))
                            .unwrap_or_else(|| "/apps/docrun/Vault".to_string());
                        let test_cfg = BaiduPanConfig {
                            oauth_relay_url: relay_clone.clone(),
                            app_key: String::new(),
                            secret_key: String::new(),
                            access_token: token.access_token.clone(),
                            refresh_token: token.refresh_token.clone(),
                            expires_at_unix: token.expires_at_unix,
                            remote_root,
                            sync_ebook_files: false,
                            conflict_strategy: SyncConflictStrategy::default(),
                            auto_clean_orphans: false,
                            e2ee_passphrase: None,
                        };
                        let user = test_baidu_pan_connection(&test_cfg).await.ok();
                        let ev = BaiduOAuthSuccessEvent {
                            mode: "relay".to_string(),
                            token,
                            user,
                            app_name,
                            oauth_relay_url: Some(relay_clone),
                        };
                        let _ = app_clone.emit("baidu-pan://oauth-success", ev);
                        if let Some(w) = app_clone.get_webview_window(BAIDU_OAUTH_WINDOW_LABEL) {
                            let _ = w.close();
                        }
                        if let Some(main_win) = app_clone.get_webview_window("main") {
                            let _ = main_win.unminimize();
                            let _ = main_win.set_focus();
                        }
                        break;
                    }
                    Err(err_msg) => {
                        let html = format!(
                            "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"/><title>授权失败 — DocRun</title></head><body style=\"font-family:sans-serif;padding:40px;text-align:center\"><h2>百度网盘授权失败</h2><p>{err_msg}</p></body></html>"
                        );
                        let resp = format!(
                            "HTTP/1.1 400 Bad Request\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{}",
                            html.len(),
                            html
                        );
                        let _ = stream.write_all(resp.as_bytes()).await;
                        let _ = stream.shutdown().await;
                        let _ = app_clone.emit("baidu-pan://oauth-error", err_msg);
                        if let Some(w) = app_clone.get_webview_window(BAIDU_OAUTH_WINDOW_LABEL) {
                            let _ = w.close();
                        }
                        break;
                    }
                }
            }
        });

        Ok(start_url)
    }
}

async fn complete_baidu_oauth_parsed(
    parsed: BaiduOAuthCallbackParsed,
    eff_key: &str,
    eff_secret: &str,
) -> Result<BaiduOAuthSuccessEvent, String> {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);

    let (mode, token) = match parsed {
        BaiduOAuthCallbackParsed::ImplicitToken {
            access_token,
            expires_in,
            scope,
        } => (
            "implicit".to_string(),
            BaiduPanTokenResult {
                access_token,
                refresh_token: String::new(),
                expires_in,
                expires_at_unix: now.saturating_add(expires_in),
                scope,
            },
        ),
        BaiduOAuthCallbackParsed::AuthCode(code) => {
            let tok = exchange_baidu_auth_code(eff_key, eff_secret, &code).await?;
            ("code".to_string(), tok)
        }
    };

    let defaults = get_baidu_builtin_defaults();
    let test_cfg = BaiduPanConfig {
        oauth_relay_url: String::new(),
        app_key: eff_key.to_string(),
        secret_key: eff_secret.to_string(),
        access_token: token.access_token.clone(),
        refresh_token: token.refresh_token.clone(),
        expires_at_unix: token.expires_at_unix,
        remote_root: defaults.default_remote_root,
        sync_ebook_files: false,
        conflict_strategy: SyncConflictStrategy::default(),
        auto_clean_orphans: false,
        e2ee_passphrase: None,
    };
    let user = test_baidu_pan_connection(&test_cfg).await.ok();
    Ok(BaiduOAuthSuccessEvent {
        mode,
        token,
        user,
        app_name: None,
        oauth_relay_url: None,
    })
}

/// Open official Baidu OAuth 2.0 authorization page inside an isolated native window
/// and automatically capture the `oob` callback (`code` or `#access_token=`).
/// Returns `"code"` (Authorization Code) or `"implicit"` (Implicit Grant).
#[tauri::command]
async fn vault_baidu_oauth_window_login(
    app: AppHandle,
    app_key: String,
    secret_key: String,
) -> Result<String, String> {
    let eff_key = resolve_effective_app_key(&app_key);
    let eff_secret = resolve_effective_secret_key(&secret_key);
    if eff_key.is_empty() {
        return Err("请先填写百度网盘开放平台 AppKey".to_string());
    }
    let use_implicit = eff_secret.is_empty();
    let mode_label = if use_implicit { "implicit" } else { "code" };
    let auth_url_str = build_baidu_auth_url(&eff_key, use_implicit)?;

    #[cfg(mobile)]
    {
        let _ = (app, auth_url_str);
        return Err("mobile_bridge".to_string());
    }

    #[cfg(not(mobile))]
    {
        let parsed_url = Url::parse(&auth_url_str)
            .map_err(|e| format!("无效的百度 OAuth 授权地址: {e}"))?;

        if let Some(existing) = app.get_webview_window(BAIDU_OAUTH_WINDOW_LABEL) {
            let _ = existing.unminimize();
            let _ = existing.show();
            let _ = existing.set_focus();
            let _ = existing.navigate(parsed_url);
        } else {
            WebviewWindowBuilder::new(
                &app,
                BAIDU_OAUTH_WINDOW_LABEL,
                WebviewUrl::External(parsed_url),
            )
            .title("百度网盘官方 OAuth 授权登录 — DocRun")
            .user_agent(CHROME_USER_AGENT)
            .inner_size(900.0, 680.0)
            .incognito(true)
            .decorations(true)
            .visible(true)
            .build()
            .map_err(|e| format!("无法打开百度网盘官方授权窗口: {e}"))?;
        }

        let gen = BAIDU_OAUTH_POLL_GEN.fetch_add(1, Ordering::SeqCst) + 1;
        let app_clone = app.clone();
        tokio::spawn(async move {
            for _ in 0..500 {
                tokio::time::sleep(Duration::from_millis(700)).await;
                if BAIDU_OAUTH_POLL_GEN.load(Ordering::SeqCst) != gen {
                    break;
                }
                let Some(win) = app_clone.get_webview_window(BAIDU_OAUTH_WINDOW_LABEL) else {
                    break;
                };

                let mut parsed_hit = win
                    .url()
                    .ok()
                    .and_then(|u| parse_baidu_oauth_callback_url(u.as_str()));

                // Inspect `location.href` (preserves `#access_token=` fragment) & the OOB code `<input>`
                // whenever the window is on `openapi.baidu.com` (Baidu OOB renders the 32-char code
                // directly inside an input box without always changing the URL to `login_success?code=`).
                if parsed_hit.is_none() {
                    let on_openapi = win
                        .url()
                        .map(|u| {
                            let s = u.as_str();
                            s.contains("openapi.baidu.com") || s.contains("login_success")
                        })
                        .unwrap_or(false);
                    if on_openapi {
                        if let Some((href, oob_code)) = read_oauth_window_href_and_oob_code(&win).await {
                            parsed_hit = parse_baidu_oauth_callback_url(&href).or_else(|| {
                                let c = oob_code.trim();
                                if !c.is_empty() && !use_implicit {
                                    Some(BaiduOAuthCallbackParsed::AuthCode(c.to_string()))
                                } else {
                                    None
                                }
                            });
                        }
                    }
                }

                let Some(parsed) = parsed_hit else {
                    continue;
                };

                match complete_baidu_oauth_parsed(parsed, &eff_key, &eff_secret).await {
                    Ok(ev) => {
                        let _ = app_clone.emit("baidu-pan://oauth-success", ev);
                        if let Some(w) = app_clone.get_webview_window(BAIDU_OAUTH_WINDOW_LABEL) {
                            let _ = w.close();
                        }
                        if let Some(main_win) = app_clone.get_webview_window("main") {
                            let _ = main_win.unminimize();
                            let _ = main_win.set_focus();
                        }
                        break;
                    }
                    Err(err_msg) => {
                        let _ = app_clone.emit("baidu-pan://oauth-error", err_msg);
                        break;
                    }
                }
            }
        });

        Ok(mode_label.to_string())
    }
}

#[tauri::command]
async fn vault_baidu_exchange_code(
    app_key: String,
    secret_key: String,
    code: String,
) -> Result<BaiduPanTokenResult, String> {
    exchange_baidu_auth_code(&app_key, &secret_key, &code).await
}

#[tauri::command]
async fn vault_baidu_refresh_token(
    app_key: String,
    secret_key: String,
    refresh_token: String,
) -> Result<BaiduPanTokenResult, String> {
    refresh_baidu_access_token(&app_key, &secret_key, &refresh_token).await
}

#[tauri::command]
async fn vault_baidu_test(config: BaiduPanConfig) -> Result<BaiduPanUserInfo, String> {
    test_baidu_pan_connection(&config).await
}

#[tauri::command]
async fn vault_baidu_sync(
    state: State<'_, AppState>,
    config: BaiduPanConfig,
) -> Result<BaiduPanSyncReport, String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    sync_vault_baidu_pan(&root, &config).await
}

#[tauri::command]
async fn vault_baidu_backup(
    state: State<'_, AppState>,
    config: BaiduPanConfig,
    backup_root: String,
    timestamped_subfolder: Option<bool>,
) -> Result<BaiduPanSyncReport, String> {
    let root = active_vault_root(&state)?;
    backup_vault_baidu_pan(
        &root,
        &config,
        &backup_root,
        timestamped_subfolder.unwrap_or(false),
    )
    .await
}

#[tauri::command]
async fn vault_find_replace_all(
    state: State<'_, AppState>,
    query: String,
    replacement: String,
    use_regex: bool,
    case_sensitive: bool,
    dry_run: bool,
) -> Result<VaultReplaceReport, String> {
    let root = active_vault_root(&state)?;
    if !dry_run {
        mark_internal_write(&state);
    }
    tokio::task::spawn_blocking(move || {
        vault_find_replace(
            &root,
            &query,
            &replacement,
            use_regex,
            case_sensitive,
            dry_run,
        )
    })
    .await
    .map_err(|e| format!("vault_find_replace_all failed: {e}"))?
}

#[tauri::command]
async fn vault_search(
    state: State<'_, AppState>,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<SearchHit>, String> {
    let root = active_vault_root(&state)?;
    tokio::task::spawn_blocking(move || {
        search_vault(&root, &query, limit.unwrap_or(20)).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("vault_search task failed: {e}"))?
}

#[tauri::command]
async fn vault_list_tags(state: State<'_, AppState>) -> Result<Vec<TagSummary>, String> {
    let root = active_vault_root(&state)?;
    tokio::task::spawn_blocking(move || list_vault_tags(&root).map_err(|e| e.to_string()))
        .await
        .map_err(|e| format!("vault_list_tags task failed: {e}"))?
}

#[tauri::command]
async fn vault_get_backlinks(
    state: State<'_, AppState>,
    rel_path: String,
) -> Result<Vec<BacklinkItem>, String> {
    let root = active_vault_root(&state)?;
    tokio::task::spawn_blocking(move || {
        get_note_backlinks(&root, &rel_path).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("vault_get_backlinks task failed: {e}"))?
}

#[tauri::command]
async fn vault_resolve_wikilink(
    state: State<'_, AppState>,
    target: String,
) -> Result<Option<String>, String> {
    let root = active_vault_root(&state)?;
    tokio::task::spawn_blocking(move || {
        resolve_wikilink(&root, &target).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("vault_resolve_wikilink task failed: {e}"))?
}

#[tauri::command]
fn vault_create_folder(state: State<'_, AppState>, rel_path: String) -> Result<String, String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    create_folder(&root, &rel_path).map_err(|e| e.to_string())
}

#[tauri::command]
async fn vault_rename_folder(
    state: State<'_, AppState>,
    old_rel_path: String,
    new_rel_path: String,
) -> Result<String, String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    tokio::task::spawn_blocking(move || {
        rename_folder(&root, &old_rel_path, &new_rel_path).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("vault_rename_folder task failed: {e}"))?
}

#[tauri::command]
async fn vault_delete_folder(
    state: State<'_, AppState>,
    rel_path: String,
) -> Result<usize, String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    tokio::task::spawn_blocking(move || delete_folder(&root, &rel_path).map_err(|e| e.to_string()))
        .await
        .map_err(|e| format!("vault_delete_folder task failed: {e}"))?
}

#[tauri::command]
async fn vault_get_graph(state: State<'_, AppState>) -> Result<VaultGraph, String> {
    let root = active_vault_root(&state)?;
    tokio::task::spawn_blocking(move || get_vault_graph(&root).map_err(|e| e.to_string()))
        .await
        .map_err(|e| format!("vault_get_graph task failed: {e}"))?
}

#[tauri::command]
fn export_write_file(path: String, content: String) -> Result<(), String> {
    let target = PathBuf::from(&path);
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(&target, content).map_err(|e| e.to_string())
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
        return Err("仅支持在外部浏览器打开 http/https 链接".to_string());
    }
    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open")
            .arg(trimmed)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .map_err(|e| format!("无法调用 xdg-open 打开浏览器: {e}"))?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| format!("无法调用 open 打开浏览器: {e}"))?;
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("cmd")
            .args(["/C", "start", "", trimmed])
            .spawn()
            .map_err(|e| format!("无法打开默认浏览器: {e}"))?;
    }
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let _ = trimmed;
        Err("移动端请直接在前端浏览器标签页打开外链".to_string())
    }
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        Ok(())
    }
}

#[tauri::command]
fn vault_save_image(
    state: State<'_, AppState>,
    bytes: Vec<u8>,
    ext: String,
) -> Result<String, String> {
    let root = active_vault_root(&state)?;
    save_image_asset(&root, &bytes, &ext).map_err(|e| e.to_string())
}

#[tauri::command]
async fn vault_read_asset_bytes(
    state: State<'_, AppState>,
    rel_path: String,
) -> Result<Response, String> {
    let root = active_vault_root(&state)?;
    let full = resolve_vault_path(&root, &rel_path).map_err(|e| e.to_string())?;
    let bytes = tokio::fs::read(&full).await.map_err(|e| e.to_string())?;
    Ok(Response::new(bytes))
}

// --- SimpRead-style Reader Commands ---

#[tauri::command]
async fn reader_fetch_url(url: String) -> Result<FetchedPage, String> {
    fetch_webpage(&url).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn reader_save_article(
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
async fn reader_list_articles(state: State<'_, AppState>) -> Result<Vec<SavedArticle>, String> {
    let root = active_vault_root(&state)?;
    tokio::task::spawn_blocking(move || list_saved_articles(&root).map_err(|e| e.to_string()))
        .await
        .map_err(|e| format!("reader_list_articles task failed: {e}"))?
}

#[tauri::command]
async fn reader_load_article(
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
fn reader_delete_article(state: State<'_, AppState>, article_id: String) -> Result<(), String> {
    let root = active_vault_root(&state)?;
    delete_saved_article(&root, &article_id).map_err(|e| e.to_string())
}

#[tauri::command]
async fn reader_prune_unannotated_articles(state: State<'_, AppState>) -> Result<usize, String> {
    let root = active_vault_root(&state)?;
    tokio::task::spawn_blocking(move || {
        prune_unannotated_articles(&root).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("reader_prune_unannotated_articles task failed: {e}"))?
}

#[tauri::command]
fn reader_add_highlight(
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
fn reader_open_webview(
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
async fn reader_webview_fetch(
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
async fn reader_webview_capture(app: AppHandle) -> Result<WebviewFetchResult, String> {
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
fn reader_delete_highlight(
    state: State<'_, AppState>,
    article_id: String,
    highlight_id: String,
) -> Result<(), String> {
    let root = active_vault_root(&state)?;
    delete_highlight(&root, &article_id, &highlight_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn reader_update_highlight_note(
    state: State<'_, AppState>,
    article_id: String,
    highlight_id: String,
    note: Option<String>,
) -> Result<HighlightAnnotation, String> {
    let root = active_vault_root(&state)?;
    update_highlight_note(&root, &article_id, &highlight_id, note).map_err(|e| e.to_string())
}

#[tauri::command]
async fn reader_fetch_image(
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
async fn reader_localize_images(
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
async fn reader_import_ebook(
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
async fn reader_import_ebook_bytes(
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
fn ebook_list_books(state: State<'_, AppState>) -> Result<Vec<EbookBookMeta>, String> {
    let root = active_vault_root(&state)?;
    list_books_on_shelf(&root).map_err(|e| e.to_string())
}

#[tauri::command]
async fn ebook_import_file(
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
async fn ebook_import_bytes(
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
async fn ebook_get_chapter(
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
fn ebook_update_progress(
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
async fn ebook_read_pdf_bytes(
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
fn ebook_delete_book(state: State<'_, AppState>, book_id: String) -> Result<(), String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    delete_book_from_shelf(&root, &book_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn ebook_list_annotations(
    state: State<'_, AppState>,
    book_id: String,
) -> Result<EbookAnnotationsState, String> {
    let root = active_vault_root(&state)?;
    list_book_annotations(&root, &book_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn ebook_add_bookmark(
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
fn ebook_delete_bookmark(
    state: State<'_, AppState>,
    book_id: String,
    bookmark_id: String,
) -> Result<EbookAnnotationsState, String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    delete_book_bookmark(&root, &book_id, &bookmark_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn ebook_add_annotation(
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
fn ebook_update_annotation_note(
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
fn ebook_delete_annotation(
    state: State<'_, AppState>,
    book_id: String,
    annotation_id: String,
) -> Result<EbookAnnotationsState, String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    delete_book_annotation(&root, &book_id, &annotation_id).map_err(|e| e.to_string())
}

#[tauri::command]
async fn ebook_search_text(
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
fn rss_list_state(state: State<'_, AppState>) -> Result<RssState, String> {
    let root = active_vault_root(&state)?;
    list_rss_state(&root).map_err(|e| e.to_string())
}

#[tauri::command]
async fn rss_subscribe(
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
async fn rss_refresh_feed(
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
async fn rss_refresh_all(state: State<'_, AppState>) -> Result<RssState, String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    refresh_all_rss_feeds(&root)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn rss_unsubscribe(state: State<'_, AppState>, feed_id: String) -> Result<RssState, String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    unsubscribe_rss_feed(&root, &feed_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn rss_mark_read(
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
fn rss_set_starred(
    state: State<'_, AppState>,
    item_id: String,
    starred: bool,
) -> Result<RssState, String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    set_rss_starred(&root, &item_id, starred).map_err(|e| e.to_string())
}

#[tauri::command]
fn rss_update_feed(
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
async fn rss_import_opml(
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
fn rss_export_opml(state: State<'_, AppState>) -> Result<String, String> {
    let root = active_vault_root(&state)?;
    export_opml_feeds(&root).map_err(|e| e.to_string())
}

// --- Local Sandbox Runner Commands ---

#[tauri::command]
async fn run_code(
    app: AppHandle,
    state: State<'_, AppState>,
    run_id: String,
    language: String,
    code: String,
    options: RunOptions,
    on_event: Channel<RunEvent>,
) -> Result<(), String> {
    let registry = load_runner_registry(&app, &state)?;
    let spec = registry.resolve(&language).map_err(|e| e.to_string())?.clone();
    let backend = default_backend().map_err(|e| e.to_string())?;

    let cancel = CancellationToken::new();
    {
        let mut runs = state.active_runs.lock().map_err(|e| e.to_string())?;
        runs.insert(run_id.clone(), cancel.clone());
    }

    let live_stdin_rx = if options.interactive_stdin {
        let (stdin_tx, stdin_rx) = mpsc::channel::<String>(32);
        let mut stdin_map = state.active_stdin.lock().map_err(|e| e.to_string())?;
        stdin_map.insert(run_id.clone(), stdin_tx);
        Some(stdin_rx)
    } else {
        None
    };

    let (tx, mut rx) = mpsc::channel::<RunEvent>(64);
    let forwarder = tokio::spawn(async move {
        while let Some(ev) = rx.recv().await {
            if on_event.send(ev).is_err() {
                break;
            }
        }
    });

    let exec_result =
        execute_snippet_with_stdin(&spec, &code, options, backend, live_stdin_rx, tx, cancel).await;
    let _ = forwarder.await;

    if let Ok(mut runs) = state.active_runs.lock() {
        runs.remove(&run_id);
    }
    if let Ok(mut stdin_map) = state.active_stdin.lock() {
        stdin_map.remove(&run_id);
    }

    exec_result.map(|_| ()).map_err(|e| e.to_string())
}

#[tauri::command]
async fn send_run_stdin(
    state: State<'_, AppState>,
    run_id: String,
    input: String,
) -> Result<bool, String> {
    let tx_opt = {
        let map = state.active_stdin.lock().map_err(|e| e.to_string())?;
        map.get(&run_id).cloned()
    };
    if let Some(tx) = tx_opt {
        Ok(tx.send(input).await.is_ok())
    } else {
        Ok(false)
    }
}

#[tauri::command]
fn close_run_stdin(state: State<'_, AppState>, run_id: String) -> Result<bool, String> {
    let mut map = state.active_stdin.lock().map_err(|e| e.to_string())?;
    Ok(map.remove(&run_id).is_some())
}

#[tauri::command]
fn stop_run(state: State<'_, AppState>, run_id: String) -> Result<bool, String> {
    let runs = state.active_runs.lock().map_err(|e| e.to_string())?;
    if let Some(token) = runs.get(&run_id) {
        token.cancel();
        Ok(true)
    } else {
        Ok(false)
    }
}

// --- LAN Desktop Companion Commands ---

#[tauri::command]
fn companion_status(state: State<'_, AppState>) -> Result<CompanionStatus, String> {
    let guard = state.companion.lock().map_err(|e| e.to_string())?;
    Ok(guard
        .as_ref()
        .map(|h| h.status.clone())
        .unwrap_or_default())
}

#[tauri::command]
async fn companion_start(
    app: AppHandle,
    state: State<'_, AppState>,
    port: Option<u16>,
) -> Result<CompanionStatus, String> {
    {
        let guard = state.companion.lock().map_err(|e| e.to_string())?;
        if let Some(existing) = guard.as_ref() {
            return Ok(existing.status.clone());
        }
    }

    let runners_dir = locate_runners_dir(&app);
    let web_dist_dir = locate_web_dist_dir(&app);
    let handle = start_companion_server(
        port.unwrap_or(DEFAULT_COMPANION_PORT),
        runners_dir,
        web_dist_dir,
        Arc::clone(&state.current_vault),
        Arc::clone(&state.active_runs),
        Arc::clone(&state.active_stdin),
    )
    .await?;

    let status = handle.status.clone();
    let mut guard = state.companion.lock().map_err(|e| e.to_string())?;
    *guard = Some(handle);
    Ok(status)
}

#[tauri::command]
fn companion_stop(state: State<'_, AppState>) -> Result<CompanionStatus, String> {
    let mut guard = state.companion.lock().map_err(|e| e.to_string())?;
    if let Some(handle) = guard.take() {
        handle.shutdown.cancel();
    }
    Ok(CompanionStatus::default())
}

// --- EmEditor-Style Streaming Large File & Local File Commands ---

#[tauri::command]
async fn large_file_inspect(path: String) -> Result<LargeFileInfo, String> {
    let p = PathBuf::from(path);
    tokio::task::spawn_blocking(move || inspect_large_file(&p).map_err(|e| e.to_string()))
        .await
        .map_err(|e| format!("large_file_inspect failed: {e}"))?
}

#[tauri::command]
async fn large_file_read_chunk(
    path: String,
    start_line: usize,
    max_lines: usize,
    byte_offset: Option<u64>,
    encoding: Option<String>,
) -> Result<LargeFileChunk, String> {
    let p = PathBuf::from(path);
    tokio::task::spawn_blocking(move || {
        read_large_file_chunk(&p, start_line, max_lines, byte_offset, encoding.as_deref())
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("large_file_read_chunk failed: {e}"))?
}

#[tauri::command]
async fn large_file_search(
    path: String,
    query: String,
    is_regex: bool,
    case_sensitive: bool,
    invert_match: bool,
    max_hits: usize,
    encoding: Option<String>,
) -> Result<LargeFileSearchResult, String> {
    let p = PathBuf::from(path);
    tokio::task::spawn_blocking(move || {
        search_large_file(
            &p,
            &query,
            is_regex,
            case_sensitive,
            invert_match,
            max_hits,
            encoding.as_deref(),
        )
        .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("large_file_search failed: {e}"))?
}

#[tauri::command]
async fn large_file_transform(
    input_path: String,
    output_path: String,
    op: LargeFileTransformOp,
    encoding: Option<String>,
) -> Result<LargeFileTransformResult, String> {
    let inp = PathBuf::from(input_path);
    let out = PathBuf::from(output_path);
    tokio::task::spawn_blocking(move || {
        transform_large_file(&inp, &out, op, encoding.as_deref()).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("large_file_transform failed: {e}"))?
}

#[tauri::command]
async fn large_file_split(
    input_path: String,
    output_dir: String,
    lines_per_file: Option<usize>,
    bytes_per_file: Option<u64>,
) -> Result<LargeFileSplitResult, String> {
    let inp = PathBuf::from(input_path);
    let out_dir = PathBuf::from(output_dir);
    tokio::task::spawn_blocking(move || {
        split_large_file(&inp, &out_dir, lines_per_file, bytes_per_file).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("large_file_split failed: {e}"))?
}

#[tauri::command]
async fn large_file_merge(
    input_paths: Vec<String>,
    output_path: String,
    insert_newline_between: bool,
) -> Result<LargeFileTransformResult, String> {
    let inputs: Vec<PathBuf> = input_paths.into_iter().map(PathBuf::from).collect();
    let out = PathBuf::from(output_path);
    tokio::task::spawn_blocking(move || {
        merge_large_files(&inputs, &out, insert_newline_between).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("large_file_merge failed: {e}"))?
}

#[tauri::command]
async fn binary_to_base64_cmd(
    input_path: String,
    output_path: Option<String>,
    line_wrap: usize,
    include_data_uri: bool,
) -> Result<BinaryToBase64Result, String> {
    let inp = PathBuf::from(input_path);
    let out = output_path.map(PathBuf::from);
    tokio::task::spawn_blocking(move || {
        binary_file_to_base64(&inp, out.as_deref(), line_wrap, include_data_uri)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("binary_to_base64_cmd failed: {e}"))?
}

#[tauri::command]
async fn base64_to_binary_cmd(
    base64_text: Option<String>,
    input_file: Option<String>,
    output_path: String,
) -> Result<Base64ToBinaryResult, String> {
    let inp = input_file.map(PathBuf::from);
    let out = PathBuf::from(output_path);
    tokio::task::spawn_blocking(move || {
        base64_to_binary_file(base64_text.as_deref(), inp.as_deref(), &out)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("base64_to_binary_cmd failed: {e}"))?
}

#[tauri::command]
async fn inspect_base64_cmd(base64_text: String) -> Result<Base64InspectResult, String> {
    tokio::task::spawn_blocking(move || {
        inspect_base64_payload(&base64_text).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("inspect_base64_cmd failed: {e}"))?
}

#[derive(Debug, Clone, Serialize)]
pub struct SystemFontInfo {
    pub family: String,
    pub monospace: bool,
    pub cjk: bool,
}

fn infer_font_flags(family: &str, spacing: &str, lang: &str) -> (bool, bool) {
    let lower = family.to_ascii_lowercase();
    let is_emoji_or_symbol = lower.contains("emoji")
        || lower.contains("symbol")
        || lower.contains("dingbat")
        || lower.contains("signwriting");
    let monospace = !is_emoji_or_symbol
        && (spacing == "100"
            || spacing == "110"
            || lower.contains("mono")
            || lower.contains("code")
            || lower.contains("consolas")
            || lower.contains("courier")
            || lower.contains("menlo")
            || lower.contains("iosevka")
            || lower.contains("hack")
            || lower.contains("term"));
    let cjk = lang.contains("zh")
        || lower.contains("cjk")
        || lower.contains(" sc")
        || lower.contains(" cn")
        || lower.contains("misans")
        || lower.contains("harmony")
        || lower.contains("wenkai")
        || lower.contains("pingfang")
        || lower.contains("yahei")
        || lower.contains("song")
        || lower.contains("hei")
        || lower.contains("kai")
        || lower.contains("ming")
        || lower.contains("sarasa")
        || family.chars().any(|c| ('\u{4E00}'..='\u{9FFF}').contains(&c));
    (monospace, cjk)
}

fn scan_system_fonts_blocking() -> Result<Vec<SystemFontInfo>, String> {
    let mut map: std::collections::BTreeMap<String, SystemFontInfo> =
        std::collections::BTreeMap::new();

    #[cfg(target_os = "linux")]
    {
        let out = std::process::Command::new("fc-list")
            .args(["--format=%{family[0]}\t%{spacing}\t%{lang}\n"])
            .output()
            .map_err(|e| format!("无法调用 fc-list 扫描系统字体: {e}"))?;
        if !out.status.success() {
            return Err(format!(
                "fc-list 执行失败: {}",
                String::from_utf8_lossy(&out.stderr)
            ));
        }
        let stdout = String::from_utf8_lossy(&out.stdout);
        for line in stdout.lines() {
            let mut parts = line.split('\t');
            let raw_family = parts.next().unwrap_or("").trim();
            if raw_family.is_empty() {
                continue;
            }
            let family = raw_family.split(',').next().unwrap_or(raw_family).trim();
            if family.is_empty() {
                continue;
            }
            let spacing = parts.next().unwrap_or("").trim();
            let lang = parts.next().unwrap_or("").trim();
            let (mono, cjk) = infer_font_flags(family, spacing, lang);
            let key = family.to_ascii_lowercase();
            map.entry(key)
                .and_modify(|existing| {
                    existing.monospace = existing.monospace || mono;
                    existing.cjk = existing.cjk || cjk;
                })
                .or_insert_with(|| SystemFontInfo {
                    family: family.to_string(),
                    monospace: mono,
                    cjk,
                });
        }
    }

    #[cfg(target_os = "windows")]
    {
        let out = std::process::Command::new("powershell")
            .args([
                "-NoProfile",
                "-Command",
                "Add-Type -AssemblyName System.Drawing; (New-Object System.Drawing.Text.InstalledFontCollection).Families | ForEach-Object { $_.Name }",
            ])
            .output()
            .map_err(|e| format!("无法扫描 Windows 系统字体: {e}"))?;
        let stdout = String::from_utf8_lossy(&out.stdout);
        for line in stdout.lines() {
            let family = line.trim();
            if family.is_empty() {
                continue;
            }
            let (mono, cjk) = infer_font_flags(family, "", "");
            let key = family.to_ascii_lowercase();
            map.entry(key).or_insert_with(|| SystemFontInfo {
                family: family.to_string(),
                monospace: mono,
                cjk,
            });
        }
    }

    #[cfg(target_os = "macos")]
    {
        let out = std::process::Command::new("atsutil")
            .args(["fonts", "-list"])
            .output()
            .map_err(|e| format!("无法扫描 macOS 系统字体: {e}"))?;
        let stdout = String::from_utf8_lossy(&out.stdout);
        let mut in_families = false;
        for line in stdout.lines() {
            let t = line.trim();
            if t.starts_with("System Families:") {
                in_families = true;
                continue;
            }
            if t.starts_with("System Fonts:") {
                break;
            }
            if !in_families || t.is_empty() {
                continue;
            }
            let (mono, cjk) = infer_font_flags(t, "", "");
            let key = t.to_ascii_lowercase();
            map.entry(key).or_insert_with(|| SystemFontInfo {
                family: t.to_string(),
                monospace: mono,
                cjk,
            });
        }
    }

    #[cfg(target_os = "android")]
    {
        for dir_str in ["/system/fonts", "/product/fonts", "/system_ext/fonts"] {
            if let Ok(entries) = std::fs::read_dir(dir_str) {
                for entry in entries.flatten() {
                    let path = entry.path();
                    let ext = path
                        .extension()
                        .and_then(|s| s.to_str())
                        .map(|s| s.to_ascii_lowercase())
                        .unwrap_or_default();
                    if !matches!(ext.as_str(), "ttf" | "otf" | "ttc") {
                        continue;
                    }
                    let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
                        continue;
                    };
                    let family = stem
                        .split('-')
                        .next()
                        .unwrap_or(stem)
                        .replace('_', " ")
                        .trim()
                        .to_string();
                    if family.is_empty() {
                        continue;
                    }
                    let (mono, cjk) = infer_font_flags(&family, "", "");
                    let key = family.to_ascii_lowercase();
                    map.entry(key).or_insert_with(|| SystemFontInfo {
                        family,
                        monospace: mono,
                        cjk,
                    });
                }
            }
        }
    }

    let mut list: Vec<SystemFontInfo> = map.into_values().collect();
    list.sort_by(|a, b| a.family.to_lowercase().cmp(&b.family.to_lowercase()));
    Ok(list)
}

#[tauri::command]
async fn list_system_fonts() -> Result<Vec<SystemFontInfo>, String> {
    tokio::task::spawn_blocking(scan_system_fonts_blocking)
        .await
        .map_err(|e| format!("扫描系统字体任务失败: {e}"))?
}

#[tauri::command]
fn set_ui_zoom(window: WebviewWindow, factor: f64) -> Result<f64, String> {
    let _clamped = factor.clamp(0.75, 2.0);
    #[cfg(not(mobile))]
    {
        window
            .set_zoom(_clamped)
            .map_err(|e| format!("无法设置界面缩放: {e}"))?;
        Ok(_clamped)
    }
    #[cfg(mobile)]
    {
        let _ = window;
        Err("mobile_css_zoom".to_string())
    }
}

fn parse_hex_window_color(raw: &str) -> Option<tauri::window::Color> {
    let hex = raw.trim().trim_start_matches('#');
    if hex.len() != 6 {
        return None;
    }
    let r = u8::from_str_radix(&hex[0..2], 16).ok()?;
    let g = u8::from_str_radix(&hex[2..4], 16).ok()?;
    let b = u8::from_str_radix(&hex[4..6], 16).ok()?;
    Some(tauri::window::Color(r, g, b, 255))
}

#[allow(dead_code)]
fn is_size_near_work_area(
    cur_size: tauri::PhysicalSize<u32>,
    work_size: tauri::PhysicalSize<u32>,
) -> bool {
    cur_size.width.abs_diff(work_size.width) <= 12
        && cur_size.height.abs_diff(work_size.height) <= 12
}

/// On macOS with `decorations: false`, tao's built-in `window.maximize()` calls
/// `NSWindow::setFrame:display:NO animate:YES`, which expands the NSWindow backing store
/// without flushing WKWebView layout/display and leaves a black L-shaped void on the
/// right and bottom edges. Sizing via `set_size` (`setContentSize:`, synchronous display)
/// + `set_position` (`setFrameTopLeftPoint:`) to `monitor.work_area()` avoids that bug
/// cleanly and also supports multi-monitor setups.
#[cfg(desktop)]
#[allow(dead_code)]
fn toggle_workarea_maximize(
    window: &WebviewWindow,
    state: &AppState,
) -> Result<bool, String> {
    let monitor = window
        .current_monitor()
        .map_err(|e| e.to_string())?
        .or_else(|| window.primary_monitor().ok().flatten())
        .ok_or_else(|| "无法获取当前显示器信息".to_string())?;
    let work = *monitor.work_area();
    let cur_size = window.inner_size().map_err(|e| e.to_string())?;
    let cur_pos = window.outer_position().map_err(|e| e.to_string())?;

    let is_currently_max = is_size_near_work_area(cur_size, work.size);
    if is_currently_max {
        let saved = state
            .saved_window_bounds
            .lock()
            .ok()
            .and_then(|mut guard| guard.take());
        let (restore_pos, restore_size) = saved.unwrap_or_else(|| {
            let scale = monitor.scale_factor().max(1.0);
            let w = (1280.0 * scale).round() as u32;
            let h = (820.0 * scale).round() as u32;
            let w = w.min(work.size.width.saturating_sub(40).max(640));
            let h = h.min(work.size.height.saturating_sub(40).max(480));
            let x = work.position.x + ((work.size.width.saturating_sub(w)) / 2) as i32;
            let y = work.position.y + ((work.size.height.saturating_sub(h)) / 2) as i32;
            (
                tauri::PhysicalPosition::new(x, y),
                tauri::PhysicalSize::new(w, h),
            )
        });
        window
            .set_size(tauri::Size::Physical(restore_size))
            .map_err(|e| e.to_string())?;
        window
            .set_position(tauri::Position::Physical(restore_pos))
            .map_err(|e| e.to_string())?;
        Ok(false)
    } else {
        if let Ok(mut guard) = state.saved_window_bounds.lock() {
            *guard = Some((cur_pos, cur_size));
        }
        // Anchor to monitor work area, apply synchronous `setContentSize:` (`display: YES`),
        // then re-pin top-left so AppKit's bottom-left origin growth never shifts past the menu bar.
        window
            .set_position(tauri::Position::Physical(work.position))
            .map_err(|e| e.to_string())?;
        window
            .set_size(tauri::Size::Physical(work.size))
            .map_err(|e| e.to_string())?;
        window
            .set_position(tauri::Position::Physical(work.position))
            .map_err(|e| e.to_string())?;
        Ok(true)
    }
}

#[tauri::command]
fn toggle_window_maximize(
    window: WebviewWindow,
    state: State<'_, AppState>,
) -> Result<bool, String> {
    #[cfg(target_os = "macos")]
    {
        toggle_workarea_maximize(&window, &state)
    }
    #[cfg(all(desktop, not(target_os = "macos")))]
    {
        let _ = state;
        let is_max = window.is_maximized().unwrap_or(false);
        if is_max {
            window.unmaximize().map_err(|e| e.to_string())?;
            Ok(false)
        } else {
            window.maximize().map_err(|e| e.to_string())?;
            Ok(true)
        }
    }
    #[cfg(mobile)]
    {
        let _ = (window, state);
        Ok(false)
    }
}

#[tauri::command]
fn set_window_background_color(window: WebviewWindow, hex: String) -> Result<(), String> {
    let Some(color) = parse_hex_window_color(&hex) else {
        return Ok(());
    };
    #[cfg(desktop)]
    {
        let _ = window.set_background_color(Some(color));
    }
    #[cfg(mobile)]
    {
        let _ = (window, color);
    }
    Ok(())
}

#[tauri::command]
async fn read_local_text_file(path: String, max_bytes: Option<usize>) -> Result<String, String> {
    let p = PathBuf::from(path);
    let limit = max_bytes.unwrap_or(10 * 1024 * 1024);
    tokio::task::spawn_blocking(move || {
        let meta = std::fs::metadata(&p).map_err(|e| e.to_string())?;
        if meta.len() as usize > limit {
            return Err(format!(
                "文件大小 ({:.2} MB) 超过直接加载限制 ({:.1} MB)，请改用「超大文件流式控制器」打开",
                meta.len() as f64 / (1024.0 * 1024.0),
                limit as f64 / (1024.0 * 1024.0)
            ));
        }
        let bytes = std::fs::read(&p).map_err(|e| e.to_string())?;
        let (enc_name, has_bom) = docrun_vault::large_file::detect_encoding_and_bom(&bytes);
        let enc = docrun_vault::large_file::resolve_encoding(enc_name);
        let slice = if has_bom && enc_name == "UTF-8" && bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
            &bytes[3..]
        } else {
            &bytes[..]
        };
        let (decoded, _, _) = enc.decode(slice);
        Ok(decoded.into_owned())
    })
    .await
    .map_err(|e| format!("read_local_text_file failed: {e}"))?
}

#[tauri::command]
async fn write_local_text_file(path: String, content: String) -> Result<(), String> {
    let p = PathBuf::from(path);
    tokio::task::spawn_blocking(move || {
        if let Some(parent) = p.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
        }
        std::fs::write(&p, content.as_bytes()).map_err(|e| format!("保存本地文件失败: {e}"))
    })
    .await
    .map_err(|e| format!("write_local_text_file failed: {e}"))?
}

fn parse_openable_path(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.starts_with('-') {
        return None;
    }
    let candidate = if trimmed.starts_with("file://") || trimmed.starts_with("FILE://") {
        Url::parse(trimmed).ok().and_then(|u| u.to_file_path().ok())?
    } else {
        PathBuf::from(trimmed)
    };
    if !candidate.is_file() {
        return None;
    }
    let ext = candidate
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if matches!(
        ext.as_str(),
        "md" | "markdown" | "txt" | "epub" | "azw3" | "mobi" | "kf8" | "azw" | "cbz" | "pdf"
    ) {
        Some(
            candidate
                .canonicalize()
                .unwrap_or(candidate)
                .to_string_lossy()
                .to_string(),
        )
    } else {
        None
    }
}

fn extract_openable_paths<I, S>(args: I) -> Vec<String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let mut out = Vec::new();
    for arg in args {
        if let Some(p) = parse_openable_path(arg.as_ref()) {
            if !out.contains(&p) {
                out.push(p);
            }
        }
    }
    out
}

#[cfg(any(desktop, target_os = "ios"))]
fn enqueue_open_files(app: &AppHandle, paths: Vec<String>) {
    if paths.is_empty() {
        return;
    }
    let state = app.state::<AppState>();
    if let Ok(mut pending) = state.pending_open_files.lock() {
        for p in paths {
            if !pending.contains(&p) {
                pending.push(p);
            }
        }
    }
    let _ = app.emit("docrun://open-files", ());
    #[cfg(desktop)]
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

#[tauri::command]
fn get_launch_open_files(state: State<'_, AppState>) -> Vec<String> {
    state
        .pending_open_files
        .lock()
        .map(|mut pending| std::mem::take(&mut *pending))
        .unwrap_or_default()
}

#[tauri::command]
async fn app_check_update(
    edition: Option<String>,
    mirror_url: Option<String>,
) -> Result<AppUpdateInfo, String> {
    check_github_update(edition, mirror_url).await
}

#[tauri::command]
async fn app_download_update(
    app: AppHandle,
    download_url: String,
    file_name: String,
    expected_sha256: Option<String>,
    mirror_url: Option<String>,
) -> Result<AppUpdateDownloadResult, String> {
    download_update_asset(&app, &download_url, &file_name, expected_sha256, mirror_url).await
}

#[tauri::command]
async fn app_open_downloaded_update(path: String) -> Result<AppUpdateInstallResult, String> {
    tokio::task::spawn_blocking(move || open_downloaded_file(&path))
        .await
        .map_err(|e| format!("安装任务异常中断: {e}"))?
}

#[tauri::command]
async fn reader_list_all_highlights(
    state: State<'_, AppState>,
) -> Result<Vec<UnifiedHighlightItem>, String> {
    let root = active_vault_root(&state)?;
    tokio::task::spawn_blocking(move || list_all_highlights(&root).map_err(|e| e.to_string()))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn reader_sync_reading_note(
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
async fn reader_lookup_text(
    text: String,
    target_lang: Option<String>,
) -> Result<TextLookupResult, String> {
    lookup_or_translate_text(&text, target_lang.as_deref())
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn vault_list_sync_conflicts(
    state: State<'_, AppState>,
) -> Result<Vec<SyncConflictPair>, String> {
    let root = active_vault_root(&state)?;
    tokio::task::spawn_blocking(move || list_sync_conflicts(&root))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn vault_activity_stats(state: State<'_, AppState>) -> Result<VaultActivityStats, String> {
    let root = active_vault_root(&state)?;
    tokio::task::spawn_blocking(move || compute_vault_activity_stats(&root))
        .await
        .map_err(|e| e.to_string())?
}

fn app_secrets_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_local_data_dir()
        .map_err(|e| format!("无法获取应用本地数据目录: {e}"))
}

#[tauri::command]
fn secure_store_get(app: AppHandle, key: String) -> Result<Option<String>, String> {
    let dir = app_secrets_dir(&app)?;
    secure_store::get_secret(&dir, &key)
}

#[tauri::command]
fn secure_store_set(app: AppHandle, key: String, value: Option<String>) -> Result<(), String> {
    let dir = app_secrets_dir(&app)?;
    secure_store::set_secret(&dir, &key, value)
}

#[tauri::command]
fn secure_store_get_all(app: AppHandle) -> Result<HashMap<String, String>, String> {
    let dir = app_secrets_dir(&app)?;
    secure_store::load_all_secrets(&dir)
}

#[tauri::command]
async fn ai_list_models(base_url: String, api_key: Option<String>) -> Result<Vec<String>, String> {
    list_ai_models(&base_url, api_key.as_deref()).await
}

#[tauri::command]
async fn ai_chat_stream(
    request_id: String,
    request: AiChatRequest,
    on_event: Channel<AiStreamEvent>,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let cancel = CancellationToken::new();
    {
        let mut guard = state.active_ai.lock().map_err(|e| e.to_string())?;
        guard.insert(request_id.clone(), cancel.clone());
    }
    let result = stream_chat_completion(request, cancel, |ev| {
        let _ = on_event.send(ev);
    })
    .await;
    if let Ok(mut guard) = state.active_ai.lock() {
        guard.remove(&request_id);
    }
    if let Err(ref msg) = result {
        let _ = on_event.send(AiStreamEvent::Error {
            message: msg.clone(),
        });
    }
    result
}

#[tauri::command]
fn ai_stop_chat(request_id: String, state: State<'_, AppState>) -> Result<bool, String> {
    let mut guard = state.active_ai.lock().map_err(|e| e.to_string())?;
    if let Some(tok) = guard.remove(&request_id) {
        tok.cancel();
        return Ok(true);
    }
    Ok(false)
}

#[tauri::command]
fn app_relaunch(app: AppHandle) -> Result<(), String> {
    #[cfg(desktop)]
    {
        app.restart();
    }
    #[cfg(not(desktop))]
    {
        let _ = app;
        Err("当前平台请手动重新打开应用".to_string())
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();

    #[cfg(desktop)]
    let builder = builder
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            let paths = extract_openable_paths(argv.iter().skip(1));
            if !paths.is_empty() {
                enqueue_open_files(app, paths);
            }
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.unminimize();
                let _ = win.show();
                let _ = win.set_focus();
            } else {
                // Defensive self-healing: if an auxiliary hidden window ever outlived "main",
                // clean it up and restart cleanly so launching DocRun is never swallowed.
                for (_, w) in app.webview_windows() {
                    let _ = w.destroy();
                }
                app.restart();
            }
        }))
        .on_window_event(|window, event| {
            // Once the main window is destroyed (after frontend `onCloseRequested` flushes saves),
            // tear down any hidden/auxiliary windows (`docrun-reader-webview`, `docrun-baidu-oauth`)
            // and exit cleanly so no headless background process stays alive holding the single-instance lock.
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                let app = window.app_handle();
                for (label, w) in app.webview_windows() {
                    if label != "main" {
                        let _ = w.destroy();
                    }
                }
                app.exit(0);
            }
        });

    let app = builder
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState::default())
        .invoke_handler(tauri::generate_handler![
            ping,
            list_runners,
            list_custom_runners,
            save_custom_runner,
            delete_custom_runner,
            vault_open_default,
            vault_open,
            vault_refresh,
            vault_read_note,
            vault_write_note,
            vault_flush_saves,
            vault_create_note,
            vault_rename_note,
            vault_delete_note,
            vault_search,
            vault_list_tags,
            vault_get_backlinks,
            vault_resolve_wikilink,
            vault_create_folder,
            vault_rename_folder,
            vault_delete_folder,
            vault_get_graph,
            vault_create_backup,
            vault_list_backups,
            vault_restore_backup,
            vault_delete_backup,
            vault_list_trash,
            vault_restore_trash,
            vault_purge_trash,
            vault_empty_trash,
            vault_list_history,
            vault_read_revision,
            vault_git_status,
            vault_git_init,
            vault_git_sync,
            vault_git_set_remote,
            vault_find_orphan_assets,
            vault_clean_orphan_assets,
            vault_webdav_test,
            vault_webdav_sync,
            vault_webdav_backup,
            vault_s3_test,
            vault_s3_sync,
            vault_s3_backup,
            vault_baidu_builtin_defaults,
            vault_baidu_auth_url,
            vault_baidu_device_code,
            vault_baidu_device_token,
            vault_baidu_relay_login,
            vault_baidu_oauth_window_login,
            vault_baidu_complete_oauth_callback,
            vault_baidu_exchange_code,
            vault_baidu_refresh_token,
            vault_baidu_test,
            vault_baidu_sync,
            vault_baidu_backup,
            vault_find_replace_all,
            export_write_file,
            open_external_url,
            vault_save_image,
            vault_read_asset_bytes,
            reader_fetch_url,
            reader_open_webview,
            reader_webview_fetch,
            reader_webview_capture,
            reader_save_article,
            reader_list_articles,
            reader_load_article,
            reader_delete_article,
            reader_prune_unannotated_articles,
            reader_add_highlight,
            reader_delete_highlight,
            reader_update_highlight_note,
            reader_fetch_image,
            reader_localize_images,
            reader_import_ebook,
            reader_import_ebook_bytes,
            ebook_list_books,
            ebook_import_file,
            ebook_import_bytes,
            ebook_get_chapter,
            ebook_update_progress,
            ebook_read_pdf_bytes,
            ebook_delete_book,
            ebook_list_annotations,
            ebook_add_bookmark,
            ebook_delete_bookmark,
            ebook_add_annotation,
            ebook_update_annotation_note,
            ebook_delete_annotation,
            ebook_search_text,
            rss_list_state,
            rss_subscribe,
            rss_refresh_feed,
            rss_refresh_all,
            rss_unsubscribe,
            rss_mark_read,
            rss_set_starred,
            rss_update_feed,
            rss_import_opml,
            rss_export_opml,
            run_code,
            stop_run,
            send_run_stdin,
            close_run_stdin,
            companion_status,
            companion_start,
            companion_stop,
            large_file_inspect,
            large_file_read_chunk,
            large_file_search,
            large_file_transform,
            large_file_split,
            large_file_merge,
            binary_to_base64_cmd,
            base64_to_binary_cmd,
            inspect_base64_cmd,
            list_system_fonts,
            set_ui_zoom,
            toggle_window_maximize,
            set_window_background_color,
            read_local_text_file,
            write_local_text_file,
            get_launch_open_files,
            app_check_update,
            app_download_update,
            app_open_downloaded_update,
            app_relaunch,
            reader_list_all_highlights,
            reader_sync_reading_note,
            reader_lookup_text,
            vault_list_sync_conflicts,
            vault_activity_stats,
            secure_store_get,
            secure_store_set,
            secure_store_get_all,
            ai_list_models,
            ai_chat_stream,
            ai_stop_chat
        ])
        .build(tauri::generate_context!())
        .expect("error while building DocRun");

    app.run(|_app_handle, _event| {
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        if let tauri::RunEvent::Opened { urls } = _event {
            let paths = extract_openable_paths(urls.iter().map(|u| u.as_str()));
            enqueue_open_files(_app_handle, paths);
        }
    });
}

#[cfg(test)]
mod open_files_tests {
    use super::*;

    #[test]
    fn test_extract_openable_paths_handles_plain_and_file_urls() {
        let dir = std::env::temp_dir().join(format!("docrun-open-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let md_file = dir.join("我的 笔记.md");
        let epub_file = dir.join("book.EPUB");
        let ignored_file = dir.join("binary.exe");
        std::fs::write(&md_file, "# Hello").unwrap();
        std::fs::write(&epub_file, b"PK").unwrap();
        std::fs::write(&ignored_file, b"MZ").unwrap();

        let md_url = Url::from_file_path(&md_file).unwrap().to_string();
        let results = extract_openable_paths([
            "--flag".to_string(),
            md_url,
            md_file.to_string_lossy().to_string(),
            epub_file.to_string_lossy().to_string(),
            ignored_file.to_string_lossy().to_string(),
            "/nonexistent/path/foo.md".to_string(),
        ]);

        assert_eq!(results.len(), 2);
        assert!(results.iter().any(|p| p.ends_with("我的 笔记.md")));
        assert!(results.iter().any(|p| p.ends_with("book.EPUB")));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_window_color_parsing_and_workarea_match() {
        let white = parse_hex_window_color("#ffffff").unwrap();
        assert_eq!((white.0, white.1, white.2, white.3), (255, 255, 255, 255));
        let dark = parse_hex_window_color("020617").unwrap();
        assert_eq!((dark.0, dark.1, dark.2, dark.3), (2, 6, 23, 255));
        assert!(parse_hex_window_color("#fff").is_none());

        assert!(is_size_near_work_area(
            tauri::PhysicalSize::new(3456, 1950),
            tauri::PhysicalSize::new(3456, 1954),
        ));
        assert!(!is_size_near_work_area(
            tauri::PhysicalSize::new(2560, 1640),
            tauri::PhysicalSize::new(3456, 1954),
        ));
    }
}
