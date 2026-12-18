//! YouTube import via the `ytdown` Rust library. This replaces the JS/undici
//! extractor for this build; the legacy JS implementation is on the `electron-legacy` branch.

use std::fs;
use std::path::PathBuf;
use std::time::Duration;

use serde::Serialize;
use tauri::Emitter;
use ytdown::{Container, MediaInfo, Ytdown};

use super::{safe_file_name, unique_id};

struct TemporaryImportDirectory {
    path: PathBuf,
    keep: bool,
}

impl Drop for TemporaryImportDirectory {
    fn drop(&mut self) {
        if !self.keep {
            let _ = fs::remove_dir_all(&self.path);
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreparedYouTubeImport {
    pub source_name: String,
    pub thumbnail_path: Option<String>,
}

/// Errors sent to the renderer as `{ code, message }`. Validation codes are
/// stable identifiers, so the UI no longer has to match translated prose.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct YouTubeImportError {
    pub code: &'static str,
    pub message: String,
}

impl YouTubeImportError {
    fn validation(code: &'static str, message: &str) -> Self {
        Self { code, message: message.to_owned() }
    }
}

impl From<String> for YouTubeImportError {
    fn from(message: String) -> Self {
        Self { code: "importFailed", message }
    }
}

#[tauri::command]
pub async fn prepare_youtube_import(app: tauri::AppHandle, url: String) -> Result<PreparedYouTubeImport, YouTubeImportError> {
    let parsed = reqwest::Url::parse(&url)
        .map_err(|_| YouTubeImportError::validation("invalidYouTubeUrl", "Enter a valid YouTube URL."))?;
    let host = parsed.host_str().unwrap_or("").to_lowercase();
    if !(host == "youtube.com" || host.ends_with(".youtube.com") || host == "youtu.be" || host.ends_with(".youtu.be")) {
        return Err(YouTubeImportError::validation("notYouTubeUrl", "Enter a YouTube URL."));
    }
    if parsed.path() == "/playlist" || parsed.query_pairs().any(|(key, _)| key == "list") {
        return Err(YouTubeImportError::validation("unsupportedYouTubePlaylist", "Only single YouTube videos are supported."));
    }

    const MAX_ATTEMPTS: usize = 4; // 1 initial attempt + 3 retries
    let mut last_error: Option<YouTubeImportError> = None;

    for attempt in 1..=MAX_ATTEMPTS {
        if attempt > 1 {
            let _ = app.emit("songs:import-stage", "Retrying YouTube import...");
            eprintln!("[youtube] retrying import (attempt {attempt}/{MAX_ATTEMPTS}) for {url}");
            tokio::time::sleep(Duration::from_secs(1)).await;
        }

        match prepare_youtube_import_once(&app, &url).await {
            Ok(result) => return Ok(result),
            Err(error) => {
                eprintln!("[youtube] attempt {attempt}/{MAX_ATTEMPTS} failed: {}", error.message);
                last_error = Some(error);
            }
        }
    }

    Err(last_error.unwrap_or_else(|| {
        "Could not download YouTube audio: unknown error".to_string().into()
    }))
}

async fn prepare_youtube_import_once(
    app: &tauri::AppHandle,
    url: &str,
) -> Result<PreparedYouTubeImport, YouTubeImportError> {
    eprintln!("[youtube] resolving {url}");
    let _ = app.emit("songs:import-stage", "Fetching video info...");
    let client = Ytdown::builder().build().map_err(|error| error.to_string())?;
    let info = client
        .resolve(url)
        .await
        .map_err(|error| format!("Could not fetch video info: {error}"))?;
    let MediaInfo::Single(video) = info else {
        return Err(YouTubeImportError::validation("unsupportedYouTubePlaylist", "Only single YouTube videos are supported."));
    };
    eprintln!(
        "[youtube] title={:?} uploader={:?} formats={}",
        video.title,
        video.uploader,
        video.formats.len()
    );

    // Prefer a progressive (muxed) format when the resolved client offers one,
    // then fall back to the best audio-only stream. The VISIONOS client selected
    // by the extractor serves both kinds without a PO token.
    let mut candidates: Vec<&ytdown::Format> = Vec::new();
    for format in [video.formats().best_progressive(), video.formats().best_audio()] {
        if let Ok(format) = format {
            if !candidates.iter().any(|c| c.itag == format.itag && c.url == format.url) {
                candidates.push(format)
            }
        }
    }
    if candidates.is_empty() {
        return Err("No suitable audio format found for this video.".to_string().into());
    }
    eprintln!(
        "[youtube] candidate itags: {:?}",
        candidates.iter().map(|f| f.itag).collect::<Vec<_>>()
    );

    let directory = PathBuf::from(std::env::temp_dir()).join(format!("ramses-youtube-{}", unique_id()));
    fs::create_dir(&directory).map_err(|error| error.to_string())?;
    let mut cleanup = TemporaryImportDirectory {
        path: directory.clone(),
        keep: false,
    };

    let uploader = video.uploader.clone().unwrap_or_default();
    let title = if uploader.ends_with(" - Topic") && !uploader.is_empty() {
        format!("{uploader} - {}", video.title)
    } else {
        video.title.clone()
    };
    let base = safe_file_name(&title, "audio");
    let preferred = candidates[0];
    let extension = match &preferred.container {
        Some(Container::WebM) | Some(Container::Weba) => "webm",
        Some(Container::M4a) => "m4a",
        Some(Container::Mp4) => "mp4",
        _ if preferred.video.is_some() => "mp4",
        _ => "m4a",
    };
    let source_path = directory.join(format!("{base}.{extension}"));

    let _ = app.emit("songs:import-stage", "Downloading audio...");
    let mut last_error = "no downloadable format".to_string();
    for format in candidates {
        eprintln!("[youtube] trying itag={:?}", format.itag);
        let progress_app = app.clone();
        let attempt = client
            .download(format, &source_path)
            // A failed attempt must never be resumed by the next format.
            .resume(false)
            .progress(move |progress| {
                if let Some(percent) = progress.percent() {
                    let _ = progress_app.emit(
                        "songs:import-progress",
                        serde_json::json!({
                            "progress": percent / 100.0,
                            "currentSegment": 1,
                            "totalSegments": 1,
                        }),
                    );
                }
                eprintln!(
                    "[youtube] downloaded {}/{} bytes",
                    progress.bytes_downloaded,
                    progress.total_bytes.unwrap_or(0)
                );
            })
            .await;
        match attempt {
            Ok(()) => {
                eprintln!("[youtube] audio staged at {}", source_path.display());
                break;
            }
            Err(error) => {
                last_error = error
                    .to_string()
                    .replace(&format.url, "<signed media URL redacted>");
                eprintln!("[youtube] itag={:?} failed: {last_error}", format.itag);
                let _ = fs::remove_file(&source_path);
            }
        }
    }
    if !source_path.is_file() {
        return Err(format!("Could not download YouTube audio: {last_error}").into());
    }

    let thumbnail_path = match video.thumbnails.first() {
        Some(thumbnail) => {
            let _ = app.emit("songs:import-stage", "Downloading thumbnail...");
            let thumbnail_path = directory.join("thumbnail.jpg");
            match download_thumbnail(&thumbnail.url, &thumbnail_path).await {
                Ok(()) => {
                    eprintln!("[youtube] thumbnail staged at {}", thumbnail_path.display());
                    Some(thumbnail_path)
                }
                Err(error) => {
                    eprintln!("[youtube] thumbnail skipped: {error}");
                    None
                }
            }
        }
        None => None,
    };

    let _ = app.emit("songs:import-stage", "Preparing audio...");
    let (source_path, thumbnail_path) = super::files::approve_staged_import(
        &source_path,
        thumbnail_path.as_deref(),
        &directory,
    )
    .map_err(YouTubeImportError::from)?;
    cleanup.keep = true;
    Ok(PreparedYouTubeImport {
        source_name: source_path.to_string_lossy().into_owned(),
        thumbnail_path: thumbnail_path.map(|path| path.to_string_lossy().into_owned()),
    })
}

async fn download_thumbnail(url: &str, destination: &PathBuf) -> Result<(), String> {
    let response = reqwest::get(url).await.map_err(|error| error.to_string())?;
    if !response.status().is_success() {
        return Err(format!("HTTP {}", response.status()));
    }
    if response
        .content_length()
        .is_some_and(|length| length > super::files::MAX_THUMBNAIL_BYTES)
    {
        return Err("Thumbnail exceeds the maximum supported size.".into());
    }
    let bytes = response.bytes().await.map_err(|error| error.to_string())?;
    if bytes.len() as u64 > super::files::MAX_THUMBNAIL_BYTES {
        return Err("Thumbnail exceeds the maximum supported size.".into());
    }
    fs::write(destination, bytes).map_err(|error| error.to_string())?;
    Ok(())
}
