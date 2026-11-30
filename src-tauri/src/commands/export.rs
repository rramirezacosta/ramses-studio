use std::fs;
use std::io::Cursor;

use tauri::ipc::{InvokeBody, Request};
use tauri_plugin_dialog::DialogExt;

use super::{header_string, safe_file_name};
use crate::zip_writer;

#[tauri::command]
pub async fn export_mix(app: tauri::AppHandle, request: Request<'_>) -> Result<Option<String>, String> {
    let InvokeBody::Raw(mp3) = request.body() else {
        return Err("Invalid MP3 audio.".into());
    };
    if mp3.is_empty() {
        return Err("Invalid MP3 audio.".into());
    }
    let song_name = header_string(&request, "x-song-name").unwrap_or_default();
    if song_name.trim().is_empty() {
        return Err("Invalid song name.".into());
    }
    let slug = song_name.to_lowercase();
    let slug: String = slug
        .chars()
        .map(|character| {
            if character.is_ascii_lowercase() || character.is_ascii_digit() || character == '-' {
                character
            } else {
                '-'
            }
        })
        .collect();
    let default_name = format!("{}-mix.mp3", safe_file_name(&slug, "song"));

    let selection = app
        .dialog()
        .file()
        .set_title("Export current mix")
        .set_file_name(&default_name)
        .add_filter("MP3 audio", &["mp3"])
        .blocking_save_file();
    let Some(path) = selection else {
        return Ok(None);
    };
    let path = path.into_path().map_err(|error| error.to_string())?;
    fs::write(&path, mp3).map_err(|error| format!("Could not export the mix: {error}"))?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

/// Body format: repeated `[u32 name length][name bytes][u32 data length][data bytes]`.
/// Sending one raw body avoids serializing tens of megabytes of MP3 as JSON.
#[tauri::command]
pub async fn export_stems(app: tauri::AppHandle, request: Request<'_>) -> Result<Option<String>, String> {
    let InvokeBody::Raw(body) = request.body() else {
        return Err("Invalid stems.".into());
    };
    let song_name = header_string(&request, "x-song-name").unwrap_or_default();
    if song_name.trim().is_empty() {
        return Err("Invalid song name.".into());
    }

    let mut cursor = Cursor::new(body);
    let mut entries: Vec<(String, Vec<u8>)> = Vec::new();
    while cursor.position() < body.len() as u64 {
        let name_length = read_u32(&mut cursor)? as usize;
        let mut name_bytes = vec![0u8; name_length];
        std::io::Read::read_exact(&mut cursor, &mut name_bytes)
            .map_err(|error| format!("Invalid stems: {error}"))?;
        let name = String::from_utf8_lossy(&name_bytes).into_owned();
        if name.trim().is_empty() {
            return Err("Invalid stem name.".into());
        }
        let data_length = read_u32(&mut cursor)? as usize;
        let mut data = vec![0u8; data_length];
        std::io::Read::read_exact(&mut cursor, &mut data)
            .map_err(|error| format!("Invalid stem audio: {error}"))?;
        if data.is_empty() {
            return Err("Invalid stem audio.".into());
        }
        let base = name.split('.').next().unwrap_or(&name);
        entries.push((format!("{}.mp3", safe_file_name(base, "stem")), data));
    }
    if entries.is_empty() {
        return Err("Invalid stems.".into());
    }

    let default_name = format!("{}-stems.zip", safe_file_name(&song_name, "song"));
    let selection = app
        .dialog()
        .file()
        .set_title("Export stems")
        .set_file_name(&default_name)
        .add_filter("ZIP archive", &["zip"])
        .blocking_save_file();
    let Some(path) = selection else {
        return Ok(None);
    };
    let path = path.into_path().map_err(|error| error.to_string())?;
    let archive = zip_writer::build_zip(&entries).map_err(|error| format!("Could not export the stems: {error}"))?;
    fs::write(&path, archive).map_err(|error| format!("Could not export the stems: {error}"))?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

fn read_u32<T: AsRef<[u8]>>(cursor: &mut Cursor<T>) -> Result<u32, String> {
    let mut bytes = [0u8; 4];
    std::io::Read::read_exact(cursor, &mut bytes).map_err(|error| format!("Invalid stems: {error}"))?;
    Ok(u32::from_le_bytes(bytes))
}
