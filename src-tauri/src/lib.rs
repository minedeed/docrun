pub mod acp;
pub mod ai;
pub mod ai_workbench;
pub mod baidu_pan;
pub mod commands;
pub mod companion;
pub mod mcp;
pub mod remote_link;
pub mod s3_backup;
pub mod secure_store;
pub mod state;
pub mod sync_common;
pub mod updater;
pub mod webdav;

pub use commands::reader::{EbookImportResponse, LocalizedImagesResult, WebviewFetchResult};
pub(crate) use commands::reader::finalize_ebook_import;
pub use commands::system::SystemFontInfo;
pub use state::AppStatus;

use commands::acp::*;
use commands::ai::*;
use commands::ai_workbench::*;
use commands::reader::*;
use commands::remote_link::*;
use commands::runner::*;
use commands::sync::*;
use commands::system::*;
use commands::tools::*;
use commands::vault::*;
use state::AppState;
#[cfg(any(desktop, target_os = "ios"))]
use state::enqueue_open_files;
#[cfg(any(desktop, target_os = "ios", test))]
use state::extract_openable_paths;
#[cfg(desktop)]
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Emitter, Manager,
};
#[cfg(test)]
use tauri::Url;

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
        .setup(|app| {
            let show_main = MenuItem::with_id(app, "tray_show_main", "显示 DocRun 主窗口", true, None::<&str>)?;
            let show_ai = MenuItem::with_id(app, "tray_show_ai", "打开 AI 工作台", true, None::<&str>)?;
            let show_floats = MenuItem::with_id(app, "tray_show_floats", "显示全部悬浮对话窗", true, None::<&str>)?;
            let sep = PredefinedMenuItem::separator(app)?;
            let quit_item = MenuItem::with_id(app, "tray_quit", "彻底退出 DocRun", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_main, &show_ai, &show_floats, &sep, &quit_item])?;

            let mut tray_builder = TrayIconBuilder::with_id("docrun-tray")
                .tooltip("DocRun — 笔记与 AI 工作台")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app_handle, event| match event.id.as_ref() {
                    "tray_show_main" => {
                        if let Some(win) = app_handle.get_webview_window("main") {
                            let _ = win.unminimize();
                            let _ = win.show();
                            let _ = win.set_focus();
                        }
                    }
                    "tray_show_ai" => {
                        if let Some(win) = app_handle.get_webview_window("main") {
                            let _ = win.unminimize();
                            let _ = win.show();
                            let _ = win.set_focus();
                        }
                        let _ = app_handle.emit("docrun://tray-open-ai", serde_json::json!({}));
                    }
                    "tray_show_floats" => {
                        let standby: std::collections::HashSet<String> = app_handle
                            .try_state::<AppState>()
                            .and_then(|st| {
                                st.floating_pool
                                    .lock()
                                    .ok()
                                    .map(|p| p.standby_labels.iter().cloned().collect())
                            })
                            .unwrap_or_default();
                        for (label, w) in app_handle.webview_windows() {
                            if label.starts_with("ai-float-") && !standby.contains(&label) {
                                let _ = w.unminimize();
                                let _ = w.show();
                                let _ = w.set_focus();
                            }
                        }
                    }
                    "tray_quit" => {
                        quit_docrun_cleanly(app_handle);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        let app_handle = tray.app_handle();
                        if let Some(win) = app_handle.get_webview_window("main") {
                            let _ = win.unminimize();
                            let _ = win.show();
                            let _ = win.set_focus();
                        }
                    }
                });

            if let Some(icon) = app.default_window_icon().cloned() {
                tray_builder = tray_builder.icon(icon);
            }
            let _ = tray_builder.build(app)?;

            // Prewarm 1 hidden standby floating window shortly after startup so popping out a chat is <50ms
            let prewarm_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_millis(1600)).await;
                if prewarm_handle.get_webview_window("main").is_some() {
                    let _ = prewarm_standby_floating_window_inner(&prewarm_handle);
                }
            });

            // Auto-start Desktop 5G Remote Link host when enabled (default on)
            let remote_link_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_millis(350)).await;
                let prefs = crate::remote_link::load_prefs(&remote_link_handle);
                if !prefs.auto_start_host {
                    return;
                }
                let Some(state) = remote_link_handle.try_state::<AppState>() else {
                    return;
                };
                let already_running = state
                    .remote_link
                    .host
                    .lock()
                    .map(|g| g.is_some())
                    .unwrap_or(false);
                if already_running {
                    return;
                }
                let _ = crate::remote_link::host::start_host(
                    &remote_link_handle,
                    &state.remote_link,
                    None,
                    None,
                )
                .await;
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            let label = window.label().to_string();
            if label.starts_with("ai-float-") {
                if matches!(event, tauri::WindowEvent::Destroyed) {
                    let app = window.app_handle();
                    let closed_win_id = app
                        .try_state::<AppState>()
                        .and_then(|st| {
                            st.floating_pool
                                .lock()
                                .ok()
                                .and_then(|mut p| p.on_window_destroyed(&label))
                        })
                        .or_else(|| {
                            if label.starts_with("ai-float-standby-") {
                                None
                            } else {
                                label.strip_prefix("ai-float-").map(String::from)
                            }
                        });
                    if let Some(win_id) = closed_win_id {
                        let _ = app.emit(
                            "ai-workbench://floating-window-closed",
                            serde_json::json!({ "winId": win_id }),
                        );
                    }
                }
                return;
            }
            // Note: clicking the main window close button hides main to the system tray (handled in frontend
            // `onCloseRequested`), keeping independent `ai-float-*` desktop chat windows alive.
            // If `main` is ever force-destroyed while no bound floating chat windows exist, exit cleanly.
            if label == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                let app = window.app_handle();
                if !has_active_bound_floating_windows(app) {
                    quit_docrun_cleanly(app);
                }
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
            vault_save_attachment,
            vault_save_attachment_from_path,
            vault_inspect_attachment,
            vault_open_attachment,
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
            app_quit,
            app_relaunch,
            reader_list_all_highlights,
            reader_sync_reading_note,
            reader_lookup_text,
            vault_list_sync_conflicts,
            vault_activity_stats,
            vault_read_srs_state,
            vault_write_srs_state,
            secure_store_get,
            secure_store_set,
            secure_store_get_all,
            ai_list_models,
            ai_chat_stream,
            ai_stop_chat,
            acp_status,
            acp_connect,
            acp_new_session,
            acp_disconnect,
            acp_send_prompt,
            acp_cancel,
            acp_set_config_option,
            acp_set_mode,
            acp_respond_permission,
            acp_register_docrun_mcp,
            ai_wb_list_providers,
            ai_wb_cli_quota,
            ai_wb_list_ssh_hosts,
            ai_wb_default_projects_dir,
            ai_wb_create_project_workspace,
            ai_wb_inspect_workspace,
            ai_wb_thread_status,
            ai_wb_connect_thread,
            ai_wb_disconnect_thread,
            ai_wb_send_prompt,
            ai_wb_cancel_thread,
            ai_wb_set_config_option,
            ai_wb_set_mode,
            ai_wb_respond_permission,
            ai_wb_set_auto_approve,
            ai_wb_create_worktree,
            ai_wb_remove_worktree,
            ai_wb_merge_worktree,
            ai_wb_git_changes,
            ai_wb_git_file_diff,
            ai_wb_git_revert_file,
            ai_wb_list_project_files,
            ai_wb_read_context_file,
            ai_wb_read_local_file_preview,
            ai_wb_load_state,
            ai_wb_save_state,
            ai_wb_patch_state,
            ai_wb_open_floating_window,
            ai_wb_reveal_floating_window,
            ai_wb_prewarm_floating_window,
            ai_wb_mark_standby_ready,
            ai_wb_take_floating_bootstrap,
            ai_wb_close_floating_window,
            ai_wb_focus_floating_window,
            ai_wb_show_main_window,
            ai_wb_dock_thread_to_main,
            ai_wb_read_clipboard_images,
            remote_link_get_prefs,
            remote_link_save_prefs,
            remote_link_set_device_name,
            remote_link_host_status,
            remote_link_host_start,
            remote_link_host_stop,
            remote_link_host_create_pairing,
            remote_link_host_respond_approval,
            remote_link_host_disconnect_peer,
            remote_link_host_revoke_peer,
            remote_link_client_status,
            remote_link_client_pair,
            remote_link_client_connect,
            remote_link_client_disconnect,
            remote_link_client_remove_host,
            remote_link_client_refresh_online,
            remote_link_client_rpc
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

    #[test]
    fn test_floating_pool_standby_binding_and_cleanup() {
        let mut pool = crate::state::FloatingPoolState::default();
        pool.standby_labels.push("ai-float-standby-1".to_string());
        pool.ready_standby_labels
            .insert("ai-float-standby-1".to_string());
        assert!(pool.is_standby_label("ai-float-standby-1"));

        // Destroying an unbound standby window must NOT emit a logical floating-window-closed event
        assert_eq!(pool.on_window_destroyed("ai-float-standby-1"), None);
        assert!(!pool.is_standby_label("ai-float-standby-1"));

        // Binding a standby window maps win_id <-> standby label cleanly
        pool.standby_labels.push("ai-float-standby-2".to_string());
        pool.ready_standby_labels
            .insert("ai-float-standby-2".to_string());
        pool.bind_standby("flt_abc", "ai-float-standby-2");
        assert!(!pool.is_standby_label("ai-float-standby-2"));
        assert_eq!(
            pool.resolve_label("flt_abc").as_deref(),
            Some("ai-float-standby-2")
        );

        // Destroying a bound standby window resolves back to its logical win_id
        assert_eq!(
            pool.on_window_destroyed("ai-float-standby-2").as_deref(),
            Some("flt_abc")
        );
        assert_eq!(pool.resolve_label("flt_abc"), None);
    }
}
