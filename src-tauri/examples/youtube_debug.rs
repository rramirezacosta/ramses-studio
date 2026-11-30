//! CLI reproduction of the Tauri YouTube import: prints every resolution and
//! download step. Run with `npm run debug:youtube -- <url>`.

use std::path::PathBuf;
use std::time::Instant;

use ytdown::{MediaInfo, Ytdown};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let url = std::env::args()
        .nth(1)
        .unwrap_or_else(|| "https://www.youtube.com/watch?v=oaWEdtlDsXw".into());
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

    let format = video
        .formats()
        .best_progressive()
        .or_else(|_| video.formats().best_audio())?;
    println!(
        "[youtube] selected itag={:?} container={:?}",
        format.itag, format.container
    );
    println!("[youtube] mediaUrl={}", format.url);

    let directory = std::env::temp_dir().join(format!("ramses-youtube-debug-{}", std::process::id()));
    std::fs::create_dir_all(&directory)?;
    let path: PathBuf = directory.join("audio.mp4");
    println!("[youtube] downloading to {}", path.display());

    client
        .download(format, &path)
        .progress(|progress| {
            if let Some(percent) = progress.percent() {
                println!(
                    "[youtube] {percent:.1}% ({}/{} bytes)",
                    progress.bytes_downloaded,
                    progress.total_bytes.unwrap_or(0)
                );
            }
        })
        .await?;

    let size = std::fs::metadata(&path)?.len();
    println!("[youtube] done: {} bytes in {:?}", size, started.elapsed());
    println!("[youtube] sourceName={}", path.display());
    if let Some(thumbnail) = video.thumbnails.first() {
        println!("[youtube] thumbnailUrl={}", thumbnail.url);
    }
    Ok(())
}
