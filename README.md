# Ramses Studio

<p align="center">
  <img src="build/icons/app_512.png" alt="Ramses Studio icon" width="160">
</p>

Ramses Studio is a desktop practice tool for musicians. Import a WAV, FLAC, or MP3 recording and the app uses local ONNX Runtime inference to separate it into individual stems. Load a song into the DAW-style timeline to mute, solo, pan, adjust levels, seek, and loop sections while practicing.

The application runs entirely on the desktop: songs and generated WAV stems remain on the local machine. The six-stem HTDemucs model separates drums, bass, other, vocals, guitar, and piano; it is downloaded once on first import and cached locally.

![Ramses Studio application](build/screenshots/screenshot.png)

## Requirements

- Node.js 20 or newer
- npm
- An internet connection on first import (to fetch the separation model)
- Rust toolchain and WebKit2GTK, only for the Tauri build



## Getting started

Clone the repository and install dependencies:

```bash
git clone git@github.com:rramirezacosta/ramses-studio.git
cd ramses-studio
npm install
```

YouTube audio is downloaded using a pure-JS YouTube extractor (no external binary required).

Audio decoding uses the browser's native Web Audio API, MP3 encoding uses a JavaScript LAME encoder in a worker, and cover art is generated with the Canvas API — no ffmpeg binary or WebAssembly runtime is required.

Creating a Flatpak additionally requires `flatpak` and `flatpak-builder` with the `org.freedesktop.Sdk` runtime installed on the build machine.

## Model source and license

Ramses Studio does not redistribute the model weights. On the first import the
app downloads `htdemucs_6s.onnx` from
[`StemSplitio/htdemucs-6s-onnx`](https://huggingface.co/StemSplitio/htdemucs-6s-onnx),
pinned to git revision `52c122c298c21fb0c74e7f04fe6e5d9c1f6dceef` and verified
against SHA-256 `48f8e84945579f8ab340e083339e9221e03785dbe733a52c388200b6d3ca779a`
before it is cached in a local app cache directory. Progress is shown in the
import status; subsequent imports use the cached copy. For offline or
development use, set `RAMSES_MODEL_PATH` to a local copy of the model.

The HTDemucs architecture and code are by Rouard, Massa, and Défossez
([paper](https://arxiv.org/abs/2301.02132), [upstream](https://github.com/facebookresearch/demucs)).
The ONNX export and packaging are by StemSplit, whose model card declares the
artifact MIT-licensed. That declaration is theirs, not a grant from this
project: the original weights were said by their maintainer to be outside the
MIT license and intended for scientific use ([discussion](https://github.com/facebookresearch/demucs/issues/327)),
and the training data includes MUSDB18-HQ, which carries non-commercial terms.
Review those terms before relying on the model in a commercial context.

Start the Electron app in development mode:

```bash
npm run dev
```

### Tauri (in progress)

The Tauri v2 port lives in `src-tauri/` and shares the entire React renderer with
Electron. The `window.api` bridge is implemented in `src/platform/tauri.ts`.

```bash
# Requires the Rust toolchain plus WebKit2GTK (see tauri.app/start/prerequisites)
npm run tauri:dev
```

To trace a YouTube import step by step (resolution, metadata, format choice,
download progress, staged files), run the CLI debugger:

```bash
npm run debug:youtube -- 'https://www.youtube.com/watch?v=oaWEdtlDsXw'
```

It runs the same `ytdown` engine as the Tauri app and prints every step.

In `npm run tauri:dev`, renderer logs are mirrored to the terminal by a
`debug_log` command (prefixed with `[webview]`), and the Rust backend writes its
own `[youtube]` progress lines there too.

**Current status:** the Tauri shell, frameless window (drag from the titlebar),
window controls, file dialogs, file staging, MP3/ZIP export, YouTube import,
and Google Drive sync are implemented. Tauri's YouTube import uses the Rust
[`ytdown`](https://github.com/4thel00z/ytdown) library; Electron keeps its
original JavaScript extractor. `vendor/ytdown` contains a one-line patch that
prefers the ANDROID InnerTube client (the default iOS fallback produces
403-gated URLs in some networks), wired in via Cargo's `[patch.crates-io]`.
Stem separation now runs in Rust through ONNX Runtime with the same HTDemucs
model (downloaded on first use as described above) and all available CPU cores.
Auto-update is still a placeholder
(command `check_for_updates` reports `portable`) pending phase 5; until then,
use the releases page linked in the app for manual downloads.

Google Drive uses the same installed-app PKCE flow as Electron. Set
`GOOGLE_CLIENT_ID` (and optionally `GOOGLE_CLIENT_SECRET` for confidential
clients) in the environment before `npm run tauri:dev` or `npm run tauri build`
to configure sign-in. The flow opens the system browser and completes on a
loopback redirect. Tokens stay in the main process in a private file under the
app data directory (owner-only permissions on Unix); unlike Electron, the Tauri
build does not use an OS keychain.

## Building

Run the type check and production build:

```bash
npm run build
```

Create a distributable package:

| Platform | Command | Output |
| --- | --- | --- |
| Linux | `make linux` | AppImage in `release/` |
| Windows | `make windows` | Portable executable in `release/` |
| Linux (Flatpak) | `make flatpak` | Flatpak bundle in `release/` |
| Both | `make packages` | Linux AppImage, Flatpak, and Windows packages |

The equivalent npm commands are `npm run package:linux`, `npm run package:flatpak`, and `npm run package:windows`.

To build the Tauri AppImage instead (Rust toolchain required):

```bash
npm run tauri build -- --bundles appimage
```

The AppImage is written to `src-tauri/target/release/bundle/appimage/`.

## Usage

1. Select **Import Audio** and choose a WAV, FLAC, or MP3 file.
2. Wait for separation to complete; the generated stems are added to the song library.
3. Select the song to open its tracks in the timeline.
4. Use **M** and **S** on each track to mute or solo it, adjust its volume and pan, and drag over a waveform to create a loop.

## Technology

- Electron, React, and Vite
- ONNX Runtime (Node.js in Electron, `ort` in Tauri) for local model inference
- HTDemucs six-stem ONNX model, fetched on demand from a pinned, checksummed source
- Web Audio API transport and mixing controls
