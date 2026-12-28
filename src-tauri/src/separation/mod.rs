//! Local stem separation, ported from `src/components/stemsplitter`.
//!
//! The `htdemucs_6s.onnx` model has a single `mix` input and an in-graph STFT,
//! so no spectrogram has to be computed on either side: feed normalized 7.8 s
//! stereo chunks, then overlap-add the six waveform stems. The DSP below mirrors
//! the TypeScript implementation step for step, including the global
//! normalization and the shared overlap divisor. Weights are fetched on demand
//! by [`model`] rather than bundled with the app.

pub mod model;

use std::collections::{BTreeMap, HashSet};
use std::path::Path;
use std::sync::{Arc, Mutex, OnceLock};

use ort::session::{builder::GraphOptimizationLevel, Session};
use ort::value::Tensor;

pub const SAMPLE_RATE: usize = 44_100;
pub const TRAINING_SAMPLES: usize = 343_980;
pub const STEM_NAMES: [&str; 6] = ["drums", "bass", "other", "vocals", "guitar", "piano"];
const OVERLAP: f64 = 0.25;

const MODEL_FILE: &str = "htdemucs_6s.onnx";

// ---------------------------------------------------------------------------
// DSP (ported from src/components/stemsplitter/dsp)
// ---------------------------------------------------------------------------

#[derive(Clone, Copy)]
struct Normalization {
    mean: f64,
    scale: f64,
}

/// Compute global mean/variance directly across planar left/right slices
/// without allocating a full-track interleaved/planar copy in memory.
fn compute_stereo_stats(left: &[f32], right: &[f32]) -> Normalization {
    let total = (left.len() + right.len()) as f64;
    let mut mean = 0.0f64;
    for &sample in left.iter().chain(right.iter()) {
        mean += sample as f64;
    }
    mean /= total;
    let mut variance = 0.0f64;
    for &sample in left.iter().chain(right.iter()) {
        let difference = sample as f64 - mean;
        variance += difference * difference;
    }
    Normalization {
        mean,
        scale: (variance / total).sqrt() + 1e-5,
    }
}

/// Global mean/variance stereo normalization. The TypeScript code accumulates
/// in double precision and stores f32 samples, so keep the accumulators f64.
fn normalize_stereo(buffer: &mut [f32], stats: Option<Normalization>) -> Normalization {
    debug_assert!(buffer.len() % 2 == 0);
    let stats = match stats {
        Some(stats) => stats,
        None => {
            let mut mean = 0.0f64;
            for &sample in buffer.iter() {
                mean += sample as f64;
            }
            mean /= buffer.len() as f64;
            let mut variance = 0.0f64;
            for &sample in buffer.iter() {
                let difference = sample as f64 - mean;
                variance += difference * difference;
            }
            Normalization {
                mean,
                scale: (variance / buffer.len() as f64).sqrt() + 1e-5,
            }
        }
    };
    for sample in buffer.iter_mut() {
        *sample = ((*sample as f64 - stats.mean) / stats.scale) as f32;
    }
    stats
}

fn denormalize_stereo(buffer: &mut [f32], stats: Normalization) {
    for sample in buffer.iter_mut() {
        *sample = (*sample as f64 * stats.scale + stats.mean) as f32;
    }
}

fn chunk_hop() -> usize {
    ((TRAINING_SAMPLES as f64 * (1.0 - OVERLAP)).floor() as usize).max(1)
}

fn chunk_count(sample_count: usize) -> usize {
    if sample_count == 0 {
        return 1;
    }
    let remaining = sample_count.saturating_sub(TRAINING_SAMPLES);
    (remaining + chunk_hop() - 1) / chunk_hop() + 1
}

fn triangular_window() -> Vec<f32> {
    let half = TRAINING_SAMPLES / 2;
    (0..TRAINING_SAMPLES)
        .map(|i| {
            if i < half {
                (i as f64 / half as f64) as f32
            } else {
                ((TRAINING_SAMPLES - i) as f64 / (TRAINING_SAMPLES - half) as f64) as f32
            }
        })
        .collect()
}

/// Weighted overlap-add. Each chunk's window contributes to the divisor
/// exactly once, no matter how many stems are accumulated for that chunk —
/// counting it per stem attenuates every stem by 20·log10(6) dB.
struct OverlapAccumulator {
    length: usize,
    window: Vec<f32>,
    weights: Vec<f64>,
    channels: BTreeMap<&'static str, (Vec<f64>, Vec<f64>)>,
    weighted_starts: HashSet<usize>,
}

impl OverlapAccumulator {
    fn new(length: usize) -> Self {
        Self {
            length,
            window: triangular_window(),
            weights: vec![0.0; length],
            channels: BTreeMap::new(),
            weighted_starts: HashSet::new(),
        }
    }

    fn add(&mut self, stem: &'static str, start: usize, data: &[f32]) -> Result<(), String> {
        if data.len() != TRAINING_SAMPLES * 2 {
            return Err("Unexpected segment shape from the separation model.".into());
        }
        let (left, right) = self.channels.entry(stem).or_insert_with(|| {
            (vec![0.0; self.length], vec![0.0; self.length])
        });
        let segment_length = TRAINING_SAMPLES.min(self.length - start);
        for i in 0..segment_length {
            let weight = self.window[i] as f64;
            left[start + i] += data[i] as f64 * weight;
            right[start + i] += data[TRAINING_SAMPLES + i] as f64 * weight;
        }
        if self.weighted_starts.insert(start) {
            for i in 0..segment_length {
                self.weights[start + i] += self.window[i] as f64;
            }
        }
        Ok(())
    }

    fn finalize(self) -> BTreeMap<&'static str, (Vec<f32>, Vec<f32>)> {
        self.channels
            .into_iter()
            .map(|(stem, (left, right))| {
                let left = left
                    .iter()
                    .zip(self.weights.iter())
                    .map(|(&sample, &weight)| (sample / weight.max(1e-8)) as f32)
                    .collect();
                let right = right
                    .iter()
                    .zip(self.weights.iter())
                    .map(|(&sample, &weight)| (sample / weight.max(1e-8)) as f32)
                    .collect();
                (stem, (left, right))
            })
            .collect()
    }
}

// ---------------------------------------------------------------------------
// ONNX engine
// ---------------------------------------------------------------------------

struct Engine {
    session: Mutex<Session>,
}

fn engine_slot() -> &'static Mutex<Option<Arc<Engine>>> {
    static ENGINE: OnceLock<Mutex<Option<Arc<Engine>>>> = OnceLock::new();
    ENGINE.get_or_init(|| Mutex::new(None))
}

fn engine(path: &Path) -> Result<Arc<Engine>, String> {
    let mut guard = engine_slot()
        .lock()
        .map_err(|error| format!("Engine initialization lock poisoned: {error}"))?;
    if let Some(existing) = guard.as_ref() {
        eprintln!("[model] reusing already-loaded ONNX session");
        return Ok(existing.clone());
    }
    eprintln!(
        "[model] initializing ONNX runtime (threads={})",
        std::thread::available_parallelism()
            .map(|count| count.get())
            .unwrap_or(1)
    );
    let environment = ort::init()
        .with_name("ramses-studio")
        .with_telemetry(false)
        .build()
        .map_err(|error| error.to_string())?;
    let threads = std::thread::available_parallelism()
        .map(|count| count.get())
        .unwrap_or(1);
    let session = Session::builder(&environment)
        .map_err(|error| error.to_string())?
        .with_optimization_level(GraphOptimizationLevel::All)
        .map_err(|error| error.to_string())?
        .with_intra_threads(threads)
        .map_err(|error| error.to_string())?
        .with_inter_threads(1)
        .map_err(|error| error.to_string())?
        .commit_from_file(path)
        .map_err(|error| {
            eprintln!("[model] FAILED to load {}: {}", path.display(), error);
            error.to_string()
        })?;
    eprintln!(
        "[model] session loaded from {}: inputs={:?} outputs={:?}",
        path.display(),
        session.inputs().iter().map(|input| input.name()).collect::<Vec<_>>(),
        session.outputs().iter().map(|output| output.name()).collect::<Vec<_>>(),
    );
    let loaded = Arc::new(Engine {
        session: Mutex::new(session),
    });
    *guard = Some(loaded.clone());
    Ok(loaded)
}

/// Run separation on planar stereo samples. Returns one `(left, right)` pair
/// per stem. `cancelled` is checked between chunks so a second import can be
/// stopped promptly.
pub fn separate(
    model: &Path,
    left: &[f32],
    right: &[f32],
    cancelled: &std::sync::atomic::AtomicBool,
    on_progress: &mut impl FnMut(usize, usize),
) -> Result<BTreeMap<&'static str, (Vec<f32>, Vec<f32>)>, String> {
    if left.len() != right.len() {
        return Err("Stereo channels must have equal lengths.".into());
    }
    if left.is_empty() {
        return Err("Input audio is empty.".into());
    }

    // `mix` is a single [1, 2, 343980] input; the 6 stems come back as
    // [1, 6, 2, 343980] (stem, channel, sample).
    let engine = engine(model)?;
    let mut session = engine
        .session
        .lock()
        .map_err(|error| format!("The inference session was poisoned: {error}"))?;

    let global_norm = compute_stereo_stats(left, right);

    let total_segments = chunk_count(left.len());
    let mut accumulator = OverlapAccumulator::new(left.len());
    let hop = chunk_hop();
    let mut current_segment = 0;
    let mut start = 0;

    loop {
        if cancelled.load(std::sync::atomic::Ordering::Relaxed) {
            return Err("Import cancelled.".into());
        }
        current_segment += 1;

        let mut chunk = vec![0.0f32; TRAINING_SAMPLES * 2];
        let end = (start + TRAINING_SAMPLES).min(left.len());
        chunk[..end - start].copy_from_slice(&left[start..end]);
        chunk[TRAINING_SAMPLES..TRAINING_SAMPLES + end - start].copy_from_slice(&right[start..end]);
        normalize_stereo(&mut chunk, Some(global_norm));

        let input = Tensor::from_array(([1usize, 2, TRAINING_SAMPLES], chunk))
            .map_err(|error| error.to_string())?;
        let outputs = session
            .run(ort::inputs! { "mix" => input })
            .map_err(|error| error.to_string())?;
        let stems_output = outputs
            .get("stems")
            .ok_or("Separation model output is missing the 'stems' tensor.")?;
        let (shape, data) = stems_output
            .try_extract_tensor::<f32>()
            .map_err(|error| error.to_string())?;
        let per_stem = 2 * TRAINING_SAMPLES;
        if shape.as_ref().len() != 4
            || shape[0] != 1
            || shape[1] != STEM_NAMES.len() as i64
            || shape[2] != 2
            || shape[3] != TRAINING_SAMPLES as i64
            || data.len() != STEM_NAMES.len() * per_stem
        {
            return Err(format!("Unexpected separation output shape: {shape}."));
        }
        let mut stems = data.to_vec();
        denormalize_stereo(&mut stems, global_norm);

        for (index, name) in STEM_NAMES.iter().enumerate() {
            let offset = index * per_stem;
            accumulator.add(name, start, &stems[offset..offset + per_stem])?;
        }

        on_progress(current_segment, total_segments);
        if start + TRAINING_SAMPLES >= left.len() {
            break;
        }
        start += hop;
    }

    Ok(accumulator.finalize())
}

// ---------------------------------------------------------------------------
// WAV encoding (ported from src/components/stemsplitter/audio/wav.ts)
// ---------------------------------------------------------------------------

pub fn encode_wav(left: &[f32], right: &[f32], sample_rate: u32) -> Vec<u8> {
    let data_length = left.len() * 4;
    let mut wav = Vec::with_capacity(44 + data_length);
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&(36u32 + data_length as u32).to_le_bytes());
    wav.extend_from_slice(b"WAVEfmt ");
    wav.extend_from_slice(&16u32.to_le_bytes()); // fmt chunk size
    wav.extend_from_slice(&1u16.to_le_bytes()); // PCM
    wav.extend_from_slice(&2u16.to_le_bytes()); // channels
    wav.extend_from_slice(&sample_rate.to_le_bytes());
    wav.extend_from_slice(&(sample_rate * 4).to_le_bytes()); // byte rate
    wav.extend_from_slice(&4u16.to_le_bytes()); // block align
    wav.extend_from_slice(&16u16.to_le_bytes()); // bits per sample
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&(data_length as u32).to_le_bytes());
    for (&left_sample, &right_sample) in left.iter().zip(right.iter()) {
        wav.extend_from_slice(&to_int16(left_sample).to_le_bytes());
        wav.extend_from_slice(&to_int16(right_sample).to_le_bytes());
    }
    wav
}

fn to_int16(value: f32) -> i16 {
    let clamped = value.clamp(-1.0, 1.0);
    let scaled = (clamped as f64 * 32767.0).round();
    scaled.clamp(-32768.0, 32767.0) as i16
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    /// Runs the real model on one second of audio. Ignored by default because
    /// it needs the downloaded weights and loads ~250 MB into memory. Point
    /// `RAMSES_MODEL_PATH` at a cached copy to run it.
    #[test]
    #[ignore = "requires the downloaded model and loads ~250 MB into memory"]
    fn separates_one_chunk() {
        let model = match std::env::var_os("RAMSES_MODEL_PATH") {
            Some(path) => PathBuf::from(path),
            None => {
                eprintln!("Skipping: set RAMSES_MODEL_PATH to the downloaded model.");
                return;
            }
        };
        let audio = vec![0.0f32; SAMPLE_RATE];
        let cancelled = std::sync::atomic::AtomicBool::new(false);
        let stems = separate(&model, &audio, &audio, &cancelled, &mut |_, _| {}).unwrap();
        assert_eq!(stems.len(), 6);
        for (name, (left, right)) in stems {
            assert_eq!(left.len(), SAMPLE_RATE, "{name}");
            assert_eq!(right.len(), SAMPLE_RATE, "{name}");
            assert!(left.iter().all(|sample| sample.is_finite()), "{name}");
        }
    }
}
