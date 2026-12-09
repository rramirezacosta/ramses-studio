//! CLI reproduction of the Tauri YouTube import: prints every resolution and
//! download step. Run with `npm run debug:youtube -- <url>`.

use std::path::PathBuf;
use std::time::{Duration, Instant};

use ytdown::{Container, MediaInfo, Ytdown};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let url = std::env::args()
        .nth(1)
        .unwrap_or_else(|| "https://www.youtube.com/watch?v=XcccqG6-dDg".into());
    println!("[youtube] resolving {url}");
    let started = Instant::now();

    let client = Ytdown::builder().build()?;
    let info = client.resolve(&url).await?;
    let MediaInfo::Single(video) = info else {
        return Err("Only single videos are supported".into());
    };
    println!(
        "[youtube] title={:?} uploader={:?} duration={:?} formats={}",
        video.title,
        video.uploader,
        video.duration,
        video.formats.len()
    );
    for format in video.formats.iter().take(6) {
        println!(
            "  format itag={:?} container={:?} mime={:?} size={:?}",
            format.itag, format.container, format.mime_type, format.filesize
        );
    }

    let mut candidates: Vec<&ytdown::Format> = Vec::new();
    for format in [video.formats().best_progressive(), video.formats().best_audio()] {
        if let Ok(format) = format {
            if !candidates.iter().any(|candidate| candidate.itag == format.itag && candidate.url == format.url) {
                candidates.push(format);
            }
        }
    }
    if candidates.is_empty() {
        return Err("No suitable audio format found for this video".into());
    }
    println!(
        "[youtube] candidate itags={:?}",
        candidates.iter().map(|format| format.itag).collect::<Vec<_>>()
    );

    let probe_client = reqwest::Client::builder()
        .timeout(Duration::from_secs(120))
        .build()?;
    for format in &candidates {
        let last_byte = format.filesize.unwrap_or(1).saturating_sub(1);
        let first_chunk_end = last_byte.min(1024 * 1024 - 1);
        let mut ranges = vec![
            ("single-byte", "bytes=0-0".to_string()),
            ("first-chunk", format!("bytes=0-{first_chunk_end}")),
            ("full-file", format!("bytes=0-{last_byte}")),
        ];
        if last_byte >= 1024 * 1024 {
            ranges.push((
                "remaining-tail",
                format!("bytes={}-{last_byte}", 1024 * 1024),
            ));
            ranges.push((
                "open-ended-tail",
                format!("bytes={}-", 1024 * 1024),
            ));
        }
        for (label, range) in ranges {
            let mut request = probe_client.get(&format.url);
            for (name, value) in &format.http_headers {
                request = request.header(name, value);
            }
            request = request.header(reqwest::header::RANGE, range);
            match request.send().await {
                Ok(response) => println!("[youtube] {label} probe: HTTP {}", response.status()),
                Err(_) => println!("[youtube] {label} probe: request failed"),
            }
        }

        let mut request = probe_client.get(&format.url);
        for (name, value) in &format.http_headers {
            request = request.header(name, value);
        }
        match request.send().await {
            Ok(response) if response.status().is_success() => {
                let status = response.status();
                match response.bytes().await {
                    Ok(body) => println!(
                        "[youtube] non-ranged GET: HTTP {status} ({} bytes)",
                        body.len()
                    ),
                    Err(_) => println!("[youtube] non-ranged GET: HTTP {status}, body read failed"),
                }
            }
            Ok(response) => println!("[youtube] non-ranged GET: HTTP {}", response.status()),
            Err(_) => println!("[youtube] non-ranged GET: request failed"),
        }
    }
    if std::env::args().any(|arg| arg == "--probe-only") {
        return Ok(());
    }

    let directory = std::env::temp_dir().join(format!("ramses-youtube-debug-{}", std::process::id()));
    std::fs::create_dir_all(&directory)?;
    let extension = match &candidates[0].container {
        Some(Container::WebM) | Some(Container::Weba) => "webm",
        Some(Container::M4a) => "m4a",
        Some(Container::Mp4) => "mp4",
        _ if candidates[0].video.is_some() => "mp4",
        _ => "m4a",
    };
    let path: PathBuf = directory.join(format!("audio.{extension}"));
    println!("[youtube] downloading to {}", path.display());

    let mut last_error = String::new();
    for format in candidates {
        println!("[youtube] trying itag={:?}", format.itag);
        let attempt = client
            .download(format, &path)
            .chunk_size(1024 * 1024)
            .resume(false)
            .progress(|progress| {
                if let Some(percent) = progress.percent() {
                    println!(
                        "[youtube] {percent:.1}% ({}/{} bytes)",
                        progress.bytes_downloaded,
                        progress.total_bytes.unwrap_or(0)
                    );
                }
            })
            .await;
        match attempt {
            Ok(()) => break,
            Err(error) => {
                last_error = error.to_string().replace(&format.url, "<signed media URL redacted>");
                println!("[youtube] itag={:?} failed: {last_error}", format.itag);
                let _ = std::fs::remove_file(&path);
            }
        }
    }
    if !path.is_file() {
        return Err(format!("Could not download YouTube audio: {last_error}").into());
    }

    let size = std::fs::metadata(&path)?.len();
    println!("[youtube] done: {} bytes in {:?}", size, started.elapsed());
    println!("[youtube] sourceName={}", path.display());
    if let Some(thumbnail) = video.thumbnails.first() {
        println!("[youtube] thumbnailUrl={}", thumbnail.url);
    }
    Ok(())
}
