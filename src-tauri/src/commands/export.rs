use std::fs;

use tauri::ipc::{InvokeBody, Request};
use tauri_plugin_dialog::DialogExt;

use super::{header_string, safe_file_name};
use crate::zip_writer;

const MAX_EXPORT_BODY_BYTES: usize = 512 * 1024 * 1024;
const MAX_STEM_NAME_BYTES: usize = 128;
const MAX_STEM_AUDIO_BYTES: usize = 256 * 1024 * 1024;
const MAX_STEM_ENTRIES: usize = 6;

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

    let entries = parse_stems(body)?;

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

fn parse_stems(body: &[u8]) -> Result<Vec<(String, Vec<u8>)>, String> {
    if body.is_empty() || body.len() > MAX_EXPORT_BODY_BYTES {
        return Err("Invalid or oversized stems payload.".into());
    }

    let mut offset = 0;
    let mut entries = Vec::with_capacity(MAX_STEM_ENTRIES);
    while offset < body.len() {
        if entries.len() == MAX_STEM_ENTRIES {
            return Err("Too many stem entries.".into());
        }
        let name_length = read_u32(body, &mut offset)? as usize;
        if name_length == 0 || name_length > MAX_STEM_NAME_BYTES {
            return Err("Invalid stem name length.".into());
        }
        let name_bytes = take_field(body, &mut offset, name_length)?;
        let name = std::str::from_utf8(name_bytes)
            .map_err(|_| "Invalid stem name encoding.")?
            .to_owned();
        if name.trim().is_empty() {
            return Err("Invalid stem name.".into());
        }

        let data_length = read_u32(body, &mut offset)? as usize;
        if data_length == 0 || data_length > MAX_STEM_AUDIO_BYTES {
            return Err("Invalid stem audio length.".into());
        }
        let data = take_field(body, &mut offset, data_length)?.to_vec();
        let base = name.split('.').next().unwrap_or(&name);
        entries.push((format!("{}.mp3", safe_file_name(base, "stem")), data));
    }
    if entries.is_empty() {
        return Err("Invalid stems.".into());
    }
    Ok(entries)
}

fn read_u32(body: &[u8], offset: &mut usize) -> Result<u32, String> {
    let bytes = take_field(body, offset, 4)?;
    Ok(u32::from_le_bytes(bytes.try_into().unwrap()))
}

fn take_field<'a>(body: &'a [u8], offset: &mut usize, length: usize) -> Result<&'a [u8], String> {
    if length > body.len().saturating_sub(*offset) {
        return Err("Invalid stems: truncated payload.".into());
    }
    let start = *offset;
    *offset += length;
    Ok(&body[start..*offset])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn u32_bytes(value: u32) -> [u8; 4] {
        value.to_le_bytes()
    }

    #[test]
    fn rejects_untrusted_lengths_before_allocating_payloads() {
        let body = u32_bytes(u32::MAX);
        assert!(parse_stems(&body).is_err());

        let mut body = u32_bytes(u32::MAX).to_vec();
        body.extend_from_slice(b"x");
        assert!(parse_stems(&body).is_err());

        let mut body = Vec::new();
        body.extend_from_slice(&u32_bytes(1));
        body.extend_from_slice(b"x");
        body.extend_from_slice(&u32_bytes(MAX_STEM_AUDIO_BYTES as u32));
        assert!(parse_stems(&body).is_err());
    }

    #[test]
    fn parses_a_valid_stem_entry() {
        let mut body = Vec::new();
        body.extend_from_slice(&u32_bytes(6));
        body.extend_from_slice(b"vocals");
        body.extend_from_slice(&u32_bytes(3));
        body.extend_from_slice(b"mp3");
        assert_eq!(parse_stems(&body).unwrap(), vec![("vocals.mp3".into(), b"mp3".to_vec())]);
    }

    #[test]
    fn rejects_more_than_six_stem_entries() {
        let mut body = Vec::new();
        for _ in 0..7 {
            body.extend_from_slice(&u32_bytes(1));
            body.extend_from_slice(b"x");
            body.extend_from_slice(&u32_bytes(1));
            body.extend_from_slice(b"x");
        }
        assert!(parse_stems(&body).is_err());
    }
}
