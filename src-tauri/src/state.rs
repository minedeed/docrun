use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::AtomicU64;
use std::sync::mpsc as std_mpsc;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use docrun_runner::RunnerRegistry;
use docrun_sandbox::SandboxCapability;
use docrun_vault::{index_single_note, rebuild_vault_index, record_note_revision, write_note};
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State, Url};
use tokio::sync::{mpsc, Notify};
use tokio_util::sync::CancellationToken;

use crate::acp::AcpManager;
use crate::ai_workbench::AiWorkbenchManager;
use crate::companion::CompanionHandle;
use crate::remote_link::RemoteLinkManager;

pub(crate) enum SaveJob {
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
pub(crate) struct SaveWorker {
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

    pub(crate) fn enqueue(&self, job: SaveJob) -> Result<(), String> {
        let tx = self.tx.lock().map_err(|e| e.to_string())?;
        tx.send(job)
            .map_err(|e| format!("background save worker stopped: {e}"))
    }
}

/// Tracks native OS floating chat windows, prewarmed hidden standby windows,
/// and zero-disk-I/O in-memory bootstrap payloads for instant floating pop-out.
#[derive(Default)]
pub(crate) struct FloatingPoolState {
    pub(crate) win_id_to_label: HashMap<String, String>,
    pub(crate) label_to_win_id: HashMap<String, String>,
    pub(crate) standby_labels: Vec<String>,
    pub(crate) ready_standby_labels: HashSet<String>,
    pub(crate) bootstrap_by_win_id: HashMap<String, String>,
    pub(crate) next_standby_seq: u64,
}

#[allow(dead_code)]
impl FloatingPoolState {
    pub(crate) fn is_standby_label(&self, label: &str) -> bool {
        self.standby_labels.iter().any(|l| l == label)
    }

    pub(crate) fn resolve_label(&self, win_id: &str) -> Option<String> {
        self.win_id_to_label.get(win_id).cloned()
    }

    pub(crate) fn bind_standby(&mut self, win_id: &str, label: &str) {
        self.standby_labels.retain(|l| l != label);
        self.ready_standby_labels.remove(label);
        self.win_id_to_label
            .insert(win_id.to_string(), label.to_string());
        self.label_to_win_id
            .insert(label.to_string(), win_id.to_string());
    }

    pub(crate) fn bind_direct(&mut self, win_id: &str, label: &str) {
        self.win_id_to_label
            .insert(win_id.to_string(), label.to_string());
        self.label_to_win_id
            .insert(label.to_string(), win_id.to_string());
    }

    /// Clean up maps when a native `ai-float-*` window is destroyed.
    /// Returns `Some(win_id)` for a real bound floating window, or `None` for an unbound standby window.
    pub(crate) fn on_window_destroyed(&mut self, label: &str) -> Option<String> {
        let was_standby = self.standby_labels.iter().any(|l| l == label);
        self.standby_labels.retain(|l| l != label);
        self.ready_standby_labels.remove(label);
        if let Some(win_id) = self.label_to_win_id.remove(label) {
            if self
                .win_id_to_label
                .get(&win_id)
                .is_some_and(|mapped| mapped == label)
            {
                self.win_id_to_label.remove(&win_id);
            }
            self.bootstrap_by_win_id.remove(&win_id);
            return Some(win_id);
        }
        if was_standby || label.starts_with("ai-float-standby-") {
            return None;
        }
        label.strip_prefix("ai-float-").map(String::from)
    }

    pub(crate) fn unbind_win_id(&mut self, win_id: &str) -> Option<String> {
        self.bootstrap_by_win_id.remove(win_id);
        if let Some(label) = self.win_id_to_label.remove(win_id) {
            self.label_to_win_id.remove(&label);
            return Some(label);
        }
        None
    }
}

pub struct AppState {
    pub(crate) active_runs: Arc<Mutex<HashMap<String, CancellationToken>>>,
    pub(crate) active_stdin: Arc<Mutex<HashMap<String, mpsc::Sender<String>>>>,
    pub(crate) active_ai: Arc<Mutex<HashMap<String, CancellationToken>>>,
    pub(crate) acp: AcpManager,
    pub(crate) ai_workbench: AiWorkbenchManager,
    pub(crate) remote_link: RemoteLinkManager,
    pub(crate) floating_pool: Mutex<FloatingPoolState>,
    pub(crate) current_vault: Arc<Mutex<Option<PathBuf>>>,
    pub(crate) companion: Mutex<Option<CompanionHandle>>,
    pub(crate) vault_watcher: Mutex<Option<RecommendedWatcher>>,
    pub(crate) last_internal_write: Arc<Mutex<Instant>>,
    pub(crate) save_worker: SaveWorker,
    pub(crate) pending_open_files: Mutex<Vec<String>>,
    #[allow(dead_code)]
    pub(crate) saved_window_bounds:
        Mutex<HashMap<String, (tauri::PhysicalPosition<i32>, tauri::PhysicalSize<u32>)>>,
    #[allow(dead_code)]
    pub(crate) reader_webview_load_seq: Arc<AtomicU64>,
    #[allow(dead_code)]
    pub(crate) reader_webview_finished: Arc<Notify>,
    #[allow(dead_code)]
    pub(crate) reader_webview_lock: Arc<tokio::sync::Mutex<()>>,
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
            acp: AcpManager::default(),
            ai_workbench: AiWorkbenchManager::default(),
            remote_link: RemoteLinkManager::default(),
            floating_pool: Mutex::new(FloatingPoolState::default()),
            current_vault: Arc::new(Mutex::new(None)),
            companion: Mutex::new(None),
            vault_watcher: Mutex::new(None),
            last_internal_write,
            save_worker,
            pending_open_files: Mutex::new(initial_open_files),
            saved_window_bounds: Mutex::new(HashMap::new()),
            reader_webview_load_seq: Arc::new(AtomicU64::new(0)),
            reader_webview_finished: Arc::new(Notify::new()),
            reader_webview_lock: Arc::new(tokio::sync::Mutex::new(())),
        }
    }
}

pub(crate) fn mark_internal_write(state: &State<'_, AppState>) {
    if let Ok(mut guard) = state.last_internal_write.lock() {
        *guard = Instant::now();
    }
}

/// Watch the active Vault directory so external edits (e.g. VSCode / git pull)
/// emit a debounced `"vault-changed"` event to refresh the UI automatically,
/// while strictly ignoring DocRun's own internal saves to avoid stutter/feedback loops.
pub(crate) fn start_vault_watcher(app: &AppHandle, state: &State<'_, AppState>, root: &PathBuf) {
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

pub(crate) fn locate_runners_dir(app: &AppHandle) -> PathBuf {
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

pub(crate) fn load_runner_registry(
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

pub(crate) fn locate_web_dist_dir(app: &AppHandle) -> Option<PathBuf> {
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

pub(crate) fn default_vault_dir(app: &AppHandle) -> PathBuf {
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

pub(crate) fn active_vault_root(state: &State<'_, AppState>) -> Result<PathBuf, String> {
    let guard = state.current_vault.lock().map_err(|e| e.to_string())?;
    guard
        .clone()
        .ok_or_else(|| "No vault is currently open".to_string())
}


pub(crate) fn parse_openable_path(raw: &str) -> Option<String> {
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

pub(crate) fn extract_openable_paths<I, S>(args: I) -> Vec<String>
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
pub(crate) fn enqueue_open_files(app: &AppHandle, paths: Vec<String>) {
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

