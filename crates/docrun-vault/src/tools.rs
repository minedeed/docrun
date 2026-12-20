use std::collections::hash_map::DefaultHasher;
use std::fs;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

use regex::RegexBuilder;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::{
    normalize_rel_path, rebuild_vault_index, resolve_vault_path, write_note, VaultError,
    VAULT_META_DIR,
};

fn now_unix() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn sanitize_id_part(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches('-');
    if trimmed.is_empty() {
        "snapshot".to_string()
    } else {
        trimmed.chars().take(32).collect()
    }
}

fn copy_dir_recursive(src: &Path, dst: &Path, skip_hidden_root: bool) -> Result<(usize, u64), VaultError> {
    fs::create_dir_all(dst)?;
    let mut files = 0usize;
    let mut bytes = 0u64;

    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if skip_hidden_root && name_str.starts_with('.') {
            continue;
        }
        if name_str == ".git" || name_str == VAULT_META_DIR {
            continue;
        }
        let path = entry.path();
        let target = dst.join(&name);
        let meta = entry.metadata()?;
        if meta.is_dir() {
            let (f, b) = copy_dir_recursive(&path, &target, false)?;
            files += f;
            bytes += b;
        } else if meta.is_file() {
            fs::copy(&path, &target)?;
            files += 1;
            bytes += meta.len();
        }
    }
    Ok((files, bytes))
}

fn dir_size_bytes(path: &Path) -> u64 {
    if path.is_file() {
        return fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    }
    let mut total = 0u64;
    if let Ok(entries) = fs::read_dir(path) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_dir() {
                total += dir_size_bytes(&p);
            } else if let Ok(m) = entry.metadata() {
                total += m.len();
            }
        }
    }
    total
}

// ============================================================================
// 1. Local Vault Backups (`.docrun/backups/`)
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupSnapshot {
    pub id: String,
    pub label: String,
    pub created_at_unix: i64,
    pub file_count: usize,
    pub total_bytes: u64,
}

fn backups_dir(vault_root: &Path) -> PathBuf {
    vault_root.join(VAULT_META_DIR).join("backups")
}

pub fn create_vault_backup(
    vault_root: &Path,
    label: Option<&str>,
    max_backups: usize,
) -> Result<BackupSnapshot, VaultError> {
    if !vault_root.is_dir() {
        return Err(VaultError::InvalidRoot(vault_root.display().to_string()));
    }
    let root_dir = backups_dir(vault_root);
    fs::create_dir_all(&root_dir)?;

    let ts = now_unix();
    let label_str = label
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("手动备份")
        .to_string();
    let short_id = &Uuid::new_v4().simple().to_string()[..6];
    let id = format!("{ts}-{}-{short_id}", sanitize_id_part(&label_str));
    let dest = root_dir.join(&id);
    let data_dir = dest.join("files");

    let (file_count, total_bytes) = copy_dir_recursive(vault_root, &data_dir, true)?;

    let snap = BackupSnapshot {
        id: id.clone(),
        label: label_str,
        created_at_unix: ts,
        file_count,
        total_bytes,
    };
    let manifest = serde_json::to_string_pretty(&snap)
        .map_err(|e| VaultError::Index(e.to_string()))?;
    fs::write(dest.join("manifest.json"), manifest)?;

    // Prune oldest backups if exceeding max_backups
    let limit = max_backups.clamp(1, 100);
    let mut all = list_vault_backups(vault_root)?;
    if all.len() > limit {
        for old in all.drain(limit..) {
            let _ = fs::remove_dir_all(root_dir.join(&old.id));
        }
    }

    Ok(snap)
}

pub fn list_vault_backups(vault_root: &Path) -> Result<Vec<BackupSnapshot>, VaultError> {
    let root_dir = backups_dir(vault_root);
    if !root_dir.is_dir() {
        return Ok(Vec::new());
    }
    let mut out = Vec::new();
    for entry in fs::read_dir(&root_dir)? {
        let entry = entry?;
        if !entry.path().is_dir() {
            continue;
        }
        let manifest_path = entry.path().join("manifest.json");
        if let Ok(raw) = fs::read_to_string(&manifest_path) {
            if let Ok(snap) = serde_json::from_str::<BackupSnapshot>(&raw) {
                out.push(snap);
            }
        }
    }
    out.sort_by(|a, b| b.created_at_unix.cmp(&a.created_at_unix));
    Ok(out)
}

pub fn delete_vault_backup(vault_root: &Path, backup_id: &str) -> Result<(), VaultError> {
    let safe = normalize_rel_path(Path::new(backup_id))?;
    if safe.contains('/') {
        return Err(VaultError::PathEscape(backup_id.to_string()));
    }
    let dir = backups_dir(vault_root).join(&safe);
    if !dir.is_dir() {
        return Err(VaultError::NotFound(backup_id.to_string()));
    }
    fs::remove_dir_all(dir)?;
    Ok(())
}

pub fn restore_vault_backup(vault_root: &Path, backup_id: &str) -> Result<BackupSnapshot, VaultError> {
    let safe = normalize_rel_path(Path::new(backup_id))?;
    if safe.contains('/') {
        return Err(VaultError::PathEscape(backup_id.to_string()));
    }
    let backup_dir = backups_dir(vault_root).join(&safe);
    let data_dir = backup_dir.join("files");
    if !data_dir.is_dir() {
        return Err(VaultError::NotFound(backup_id.to_string()));
    }

    // Create a safety snapshot before restoring
    let safety = create_vault_backup(vault_root, Some("还原前自动保护"), 25)?;

    // Remove existing non-hidden user files/dirs at vault root
    for entry in fs::read_dir(vault_root)? {
        let entry = entry?;
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if name_str.starts_with('.') {
            continue;
        }
        let p = entry.path();
        if p.is_dir() {
            fs::remove_dir_all(&p)?;
        } else if p.is_file() {
            fs::remove_file(&p)?;
        }
    }

    copy_dir_recursive(&data_dir, vault_root, false)?;
    let _ = rebuild_vault_index(vault_root);
    Ok(safety)
}

// ============================================================================
// 2. Recycle Bin / Trash (`.docrun/trash/`)
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TrashItem {
    pub id: String,
    pub original_rel_path: String,
    pub title: String,
    pub is_dir: bool,
    pub deleted_at_unix: i64,
    pub size_bytes: u64,
}

fn trash_dir(vault_root: &Path) -> PathBuf {
    vault_root.join(VAULT_META_DIR).join("trash")
}

pub fn move_to_trash(vault_root: &Path, rel_path: &str) -> Result<TrashItem, VaultError> {
    let normalized = normalize_rel_path(Path::new(rel_path))?;
    let full = resolve_vault_path(vault_root, &normalized)?;
    if !full.exists() {
        return Err(VaultError::NotFound(normalized));
    }

    let is_dir = full.is_dir();
    let size_bytes = dir_size_bytes(&full);
    let title = full
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| normalized.clone());

    let ts = now_unix();
    let id = format!("{ts}-{}", &Uuid::new_v4().simple().to_string()[..8]);
    let item_dir = trash_dir(vault_root).join(&id);
    fs::create_dir_all(&item_dir)?;

    let payload_path = item_dir.join("payload");
    if let Err(_) = fs::rename(&full, &payload_path) {
        if is_dir {
            copy_dir_recursive(&full, &payload_path, false)?;
            fs::remove_dir_all(&full)?;
        } else {
            fs::copy(&full, &payload_path)?;
            fs::remove_file(&full)?;
        }
    }

    let item = TrashItem {
        id,
        original_rel_path: normalized,
        title,
        is_dir,
        deleted_at_unix: ts,
        size_bytes,
    };
    let meta = serde_json::to_string_pretty(&item)
        .map_err(|e| VaultError::Index(e.to_string()))?;
    fs::write(item_dir.join("meta.json"), meta)?;
    Ok(item)
}

pub fn list_trash_items(vault_root: &Path) -> Result<Vec<TrashItem>, VaultError> {
    let root = trash_dir(vault_root);
    if !root.is_dir() {
        return Ok(Vec::new());
    }
    let mut items = Vec::new();
    for entry in fs::read_dir(&root)? {
        let entry = entry?;
        if !entry.path().is_dir() {
            continue;
        }
        if let Ok(raw) = fs::read_to_string(entry.path().join("meta.json")) {
            if let Ok(item) = serde_json::from_str::<TrashItem>(&raw) {
                items.push(item);
            }
        }
    }
    items.sort_by(|a, b| b.deleted_at_unix.cmp(&a.deleted_at_unix));
    Ok(items)
}

pub fn restore_trash_item(vault_root: &Path, trash_id: &str) -> Result<String, VaultError> {
    let safe = normalize_rel_path(Path::new(trash_id))?;
    if safe.contains('/') {
        return Err(VaultError::PathEscape(trash_id.to_string()));
    }
    let item_dir = trash_dir(vault_root).join(&safe);
    let meta_raw = fs::read_to_string(item_dir.join("meta.json"))
        .map_err(|_| VaultError::NotFound(trash_id.to_string()))?;
    let item: TrashItem =
        serde_json::from_str(&meta_raw).map_err(|e| VaultError::Index(e.to_string()))?;
    let payload = item_dir.join("payload");
    if !payload.exists() {
        return Err(VaultError::NotFound(trash_id.to_string()));
    }

    let mut dest_rel = item.original_rel_path.clone();
    let mut dest_full = resolve_vault_path(vault_root, &dest_rel)?;
    if dest_full.exists() {
        let stem = dest_full
            .file_stem()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| "restored".to_string());
        let ext = dest_full
            .extension()
            .map(|s| format!(".{}", s.to_string_lossy()))
            .unwrap_or_default();
        let parent_rel = Path::new(&dest_rel)
            .parent()
            .map(|p| p.to_string_lossy().replace('\\', "/"))
            .unwrap_or_default();
        let new_name = format!("{stem}-restored-{}{ext}", now_unix() % 10000);
        dest_rel = if parent_rel.is_empty() {
            new_name
        } else {
            format!("{parent_rel}/{new_name}")
        };
        dest_full = resolve_vault_path(vault_root, &dest_rel)?;
    }

    if let Some(parent) = dest_full.parent() {
        fs::create_dir_all(parent)?;
    }
    if fs::rename(&payload, &dest_full).is_err() {
        if item.is_dir {
            copy_dir_recursive(&payload, &dest_full, false)?;
        } else {
            fs::copy(&payload, &dest_full)?;
        }
    }
    let _ = fs::remove_dir_all(&item_dir);
    let _ = rebuild_vault_index(vault_root);
    Ok(dest_rel)
}

pub fn purge_trash_item(vault_root: &Path, trash_id: &str) -> Result<(), VaultError> {
    let safe = normalize_rel_path(Path::new(trash_id))?;
    if safe.contains('/') {
        return Err(VaultError::PathEscape(trash_id.to_string()));
    }
    let item_dir = trash_dir(vault_root).join(&safe);
    if !item_dir.is_dir() {
        return Err(VaultError::NotFound(trash_id.to_string()));
    }
    fs::remove_dir_all(item_dir)?;
    Ok(())
}

pub fn empty_trash(vault_root: &Path) -> Result<usize, VaultError> {
    let root = trash_dir(vault_root);
    if !root.is_dir() {
        return Ok(0);
    }
    let mut removed = 0usize;
    for entry in fs::read_dir(&root)? {
        let entry = entry?;
        if entry.path().is_dir() {
            let _ = fs::remove_dir_all(entry.path());
            removed += 1;
        }
    }
    Ok(removed)
}

// ============================================================================
// 3. Per-Note Version History (`.docrun/history/`)
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NoteRevision {
    pub id: String,
    pub saved_at_unix: i64,
    pub char_count: usize,
    pub preview: String,
}

fn note_history_dir(vault_root: &Path, rel_path: &str) -> Result<PathBuf, VaultError> {
    let normalized = normalize_rel_path(Path::new(rel_path))?;
    let mut hasher = DefaultHasher::new();
    normalized.hash(&mut hasher);
    let key = format!("{:016x}", hasher.finish());
    Ok(vault_root.join(VAULT_META_DIR).join("history").join(key))
}

/// Record a version snapshot of a note (throttled by `min_interval_secs` unless forced with 0).
pub fn record_note_revision(
    vault_root: &Path,
    rel_path: &str,
    content: &str,
    min_interval_secs: i64,
) -> Result<Option<NoteRevision>, VaultError> {
    let dir = note_history_dir(vault_root, rel_path)?;
    fs::create_dir_all(&dir)?;

    let existing = list_note_history(vault_root, rel_path)?;
    let ts = now_unix();

    if let Some(latest) = existing.first() {
        if let Ok(prev_content) = fs::read_to_string(dir.join(format!("{}.md", latest.id))) {
            if prev_content == content {
                return Ok(None);
            }
            let elapsed = ts - latest.saved_at_unix;
            let len_delta = prev_content.chars().count().abs_diff(content.chars().count());
            if min_interval_secs > 0 && elapsed < min_interval_secs && len_delta < 160 {
                return Ok(None);
            }
        }
    }

    let short = &Uuid::new_v4().simple().to_string()[..6];
    let id = format!("{ts}-{short}");
    fs::write(dir.join(format!("{id}.md")), content)?;

    let preview: String = content
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .take(2)
        .collect::<Vec<_>>()
        .join(" · ")
        .chars()
        .take(100)
        .collect();
    let rev = NoteRevision {
        id: id.clone(),
        saved_at_unix: ts,
        char_count: content.chars().count(),
        preview,
    };

    // Keep most recent 25 revisions per note
    let mut all = list_note_history(vault_root, rel_path)?;
    if all.len() > 25 {
        for old in all.drain(25..) {
            let _ = fs::remove_file(dir.join(format!("{}.md", old.id)));
        }
    }

    Ok(Some(rev))
}

pub fn list_note_history(vault_root: &Path, rel_path: &str) -> Result<Vec<NoteRevision>, VaultError> {
    let dir = note_history_dir(vault_root, rel_path)?;
    if !dir.is_dir() {
        return Ok(Vec::new());
    }
    let mut revs = Vec::new();
    for entry in fs::read_dir(&dir)? {
        let entry = entry?;
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("md") {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        let saved_at_unix = stem
            .split('-')
            .next()
            .and_then(|p| p.parse::<i64>().ok())
            .unwrap_or(0);
        let content = fs::read_to_string(&path).unwrap_or_default();
        let preview: String = content
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .take(2)
            .collect::<Vec<_>>()
            .join(" · ")
            .chars()
            .take(100)
            .collect();
        revs.push(NoteRevision {
            id: stem.to_string(),
            saved_at_unix,
            char_count: content.chars().count(),
            preview,
        });
    }
    revs.sort_by(|a, b| b.saved_at_unix.cmp(&a.saved_at_unix));
    Ok(revs)
}

pub fn read_note_revision(
    vault_root: &Path,
    rel_path: &str,
    rev_id: &str,
) -> Result<String, VaultError> {
    let safe = normalize_rel_path(Path::new(rev_id))?;
    if safe.contains('/') {
        return Err(VaultError::PathEscape(rev_id.to_string()));
    }
    let path = note_history_dir(vault_root, rel_path)?.join(format!("{safe}.md"));
    if !path.is_file() {
        return Err(VaultError::NotFound(rev_id.to_string()));
    }
    Ok(fs::read_to_string(path)?)
}

// ============================================================================
// 4. Git Sync Integration (runs cleanly in vault_root)
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitVaultStatus {
    pub git_available: bool,
    pub is_repo: bool,
    pub branch: Option<String>,
    pub remote_url: Option<String>,
    pub changed_files: Vec<String>,
    pub ahead: usize,
    pub behind: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitSyncResult {
    pub ok: bool,
    pub summary: String,
    pub stdout: String,
    pub stderr: String,
}

fn run_git(vault_root: &Path, args: &[&str]) -> Result<std::process::Output, String> {
    Command::new("git")
        .args(args)
        .current_dir(vault_root)
        .output()
        .map_err(|e| format!("无法执行 git: {e}"))
}

pub fn git_vault_status(vault_root: &Path) -> GitVaultStatus {
    let Ok(ver) = Command::new("git").arg("--version").output() else {
        return GitVaultStatus {
            git_available: false,
            is_repo: false,
            branch: None,
            remote_url: None,
            changed_files: Vec::new(),
            ahead: 0,
            behind: 0,
        };
    };
    if !ver.status.success() {
        return GitVaultStatus {
            git_available: false,
            is_repo: false,
            branch: None,
            remote_url: None,
            changed_files: Vec::new(),
            ahead: 0,
            behind: 0,
        };
    }

    let is_repo = run_git(vault_root, &["rev-parse", "--is-inside-work-tree"])
        .map(|o| o.status.success() && String::from_utf8_lossy(&o.stdout).trim() == "true")
        .unwrap_or(false);
    if !is_repo {
        return GitVaultStatus {
            git_available: true,
            is_repo: false,
            branch: None,
            remote_url: None,
            changed_files: Vec::new(),
            ahead: 0,
            behind: 0,
        };
    }

    let branch = run_git(vault_root, &["rev-parse", "--abbrev-ref", "HEAD"])
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .filter(|s| !s.is_empty());

    let remote_url = run_git(vault_root, &["remote", "get-url", "origin"])
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .filter(|s| !s.is_empty());

    let changed_files = run_git(vault_root, &["status", "--porcelain"])
        .ok()
        .filter(|o| o.status.success())
        .map(|o| {
            String::from_utf8_lossy(&o.stdout)
                .lines()
                .map(|l| l.trim().to_string())
                .filter(|l| !l.is_empty())
                .take(100)
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();

    let (ahead, behind) = run_git(
        vault_root,
        &["rev-list", "--left-right", "--count", "HEAD...@{u}"],
    )
    .ok()
    .filter(|o| o.status.success())
    .and_then(|o| {
        let txt = String::from_utf8_lossy(&o.stdout);
        let mut parts = txt.split_whitespace();
        let a = parts.next()?.parse::<usize>().ok()?;
        let b = parts.next()?.parse::<usize>().ok()?;
        Some((a, b))
    })
    .unwrap_or((0, 0));

    GitVaultStatus {
        git_available: true,
        is_repo: true,
        branch,
        remote_url,
        changed_files,
        ahead,
        behind,
    }
}

pub fn git_vault_init(vault_root: &Path) -> Result<GitSyncResult, String> {
    let out = run_git(vault_root, &["init"])?;
    let gitignore_path = vault_root.join(".gitignore");
    let ignore_entries = "\n# DocRun local caches & backups\n.docrun/backups/\n.docrun/history/\n.docrun/trash/\n.docrun/index.db*\n.docrun/reader/images/\n";
    if !gitignore_path.exists() {
        let _ = fs::write(&gitignore_path, ignore_entries.trim_start());
    } else if let Ok(existing) = fs::read_to_string(&gitignore_path) {
        if !existing.contains(".docrun/backups/") {
            let _ = fs::write(&gitignore_path, format!("{existing}{ignore_entries}"));
        }
    }
    Ok(GitSyncResult {
        ok: out.status.success(),
        summary: if out.status.success() {
            "已初始化 Git 仓库并生成 .gitignore".to_string()
        } else {
            "Git 初始化失败".to_string()
        },
        stdout: String::from_utf8_lossy(&out.stdout).into_owned(),
        stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
    })
}

pub fn git_vault_sync(
    vault_root: &Path,
    commit_message: &str,
    do_pull: bool,
    do_push: bool,
) -> Result<GitSyncResult, String> {
    let mut logs_out = Vec::new();
    let mut logs_err = Vec::new();

    let add = run_git(vault_root, &["add", "-A"])?;
    if !add.status.success() {
        return Ok(GitSyncResult {
            ok: false,
            summary: "git add 失败".to_string(),
            stdout: String::from_utf8_lossy(&add.stdout).into_owned(),
            stderr: String::from_utf8_lossy(&add.stderr).into_owned(),
        });
    }

    let status = run_git(vault_root, &["status", "--porcelain"])?;
    let has_changes = !String::from_utf8_lossy(&status.stdout).trim().is_empty();
    let mut committed = false;

    if has_changes {
        let msg = if commit_message.trim().is_empty() {
            "docs: sync notes from DocRun"
        } else {
            commit_message.trim()
        };
        let commit = run_git(vault_root, &["commit", "-m", msg])?;
        logs_out.push(String::from_utf8_lossy(&commit.stdout).into_owned());
        logs_err.push(String::from_utf8_lossy(&commit.stderr).into_owned());
        if !commit.status.success() {
            return Ok(GitSyncResult {
                ok: false,
                summary: "git commit 失败（请检查 git user.name / user.email 配置）".to_string(),
                stdout: logs_out.join("\n"),
                stderr: logs_err.join("\n"),
            });
        }
        committed = true;
    }

    if do_pull {
        let pull = run_git(vault_root, &["pull", "--rebase"])?;
        logs_out.push(String::from_utf8_lossy(&pull.stdout).into_owned());
        logs_err.push(String::from_utf8_lossy(&pull.stderr).into_owned());
        if !pull.status.success() {
            return Ok(GitSyncResult {
                ok: false,
                summary: "git pull --rebase 失败".to_string(),
                stdout: logs_out.join("\n"),
                stderr: logs_err.join("\n"),
            });
        }
        let _ = rebuild_vault_index(vault_root);
    }

    if do_push {
        let push = run_git(vault_root, &["push"])?;
        logs_out.push(String::from_utf8_lossy(&push.stdout).into_owned());
        logs_err.push(String::from_utf8_lossy(&push.stderr).into_owned());
        if !push.status.success() {
            return Ok(GitSyncResult {
                ok: false,
                summary: "git push 失败（请检查远程仓库与凭证）".to_string(),
                stdout: logs_out.join("\n"),
                stderr: logs_err.join("\n"),
            });
        }
    }

    let summary = match (committed, do_pull, do_push) {
        (true, true, true) => "已提交、拉取并推送到远程".to_string(),
        (true, false, true) => "已提交并推送到远程".to_string(),
        (true, true, false) => "已提交并拉取远程更新".to_string(),
        (true, false, false) => "已提交本地快照到 Git".to_string(),
        (false, true, true) => "工作区干净，已完成拉取与推送".to_string(),
        (false, true, false) => "工作区干净，已拉取远程更新".to_string(),
        (false, false, true) => "工作区干净，已推送到远程".to_string(),
        (false, false, false) => "工作区已是最新，无待提交变更".to_string(),
    };

    Ok(GitSyncResult {
        ok: true,
        summary,
        stdout: logs_out.join("\n").trim().to_string(),
        stderr: logs_err.join("\n").trim().to_string(),
    })
}

pub fn git_vault_set_remote(vault_root: &Path, remote_url: &str) -> Result<GitSyncResult, String> {
    let trimmed = remote_url.trim();
    if trimmed.is_empty() {
        return Err("远程仓库地址不能为空".to_string());
    }
    let valid_scheme = trimmed.starts_with("https://")
        || trimmed.starts_with("http://")
        || trimmed.starts_with("ssh://")
        || trimmed.starts_with("git@");
    if !valid_scheme {
        return Err(
            "远程仓库地址格式无效（请使用 https://、ssh:// 或 git@... 格式）".to_string(),
        );
    }

    let has_origin = run_git(vault_root, &["remote", "get-url", "origin"])
        .map(|o| o.status.success())
        .unwrap_or(false);

    let out = if has_origin {
        run_git(vault_root, &["remote", "set-url", "origin", trimmed])?
    } else {
        run_git(vault_root, &["remote", "add", "origin", trimmed])?
    };

    Ok(GitSyncResult {
        ok: out.status.success(),
        summary: if out.status.success() {
            format!("已配置远程仓库 origin: {trimmed}")
        } else {
            "配置远程仓库失败".to_string()
        },
        stdout: String::from_utf8_lossy(&out.stdout).into_owned(),
        stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
    })
}

// ============================================================================
// 5. Vault-Wide Search & Replace (plain text or Regex)
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileReplaceMatch {
    pub rel_path: String,
    pub title: String,
    pub match_count: usize,
    pub samples: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultReplaceReport {
    pub total_matches: usize,
    pub files_affected: usize,
    pub applied: bool,
    pub files: Vec<FileReplaceMatch>,
}

fn collect_markdown_files(base: &Path, dir: &Path, out: &mut Vec<(String, PathBuf)>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if name_str.starts_with('.') {
            continue;
        }
        let path = entry.path();
        if path.is_dir() {
            collect_markdown_files(base, &path, out);
        } else if path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case("md"))
            .unwrap_or(false)
        {
            if let Ok(rel) = path.strip_prefix(base) {
                if let Ok(norm) = normalize_rel_path(rel) {
                    out.push((norm, path));
                }
            }
        }
    }
}

pub fn vault_find_replace(
    vault_root: &Path,
    query: &str,
    replacement: &str,
    use_regex: bool,
    case_sensitive: bool,
    dry_run: bool,
) -> Result<VaultReplaceReport, String> {
    if query.is_empty() {
        return Ok(VaultReplaceReport {
            total_matches: 0,
            files_affected: 0,
            applied: !dry_run,
            files: Vec::new(),
        });
    }

    let pattern = if use_regex {
        query.to_string()
    } else {
        regex::escape(query)
    };
    let re = RegexBuilder::new(&pattern)
        .case_insensitive(!case_sensitive)
        .multi_line(true)
        .build()
        .map_err(|e| format!("正则表达式无效: {e}"))?;

    let mut md_files = Vec::new();
    collect_markdown_files(vault_root, vault_root, &mut md_files);
    md_files.sort_by(|a, b| a.0.cmp(&b.0));

    let mut total_matches = 0usize;
    let mut matched_files = Vec::new();

    for (rel_path, full_path) in md_files {
        let Ok(content) = fs::read_to_string(&full_path) else {
            continue;
        };
        let count = re.find_iter(&content).count();
        if count == 0 {
            continue;
        }

        let mut samples = Vec::new();
        for (line_idx, line) in content.lines().enumerate() {
            if re.is_match(line) {
                let snippet: String = line.trim().chars().take(120).collect();
                samples.push(format!("L{}: {snippet}", line_idx + 1));
                if samples.len() >= 3 {
                    break;
                }
            }
        }

        if !dry_run {
            let _ = record_note_revision(vault_root, &rel_path, &content, 0);
            let replaced = if use_regex {
                re.replace_all(&content, replacement).into_owned()
            } else {
                re.replace_all(&content, regex::NoExpand(replacement))
                    .into_owned()
            };
            write_note(vault_root, &rel_path, &replaced).map_err(|e| e.to_string())?;
        }

        let title = full_path
            .file_stem()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| rel_path.clone());
        total_matches += count;
        matched_files.push(FileReplaceMatch {
            rel_path,
            title,
            match_count: count,
            samples,
        });
    }

    if !dry_run && !matched_files.is_empty() {
        let _ = rebuild_vault_index(vault_root);
    }

    Ok(VaultReplaceReport {
        total_matches,
        files_affected: matched_files.len(),
        applied: !dry_run,
        files: matched_files,
    })
}

// ============================================================================
// 6. Orphan Asset Detection & Safe Cleanup (assets/)
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OrphanAssetInfo {
    pub rel_path: String,
    pub byte_size: u64,
    pub modified_unix: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OrphanCleanResult {
    pub deleted_count: usize,
    pub freed_bytes: u64,
}

fn collect_asset_files(base: &Path, dir: &Path, out: &mut Vec<(String, PathBuf)>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if name_str.starts_with('.') {
            continue;
        }
        let path = entry.path();
        if path.is_dir() {
            collect_asset_files(base, &path, out);
        } else if path.is_file() {
            if let Ok(rel) = path.strip_prefix(base) {
                if let Ok(norm) = normalize_rel_path(rel) {
                    out.push((norm, path));
                }
            }
        }
    }
}

/// Scan `<vault>/assets/` and return files not referenced by any Markdown note in the vault.
pub fn find_orphan_assets(vault_root: &Path) -> Result<Vec<OrphanAssetInfo>, String> {
    let assets_dir = vault_root.join(crate::VAULT_ASSETS_DIR);
    if !assets_dir.is_dir() {
        return Ok(Vec::new());
    }

    let mut asset_files = Vec::new();
    collect_asset_files(vault_root, &assets_dir, &mut asset_files);
    if asset_files.is_empty() {
        return Ok(Vec::new());
    }

    let mut md_files = Vec::new();
    collect_markdown_files(vault_root, vault_root, &mut md_files);

    // Concatenate normalized contents for fast substring matching (also supports %20 URL-encoded spaces)
    let mut combined_lower = String::new();
    for (_rel, full_path) in md_files {
        if let Ok(content) = fs::read_to_string(&full_path) {
            combined_lower.push_str(&content.to_ascii_lowercase());
            combined_lower.push('\n');
        }
    }

    let mut orphans = Vec::new();
    for (rel_path, full_path) in asset_files {
        let rel_lower = rel_path.to_ascii_lowercase();
        let rel_encoded = rel_lower.replace(' ', "%20");
        let file_name_lower = full_path
            .file_name()
            .map(|s| s.to_string_lossy().to_ascii_lowercase())
            .unwrap_or_default();
        let file_name_encoded = file_name_lower.replace(' ', "%20");

        let is_referenced = combined_lower.contains(&rel_lower)
            || combined_lower.contains(&rel_encoded)
            || (!file_name_lower.is_empty()
                && (combined_lower.contains(&file_name_lower)
                    || combined_lower.contains(&file_name_encoded)));

        if !is_referenced {
            let meta = fs::metadata(&full_path).ok();
            let byte_size = meta.as_ref().map(|m| m.len()).unwrap_or(0);
            let modified_unix = meta
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0);
            orphans.push(OrphanAssetInfo {
                rel_path,
                byte_size,
                modified_unix,
            });
        }
    }

    orphans.sort_by(|a, b| b.byte_size.cmp(&a.byte_size).then(a.rel_path.cmp(&b.rel_path)));
    Ok(orphans)
}

/// Permanently remove verified orphan asset files strictly inside `<vault>/assets/`.
pub fn clean_orphan_assets(
    vault_root: &Path,
    rel_paths: &[String],
) -> Result<OrphanCleanResult, String> {
    let assets_prefix = format!("{}/", crate::VAULT_ASSETS_DIR);
    let mut deleted_count = 0usize;
    let mut freed_bytes = 0u64;

    for raw in rel_paths {
        let norm = normalize_rel_path(Path::new(raw)).map_err(|e| e.to_string())?;
        if !norm.starts_with(&assets_prefix) {
            return Err(format!("拒绝删除非 assets/ 目录下的文件: {norm}"));
        }
        let full = resolve_vault_path(vault_root, &norm).map_err(|e| e.to_string())?;
        if full.is_file() {
            let size = fs::metadata(&full).map(|m| m.len()).unwrap_or(0);
            fs::remove_file(&full).map_err(|e| format!("删除文件失败 ({norm}): {e}"))?;
            deleted_count += 1;
            freed_bytes = freed_bytes.saturating_add(size);
        }
    }

    Ok(OrphanCleanResult {
        deleted_count,
        freed_bytes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn test_orphan_assets_find_and_clean() {
        let dir = tempdir().unwrap();
        let assets = dir.path().join("assets");
        fs::create_dir_all(&assets).unwrap();
        fs::write(assets.join("used.png"), b"12345").unwrap();
        fs::write(assets.join("unused.png"), b"1234567890").unwrap();
        fs::write(assets.join("my photo.jpg"), b"abcd").unwrap();

        write_note(
            dir.path(),
            "note.md",
            "![ok](assets/used.png)\n![encoded](assets/my%20photo.jpg)\n",
        )
        .unwrap();

        let orphans = find_orphan_assets(dir.path()).unwrap();
        assert_eq!(orphans.len(), 1);
        assert_eq!(orphans[0].rel_path, "assets/unused.png");
        assert_eq!(orphans[0].byte_size, 10);

        // Must refuse deleting outside assets/
        assert!(clean_orphan_assets(dir.path(), &["note.md".to_string()]).is_err());

        let res = clean_orphan_assets(dir.path(), &["assets/unused.png".to_string()]).unwrap();
        assert_eq!(res.deleted_count, 1);
        assert_eq!(res.freed_bytes, 10);
        assert!(!assets.join("unused.png").exists());
        assert!(assets.join("used.png").exists());
    }

    #[test]
    fn test_backup_and_restore_roundtrip() {
        let dir = tempdir().unwrap();
        write_note(dir.path(), "hello.md", "# V1\noriginal content").unwrap();

        let snap = create_vault_backup(dir.path(), Some("v1"), 5).unwrap();
        assert_eq!(snap.file_count, 1);

        write_note(dir.path(), "hello.md", "# V2\nmodified").unwrap();
        assert!(fs::read_to_string(dir.path().join("hello.md"))
            .unwrap()
            .contains("V2"));

        restore_vault_backup(dir.path(), &snap.id).unwrap();
        assert!(fs::read_to_string(dir.path().join("hello.md"))
            .unwrap()
            .contains("original content"));
    }

    #[test]
    fn test_trash_and_restore() {
        let dir = tempdir().unwrap();
        write_note(dir.path(), "notes/a.md", "# Note A").unwrap();
        let item = move_to_trash(dir.path(), "notes/a.md").unwrap();
        assert!(!dir.path().join("notes/a.md").exists());
        assert_eq!(list_trash_items(dir.path()).unwrap().len(), 1);

        let restored = restore_trash_item(dir.path(), &item.id).unwrap();
        assert_eq!(restored, "notes/a.md");
        assert!(dir.path().join("notes/a.md").exists());
    }

    #[test]
    fn test_history_and_global_regex_replace() {
        let dir = tempdir().unwrap();
        write_note(dir.path(), "a.md", "foo 123\nfoo 456").unwrap();
        write_note(dir.path(), "b.md", "bar foo 789").unwrap();

        let preview =
            vault_find_replace(dir.path(), r"foo (\d+)", "baz-$1", true, true, true).unwrap();
        assert_eq!(preview.total_matches, 3);
        assert_eq!(preview.files_affected, 2);
        assert!(!preview.applied);

        let applied =
            vault_find_replace(dir.path(), r"foo (\d+)", "baz-$1", true, true, false).unwrap();
        assert!(applied.applied);
        assert_eq!(
            fs::read_to_string(dir.path().join("a.md")).unwrap(),
            "baz-123\nbaz-456"
        );
        assert_eq!(
            fs::read_to_string(dir.path().join("b.md")).unwrap(),
            "bar baz-789"
        );

        let hist = list_note_history(dir.path(), "a.md").unwrap();
        assert_eq!(hist.len(), 1);
        assert_eq!(
            read_note_revision(dir.path(), "a.md", &hist[0].id).unwrap(),
            "foo 123\nfoo 456"
        );
    }
}
