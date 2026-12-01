//! Placeholder commands for features scheduled for later phases. They keep the
//! renderer's `window.api` contract complete so the UI can run end to end while
//! the heavier ports (separation and the updater) are pending. Drive sync lives
//! in `commands::drive`.

use tauri::Emitter;
use tauri_plugin_opener::OpenerExt;

/// Tell the updater UI to show the manual download link until Phase 5 wires
/// in tauri-plugin-updater.
#[tauri::command]
pub fn check_for_updates(app: tauri::AppHandle) {
    let _ = app.emit("updater:state", serde_json::json!({ "status": "portable" }));
}

#[tauri::command]
pub fn download_update() -> Result<(), String> {
    Ok(())
}

#[tauri::command]
pub fn open_releases_page(app: tauri::AppHandle) -> Result<(), String> {
    app.opener()
        .open_url("https://github.com/rramirezacosta/ramses-studio/releases/latest", None::<&str>)
        .map_err(|error| error.to_string())
}
