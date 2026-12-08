mod commands;
mod separation;
mod zip_writer;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            commands::debug::debug_log,
            commands::system::get_system_ram,
            commands::system::get_storage_estimate,
            commands::system::get_window_button_layout,
            commands::system::minimize_window,
            commands::system::toggle_window_maximize,
            commands::system::close_window,
            commands::files::prepare_import,
            commands::youtube::prepare_youtube_import,
            commands::files::read_file_buffer,
            commands::files::stage_file_buffer,
            commands::files::cleanup_import,
            commands::files::cancel_import,
            commands::separation::model_status,
            commands::separation::download_model,
            commands::separation::separate_stems,
            commands::separation::take_stem,
            commands::separation::discard_stems,
            commands::export::export_mix,
            commands::export::export_stems,
            commands::drive::drive_status,
            commands::drive::drive_connect,
            commands::drive::drive_disconnect,
            commands::drive::drive_list,
            commands::drive::drive_upload,
            commands::drive::drive_download,
            commands::drive::drive_delete,
            commands::stubs::check_for_updates,
            commands::stubs::download_update,
            commands::stubs::open_releases_page,
        ])
        .setup(|app| {
            // The frameless window is configured in tauri.conf.json. Keep the
            // main window reference alive for future window-state work.
            let _main = app.get_webview_window("main");
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Tauri application");
}
