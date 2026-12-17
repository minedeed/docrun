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
    create_vault_backup, delete_vault_backup, empty_trash, git_vault_init, git_vault_status,
    git_vault_sync, list_note_history, list_trash_items, list_vault_backups, move_to_trash,
    purge_trash_item, read_note_revision, record_note_revision, restore_trash_item,
    restore_vault_backup, vault_find_replace, BackupSnapshot, FileReplaceMatch, GitSyncResult,
    GitVaultStatus, NoteRevision, TrashItem, VaultReplaceReport,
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
}
