use std::fs;
use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};
use thiserror::Error;
use uuid::Uuid;

pub mod index;
pub mod large_file;
pub mod tools;
pub use index::{
    extract_tags, extract_wikilinks, get_note_backlinks, get_vault_graph, index_single_note,
    list_vault_tags, rebuild_vault_index, remove_note_from_index, resolve_wikilink, search_vault,
    BacklinkItem, GraphEdge, GraphNode, SearchHit, TagSummary, VaultGraph,
};
pub use large_file::{
    base64_to_binary_file, binary_file_to_base64, inspect_base64_payload, inspect_large_file,
    merge_large_files, read_large_file_chunk, search_large_file, split_large_file,
    transform_large_file, Base64InspectResult, Base64ToBinaryResult, BinaryToBase64Result,
    FileChunkLine, LargeFileChunk, LargeFileInfo, LargeFileSearchHit, LargeFileSearchResult,
    LargeFileSplitResult, LargeFileTransformOp, LargeFileTransformResult,
};
pub use tools::{
    clean_orphan_assets, compute_vault_activity_stats, create_vault_backup, delete_vault_backup,
    empty_trash, find_orphan_assets, git_vault_init, git_vault_set_remote, git_vault_status,
    git_vault_sync, list_note_history, list_sync_conflicts, list_trash_items, list_vault_backups,
    move_to_trash, purge_trash_item, read_note_revision, record_note_revision, restore_trash_item,
    restore_vault_backup, vault_find_replace, BackupSnapshot, DailyActivityPoint, FileReplaceMatch,
    GitSyncResult, GitVaultStatus, NoteRevision, OrphanAssetInfo, OrphanCleanResult,
    SyncConflictPair, TrashItem, VaultActivityStats, VaultReplaceReport,
};

/// Hidden metadata directory stored inside a DocRun vault.
pub const VAULT_META_DIR: &str = ".docrun";
/// Default directory inside a vault where pasted/imported images are saved.
pub const VAULT_ASSETS_DIR: &str = "assets";

#[derive(Debug, Error)]
pub enum VaultError {
    #[error("vault path does not exist or is not a directory: {0}")]
    InvalidRoot(String),
    #[error("path escapes vault root or is invalid: {0}")]
    PathEscape(String),
    #[error("note already exists: {0}")]
    AlreadyExists(String),
    #[error("note not found: {0}")]
    NotFound(String),
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("index error: {0}")]
    Index(String),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NoteEntry {
    /// Always stored using POSIX `/` separators relative to vault root for cross-platform sync.
    pub rel_path: String,
    pub title: String,
    pub is_dir: bool,
    pub children: Vec<NoteEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultSnapshot {
    pub root: String,
    pub name: String,
    pub entries: Vec<NoteEntry>,
}

/// Normalize a relative path inside the vault into strict POSIX `/` format.
/// Rejects `..`, root prefixes, or empty paths.
pub fn normalize_rel_path(rel: &Path) -> Result<String, VaultError> {
    let mut parts = Vec::new();
    for comp in rel.components() {
        match comp {
            Component::Normal(s) => parts.push(s.to_string_lossy().into_owned()),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(VaultError::PathEscape(rel.display().to_string()));
            }
        }
    }
    if parts.is_empty() {
        return Err(VaultError::PathEscape("empty path".into()));
    }
    Ok(parts.join("/"))
}

/// Safely resolve a POSIX relative path against `vault_root`, preventing directory traversal.
pub fn resolve_vault_path(vault_root: &Path, rel_path: &str) -> Result<PathBuf, VaultError> {
    if !vault_root.is_dir() {
        return Err(VaultError::InvalidRoot(vault_root.display().to_string()));
    }
    let normalized = normalize_rel_path(Path::new(rel_path))?;
    let mut resolved = vault_root.to_path_buf();
    for part in normalized.split('/') {
        resolved.push(part);
    }
    Ok(resolved)
}

/// Ensure a default starter vault exists so first-time users can immediately write & run code.
pub fn ensure_starter_vault(vault_root: &Path) -> Result<VaultSnapshot, VaultError> {
    fs::create_dir_all(vault_root)?;
    fs::create_dir_all(vault_root.join(VAULT_META_DIR).join("runners"))?;
    fs::create_dir_all(vault_root.join(VAULT_ASSETS_DIR))?;

    let existing = scan_vault(vault_root)?;
    if existing.is_empty() {
        let welcome = r#"# 欢迎使用 DocRun

DocRun 是一款 **本地优先** 的标准 Markdown 笔记与编程学习软件（`docrun.ink`）。

- 磁盘上保存的是 **100% 标准 GFM `.md` 文件**，随时可用 Git / VSCode / Obsidian 打开。
- 点击右上角「源码 / 渲染」可随时无损切换视图，输入 `/` 唤起快捷插入菜单。
- 文档里的每一个代码块都可以按 `Ctrl+Enter` 直接在**本地隔离沙箱**中运行。

## 试试运行 Python 代码

```python
for i in range(1, 4):
    print(f"Hello DocRun #{i}")
```

## 试试编译运行 C 代码

```c
#include <stdio.h>

int main(void) {
    printf("2 + 40 = %d\n", 2 + 40);
    return 0;
}
```

## 学习任务清单

- [x] Phase 0：跨端 Tauri v2 + Rust Workspace 骨架
- [x] Phase 1：Linux 本地沙箱（`bwrap` + `landlock`）与多语言运行
- [x] Phase 2：标准 Markdown 双模编辑器与本地 Vault 读写
- [x] Phase 3：类简悦阅读器与划词摘录联动
- [x] Phase 4：全文检索、双链反链、标签体系、KaTeX / Mermaid 与初学者排错引导

## 双链、标签、数学公式与流程图

试试点击双链跳转：[[Rust-入门练习]]，或按 `Ctrl+K` 唤起全局命令与全文搜索面板。

行内公式 $E = mc^2$ 与块级公式：

$$
\sum_{i=1}^{n} i = \frac{n(n+1)}{2}
$$

```mermaid
flowchart LR
    Read["类简悦阅读器"] --> Run["本地沙箱试跑"]
    Run --> Note["Markdown 双链笔记"]
```

#DocRun #入门指南 #编程学习
"#;
        fs::write(vault_root.join("Welcome.md"), welcome)?;

        let rust_note = r#"# Rust 入门练习

使用本地沙箱编译运行单文件 Rust 代码：

```rust
fn main() {
    let nums = [1, 2, 3, 4, 5];
    let sum: i32 = nums.iter().sum();
    println!("sum = {sum}");
}
```

| 特性 | 说明 |
| :--- | :--- |
| 文件隔离 | 默认只读宿主机，仅临时工作区可写 |
| 网络隔离 | 默认断网，可按代码块手动放开 |
| 超时保护 | 死循环自动强杀，不留僵尸进程 |
"#;
        fs::write(vault_root.join("Rust-入门练习.md"), rust_note)?;
    }

    open_vault(vault_root)
}

/// Open a local folder as a Vault and return its Markdown tree snapshot.
pub fn open_vault(vault_root: &Path) -> Result<VaultSnapshot, VaultError> {
    if !vault_root.is_dir() {
        return Err(VaultError::InvalidRoot(vault_root.display().to_string()));
    }
    let canonical = fs::canonicalize(vault_root).unwrap_or_else(|_| vault_root.to_path_buf());
    let name = canonical
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "Vault".to_string());
    let entries = scan_vault(&canonical)?;

    Ok(VaultSnapshot {
        root: canonical.to_string_lossy().into_owned(),
        name,
        entries,
    })
}

/// Scan a local folder for Markdown notes while ignoring `.docrun`, `assets`, and hidden dot-directories.
pub fn scan_vault(root: &Path) -> Result<Vec<NoteEntry>, VaultError> {
    if !root.is_dir() {
        return Err(VaultError::InvalidRoot(root.display().to_string()));
    }
    scan_dir(root, root)
}

fn scan_dir(root: &Path, current: &Path) -> Result<Vec<NoteEntry>, VaultError> {
    let mut entries = Vec::new();
    for entry in fs::read_dir(current)? {
        let entry = entry?;
        let path: PathBuf = entry.path();
        let file_name = entry.file_name().to_string_lossy().into_owned();

        if file_name.starts_with('.') {
            continue;
        }
        if file_name == VAULT_ASSETS_DIR && path.is_dir() {
            continue;
        }

        let rel = path.strip_prefix(root).unwrap_or(&path);
        let rel_posix = normalize_rel_path(rel)?;

        if path.is_dir() {
            let children = scan_dir(root, &path)?;
            entries.push(NoteEntry {
                rel_path: rel_posix,
                title: file_name,
                is_dir: true,
                children,
            });
        } else if path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case("md"))
            .unwrap_or(false)
        {
            let title = path
                .file_stem()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or(file_name);
            entries.push(NoteEntry {
                rel_path: rel_posix,
                title,
                is_dir: false,
                children: Vec::new(),
            });
        }
    }

    entries.sort_by(|a, b| match (a.is_dir, b.is_dir) {
        (true, false) => std::cmp::Ordering::Less,
        (false, true) => std::cmp::Ordering::Greater,
        _ => a.title.to_lowercase().cmp(&b.title.to_lowercase()),
    });

    Ok(entries)
}

pub fn read_note(vault_root: &Path, rel_path: &str) -> Result<String, VaultError> {
    let full = resolve_vault_path(vault_root, rel_path)?;
    if !full.is_file() {
        return Err(VaultError::NotFound(rel_path.to_string()));
    }
    Ok(fs::read_to_string(full)?)
}

pub fn write_note(vault_root: &Path, rel_path: &str, content: &str) -> Result<(), VaultError> {
    use std::sync::atomic::{AtomicU64, Ordering};
    static TMP_SEQ: AtomicU64 = AtomicU64::new(1);

    let full = resolve_vault_path(vault_root, rel_path)?;
    if let Some(parent) = full.parent() {
        fs::create_dir_all(parent)?;
    }

    // Atomic write via sibling temp file + rename so crashes mid-save never corrupt notes
    let file_name = full
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "note.md".to_string());
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp_name = format!(".{file_name}.docrun.tmp.{}.{seq}", std::process::id());
    let tmp_path = full.with_file_name(tmp_name);

    fs::write(&tmp_path, content)?;
    if let Err(err) = fs::rename(&tmp_path, &full) {
        let _ = fs::remove_file(&tmp_path);
        return Err(err.into());
    }
    Ok(())
}

pub fn create_note(
    vault_root: &Path,
    rel_path: &str,
    initial_content: &str,
) -> Result<NoteEntry, VaultError> {
    let rel_with_ext = if rel_path.to_lowercase().ends_with(".md") {
        rel_path.to_string()
    } else {
        format!("{rel_path}.md")
    };
    let normalized = normalize_rel_path(Path::new(&rel_with_ext))?;
    let full = resolve_vault_path(vault_root, &normalized)?;
    if full.exists() {
        return Err(VaultError::AlreadyExists(normalized));
    }
    if let Some(parent) = full.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(&full, initial_content)?;

    let title = full
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| normalized.clone());

    Ok(NoteEntry {
        rel_path: normalized,
        title,
        is_dir: false,
        children: Vec::new(),
    })
}

pub fn rename_note(
    vault_root: &Path,
    old_rel_path: &str,
    new_rel_path: &str,
) -> Result<String, VaultError> {
    let old_full = resolve_vault_path(vault_root, old_rel_path)?;
    if !old_full.exists() {
        return Err(VaultError::NotFound(old_rel_path.to_string()));
    }
    let new_with_ext = if new_rel_path.to_lowercase().ends_with(".md") {
        new_rel_path.to_string()
    } else {
        format!("{new_rel_path}.md")
    };
    let normalized_new = normalize_rel_path(Path::new(&new_with_ext))?;
    let new_full = resolve_vault_path(vault_root, &normalized_new)?;
    if new_full.exists() {
        return Err(VaultError::AlreadyExists(normalized_new));
    }
    if let Some(parent) = new_full.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::rename(old_full, new_full)?;
    Ok(normalized_new)
}

pub fn delete_note(vault_root: &Path, rel_path: &str) -> Result<(), VaultError> {
    let full = resolve_vault_path(vault_root, rel_path)?;
    if !full.exists() {
        return Err(VaultError::NotFound(rel_path.to_string()));
    }
    if full.is_dir() {
        fs::remove_dir_all(full)?;
    } else {
        fs::remove_file(full)?;
    }
    Ok(())
}

/// Create a subfolder inside the vault safely (rejecting path escapes).
pub fn create_folder(vault_root: &Path, rel_path: &str) -> Result<String, VaultError> {
    let normalized = normalize_rel_path(Path::new(rel_path))?;
    let full = resolve_vault_path(vault_root, &normalized)?;
    if full.exists() {
        return Err(VaultError::AlreadyExists(normalized));
    }
    fs::create_dir_all(full)?;
    Ok(normalized)
}

fn strip_md_ext(rel_path: &str) -> &str {
    rel_path
        .strip_suffix(".md")
        .or_else(|| rel_path.strip_suffix(".MD"))
        .or_else(|| rel_path.strip_suffix(".markdown"))
        .unwrap_or(rel_path)
}

fn path_stem(rel_path: &str) -> &str {
    let no_ext = strip_md_ext(rel_path);
    no_ext.rsplit('/').next().unwrap_or(no_ext)
}

/// Rewrite `[[wikilinks]]` inside a single Markdown string when a note moves from `old_rel_path`
/// to `new_rel_path`, preserving `#heading` / `^block` anchors and `|alias` labels while skipping
/// fenced code blocks. Returns `(updated_markdown, replacements_count)`.
pub fn rewrite_wikilinks_in_markdown(
    markdown: &str,
    old_rel_path: &str,
    new_rel_path: &str,
) -> (String, usize) {
    let old_no_ext = strip_md_ext(old_rel_path);
    let new_no_ext = strip_md_ext(new_rel_path);
    let old_stem = path_stem(old_rel_path);
    let new_stem = path_stem(new_rel_path);

    if old_no_ext.eq_ignore_ascii_case(new_no_ext) {
        return (markdown.to_string(), 0);
    }

    let old_no_ext_norm = index::normalize_link_target(old_no_ext);
    let old_stem_norm = index::normalize_link_target(old_stem);

    static WIKI_RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let re = WIKI_RE.get_or_init(|| regex::Regex::new(r"\[\[([^\[\]\n]+)\]\]").unwrap());

    let mut out = String::with_capacity(markdown.len());
    let mut in_fence = false;
    let mut fence_char = '`';
    let mut replaced_count = 0usize;

    for segment in markdown.split_inclusive('\n') {
        let trimmed = segment.trim_start();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            let ch = trimmed.chars().next().unwrap_or('`');
            if !in_fence {
                in_fence = true;
                fence_char = ch;
            } else if ch == fence_char {
                in_fence = false;
            }
            out.push_str(segment);
            continue;
        }
        if in_fence {
            out.push_str(segment);
            continue;
        }

        let replaced_line = re.replace_all(segment, |caps: &regex::Captures<'_>| {
            let inner = &caps[1];
            let (before_alias, alias_part) = match inner.split_once('|') {
                Some((left, right)) => (left, Some(right)),
                None => (inner, None),
            };
            let (raw_target, anchor_part) = match before_alias.find(['#', '^']) {
                Some(idx) => (&before_alias[..idx], Some(&before_alias[idx..])),
                None => (before_alias, None),
            };

            let target_trimmed = raw_target.trim();
            let norm = index::normalize_link_target(target_trimmed);
            let has_slash = target_trimmed.contains('/') || target_trimmed.contains('\\');

            let replacement_target = if has_slash && norm == old_no_ext_norm {
                Some(new_no_ext)
            } else if !has_slash && norm == old_stem_norm {
                if old_stem.eq_ignore_ascii_case(new_stem) {
                    None
                } else {
                    Some(new_stem)
                }
            } else {
                None
            };

            if let Some(new_target) = replacement_target {
                replaced_count += 1;
                let mut rebuilt = String::from("[[");
                rebuilt.push_str(new_target);
                if let Some(anchor) = anchor_part {
                    rebuilt.push_str(anchor);
                }
                if let Some(alias) = alias_part {
                    rebuilt.push('|');
                    rebuilt.push_str(alias);
                }
                rebuilt.push_str("]]");
                rebuilt
            } else {
                caps[0].to_string()
            }
        });
        out.push_str(&replaced_line);
    }

    (out, replaced_count)
}

fn collect_all_md_paths(entries: &[NoteEntry], out: &mut Vec<String>) {
    for entry in entries {
        if entry.is_dir {
            collect_all_md_paths(&entry.children, out);
        } else {
            out.push(entry.rel_path.clone());
        }
    }
}

/// Update incoming `[[wikilinks]]` across the entire vault when a note is renamed or moved.
/// Returns the number of note files updated.
pub fn rewrite_wikilinks_on_rename(
    vault_root: &Path,
    old_rel_path: &str,
    new_rel_path: &str,
) -> Result<usize, VaultError> {
    let entries = scan_vault(vault_root)?;
    let mut md_paths = Vec::new();
    collect_all_md_paths(&entries, &mut md_paths);

    let mut updated_files = 0usize;
    for rel in md_paths {
        let Ok(content) = read_note(vault_root, &rel) else {
            continue;
        };
        let (next, count) = rewrite_wikilinks_in_markdown(&content, old_rel_path, new_rel_path);
        if count > 0 && next != content {
            write_note(vault_root, &rel, &next)?;
            let _ = index_single_note(vault_root, &rel, &next);
            updated_files += 1;
        }
    }
    Ok(updated_files)
}

/// Rename or move a folder inside the vault, updating any path-qualified `[[wikilinks]]`
/// referencing notes inside it and rebuilding the SQLite index.
pub fn rename_folder(
    vault_root: &Path,
    old_rel_path: &str,
    new_rel_path: &str,
) -> Result<String, VaultError> {
    let normalized_old = normalize_rel_path(Path::new(old_rel_path))?;
    let normalized_new = normalize_rel_path(Path::new(new_rel_path))?;
    if normalized_old == normalized_new {
        return Ok(normalized_new);
    }
    if normalized_new.starts_with(&format!("{normalized_old}/")) {
        return Err(VaultError::PathEscape(
            "不能将文件夹移动到自身子目录中".to_string(),
        ));
    }

    let old_full = resolve_vault_path(vault_root, &normalized_old)?;
    if !old_full.is_dir() {
        return Err(VaultError::NotFound(normalized_old));
    }
    let new_full = resolve_vault_path(vault_root, &normalized_new)?;
    if new_full.exists() {
        return Err(VaultError::AlreadyExists(normalized_new));
    }

    // Collect note paths before rename so we can rewrite path-qualified wikilinks afterwards
    let entries_before = scan_vault(vault_root)?;
    let mut all_before = Vec::new();
    collect_all_md_paths(&entries_before, &mut all_before);
    let prefix = format!("{normalized_old}/");
    let moved_pairs: Vec<(String, String)> = all_before
        .into_iter()
        .filter(|p| p.starts_with(&prefix))
        .map(|old_p| {
            let suffix = &old_p[prefix.len()..];
            (old_p.clone(), format!("{normalized_new}/{suffix}"))
        })
        .collect();

    if let Some(parent) = new_full.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::rename(&old_full, &new_full)?;

    for (old_note, new_note) in &moved_pairs {
        let _ = rewrite_wikilinks_on_rename(vault_root, old_note, new_note);
    }
    let _ = rebuild_vault_index(vault_root);

    Ok(normalized_new)
}

/// Safely delete a folder by moving all Markdown notes inside it into `.docrun/trash` first,
/// then removing the directory tree. Returns the number of notes moved to trash.
pub fn delete_folder(vault_root: &Path, rel_path: &str) -> Result<usize, VaultError> {
    let normalized = normalize_rel_path(Path::new(rel_path))?;
    let full = resolve_vault_path(vault_root, &normalized)?;
    if !full.is_dir() {
        return Err(VaultError::NotFound(normalized));
    }

    let entries = scan_vault(vault_root)?;
    let mut all_notes = Vec::new();
    collect_all_md_paths(&entries, &mut all_notes);
    let prefix = format!("{normalized}/");
    let target_notes: Vec<String> = all_notes
        .into_iter()
        .filter(|p| p.starts_with(&prefix))
        .collect();

    let mut trashed = 0usize;
    for note_path in target_notes {
        if move_to_trash(vault_root, &note_path).is_ok() {
            let _ = remove_note_from_index(vault_root, &note_path);
            trashed += 1;
        }
    }

    if full.exists() {
        fs::remove_dir_all(&full)?;
    }
    Ok(trashed)
}

/// Save a pasted image into `<vault>/assets/<uuid>.<ext>` and return its POSIX relative path (`assets/...`).
pub fn save_image_asset(
    vault_root: &Path,
    bytes: &[u8],
    ext: &str,
) -> Result<String, VaultError> {
    if !vault_root.is_dir() {
        return Err(VaultError::InvalidRoot(vault_root.display().to_string()));
    }
    let clean_ext: String = ext
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect::<String>()
        .to_lowercase();
    let final_ext = if clean_ext.is_empty() {
        "png".to_string()
    } else {
        clean_ext
    };

    let assets_dir = vault_root.join(VAULT_ASSETS_DIR);
    fs::create_dir_all(&assets_dir)?;

    let filename = format!("{}.{final_ext}", Uuid::new_v4());
    let full = assets_dir.join(&filename);
    fs::write(full, bytes)?;

    Ok(format!("{VAULT_ASSETS_DIR}/{filename}"))
}

/// Decode base64 image bytes and persist them under `<vault>/assets/<uuid>.<ext>`.
pub fn save_image_asset_base64(
    vault_root: &Path,
    bytes_base64: &str,
    ext: &str,
) -> Result<String, VaultError> {
    use base64::Engine as _;
    let cleaned: String = bytes_base64.chars().filter(|c| !c.is_whitespace()).collect();
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(&cleaned)
        .map_err(|e| VaultError::Io(std::io::Error::new(std::io::ErrorKind::InvalidData, e)))?;
    save_image_asset(vault_root, &bytes, ext)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SavedAttachmentInfo {
    pub rel_path: String,
    pub file_name: String,
    pub size_bytes: u64,
    pub mime_type: String,
    pub is_image: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct VaultAttachmentMeta {
    pub rel_path: String,
    pub abs_path: String,
    pub file_name: String,
    pub size_bytes: u64,
    pub mime_type: String,
    pub is_image: bool,
    pub exists: bool,
}

pub fn is_image_extension(ext: &str) -> bool {
    matches!(
        ext.trim().trim_start_matches('.').to_ascii_lowercase().as_str(),
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "avif" | "svg" | "bmp" | "ico" | "heic" | "heif"
    )
}

pub fn guess_attachment_mime(ext: &str) -> &'static str {
    match ext.trim().trim_start_matches('.').to_ascii_lowercase().as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "svg" => "image/svg+xml",
        "bmp" => "image/bmp",
        "heic" => "image/heic",
        "heif" => "image/heif",
        "pdf" => "application/pdf",
        "txt" | "log" => "text/plain",
        "md" | "markdown" => "text/markdown",
        "csv" => "text/csv",
        "json" => "application/json",
        "xml" => "application/xml",
        "html" | "htm" => "text/html",
        "doc" => "application/msword",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xls" => "application/vnd.ms-excel",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "ppt" => "application/vnd.ms-powerpoint",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "zip" => "application/zip",
        "7z" => "application/x-7z-compressed",
        "rar" => "application/vnd.rar",
        "tar" => "application/x-tar",
        "gz" => "application/gzip",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "m4a" => "audio/mp4",
        "ogg" => "audio/ogg",
        "flac" => "audio/flac",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        "epub" => "application/epub+zip",
        _ => "application/octet-stream",
    }
}

/// Sanitize a user-provided attachment filename into `(clean_stem, clean_ext)` while preserving
/// readable Unicode characters (e.g. Chinese document names) and stripping dangerous FS characters.
pub fn sanitize_attachment_filename(raw_name: &str) -> (String, String) {
    let base = raw_name
        .trim()
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
        .trim();

    let (raw_stem, raw_ext) = match base.rsplit_once('.') {
        Some((s, e)) if !s.is_empty() && !e.is_empty() && e.len() <= 16 => (s, e),
        _ => (base, ""),
    };

    let clean_ext: String = raw_ext
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect::<String>()
        .to_ascii_lowercase();

    let mut clean_stem = String::new();
    let mut prev_space = false;
    for ch in raw_stem.chars() {
        if ch.is_control()
            || matches!(
                ch,
                '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '[' | ']' | '(' | ')' | '#' | '%'
            )
        {
            if !prev_space && !clean_stem.is_empty() {
                clean_stem.push('_');
                prev_space = true;
            }
            continue;
        }
        if ch.is_whitespace() {
            if !prev_space && !clean_stem.is_empty() {
                clean_stem.push('-');
                prev_space = true;
            }
            continue;
        }
        prev_space = false;
        clean_stem.push(ch);
        if clean_stem.chars().count() >= 48 {
            break;
        }
    }

    let trimmed_stem = clean_stem
        .trim_matches(|c| c == '.' || c == '-' || c == '_' || c == ' ')
        .to_string();
    let final_stem = if trimmed_stem.is_empty() {
        "attachment".to_string()
    } else {
        trimmed_stem
    };

    (final_stem, clean_ext)
}

/// Save an arbitrary attachment (image, PDF, Office doc, archive, audio, etc.) into
/// `<vault>/assets/<sanitized-stem>-<short-id>.<ext>` and return metadata + POSIX relative path.
pub fn save_vault_attachment(
    vault_root: &Path,
    original_name: &str,
    bytes: &[u8],
) -> Result<SavedAttachmentInfo, VaultError> {
    if !vault_root.is_dir() {
        return Err(VaultError::InvalidRoot(vault_root.display().to_string()));
    }
    let (stem, ext) = sanitize_attachment_filename(original_name);
    let assets_dir = vault_root.join(VAULT_ASSETS_DIR);
    fs::create_dir_all(&assets_dir)?;

    let short_id = &Uuid::new_v4().simple().to_string()[..8];
    let stored_name = if ext.is_empty() {
        format!("{stem}-{short_id}")
    } else {
        format!("{stem}-{short_id}.{ext}")
    };
    let display_name = if ext.is_empty() {
        stem.clone()
    } else {
        format!("{stem}.{ext}")
    };

    let full = assets_dir.join(&stored_name);
    fs::write(&full, bytes)?;

    Ok(SavedAttachmentInfo {
        rel_path: format!("{VAULT_ASSETS_DIR}/{stored_name}"),
        file_name: display_name,
        size_bytes: bytes.len() as u64,
        mime_type: guess_attachment_mime(&ext).to_string(),
        is_image: is_image_extension(&ext),
    })
}

/// Decode base64 attachment bytes and persist them under `<vault>/assets/`.
pub fn save_vault_attachment_base64(
    vault_root: &Path,
    original_name: &str,
    bytes_base64: &str,
) -> Result<SavedAttachmentInfo, VaultError> {
    use base64::Engine as _;
    let cleaned: String = bytes_base64.chars().filter(|c| !c.is_whitespace()).collect();
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(&cleaned)
        .map_err(|e| VaultError::Io(std::io::Error::new(std::io::ErrorKind::InvalidData, e)))?;
    save_vault_attachment(vault_root, original_name, &bytes)
}

/// Copy a local file directly into `<vault>/assets/` without round-tripping through base64.
pub fn save_vault_attachment_from_path(
    vault_root: &Path,
    source_path: &Path,
    override_name: Option<&str>,
) -> Result<SavedAttachmentInfo, VaultError> {
    if !vault_root.is_dir() {
        return Err(VaultError::InvalidRoot(vault_root.display().to_string()));
    }
    if !source_path.is_file() {
        return Err(VaultError::Io(std::io::Error::new(
            std::io::ErrorKind::NotFound,
            format!("附件源文件不存在: {}", source_path.display()),
        )));
    }
    let raw_name = override_name
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .or_else(|| {
            source_path
                .file_name()
                .map(|s| s.to_string_lossy().to_string())
        })
        .unwrap_or_else(|| "attachment".to_string());

    let (stem, ext) = sanitize_attachment_filename(&raw_name);
    let assets_dir = vault_root.join(VAULT_ASSETS_DIR);
    fs::create_dir_all(&assets_dir)?;

    let short_id = &Uuid::new_v4().simple().to_string()[..8];
    let stored_name = if ext.is_empty() {
        format!("{stem}-{short_id}")
    } else {
        format!("{stem}-{short_id}.{ext}")
    };
    let display_name = if ext.is_empty() {
        stem.clone()
    } else {
        format!("{stem}.{ext}")
    };

    let dest = assets_dir.join(&stored_name);
    let size_bytes = fs::copy(source_path, &dest)?;

    Ok(SavedAttachmentInfo {
        rel_path: format!("{VAULT_ASSETS_DIR}/{stored_name}"),
        file_name: display_name,
        size_bytes,
        mime_type: guess_attachment_mime(&ext).to_string(),
        is_image: is_image_extension(&ext),
    })
}

/// Inspect a vault attachment relative path (`assets/...`) safely and return its size, MIME & canonical path.
pub fn inspect_vault_attachment(
    vault_root: &Path,
    rel_path: &str,
) -> Result<VaultAttachmentMeta, VaultError> {
    let full = resolve_vault_path(vault_root, rel_path)?;
    let norm = normalize_rel_path(Path::new(rel_path))?;
    let file_name = full
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| norm.clone());
    let ext = full
        .extension()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    let meta = fs::metadata(&full).ok();
    let exists = meta.as_ref().is_some_and(|m| m.is_file());
    let size_bytes = meta.as_ref().map(|m| m.len()).unwrap_or(0);
    let abs_path = if exists {
        full.canonicalize()
            .unwrap_or(full)
            .to_string_lossy()
            .to_string()
    } else {
        full.to_string_lossy().to_string()
    };

    Ok(VaultAttachmentMeta {
        rel_path: norm,
        abs_path,
        file_name,
        size_bytes,
        mime_type: guess_attachment_mime(&ext).to_string(),
        is_image: is_image_extension(&ext),
        exists,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn test_vault_crud_and_path_traversal_blocked() {
        let dir = TempDir::new().unwrap();
        let snap = ensure_starter_vault(dir.path()).unwrap();
        assert!(snap.entries.iter().any(|e| e.rel_path == "Welcome.md"));

        let created = create_note(dir.path(), "sub/Demo", "# Demo\n").unwrap();
        assert_eq!(created.rel_path, "sub/Demo.md");
        assert_eq!(read_note(dir.path(), "sub/Demo.md").unwrap(), "# Demo\n");

        write_note(dir.path(), "sub/Demo.md", "# Updated\n").unwrap();
        assert_eq!(read_note(dir.path(), "sub/Demo.md").unwrap(), "# Updated\n");

        let renamed = rename_note(dir.path(), "sub/Demo.md", "sub/Demo2").unwrap();
        assert_eq!(renamed, "sub/Demo2.md");

        let asset_rel = save_image_asset(dir.path(), b"fakepng", "PNG").unwrap();
        assert!(asset_rel.starts_with("assets/"));
        assert!(asset_rel.ends_with(".png"));

        delete_note(dir.path(), "sub/Demo2.md").unwrap();
        assert!(read_note(dir.path(), "sub/Demo2.md").is_err());

        // Path traversal must always be rejected
        assert!(read_note(dir.path(), "../etc/passwd").is_err());
        assert!(write_note(dir.path(), "/tmp/escape.md", "bad").is_err());
    }

    #[test]
    fn test_rewrite_wikilinks_on_rename_and_folder_ops() {
        let dir = TempDir::new().unwrap();
        create_note(dir.path(), "notes/RustOld", "# Rust Old\n").unwrap();
        create_note(
            dir.path(),
            "Index",
            "See [[RustOld]], [[notes/RustOld#async|异步章节]], and keep code:\n```md\n[[RustOld]]\n```\n",
        )
        .unwrap();

        let renamed = rename_note(dir.path(), "notes/RustOld.md", "notes/RustNew").unwrap();
        assert_eq!(renamed, "notes/RustNew.md");
        let updated_count =
            rewrite_wikilinks_on_rename(dir.path(), "notes/RustOld.md", &renamed).unwrap();
        assert_eq!(updated_count, 1);

        let idx = read_note(dir.path(), "Index.md").unwrap();
        assert!(idx.contains("[[RustNew]]"));
        assert!(idx.contains("[[notes/RustNew#async|异步章节]]"));
        // Inside fenced code block must remain untouched
        assert!(idx.contains("```md\n[[RustOld]]\n```"));

        // Folder rename rewrites path-qualified links
        let new_folder = rename_folder(dir.path(), "notes", "guides").unwrap();
        assert_eq!(new_folder, "guides");
        let idx2 = read_note(dir.path(), "Index.md").unwrap();
        assert!(idx2.contains("[[guides/RustNew#async|异步章节]]"));

        // Folder delete safely trashes notes first
        let trashed = delete_folder(dir.path(), "guides").unwrap();
        assert_eq!(trashed, 1);
        assert!(!dir.path().join("guides").exists());
        assert_eq!(list_trash_items(dir.path()).unwrap().len(), 1);
    }

    #[test]
    fn test_save_inspect_attachment_and_orphan_detection() {
        let dir = TempDir::new().unwrap();
        let (stem, ext) = sanitize_attachment_filename("../../需求 评审[v1].PDF");
        assert_eq!(stem, "需求-评审_v1");
        assert_eq!(ext, "pdf");

        let saved = save_vault_attachment(dir.path(), "方案说明 2026.pdf", b"%PDF-1.7\n").unwrap();
        assert!(saved.rel_path.starts_with("assets/方案说明-2026-"));
        assert!(saved.rel_path.ends_with(".pdf"));
        assert_eq!(saved.mime_type, "application/pdf");
        assert!(!saved.is_image);
        assert_eq!(saved.size_bytes, 9);

        let meta = inspect_vault_attachment(dir.path(), &saved.rel_path).unwrap();
        assert!(meta.exists);
        assert_eq!(meta.size_bytes, 9);
        assert_eq!(meta.mime_type, "application/pdf");

        // Copy from external file path
        let src_tmp = dir.path().join("_external_source.zip");
        fs::write(&src_tmp, b"PK\x03\x04test").unwrap();
        let copied =
            save_vault_attachment_from_path(dir.path(), &src_tmp, Some("资料包.zip")).unwrap();
        fs::remove_file(&src_tmp).unwrap();
        assert!(copied.rel_path.starts_with("assets/资料包-"));
        assert_eq!(copied.mime_type, "application/zip");
        assert_eq!(copied.size_bytes, 8);

        // Referenced via standard Markdown attachment link -> MUST NOT be flagged as orphan
        create_note(
            dir.path(),
            "Docs",
            &format!(
                "# Docs\n\n[📎 {}]({})\n",
                saved.file_name, saved.rel_path
            ),
        )
        .unwrap();
        let orphans = find_orphan_assets(dir.path()).unwrap();
        assert!(
            !orphans.iter().any(|o| o.rel_path == saved.rel_path),
            "referenced non-image attachment must not be flagged as orphan"
        );
        assert!(
            orphans.iter().any(|o| o.rel_path == copied.rel_path),
            "unreferenced attachment should be detected as orphan"
        );
    }
}
