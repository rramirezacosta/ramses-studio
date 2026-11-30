//! Acquisition of the HTDemucs ONNX model.
//!
//! The weights are no longer bundled with the app: they are fetched on first
//! use from the published ONNX export and cached under the app data directory.
//! The URL is pinned to an immutable revision and the bytes are verified against
//! a SHA-256 digest before the temporary file is promoted into the cache.
//!
//! The model card and weight licensing are documented in the README. This code
//! does not claim to relicense the weights — it only downloads a third-party
//! asset at the user's request.

use std::env;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use std::time::Instant;

use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::{Emitter, Manager};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use super::MODEL_FILE;

/// Immutable git revision of the ONNX export on Hugging Face.
pub const MODEL_REVISION: &str = "52c122c298c21fb0c74e7f04fe6e5d9c1f6dceef";
/// SHA-256 of `htdemucs_6s.onnx` at the revision above (the LFS object id).
pub const MODEL_SHA256: &str = "48f8e84945579f8ab340e083339e9221e03785dbe733a52c388200b6d3ca779a";
pub const MODEL_BYTES: u64 = 258_159_781;
/// Human-readable source, used in error messages and attribution.
pub const MODEL_SOURCE: &str = "https://huggingface.co/StemSplitio/htdemucs-6s-onnx";

/// Pinned download URL for the model file.
pub fn model_url() -> String {
    format!(
        "{MODEL_SOURCE}/resolve/{MODEL_REVISION}/{MODEL_FILE}?download=true"
    )
}

/// Optional local override for development and offline testing.
const OVERRIDE_ENV: &str = "RAMSES_MODEL_PATH";

/// A verified cache path, remembered so later imports skip re-hashing 258 MB.
fn verified_path() -> &'static OnceLock<PathBuf> {
    static VERIFIED: OnceLock<PathBuf> = OnceLock::new();
    &VERIFIED
}

/// Serializes downloads so two simultaneous imports cannot race on the same
/// temporary file. The guard is held across `await`, hence tokio's mutex.
fn download_lock() -> &'static tokio::sync::Mutex<()> {
    static LOCK: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| tokio::sync::Mutex::new(()))
}

/// Metadata the renderer needs to explain an on-demand download to the user.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelStatus {
    pub installed: bool,
    pub size_bytes: u64,
    pub file_name: &'static str,
    pub source: &'static str,
    pub revision: &'static str,
    pub sha256: &'static str,
}

/// Describe the model and whether a verified copy is already available.
/// This never downloads: the renderer asks for consent before transferring the weights.
pub async fn model_status(app: &tauri::AppHandle) -> Result<ModelStatus, String> {
    let installed = installed_model(app).await?.is_some();
    Ok(ModelStatus {
        installed,
        size_bytes: MODEL_BYTES,
        file_name: MODEL_FILE,
        source: MODEL_SOURCE,
        revision: MODEL_REVISION,
        sha256: MODEL_SHA256,
    })
}

/// Resolve a model that is already on disk. `None` means a download is needed.
/// A valid cache hit is remembered so later checks skip re-hashing 258 MB.
pub async fn installed_model(app: &tauri::AppHandle) -> Result<Option<PathBuf>, String> {
    if let Some(path) = local_override() {
        return Ok(if path.is_file() {
            eprintln!("[model] using {OVERRIDE_ENV} override: {}", path.display());
            Some(path)
        } else {
            None
        });
    }

    if let Some(path) = verified_path().get() {
        if path.is_file() {
            eprintln!("[model] remembered cache hit: {}", path.display());
            return Ok(Some(path.clone()));
        }
        eprintln!("[model] remembered cache path is gone: {}", path.display());
    }

    let cache_dir = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?
        .join("models");
    let target = cache_dir.join(MODEL_FILE);
    if is_valid(&target).await {
        eprintln!("[model] using verified cached model: {}", target.display());
        let _ = verified_path().set(target.clone());
        return Ok(Some(target));
    }
    Ok(None)
}

/// Return the model path, downloading it into the app data cache if needed.
/// Cancellation is checked while streaming so a cancelled import does not keep
/// transferring a large file. Only the explicit `download_model` command calls
/// this; separation itself uses `installed_model` and never downloads silently.
pub async fn ensure_model(app: &tauri::AppHandle, cancelled: &AtomicBool) -> Result<PathBuf, String> {
    eprintln!("[model] ensure_model: resolving ONNX model");
    if let Some(path) = local_override() {
        return if path.is_file() {
            eprintln!("[model] using {OVERRIDE_ENV} override: {}", path.display());
            Ok(path)
        } else {
            let message = format!("{OVERRIDE_ENV} is set to a missing file: {}", path.display());
            eprintln!("[model] {message}");
            Err(message)
        };
    }

    if let Some(path) = installed_model(app).await? {
        return Ok(path);
    }

    let cache_dir = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?
        .join("models");
    tokio::fs::create_dir_all(&cache_dir)
        .await
        .map_err(|error| format!("Could not create the model cache: {error}"))?;
    let target = cache_dir.join(MODEL_FILE);
    eprintln!("[model] cache dir: {}", cache_dir.display());
    eprintln!("[model] cache target: {}", target.display());

    eprintln!("[model] waiting for download lock");
    let _guard = download_lock().lock().await;
    eprintln!("[model] acquired download lock");
    // Another import may have finished while we waited for the lock.
    if let Some(path) = installed_model(app).await? {
        eprintln!("[model] cache became valid while waiting for lock");
        return Ok(path);
    }

    let temporary = cache_dir.join(format!("{MODEL_FILE}.{}.tmp", std::process::id()));
    eprintln!("[model] temporary download file: {}", temporary.display());
    // A previous crashed download can leave a stale temporary file behind.
    if tokio::fs::metadata(&temporary).await.is_ok() {
        eprintln!("[model] removing stale temporary file");
    }
    let _ = tokio::fs::remove_file(&temporary).await;

    let _ = app.emit("songs:import-stage", "Downloading separation model...");
    let client = reqwest::Client::builder()
        .build()
        .map_err(|error| format!("Could not initialise the model downloader: {error}"))?;
    let url = model_url();
    eprintln!("[model] fetching from {url}");
    let mut response = client
        .get(&url)
        .send()
        .await
        .map_err(|error| format!("Could not reach the model host: {error}"))?;
    eprintln!("[model] response: HTTP {} from {}", response.status(), response.url());
    if !response.status().is_success() {
        return Err(format!(
            "Model download failed with HTTP {} from {MODEL_SOURCE}.",
            response.status()
        ));
    }

    let total = response.content_length().unwrap_or(MODEL_BYTES);
    eprintln!("[model] expected total: {total} bytes (fallback {MODEL_BYTES})");
    let mut file = tokio::fs::File::create(&temporary)
        .await
        .map_err(|error| format!("Could not create the temporary model file: {error}"))?;
    let mut hasher = Sha256::new();
    let mut downloaded = 0u64;
    let mut last_report = Instant::now();

    loop {
        if cancelled.load(Ordering::Relaxed) {
            drop(file);
            let _ = tokio::fs::remove_file(&temporary).await;
            return Err("Import cancelled.".into());
        }
        let chunk = response
            .chunk()
            .await
            .map_err(|error| format!("Model download failed: {error}"))?;
        let Some(chunk) = chunk else { break };
        write_all(&mut file, &chunk)
            .await
            .map_err(|error| format!("Could not write the model download: {error}"))?;
        hasher.update(&chunk);
        downloaded += chunk.len() as u64;

        let finished = downloaded >= total;
        if finished || last_report.elapsed().as_millis() >= 250 {
            last_report = Instant::now();
            let percent = if total > 0 {
                (downloaded * 100 / total).min(100)
            } else {
                0
            };
            eprintln!("[model] downloaded {downloaded}/{total} bytes ({percent}%)");
            // Numeric progress for the consent popup, which stays open while the
            // model is downloaded. The stage event remains for the import banner.
            let _ = app.emit("model:download-progress", percent);
            let _ = app.emit(
                "songs:import-stage",
                format!("Downloading separation model... {percent}%"),
            );
        }
        if finished {
            break;
        }
    }

    file.flush()
        .await
        .map_err(|error| format!("Could not flush the model download: {error}"))?;
    drop(file);

    let digest = format!("{:x}", hasher.finalize());
    eprintln!("[model] verification: {downloaded}/{MODEL_BYTES} bytes, sha256={digest}");
    if downloaded != MODEL_BYTES || digest != MODEL_SHA256 {
        eprintln!("[model] verification FAILED (expected sha256={MODEL_SHA256}, {MODEL_BYTES} bytes)");
        let _ = tokio::fs::remove_file(&temporary).await;
        return Err(format!(
            "The downloaded model failed verification (expected {MODEL_SHA256}, got {digest}, {downloaded} of {MODEL_BYTES} bytes)."
        ));
    }

    eprintln!("[model] promoting {} -> {}", temporary.display(), target.display());
    tokio::fs::rename(&temporary, &target)
        .await
        .map_err(|error| format!("Could not install the model into the cache: {error}"))?;
    eprintln!("[model] installed at {}", target.display());
    let _ = verified_path().set(target.clone());
    Ok(target)
}

fn local_override() -> Option<PathBuf> {
    env::var_os(OVERRIDE_ENV).filter(|value| !value.is_empty()).map(PathBuf::from)
}

async fn is_valid(path: &Path) -> bool {
    eprintln!("[model] validating {}", path.display());
    let Ok(metadata) = tokio::fs::metadata(path).await else {
        eprintln!("[model] validate: file missing");
        return false;
    };
    if !metadata.is_file() || metadata.len() != MODEL_BYTES {
        eprintln!("[model] validate: not a file or size mismatch ({} bytes, expected {MODEL_BYTES})", metadata.len());
        return false;
    }
    let Ok(mut file) = tokio::fs::File::open(path).await else {
        eprintln!("[model] validate: cannot open file");
        return false;
    };
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; 1024 * 1024];
    loop {
        let read = match file.read(&mut buffer).await {
            Ok(read) => read,
            Err(error) => {
                eprintln!("[model] validate: read failed: {error}");
                return false;
            }
        };
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    let digest = format!("{:x}", hasher.finalize());
    let valid = digest == MODEL_SHA256;
    eprintln!("[model] validate: sha256={digest} valid={valid}");
    valid
}

/// `FileHandle::write` can perform a short write; loop until the chunk is gone.
async fn write_all(file: &mut tokio::fs::File, chunk: &[u8]) -> std::io::Result<()> {
    let mut offset = 0;
    while offset < chunk.len() {
        offset += file.write(&chunk[offset..]).await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pinned_url_matches_revision() {
        let url = model_url();
        assert!(url.contains(MODEL_REVISION));
        assert!(url.ends_with("/htdemucs_6s.onnx?download=true"));
    }

    #[test]
    fn digest_is_lowercase_sha256_hex() {
        assert_eq!(MODEL_SHA256.len(), 64);
        assert!(MODEL_SHA256.bytes().all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase()));
    }

    #[test]
    fn status_metadata_is_serialized_for_the_renderer() {
        let status = ModelStatus {
            installed: false,
            size_bytes: MODEL_BYTES,
            file_name: MODEL_FILE,
            source: MODEL_SOURCE,
            revision: MODEL_REVISION,
            sha256: MODEL_SHA256,
        };
        let json = serde_json::to_value(&status).expect("status should serialize");
        assert_eq!(json["installed"], false);
        assert_eq!(json["sizeBytes"], MODEL_BYTES);
        assert_eq!(json["fileName"], MODEL_FILE);
        assert_eq!(json["source"], MODEL_SOURCE);
        assert_eq!(json["revision"], MODEL_REVISION);
        assert_eq!(json["sha256"], MODEL_SHA256);
    }
}
