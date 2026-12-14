mod agent_host;
mod component_catalog;
mod component_manager;
mod components;
mod file_watcher;
mod git;
mod workspace_git_summary;
mod workspace_search;
mod git_askpass;
mod handoff;
mod session_fs;
mod project_move;
mod project_sizes;
mod project_catalog;
mod workspace_documents;

#[cfg(target_os = "macos")]
mod dock_menu;

use agent_host::AgentHostState;
use file_watcher::FileWatcherState;
use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use tauri::{Emitter, Manager, RunEvent};
use tauri_plugin_log::log::LevelFilter;
use tauri_plugin_log::{Target, TargetKind};

const APP_EVENT_OPENED_PATHS: &str = "spec-ops/app/opened-paths";

#[derive(Clone, Serialize)]
struct OpenedPathsPayload {
    paths: Vec<String>,
}

fn pending_opened_paths() -> &'static Mutex<Vec<String>> {
    static PENDING: OnceLock<Mutex<Vec<String>>> = OnceLock::new();
    PENDING.get_or_init(|| Mutex::new(Vec::new()))
}

/// Set once the frontend has drained the cold-start queue via
/// `take_pending_opened_paths`. After that, Finder/open-with deliveries go
/// emit-only so the pending queue cannot grow unboundedly for the session.
fn opened_paths_frontend_ready() -> &'static AtomicBool {
    static READY: OnceLock<AtomicBool> = OnceLock::new();
    READY.get_or_init(|| AtomicBool::new(false))
}

fn enqueue_opened_paths(paths: &[String]) {
    if paths.is_empty() {
        return;
    }
    if let Ok(mut pending) = pending_opened_paths().lock() {
        pending.extend(paths.iter().cloned());
    }
}

#[tauri::command]
fn take_pending_opened_paths() -> Vec<String> {
    opened_paths_frontend_ready().store(true, Ordering::SeqCst);
    if let Ok(mut pending) = pending_opened_paths().lock() {
        return std::mem::take(&mut *pending);
    }
    Vec::new()
}

/// Stop Agent Host and reap in-flight git children. Idempotent.
fn run_shutdown_cleanup(app_handle: &tauri::AppHandle) {
    if let Some(manager) = app_handle.try_state::<component_manager::ComponentManager>() {
        manager.shutdown();
    }
    if let Some(host_state) = app_handle.try_state::<AgentHostState>() {
        host_state.stop_sync();
    }
    // Terminate any in-flight git subprocesses so a mid-flight write does not
    // orphan a `.git/index.lock`. Each child is reaped and its index lock
    // cleaned up before the process exits.
    git::drain_all_active_git_commands();
}

/// Quit the app after the frontend has finished its own shutdown work.
///
/// The macOS app menu's predefined Quit item calls `exit(0)` directly — it fires
/// neither `WindowEvent::CloseRequested` nor `RunEvent::ExitRequested` (tauri-apps/tauri
/// #3124, #7586, #9198). That meant Cmd+Q discarded unsaved buffers with no prompt and
/// skipped this cleanup entirely. The app menu now uses a custom item that routes
/// through the frontend's save prompt and session flush, then calls this.
#[tauri::command]
fn quit_app(app_handle: tauri::AppHandle) {
    run_shutdown_cleanup(&app_handle);
    app_handle.exit(0);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .manage(FileWatcherState::new())
        .manage(project_sizes::ProjectSizesState::default())
        .manage(workspace_search::WorkspaceSearchState::default())
        .manage(AgentHostState::new())
        .setup(|app| {
            let component_manager =
                component_manager::ComponentManager::new(&app.path().app_data_dir()?);
            // Fail closed in management diagnostics; a recovery fault must not prevent the editor opening.
            let _ = component_manager.recover();
            app.manage(component_manager);
            git_askpass::set_git_askpass_app_handle(app.handle().clone());
            if let Some(watcher_state) = app.try_state::<FileWatcherState>() {
                watcher_state.set_app_handle(app.handle().clone());
            }
            #[cfg(target_os = "macos")]
            dock_menu::setup(app.handle())?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            component_manager::component_list,
            component_manager::component_refresh_catalog,
            component_manager::component_plan,
            component_manager::component_install,
            component_manager::component_cancel,
            component_manager::component_retry,
            component_manager::component_update,
            component_manager::component_select,
            component_manager::component_remove,
            component_manager::component_removal_plan,
            component_manager::component_remove_group,
            component_manager::component_clean_cache,
            component_manager::component_clean_retained,
            component_manager::component_diagnostics,
            handoff::handoff_workspace_excerpts,
            handoff::handoff_write_journal,
            handoff::handoff_read_journal,
            project_move::project_move_entry,
            project_sizes::project_file_sizes,
            project_sizes::project_start_folder_size,
            project_sizes::project_cancel_folder_size,
            workspace_search::workspace_search,
            workspace_search::workspace_search_cancel,
            workspace_search::workspace_list_files,
            workspace_documents::workspace_document_read,
            workspace_documents::workspace_document_save,
            workspace_documents::workspace_documents_transfer,
            take_pending_opened_paths,
            quit_app,
            git::git_available,
            git::run_git,
            workspace_git_summary::workspace_git_summary_sync,
            workspace_git_summary::workspace_git_summary_refresh,
            workspace_git_summary::workspace_git_summary_invalidate,
            workspace_git_summary::workspace_git_summary_complete,
            workspace_git_summary::workspace_git_summary_run,
            workspace_git_summary::workspace_git_summary_diagnostics,
            workspace_git_summary::workspace_git_summary_release,
            workspace_git_summary::workspace_git_summary_detach,
            git::respond_git_askpass,
            git::cancel_git_command,
            git::drain_git_commands,
            git::git_commit_with_message,
            git::remove_stale_index_lock,
            file_watcher::sync_file_watcher_paths,
            file_watcher::sync_project_tree_watcher,
            file_watcher::suppress_watcher_subtree_events,
            session_fs::session_fs_supported,
            session_fs::session_fs_mkdir,
            session_fs::session_fs_stat_mtime_ms,
            session_fs::session_fs_remove,
            session_fs::session_fs_write_text,
            session_fs::session_fs_read_text,
            session_fs::session_fs_atomic_write_text,
            project_catalog::project_catalog_transaction,
            project_catalog::project_catalog_read_recovery,
            project_catalog::project_catalog_set_owner,
            file_watcher::get_file_watcher_diagnostics,
            git::workspace_has_active_git_mutation,
            agent_host::agent_host_start,
            agent_host::agent_host_stop,
            agent_host::agent_host_restart,
            agent_host::agent_host_status,
            agent_host::agent_host_request,
            #[cfg(target_os = "macos")]
            dock_menu::refresh_dock_menu,
        ])
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(
            tauri_plugin_log::Builder::new()
                .clear_targets()
                .targets([
                    Target::new(TargetKind::Stdout),
                    Target::new(TargetKind::LogDir { file_name: None }),
                ])
                // Keep app diagnostics at info+ and silence noisy tao/wry internals.
                .level(LevelFilter::Info)
                .level_for("tao", LevelFilter::Warn)
                .level_for("wry", LevelFilter::Warn)
                .build(),
        )
        .plugin(tauri_plugin_opener::init())
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app_handle, event| {
        if let RunEvent::WindowEvent { label, event: tauri::WindowEvent::Destroyed, .. } = &event {
            workspace_git_summary::window_destroyed(app_handle, label);
            file_watcher::window_destroyed(app_handle, label);
            let _ = app_handle.emit("spec-ops/workspace-placement-changed", ());
        }
        // Both arms: `ExitRequested` covers the normal path (last window closed,
        // `AppHandle::exit`), while `Exit` is the last chance on shutdown paths that
        // skip it. `run_shutdown_cleanup` is idempotent, so running twice is fine —
        // missing cleanup orphans native runtime descendants and git children
        // holding their index locks.
        if matches!(&event, RunEvent::ExitRequested { .. } | RunEvent::Exit) {
            run_shutdown_cleanup(app_handle);
        }

        #[cfg(target_os = "macos")]
        if let RunEvent::Opened { urls } = event {
            let paths: Vec<String> = urls
                .iter()
                .filter_map(|url| url.to_file_path().ok())
                .map(|path| path.to_string_lossy().into_owned())
                .collect();

            if paths.is_empty() {
                return;
            }

            // Cold-start: stage in the pending queue for `take_pending_opened_paths`
            // before the frontend has drained it. Once the frontend has taken once,
            // emit-only.
            //
            // F49: before the drain flag flips, enqueue *only* — do not also emit.
            // The frontend subscribes the `opened-paths` listener one `await`
            // before calling `take_pending_opened_paths`, so a Finder delivery in
            // that window was previously both emitted (handled by the listener)
            // and enqueued (returned by the drain), opening the path twice.
            // Enqueue-only before the flip lets the single `take_pending_opened_paths`
            // drain be the sole consumer of cold-start deliveries; emit-only after
            // the flip lets the listener be the sole consumer of later ones.
            if !opened_paths_frontend_ready().load(Ordering::SeqCst) {
                enqueue_opened_paths(&paths);
            } else {
                let _ = app_handle.emit_to(
                    "main",
                    APP_EVENT_OPENED_PATHS,
                    OpenedPathsPayload { paths },
                );
            }
        }
    });
}
