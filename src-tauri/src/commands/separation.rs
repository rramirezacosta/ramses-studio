//! IPC for local stem separation. Audio arrives as a raw body (planar stereo
//! f32 samples) and the six finished WAV stems are staged per job so the
//! renderer can pull them one at a time for MP3 encoding, as in the legacy app.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Instant;

use serde::Serialize;
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Emitter};

use super::{header_string, unique_id};
use crate::separation::model::{self, ModelStatus};
use crate::separation::{self, SAMPLE_RATE, STEM_NAMES};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeparationResult {
    pub job_id: String,
    pub stems: Vec<&'static str>,
}

const MAX_SEPARATION_AUDIO_BYTES: usize = 512 * 1024 * 1024;
const MAX_STAGED_JOBS: usize = 2;

struct PendingJob {
    created_at: Instant,
    stems: HashMap<String, Vec<u8>>,
}

struct ActiveImportGuard {
    flag: Arc<AtomicBool>,
}

impl ActiveImportGuard {
    fn register() -> Result<Self, String> {
        let flag = Arc::new(AtomicBool::new(false));
        active_imports()
            .lock()
            .map_err(|error| error.to_string())?
            .push(flag.clone());
        Ok(Self { flag })
    }
}

impl Drop for ActiveImportGuard {
    fn drop(&mut self) {
        if let Ok(mut flags) = active_imports().lock() {
            flags.retain(|flag| !Arc::ptr_eq(flag, &self.flag));
        }
    }
}

fn jobs() -> &'static Mutex<HashMap<String, PendingJob>> {
    static JOBS: OnceLock<Mutex<HashMap<String, PendingJob>>> = OnceLock::new();
    JOBS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn active_imports() -> &'static Mutex<Vec<Arc<AtomicBool>>> {
    static ACTIVE: OnceLock<Mutex<Vec<Arc<AtomicBool>>>> = OnceLock::new();
    ACTIVE.get_or_init(|| Mutex::new(Vec::new()))
}

/// Called by `cancel_import` so an in-flight separation stops at the next
/// chunk boundary (the DSP checks this flag once per segment).
pub fn cancel_active() {
    if let Ok(flags) = active_imports().lock() {
        for flag in flags.iter() {
            flag.store(true, Ordering::Relaxed);
        }
    }
}

/// Model metadata for the on-demand download consent dialog. Never downloads.
#[tauri::command]
pub async fn model_status(app: AppHandle) -> Result<ModelStatus, String> {
    model::model_status(&app).await
}

/// Fetch the model only after the renderer has obtained the user's consent.
/// The cancellation flag is shared with `cancel_import` so a transfer can be stopped.
#[tauri::command]
pub async fn download_model(app: AppHandle) -> Result<(), String> {
    let guard = ActiveImportGuard::register()?;
    model::ensure_model(&app, &guard.flag).await.map(|_| ())
}

#[tauri::command]
pub async fn separate_stems(app: AppHandle, request: Request<'_>) -> Result<SeparationResult, String> {
    let bytes = match request.body() {
        InvokeBody::Raw(bytes) if !bytes.is_empty() && bytes.len() <= MAX_SEPARATION_AUDIO_BYTES => bytes.clone(),
        InvokeBody::Raw(bytes) if bytes.len() > MAX_SEPARATION_AUDIO_BYTES => {
            return Err("Input audio exceeds the maximum supported size.".into());
        }
        _ => return Err("Invalid audio data.".into()),
    };
    let sample_rate: usize = header_string(&request, "x-sample-rate")
        .ok_or("Missing audio sample rate.")?
        .parse()
        .map_err(|_| "Invalid audio sample rate.")?;
    if sample_rate != SAMPLE_RATE {
        return Err(format!("Input audio must be sampled at {SAMPLE_RATE} Hz."));
    }
    let (left, right) = tauri::async_runtime::spawn_blocking(move || decode_stereo_audio(&bytes))
        .await
        .map_err(|error| error.to_string())??;

    let guard = ActiveImportGuard::register()?;

    // The model is fetched by `download_model` after user consent; separation
    // itself never triggers a silent download.
    let model = match model::installed_model(&app).await {
        Ok(Some(path)) => {
            eprintln!("[model] separation using model at {}", path.display());
            path
        }
        Ok(None) => {
            let error = "The AI model is not installed. Accept the model download prompt and try again.".to_string();
            eprintln!("[model] separation aborted: {error}");
            return Err(error);
        }
        Err(error) => {
            eprintln!("[model] separation aborted: model unavailable: {error}");
            return Err(error);
        }
    };
    let _ = app.emit("songs:import-stage", "Loading model...");

    let staged_stems = tauri::async_runtime::spawn_blocking({
        let app = app.clone();
        let cancelled = guard.flag.clone();
        move || -> Result<HashMap<String, Vec<u8>>, String> {
            let mut last_progress = Instant::now();
            let stems = separation::separate(&model, &left, &right, &cancelled, &mut |current, total| {
                let now = Instant::now();
                if now.duration_since(last_progress).as_millis() >= 250 || current == total {
                    last_progress = now;
                    let _ = app.emit(
                        "songs:import-progress",
                        serde_json::json!({
                            "progress": current as f64 / total as f64,
                            "currentSegment": current,
                            "totalSegments": total,
                        }),
                    );
                }
            })?;
            let mut encoded = HashMap::with_capacity(STEM_NAMES.len());
            for (name, (stem_left, stem_right)) in stems {
                encoded.insert(
                    name.to_string(),
                    separation::encode_wav(&stem_left, &stem_right, SAMPLE_RATE as u32),
                );
            }
            Ok(encoded)
        }
    })
    .await
    .map_err(|error| error.to_string())??;

    let job_id = unique_id();
    {
        let mut map = jobs().lock().map_err(|error| error.to_string())?;
        // Evict oldest abandoned jobs if the cache exceeds MAX_STAGED_JOBS.
        while map.len() >= MAX_STAGED_JOBS {
            let oldest = map
                .iter()
                .min_by_key(|(_, job)| job.created_at)
                .map(|(id, _)| id.clone());
            let Some(oldest) = oldest else { break };
            map.remove(&oldest);
        }
        map.insert(
            job_id.clone(),
            PendingJob {
                created_at: Instant::now(),
                stems: staged_stems,
            },
        );
    }

    Ok(SeparationResult {
        job_id,
        stems: STEM_NAMES.to_vec(),
    })
}

#[tauri::command]
pub fn take_stem(job_id: String, name: String) -> Result<Response, String> {
    if !STEM_NAMES.contains(&name.as_str()) {
        return Err("Invalid stem request.".into());
    }
    let mut jobs = jobs().lock().map_err(|error| error.to_string())?;
    let job = jobs.get_mut(&job_id).ok_or("Stem data is no longer available.")?;
    let data = job.stems.remove(&name).ok_or("Stem data is no longer available.")?;
    if job.stems.is_empty() {
        jobs.remove(&job_id);
    }
    Ok(Response::new(data))
}

#[tauri::command]
pub fn discard_stems(job_id: String) -> Result<bool, String> {
    jobs()
        .lock()
        .map_err(|error| error.to_string())?
        .remove(&job_id);
    Ok(true)
}

fn decode_stereo_audio(bytes: &[u8]) -> Result<(Vec<f32>, Vec<f32>), String> {
    if bytes.is_empty() || bytes.len() % 8 != 0 {
        return Err("Invalid stereo audio payload.".into());
    }
    let channel_bytes = bytes.len() / 2;
    let left = bytes[..channel_bytes]
        .chunks_exact(4)
        .map(|sample| f32::from_le_bytes(sample.try_into().unwrap()))
        .collect();
    let right = bytes[channel_bytes..]
        .chunks_exact(4)
        .map(|sample| f32::from_le_bytes(sample.try_into().unwrap()))
        .collect();
    Ok((left, right))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_planar_left_and_right_channels() {
        let left_samples = [0.25f32, -0.5];
        let right_samples = [-0.75f32, 1.0];
        let mut body = Vec::new();
        for sample in left_samples.into_iter().chain(right_samples) {
            body.extend_from_slice(&sample.to_le_bytes());
        }

        let (left, right) = decode_stereo_audio(&body).unwrap();
        assert_eq!(left, left_samples);
        assert_eq!(right, right_samples);
    }

    #[test]
    fn rejects_empty_or_misaligned_stereo_payloads() {
        assert!(decode_stereo_audio(&[]).is_err());
        assert!(decode_stereo_audio(&[0; 7]).is_err());
    }
}
