# Ramses Studio

<p align="center">
  <img src="build/icons/app_512.png" alt="Ramses Studio icon" width="160">
</p>

Ramses Studio is a desktop practice tool for musicians. Import a WAV, FLAC, or MP3 recording and the app uses local ONNX Runtime inference to separate it into individual stems. Load a song into the DAW-style timeline to mute, solo, pan, adjust levels, seek, and loop sections while practicing.

The application runs entirely on the desktop: songs and generated WAV stems remain on the local machine. The six-stem HTDemucs model separates drums, bass, other, vocals, guitar, and piano; it is downloaded once on first import and cached locally.

![Ramses Studio application](build/screenshots/screenshot.png)

## Requirements

- Node.js 20 or newer and npm
- Rust toolchain (see [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/))
- Linux: WebKit2GTK and the other Tauri system dependencies
- An internet connection on first import (to fetch the separation model)

## Getting started

```bash
git clone git@github.com:rramirezacosta/ramses-studio.git
cd ramses-studio
npm install
npm run dev
```

`npm run dev` starts Vite and the Tauri window. YouTube audio is resolved and
downloaded by the Rust `ytdown` engine; no external extractor or ffmpeg binary
is required. Audio decoding uses the native Web Audio API, MP3 encoding uses a
JavaScript LAME worker, and cover art is generated with the Canvas API.

## Model source and license

Ramses Studio does not redistribute the model weights. On the first import the
app downloads `htdemucs_6s.onnx` from
[`StemSplitio/htdemucs-6s-onnx`](https://huggingface.co/StemSplitio/htdemucs-6s-onnx),
pinned to git revision `52c122c298c21fb0c74e7f04fe6e5d9c1f6dceef` and verified
against SHA-256 `48f8e84945579f8ab340e083339e9221e03785dbe733a52c388200b6d3ca779a`
before it is cached in a local app cache directory. Progress is shown in the
import status; subsequent imports use the cached copy. On startup — and again
on import if the model is still missing — a consent popup appears before any
transfer, stating the download size (~246 MB), the source, and the license terms
summarized below; declining cancels the pending import.
For offline or development use, set `RAMSES_MODEL_PATH` to a local copy of the
model — no download or popup is needed in that case.

The HTDemucs architecture and code are by Rouard, Massa, and Défossez
([paper](https://arxiv.org/abs/2301.02132), [upstream](https://github.com/facebookresearch/demucs)).
The ONNX export and packaging are by StemSplit, whose model card declares the
artifact MIT-licensed. That declaration is theirs, not a grant from this
project: the original weights were said by their maintainer to be outside the
MIT license and intended for scientific use ([discussion](https://github.com/facebookresearch/demucs/issues/327)),
and the training data includes MUSDB18-HQ, which carries non-commercial terms.
Review those terms before relying on the model in a commercial context.

## Development notes

To trace a YouTube import step by step (resolution, metadata, format choice,
download progress, staged files), run the CLI debugger:

```bash
npm run debug:youtube -- 'https://www.youtube.com/watch?v=oaWEdtlDsXw'
```

It runs the same `ytdown` engine as the app and prints every step. `vendor/ytdown`
contains a patch that prefers the VISIONOS InnerTube client: without a PO token,
YouTube's ANDROID/IOS media URLs are `403 Forbidden` for ranged downloads,
while VISIONOS URLs serve the full file. It is wired in via Cargo's
`[patch.crates-io]`.

In `npm run dev`, renderer logs are mirrored to the terminal by a `debug_log`
command (prefixed with `[webview]`), and the Rust backend writes its own
`[youtube]` progress lines there too.

Google Drive uses an installed-app PKCE flow. Set `GOOGLE_CLIENT_ID` (and
optionally `GOOGLE_CLIENT_SECRET` for confidential clients) in the environment
before `npm run dev` or `npm run tauri build` to configure sign-in. The flow
opens the system browser and completes on a loopback redirect. Tokens stay in
the Rust backend in a private file under the app data directory (owner-only
permissions on Unix); the app does not use an OS keychain.

Auto-update is still a placeholder (the updater state reports `portable`);
until it is wired up, use the releases page linked in the app for manual
downloads.

## Building

Run the type check and frontend build:

```bash
npm run build
```

Create distributable bundles (written to `src-tauri/target/release/bundle/`):

| Platform | Command | Output |
| --- | --- | --- |
| Linux | `make linux` | AppImage and RPM |
| Windows | `make windows` (on a Windows host) | `Ramses Studio_2.0.2_x64-setup.exe` |
| Windows portable | `npm run package:windows:portable` (on a Windows host) | Portable ZIP |

Tauri bundles for the host OS only. On Linux or macOS, `make windows` exits with
an error instead of silently building a Linux binary. The equivalent npm
commands are `npm run package:linux` and `npm run package:windows`; CI builds
the Windows installer and portable ZIP on `windows-latest` when a `v*` tag is
pushed. The portable ZIP needs the Microsoft Edge WebView2 Runtime, which is
included with Windows 11 and most Windows 10 systems; the NSIS installer remains
available for users who prefer setup. The release workflow also attaches an
unsigned `.msix` package for later signing; Windows will not install it until it
is signed with a trusted certificate. Its publisher identity must match the
signing certificate (and the Partner Center identity for Store submission).
Tauri has no first-class Flatpak target;
the release workflow wraps the Linux Debian package with `flatpak-builder` and
attaches a `.flatpak` bundle to tagged releases.

The legacy Electron implementation is preserved on the `electron-legacy`
branch for reference and maintenance; it is no longer built by this repository.

## Usage

1. Select **Import Audio** and choose a WAV, FLAC, or MP3 file, or paste a YouTube URL.
2. Wait for separation to complete; the generated stems are added to the song library.
3. Select the song to open its tracks in the timeline.
4. Use **M** and **S** on each track to mute or solo it, adjust its volume and pan, and drag over a waveform to create a loop.

## Technology

- Tauri v2 (Rust) and React with Vite
- ONNX Runtime (`ort` crate) for local model inference
- HTDemucs six-stem ONNX model, fetched on demand from a pinned, checksummed source
- `ytdown` for YouTube resolution and downloads
- Web Audio API transport and mixing controls, LAME worker for MP3 export
- IndexedDB for the local song library; Rust PKCE client for Google Drive sync
