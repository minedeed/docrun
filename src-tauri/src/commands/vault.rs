use std::path::PathBuf;

use docrun_vault::{
    clean_orphan_assets, compute_vault_activity_stats, create_folder, create_note,
    create_vault_backup, delete_folder, delete_vault_backup, empty_trash, ensure_starter_vault,
    find_orphan_assets, get_note_backlinks, get_vault_graph, git_vault_init, git_vault_set_remote,
    git_vault_status, git_vault_sync, index_single_note, inspect_vault_attachment,
    list_note_history, list_sync_conflicts, list_trash_items, list_vault_backups, list_vault_tags,
    move_to_trash, open_vault, purge_trash_item, read_note, read_note_revision,
    rebuild_vault_index, remove_note_from_index, rename_folder, rename_note, resolve_vault_path,
    resolve_wikilink, restore_trash_item, restore_vault_backup, rewrite_wikilinks_on_rename,
    save_image_asset, save_vault_attachment_base64, save_vault_attachment_from_path, search_vault,
    vault_find_replace, BacklinkItem, BackupSnapshot, GitSyncResult, GitVaultStatus, NoteEntry,
    NoteRevision, OrphanAssetInfo, OrphanCleanResult, SavedAttachmentInfo, SearchHit,
    SyncConflictPair, TagSummary, TrashItem, VaultActivityStats, VaultAttachmentMeta, VaultGraph,
    VaultReplaceReport, VaultSnapshot,
};
use tauri::ipc::Response;
use tauri::{AppHandle, State};

use crate::state::{
    active_vault_root, default_vault_dir, mark_internal_write, start_vault_watcher, AppState,
    SaveJob,
};


#[tauri::command]
pub async fn vault_open_default(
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
pub async fn vault_open(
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
pub async fn vault_refresh(state: State<'_, AppState>) -> Result<VaultSnapshot, String> {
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
pub async fn vault_read_note(state: State<'_, AppState>, rel_path: String) -> Result<String, String> {
    let root = active_vault_root(&state)?;
    tokio::task::spawn_blocking(move || read_note(&root, &rel_path).map_err(|e| e.to_string()))
        .await
        .map_err(|e| format!("read task failed: {e}"))?
}

#[tauri::command]
pub async fn vault_write_note(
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
pub async fn vault_flush_saves(state: State<'_, AppState>) -> Result<(), String> {
    let (ack_tx, ack_rx) = tokio::sync::oneshot::channel();
    state.save_worker.enqueue(SaveJob::Flush { ack: ack_tx })?;
    let _ = ack_rx.await;
    Ok(())
}

#[tauri::command]
pub fn vault_create_note(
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
pub fn vault_rename_note(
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
pub fn vault_delete_note(state: State<'_, AppState>, rel_path: String) -> Result<(), String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    // Move safely into `.docrun/trash` so accidental deletes are always recoverable
    move_to_trash(&root, &rel_path).map_err(|e| e.to_string())?;
    let _ = remove_note_from_index(&root, &rel_path);
    Ok(())
}

// --- Vault Backups, Trash, Version History, Git Sync & Global Replace ---

#[tauri::command]
pub async fn vault_create_backup(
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
pub async fn vault_list_backups(state: State<'_, AppState>) -> Result<Vec<BackupSnapshot>, String> {
    let root = active_vault_root(&state)?;
    tokio::task::spawn_blocking(move || list_vault_backups(&root).map_err(|e| e.to_string()))
        .await
        .map_err(|e| format!("vault_list_backups failed: {e}"))?
}

#[tauri::command]
pub async fn vault_restore_backup(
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
pub async fn vault_delete_backup(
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
pub async fn vault_list_trash(state: State<'_, AppState>) -> Result<Vec<TrashItem>, String> {
    let root = active_vault_root(&state)?;
    tokio::task::spawn_blocking(move || list_trash_items(&root).map_err(|e| e.to_string()))
        .await
        .map_err(|e| format!("vault_list_trash failed: {e}"))?
}

#[tauri::command]
pub async fn vault_restore_trash(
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
pub async fn vault_purge_trash(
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
pub async fn vault_empty_trash(state: State<'_, AppState>) -> Result<usize, String> {
    let root = active_vault_root(&state)?;
    tokio::task::spawn_blocking(move || empty_trash(&root).map_err(|e| e.to_string()))
        .await
        .map_err(|e| format!("vault_empty_trash failed: {e}"))?
}

#[tauri::command]
pub async fn vault_list_history(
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
pub async fn vault_read_revision(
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
pub async fn vault_git_status(state: State<'_, AppState>) -> Result<GitVaultStatus, String> {
    let root = active_vault_root(&state)?;
    tokio::task::spawn_blocking(move || git_vault_status(&root))
        .await
        .map_err(|e| format!("vault_git_status failed: {e}"))
}

#[tauri::command]
pub async fn vault_git_init(state: State<'_, AppState>) -> Result<GitSyncResult, String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    tokio::task::spawn_blocking(move || git_vault_init(&root))
        .await
        .map_err(|e| format!("vault_git_init failed: {e}"))?
}

#[tauri::command]
pub async fn vault_git_sync(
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
pub async fn vault_git_set_remote(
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
pub async fn vault_find_orphan_assets(
    state: State<'_, AppState>,
) -> Result<Vec<OrphanAssetInfo>, String> {
    let root = active_vault_root(&state)?;
    tokio::task::spawn_blocking(move || find_orphan_assets(&root))
        .await
        .map_err(|e| format!("vault_find_orphan_assets failed: {e}"))?
}

#[tauri::command]
pub async fn vault_clean_orphan_assets(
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
pub async fn vault_find_replace_all(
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
pub async fn vault_search(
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
pub async fn vault_list_tags(state: State<'_, AppState>) -> Result<Vec<TagSummary>, String> {
    let root = active_vault_root(&state)?;
    tokio::task::spawn_blocking(move || list_vault_tags(&root).map_err(|e| e.to_string()))
        .await
        .map_err(|e| format!("vault_list_tags task failed: {e}"))?
}

#[tauri::command]
pub async fn vault_get_backlinks(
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
pub async fn vault_resolve_wikilink(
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
pub fn vault_create_folder(state: State<'_, AppState>, rel_path: String) -> Result<String, String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    create_folder(&root, &rel_path).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn vault_rename_folder(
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
pub async fn vault_delete_folder(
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
pub async fn vault_get_graph(state: State<'_, AppState>) -> Result<VaultGraph, String> {
    let root = active_vault_root(&state)?;
    tokio::task::spawn_blocking(move || get_vault_graph(&root).map_err(|e| e.to_string()))
        .await
        .map_err(|e| format!("vault_get_graph task failed: {e}"))?
}

#[tauri::command]
pub fn export_write_file(path: String, content: String) -> Result<(), String> {
    let target = PathBuf::from(&path);
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(&target, content).map_err(|e| e.to_string())
}


#[tauri::command]
pub fn vault_save_image(
    state: State<'_, AppState>,
    bytes: Vec<u8>,
    ext: String,
) -> Result<String, String> {
    let root = active_vault_root(&state)?;
    save_image_asset(&root, &bytes, &ext).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn vault_save_attachment(
    state: State<'_, AppState>,
    file_name: String,
    bytes_base64: String,
) -> Result<SavedAttachmentInfo, String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    tokio::task::spawn_blocking(move || {
        save_vault_attachment_base64(&root, &file_name, &bytes_base64).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("vault_save_attachment task failed: {e}"))?
}

#[tauri::command]
pub async fn vault_save_attachment_from_path(
    state: State<'_, AppState>,
    source_path: String,
    override_name: Option<String>,
) -> Result<SavedAttachmentInfo, String> {
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    tokio::task::spawn_blocking(move || {
        save_vault_attachment_from_path(
            &root,
            &PathBuf::from(source_path),
            override_name.as_deref(),
        )
        .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("vault_save_attachment_from_path task failed: {e}"))?
}

#[tauri::command]
pub async fn vault_inspect_attachment(
    state: State<'_, AppState>,
    rel_path: String,
) -> Result<VaultAttachmentMeta, String> {
    let root = active_vault_root(&state)?;
    tokio::task::spawn_blocking(move || {
        inspect_vault_attachment(&root, &rel_path).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("vault_inspect_attachment task failed: {e}"))?
}

#[tauri::command]
pub async fn vault_open_attachment(
    state: State<'_, AppState>,
    rel_path: String,
    reveal_in_folder: Option<bool>,
) -> Result<VaultAttachmentMeta, String> {
    let root = active_vault_root(&state)?;
    let meta = tokio::task::spawn_blocking(move || {
        inspect_vault_attachment(&root, &rel_path).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("vault_open_attachment task failed: {e}"))??;

    if !meta.exists {
        return Err(format!("附件文件不存在: {}", meta.rel_path));
    }

    #[cfg(desktop)]
    {
        let reveal = reveal_in_folder.unwrap_or(false);
        let abs = meta.abs_path.clone();
        let target_path = PathBuf::from(&abs);

        #[cfg(target_os = "macos")]
        {
            let mut cmd = std::process::Command::new("open");
            if reveal {
                cmd.arg("-R").arg(&target_path);
            } else {
                cmd.arg(&target_path);
            }
            cmd.spawn()
                .map_err(|e| format!("打开附件失败: {e}"))?;
        }

        #[cfg(target_os = "windows")]
        {
            if reveal {
                std::process::Command::new("explorer")
                    .arg(format!("/select,{}", target_path.display()))
                    .spawn()
                    .map_err(|e| format!("在资源管理器中显示失败: {e}"))?;
            } else {
                std::process::Command::new("cmd")
                    .args(["/C", "start", "", &abs])
                    .spawn()
                    .map_err(|e| format!("打开附件失败: {e}"))?;
            }
        }

        #[cfg(all(unix, not(target_os = "macos")))]
        {
            let open_target = if reveal {
                target_path
                    .parent()
                    .map(|p| p.to_path_buf())
                    .unwrap_or(target_path)
            } else {
                target_path
            };
            std::process::Command::new("xdg-open")
                .arg(&open_target)
                .spawn()
                .map_err(|e| format!("打开附件失败: {e}"))?;
        }
    }

    #[cfg(not(desktop))]
    {
        let _ = reveal_in_folder;
    }

    Ok(meta)
}

#[tauri::command]
pub async fn vault_read_asset_bytes(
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
pub async fn vault_list_sync_conflicts(
    state: State<'_, AppState>,
) -> Result<Vec<SyncConflictPair>, String> {
    let root = active_vault_root(&state)?;
    tokio::task::spawn_blocking(move || list_sync_conflicts(&root))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn vault_activity_stats(state: State<'_, AppState>) -> Result<VaultActivityStats, String> {
    let root = active_vault_root(&state)?;
    tokio::task::spawn_blocking(move || compute_vault_activity_stats(&root))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn vault_read_srs_state(state: State<'_, AppState>) -> Result<Option<String>, String> {
    let root = active_vault_root(&state)?;
    let path = root.join(".docrun").join("srs_cards.json");
    if !path.is_file() {
        return Ok(None);
    }
    tokio::fs::read_to_string(&path)
        .await
        .map(Some)
        .map_err(|e| format!("读取闪卡数据失败: {e}"))
}

#[tauri::command]
pub async fn vault_write_srs_state(
    state: State<'_, AppState>,
    json_content: String,
) -> Result<(), String> {
    let _: serde_json::Value =
        serde_json::from_str(&json_content).map_err(|e| format!("闪卡 JSON 格式无效: {e}"))?;
    let root = active_vault_root(&state)?;
    mark_internal_write(&state);
    let meta_dir = root.join(".docrun");
    tokio::fs::create_dir_all(&meta_dir)
        .await
        .map_err(|e| e.to_string())?;
    let target = meta_dir.join("srs_cards.json");
    let tmp = meta_dir.join(format!("srs_cards.json.docrun.tmp.{}", uuid::Uuid::new_v4().simple()));
    tokio::fs::write(&tmp, json_content.as_bytes())
        .await
        .map_err(|e| format!("写入闪卡临时文件失败: {e}"))?;
    tokio::fs::rename(&tmp, &target)
        .await
        .map_err(|e| format!("保存闪卡数据失败: {e}"))?;
    Ok(())
}
