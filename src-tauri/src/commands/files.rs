use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use serde::Serialize;
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::Emitter;
use tauri_plugin_dialog::DialogExt;

use super::{header_string, safe_file_name, unique_id};

const MAX_AUDIO_BYTES: u64 = 512 * 1024 * 1024;
pub(crate) const MAX_THUMBNAIL_BYTES: u64 = 20 * 1024 * 1024;

#[derive(Clone, Copy)]
enum ApprovedFileKind {
    Audio,
    Thumbnail,
}

impl ApprovedFileKind {
    fn max_bytes(self) -> u64 {
        match self {
            Self::Audio => MAX_AUDIO_BYTES,
            Self::Thumbnail => MAX_THUMBNAIL_BYTES,
        }
    }

    fn accepts_extension(self, extension: &str) -> bool {
        match self {
            Self::Audio => matches!(extension, "wav" | "flac" | "mp3" | "m4a" | "mp4" | "webm" | "ogg" | "oga" | "aac"),
            Self::Thumbnail => matches!(extension, "jpg" | "jpeg" | "png" | "webp"),
        }
    }
}

#[derive(Default)]
struct ImportAccess {
    approved_files: HashMap<PathBuf, ApprovedFileKind>,
    staged_files: HashSet<PathBuf>,
    temporary_directories: HashSet<PathBuf>,
}

fn import_access() -> &'static Mutex<ImportAccess> {
    static ACCESS: OnceLock<Mutex<ImportAccess>> = OnceLock::new();
    ACCESS.get_or_init(|| Mutex::new(ImportAccess::default()))
}

fn validate_file(path: &Path, kind: ApprovedFileKind) -> Result<PathBuf, String> {
    let path = path.canonicalize().map_err(|error| error.to_string())?;
    let metadata = fs::metadata(&path).map_err(|error| error.to_string())?;
    if !metadata.is_file() {
        return Err("The selected path is not a file.".into());
    }
    let extension = path.extension().and_then(|value| value.to_str()).unwrap_or_default().to_ascii_lowercase();
    if !kind.accepts_extension(&extension) {
        return Err("Unsupported import file type.".into());
    }
    if metadata.len() > kind.max_bytes() {
        return Err("The selected file is too large.".into());
    }
    Ok(path)
}

fn approve_picker_file(path: &Path) -> Result<PathBuf, String> {
    let path = validate_file(path, ApprovedFileKind::Audio)?;
    import_access()
        .lock()
        .map_err(|error| error.to_string())?
        .approved_files
        .insert(path.clone(), ApprovedFileKind::Audio);
    Ok(path)
}

/// Register app-created media and their owning temp directory atomically.
pub(crate) fn approve_staged_import(
    source: &Path,
    thumbnail: Option<&Path>,
    directory: &Path,
) -> Result<(PathBuf, Option<PathBuf>), String> {
    let directory = directory.canonicalize().map_err(|error| error.to_string())?;
    if !directory.is_dir() {
        return Err("Invalid import staging directory.".into());
    }
    let source = validate_file(source, ApprovedFileKind::Audio)?;
    if !source.starts_with(&directory) {
        return Err("Import source is outside its staging directory.".into());
    }
    let thumbnail = thumbnail
        .map(|path| -> Result<PathBuf, String> {
            let path = validate_file(path, ApprovedFileKind::Thumbnail)?;
            if !path.starts_with(&directory) {
                return Err("Import thumbnail is outside its staging directory.".into());
            }
            Ok(path)
        })
        .transpose()?;

    let mut access = import_access().lock().map_err(|error| error.to_string())?;
    access.approved_files.insert(source.clone(), ApprovedFileKind::Audio);
    access.staged_files.insert(source.clone());
    if let Some(path) = &thumbnail {
        access.approved_files.insert(path.clone(), ApprovedFileKind::Thumbnail);
        access.staged_files.insert(path.clone());
    }
    access.temporary_directories.insert(directory);
    Ok((source, thumbnail))
}

fn consume_approval(path: &Path) -> Result<(PathBuf, ApprovedFileKind), String> {
    let path = path.canonicalize().map_err(|error| error.to_string())?;
    let kind = import_access()
        .lock()
        .map_err(|error| error.to_string())?
        .approved_files
        .remove(&path)
        .ok_or_else(|| "File access was not approved for this import.".to_string())?;
    Ok((path, kind))
}

fn cleanup_import_paths(paths: Vec<String>) -> Result<(), String> {
    let mut directories = Vec::new();
    {
        let mut access = import_access().lock().map_err(|error| error.to_string())?;
        for raw in paths {
            let raw_path = PathBuf::from(&raw);
            let path = raw_path.canonicalize().unwrap_or(raw_path);
            access.approved_files.remove(&path);
            if access.staged_files.remove(&path) {
                if let Some(parent) = path.parent() {
                    if access.temporary_directories.remove(parent) {
                        directories.push(parent.to_path_buf());
                    }
                }
            }
        }
        access
            .approved_files
            .retain(|path, _| !directories.iter().any(|directory| path.starts_with(directory)));
        access
            .staged_files
            .retain(|path| !directories.iter().any(|directory| path.starts_with(directory)));
    }
    for directory in directories {
        match fs::remove_dir_all(directory) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.to_string()),
        }
    }
    Ok(())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreparedImport {
    pub source_name: String,
}

#[tauri::command]
pub async fn prepare_import(app: tauri::AppHandle) -> Result<Option<PreparedImport>, String> {
    let picker_app = app.clone();
    let selection = tauri::async_runtime::spawn_blocking(move || {
        picker_app
            .dialog()
            .file()
            .set_title("Import audio for stem separation")
            .add_filter("Audio files", &["wav", "flac", "mp3"])
            .blocking_pick_file()
    })
    .await
    .map_err(|error| error.to_string())?;
    let _ = app.emit("songs:import-stage", "Preparing audio...");
    selection
        .map(|path| {
            let file_path = path.into_path().map_err(|error| error.to_string())?;
            let path = approve_picker_file(&file_path)?;
            Ok(PreparedImport {
                source_name: path.to_string_lossy().into_owned(),
            })
        })
        .transpose()
}

/// Returns raw bytes (an ArrayBuffer in the webview) instead of a JSON array.
#[tauri::command]
pub async fn read_file_buffer(path: String) -> Result<Response, String> {
    if path.trim().is_empty() {
        return Err("Invalid file path.".into());
    }
    let (path, kind) = consume_approval(&PathBuf::from(path))?;
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        let file = fs::File::open(&path).map_err(|error| error.to_string())?;
        let metadata = file.metadata().map_err(|error| error.to_string())?;
        if !metadata.is_file() || metadata.len() > kind.max_bytes() {
            return Err("The selected file is too large or is not a regular file.".to_string());
        }
        let mut bytes = Vec::new();
        file.take(kind.max_bytes() + 1)
            .read_to_end(&mut bytes)
            .map_err(|error| error.to_string())?;
        if bytes.len() as u64 > kind.max_bytes() {
            return Err("The selected file is too large.".to_string());
        }
        Ok::<Vec<u8>, String>(bytes)
    })
        .await
        .map_err(|error| error.to_string())?
        ?;
    Ok(Response::new(bytes))
}

/// Dropped files arrive as a raw IPC body; stage them in a temp directory so
/// the normal import pipeline (which works with paths) can pick them up.
#[tauri::command]
pub async fn stage_file_buffer(request: Request<'_>) -> Result<String, String> {
    let bytes = match request.body() {
        InvokeBody::Raw(bytes) if !bytes.is_empty() && bytes.len() as u64 <= MAX_AUDIO_BYTES => bytes.clone(),
        _ => return Err("Invalid or oversized file data.".into()),
    };
    let file_name = header_string(&request, "x-file-name").unwrap_or_default();
    let safe_name = PathBuf::from(&file_name)
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    let safe_name = safe_file_name(&safe_name, "audio");

    let path = tauri::async_runtime::spawn_blocking(move || {
        let directory = std::env::temp_dir().join(format!("ramses-studio-{}", unique_id()));
        fs::create_dir(&directory).map_err(|error| error.to_string())?;
        let path = directory.join(safe_name);
        if let Err(error) = fs::write(&path, bytes) {
            let _ = fs::remove_dir_all(&directory);
            return Err(error.to_string());
        }
        match approve_staged_import(&path, None, &directory) {
            Ok((path, _)) => Ok(path),
            Err(error) => {
                let _ = fs::remove_dir_all(&directory);
                Err(error)
            }
        }
    })
    .await
    .map_err(|error| error.to_string())?
    ?;
    Ok(path.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn cleanup_import(paths: Vec<String>) -> Result<(), String> {
    cleanup_import_paths(paths)
}

#[tauri::command]
pub fn cancel_import() -> bool {
    super::separation::cancel_active();
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_directory() -> PathBuf {
        std::env::temp_dir().join(format!("ramses-import-test-{}", unique_id()))
    }

    #[test]
    fn file_reads_require_a_one_time_approval() {
        let directory = test_directory();
        fs::create_dir(&directory).unwrap();
        let approved = directory.join("approved.wav");
        let unapproved = directory.join("unapproved.wav");
        fs::write(&approved, b"audio").unwrap();
        fs::write(&unapproved, b"audio").unwrap();

        let approved = approve_picker_file(&approved).unwrap();
        assert!(consume_approval(&approved).is_ok());
        assert!(consume_approval(&approved).is_err());
        assert!(consume_approval(&unapproved).is_err());
        cleanup_import_paths(vec![approved.to_string_lossy().into_owned()]).unwrap();
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn cleanup_removes_only_owned_staging_directories() {
        let directory = test_directory();
        let staged_directory = directory.join("staged");
        fs::create_dir_all(&staged_directory).unwrap();
        let staged_source = staged_directory.join("audio.wav");
        fs::write(&staged_source, b"audio").unwrap();
        let picked_source = directory.join("picked.wav");
        fs::write(&picked_source, b"audio").unwrap();

        let (staged_source, _) = approve_staged_import(&staged_source, None, &staged_directory).unwrap();
        let picked_source = approve_picker_file(&picked_source).unwrap();
        cleanup_import_paths(vec![staged_directory
            .join("unregistered.wav")
            .to_string_lossy()
            .into_owned()])
        .unwrap();
        assert!(staged_directory.exists());
        cleanup_import_paths(vec![staged_source.to_string_lossy().into_owned()]).unwrap();

        assert!(!staged_directory.exists());
        assert!(picked_source.exists());
        cleanup_import_paths(vec![picked_source.to_string_lossy().into_owned()]).unwrap();
        fs::remove_dir_all(directory).unwrap();
    }
}
