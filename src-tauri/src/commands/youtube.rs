//! YouTube import via the `ytdown` Rust library. This replaces the JS/undici
//! extractor for the Tauri build; Electron keeps its own implementation.

use std::fs;
use std::path::PathBuf;

use serde::Serialize;
use tauri::Emitter;
use ytdown::{Container, MediaInfo, Ytdown};

use super::{safe_file_name, unique_id};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreparedYouTubeImport {
    pub source_name: String,
    pub thumbnail_path: Option<String>,
}

#[tauri::command]
pub async fn prepare_youtube_import(app: tauri::AppHandle, url: String) -> Result<PreparedYouTubeImport, String> {
    let parsed = reqwest::Url::parse(&url).map_err(|_| "Enter a valid YouTube URL.".to_string())?;
    let host = parsed.host_str().unwrap_or("").to_lowercase();
    if !(host == "youtube.com" || host.ends_with(".youtube.com") || host == "youtu.be" || host.ends_with(".youtu.be")) {
        return Err("Enter a YouTube URL.".into());
    }
    if parsed.path() == "/playlist" || parsed.query_pairs().any(|(key, _)| key == "list") {
        return Err("Only single YouTube videos are supported.".into());
    }

    eprintln!("[youtube] resolving {url}");
    let _ = app.emit("songs:import-stage", "Fetching video info...");
    let client = Ytdown::builder().build().map_err(|error| error.to_string())?;
    let info = client
        .resolve(&url)
        .await
        .map_err(|error| format!("Could not fetch video info: {error}"))?;
    let MediaInfo::Single(video) = info else {
        return Err("Only single YouTube videos are supported.".into());
    };
    eprintln!(
        "[youtube] title={:?} uploader={:?} formats={}",
        video.title,
        video.uploader,
        video.formats.len()
    );

    // Prefer a standalone audio stream; fall back to a progressive (muxed)
    // format for videos where no audio-only representation exists.
    // Prefer a progressive (muxed) format: on networks without a PO token,
    // YouTube's adaptive audio streams are frequently 403-gated while the
    // progressive stream downloads normally.
    let format = video
        .formats()
        .best_progressive()
        .or_else(|_| video.formats().best_audio())
        .map_err(|error| format!("No suitable audio format found for this video: {error}"))?;
    eprintln!("[youtube] selected itag={:?} container={:?}", format.itag, format.container);

    let directory = PathBuf::from(std::env::temp_dir()).join(format!("ramses-youtube-{}", unique_id()));
    fs::create_dir_all(&directory).map_err(|error| error.to_string())?;

    let uploader = video.uploader.clone().unwrap_or_default();
    let title = if uploader.ends_with(" - Topic") && !uploader.is_empty() {
        format!("{uploader} - {}", video.title)
    } else {
        video.title.clone()
    };
    let base = safe_file_name(&title, "audio");
    let extension = match &format.container {
        Some(Container::WebM) | Some(Container::Weba) => "webm",
        Some(Container::M4a) => "m4a",
        Some(Container::Mp4) => "mp4",
        _ if format.video.is_some() => "mp4",
        _ => "m4a",
    };
    let source_path = directory.join(format!("{base}.{extension}"));

    let _ = app.emit("songs:import-stage", "Downloading audio...");
    let progress_app = app.clone();
    client
        .download(format, &source_path)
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
        .await
        .map_err(|error| format!("Could not download YouTube audio: {error}"))?;
    eprintln!("[youtube] audio staged at {}", source_path.display());

    let thumbnail_path = match video.thumbnails.first() {
        Some(thumbnail) => {
            let _ = app.emit("songs:import-stage", "Downloading thumbnail...");
            let thumbnail_path = directory.join("thumbnail.jpg");
            match download_thumbnail(&thumbnail.url, &thumbnail_path).await {
                Ok(()) => {
                    eprintln!("[youtube] thumbnail staged at {}", thumbnail_path.display());
                    Some(thumbnail_path.to_string_lossy().into_owned())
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
    Ok(PreparedYouTubeImport {
        source_name: source_path.to_string_lossy().into_owned(),
        thumbnail_path,
    })
}

async fn download_thumbnail(url: &str, destination: &PathBuf) -> Result<(), String> {
    let response = reqwest::get(url).await.map_err(|error| error.to_string())?;
    if !response.status().is_success() {
        return Err(format!("HTTP {}", response.status()));
    }
    let bytes = response.bytes().await.map_err(|error| error.to_string())?;
    fs::write(destination, bytes).map_err(|error| error.to_string())?;
    Ok(())
}
