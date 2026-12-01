use std::fs;
use std::path::PathBuf;

use serde::Serialize;
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::Emitter;
use tauri_plugin_dialog::DialogExt;

use super::{header_string, safe_file_name, unique_id};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreparedImport {
    pub source_name: String,
}

#[tauri::command]
pub async fn prepare_import(app: tauri::AppHandle) -> Option<PreparedImport> {
    let selection = app
        .dialog()
        .file()
        .set_title("Import audio for stem separation")
        .add_filter("Audio files", &["wav", "flac", "mp3"])
        .blocking_pick_file();
    let _ = app.emit("songs:import-stage", "Preparing audio...");
    selection.map(|path| PreparedImport {
        source_name: path.to_string(),
    })
}

/// Returns raw bytes (an ArrayBuffer in the webview) instead of a JSON array.
#[tauri::command]
pub async fn read_file_buffer(path: String) -> Result<Response, String> {
    if path.trim().is_empty() {
        return Err("Invalid file path.".into());
    }
    let bytes = tauri::async_runtime::spawn_blocking(move || fs::read(PathBuf::from(path)))
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())?;
    Ok(Response::new(bytes))
}

/// Dropped files arrive as a raw IPC body; stage them in a temp directory so
/// the normal import pipeline (which works with paths) can pick them up.
#[tauri::command]
pub async fn stage_file_buffer(request: Request<'_>) -> Result<String, String> {
    let bytes = match request.body() {
        InvokeBody::Raw(bytes) if !bytes.is_empty() => bytes.clone(),
        _ => return Err("Invalid file data.".into()),
    };
    let file_name = header_string(&request, "x-file-name").unwrap_or_default();
    let safe_name = PathBuf::from(&file_name)
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    let safe_name = safe_file_name(&safe_name, "audio");

    let path = tauri::async_runtime::spawn_blocking(move || {
        let directory = std::env::temp_dir().join(format!("ramses-studio-{}", unique_id()));
        fs::create_dir_all(&directory)?;
        let path = directory.join(safe_name);
        fs::write(&path, bytes)?;
        Ok::<PathBuf, std::io::Error>(path)
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| error.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn cancel_import() -> bool {
    super::separation::cancel_active();
    true
}
