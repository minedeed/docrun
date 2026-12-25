pub mod acp;
pub mod ai;
pub mod baidu_pan;
pub mod commands;
pub mod companion;
pub mod mcp;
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
use commands::reader::*;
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
use tauri::Manager;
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
        .on_window_event(|window, event| {
            // Once the main window is destroyed (after frontend `onCloseRequested` flushes saves),
            // tear down any hidden/auxiliary windows (`docrun-reader-webview`, `docrun-baidu-oauth`)
            // and exit cleanly so no headless background process stays alive holding the single-instance lock.
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                let app = window.app_handle();
                if let Some(state) = app.try_state::<AppState>() {
                    state.acp.force_kill_on_exit();
                }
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
            acp_register_docrun_mcp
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
