/* ==========================================================================
   Ramses Studio — Landing Page Interactivity
   - Faithful interactive Ramses Studio DAW replica:
     * Sidebar song library switcher
     * 6-stem crisp canvas waveforms (matches TrackLane.tsx palette)
     * Working Mute, Solo, Volume, Stereo Pan, Master Volume, Stop, Restart
     * Drag-on-waveform to set a custom loop region + click to seek
     * Opt-in Web Audio API 6-stem practice groove
   - Live desktop theme switcher (6 built-in themes)
   - OS-aware download CTA & live GitHub Releases API resolution
   ========================================================================== */

(() => {
  'use strict'

  const REPO = 'rramirezacosta/ramses-studio'
  const FALLBACK_VERSION = 'v2.1.0'
  const FALLBACK_ASSETS = {
    'win-exe':
      'https://github.com/rramirezacosta/ramses-studio/releases/download/v2.1.0/Ramses%20Studio_2.1.0_x64-setup.exe',
    'win-zip': `https://github.com/${REPO}/releases/latest`,
    'linux-appimage':
      'https://github.com/rramirezacosta/ramses-studio/releases/download/v2.1.0/Ramses.Studio-2.1.0-linux-x86_64.AppImage',
    'linux-flatpak': `https://github.com/${REPO}/releases/latest`,
    'linux-rpm': `https://github.com/${REPO}/releases/latest`,
  }

  /* ---- 1. Scroll reveal ---- */
  const revealObserver = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          entry.target.classList.add('visible')
          revealObserver.unobserve(entry.target)
        }
      }
    },
    { threshold: 0.12 },
  )
  document.querySelectorAll('.reveal').forEach((el) => revealObserver.observe(el))

  /* ---- 2. Theme switcher (mirrors desktop app themes) ---- */
  const themeSwatches = document.querySelectorAll('[data-theme-choice]')
  themeSwatches.forEach((btn) => {
    btn.addEventListener('click', () => {
      const theme = btn.getAttribute('data-theme-choice')
      if (!theme) return
      document.documentElement.setAttribute('data-theme', theme)
      themeSwatches.forEach((s) =>
        s.setAttribute('aria-pressed', String(s === btn)),
      )
    })
  })

  /* ---- 3. Preview view tabs (Interactive App vs Desktop Screenshot) ---- */
  const tabs = [
    { tab: document.getElementById('tab-interactive'), panel: document.getElementById('panel-interactive') },
    { tab: document.getElementById('tab-screenshot'), panel: document.getElementById('panel-screenshot') },
  ]

  tabs.forEach(({ tab, panel }) => {
    if (!tab || !panel) return
    tab.addEventListener('click', () => {
      tabs.forEach((item) => {
        const active = item.tab === tab
        item.tab?.setAttribute('aria-selected', String(active))
        if (item.panel) item.panel.hidden = !active
      })
      if (tab.id === 'tab-interactive') {
        requestAnimationFrame(drawAllWaveforms)
      }
    })
  })

  /* ---- 4. Faithful Ramses Studio Interactive DAW Replica ---- */
  // Exact 6-stem waveform colors from src/components/daw/TrackLane.tsx
  const STEMS = [
    {
      id: 'bass',
      label: 'Bass',
      color: '#7dd3fc',
      seed: 11,
      vol: 0.85,
      icon: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>',
    },
    {
      id: 'drums',
      label: 'Drums',
      color: '#c4b5fd',
      seed: 23,
      vol: 0.9,
      icon: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><ellipse cx="12" cy="9" rx="9" ry="4"/><path d="M3 9v6c0 2.2 4 4 9 4s9-1.8 9-4V9"/><path d="M9 13v6"/><path d="M15 13v6"/></svg>',
    },
    {
      id: 'guitar',
      label: 'Guitar',
      color: '#f9a8d4',
      seed: 37,
      vol: 0.82,
      icon: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m14.5 9.5 6-6"/><path d="M18 3h3v3"/><path d="M9.5 14.5 6 18"/><circle cx="8" cy="16" r="5"/></svg>',
    },
    {
      id: 'other',
      label: 'Other',
      color: '#86efac',
      seed: 89,
      vol: 0.65,
      icon: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 12h3l2-6 4 12 3-8 2 2h6"/></svg>',
    },
    {
      id: 'vocals',
      label: 'Vocals',
      color: '#fcd34d',
      seed: 71,
      vol: 0.8,
      icon: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z"/><path d="M19 10v1a7 7 0 0 1-14 0v-1"/><line x1="12" y1="18" x2="12" y2="22"/></svg>',
    },
    {
      id: 'piano',
      label: 'Piano',
      color: '#fb923c',
      seed: 53,
      vol: 0.72,
      icon: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 4v9"/><path d="M11 4v9"/><path d="M15 4v9"/><path d="M19 13H3"/></svg>',
    },
  ]

  const DEMO_SONGS = [
    {
      id: 'midnight',
      title: 'Midnight Groove',
      artist: 'Session Demo',
      header: 'SESSION DEMO — MIDNIGHT GROOVE',
      durationSec: 172,
      bpm: 112,
      seedOffset: 0,
      coverBg: 'linear-gradient(135deg, #7c5cff, #38bdf8)',
      initials: 'MG',
      bass: [73.42, 0, 73.42, 87.31, 98.0, 0, 87.31, 0, 65.41, 0, 65.41, 73.42, 82.41, 0, 73.42, 0],
      guitar: [0, 293.66, 0, 349.23, 0, 440.0, 0, 349.23, 0, 261.63, 0, 329.63, 0, 392.0, 0, 329.63],
      vocals: [587.33, 0, 0, 523.25, 440.0, 0, 523.25, 0, 587.33, 0, 659.25, 0, 587.33, 0, 440.0, 0],
    },
    {
      id: 'velvet',
      title: 'Velvet Haze',
      artist: 'Studio Jam',
      header: 'STUDIO JAM — VELVET HAZE',
      durationSec: 214,
      bpm: 104,
      seedOffset: 17,
      coverBg: 'linear-gradient(135deg, #ec4899, #f59e0b)',
      initials: 'VH',
      bass: [82.41, 0, 82.41, 98.0, 110.0, 0, 98.0, 82.41, 73.42, 0, 73.42, 82.41, 98.0, 0, 82.41, 0],
      guitar: [0, 329.63, 392.0, 0, 493.88, 0, 392.0, 0, 0, 293.66, 329.63, 0, 392.0, 0, 329.63, 0],
      vocals: [659.25, 0, 587.33, 0, 493.88, 0, 587.33, 0, 659.25, 0, 783.99, 0, 659.25, 0, 493.88, 0],
    },
    {
      id: 'neon',
      title: 'Neon Drive',
      artist: 'Rehearsal Take',
      header: 'REHEARSAL TAKE — NEON DRIVE',
      durationSec: 196,
      bpm: 120,
      seedOffset: 41,
      coverBg: 'linear-gradient(135deg, #10b981, #06b6d4)',
      initials: 'ND',
      bass: [65.41, 65.41, 0, 73.42, 82.41, 0, 98.0, 0, 55.0, 55.0, 0, 65.41, 73.42, 0, 65.41, 0],
      guitar: [0, 261.63, 0, 329.63, 0, 392.0, 0, 329.63, 0, 220.0, 0, 261.63, 0, 329.63, 0, 261.63],
      vocals: [523.25, 0, 0, 493.88, 392.0, 0, 440.0, 0, 523.25, 0, 587.33, 0, 523.25, 0, 392.0, 0],
    },
    {
      id: 'amber',
      title: 'Amber Skies',
      artist: 'Acoustic Trio',
      header: 'ACOUSTIC TRIO — AMBER SKIES',
      durationSec: 185,
      bpm: 96,
      seedOffset: 63,
      coverBg: 'linear-gradient(135deg, #f97316, #a855f7)',
      initials: 'AS',
      bass: [110.0, 0, 0, 98.0, 82.41, 0, 98.0, 0, 87.31, 0, 0, 82.41, 73.42, 0, 82.41, 0],
      guitar: [0, 440.0, 0, 392.0, 0, 329.63, 0, 392.0, 0, 349.23, 0, 329.63, 0, 293.66, 0, 329.63],
      vocals: [440.0, 0, 523.25, 0, 587.33, 0, 523.25, 0, 440.0, 0, 392.0, 0, 440.0, 0, 329.63, 0],
    },
  ]

  const state = {
    songIndex: 0,
    playing: false,
    loop: true,
    progress: 0.36,
    loopStart: 0.32,
    loopEnd: 0.64,
    masterVolume: 0.8,
    stems: Object.fromEntries(
      STEMS.map((s) => [s.id, { muted: false, solo: false, volume: s.vol, pan: 0 }]),
    ),
  }

  const songListEl = document.getElementById('demo-song-list')
  const activeSongEl = document.getElementById('demo-active-song')
  const tracksRoot = document.getElementById('daw-tracks')
  const playheadEl = document.getElementById('playhead')
  const loopRegionEl = document.getElementById('loop-region')
  const playBtn = document.getElementById('demo-play-btn')
  const playIcon = document.getElementById('demo-play-icon')
  const stopBtn = document.getElementById('demo-stop-btn')
  const restartBtn = document.getElementById('demo-restart-btn')
  const loopBtn = document.getElementById('demo-loop-btn')
  const loopReadoutEl = document.getElementById('demo-loop-readout')
  const timecodeEl = document.getElementById('demo-timecode')
  const seekSlider = document.getElementById('demo-seek')
  const masterSlider = document.getElementById('demo-master-slider')
  const exportBtn = document.getElementById('demo-export-btn')
  const importBtn = document.getElementById('demo-import-btn')
  const toastEl = document.getElementById('demo-toast')

  const canvases = new Map()
  let toastTimer = null

  function currentSong() {
    return DEMO_SONGS[state.songIndex]
  }

  function showToast(msg) {
    if (!toastEl) return
    toastEl.textContent = msg
    toastEl.hidden = false
    if (toastTimer) clearTimeout(toastTimer)
    toastTimer = window.setTimeout(() => {
      toastEl.hidden = true
    }, 2600)
  }

  function pseudoRand(seed) {
    const x = Math.sin(seed) * 10000
    return x - Math.floor(x)
  }

  function isStemAudible(id) {
    const anySolo = Object.values(state.stems).some((s) => s.solo)
    const st = state.stems[id]
    if (st.muted) return false
    if (anySolo && !st.solo) return false
    return true
  }

  function formatTime(sec) {
    const m = Math.floor(sec / 60)
    const s = Math.floor(sec % 60)
    return `${m}:${String(s).padStart(2, '0')}`
  }

  function renderSongList() {
    if (!songListEl) return
    songListEl.innerHTML = ''
    DEMO_SONGS.forEach((song, idx) => {
      const li = document.createElement('li')
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'demo-song-item'
      btn.setAttribute('role', 'option')
      btn.setAttribute('aria-selected', String(idx === state.songIndex))
      btn.innerHTML = `
        <span class="demo-song-cover" style="background: ${song.coverBg}" aria-hidden="true">${song.initials}</span>
        <span class="demo-song-meta">
          <b>${song.title}</b>
          <small>${song.artist}</small>
        </span>
      `
      btn.addEventListener('click', () => {
        if (state.songIndex === idx) return
        state.songIndex = idx
        state.progress = state.loop ? state.loopStart : 0
        renderSongList()
        if (activeSongEl) activeSongEl.textContent = song.header
        drawAllWaveforms()
        updateLoopUI()
        updatePlayheadUI()
        if (state.playing) {
          restartStepInterval()
        }
      })
      li.appendChild(btn)
      songListEl.appendChild(li)
    })
    if (activeSongEl) activeSongEl.textContent = currentSong().header
  }

  /* ---- Crisp Canvas Waveform Renderer (mirrors WaveformDisplay.tsx) ---- */
  function drawWaveform(stem, canvas) {
    const rect = canvas.getBoundingClientRect()
    const w = Math.max(120, Math.floor(rect.width))
    const h = Math.max(48, Math.floor(rect.height))
    const dpr = Math.min(window.devicePixelRatio || 1, 2)

    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr)
      canvas.height = Math.floor(h * dpr)
    }

    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, w, h)

    const midY = h / 2
    const seedBase = (stem.seed + currentSong().seedOffset) * 13.7

    // Center baseline (exact subtle horizontal line from desktop app)
    ctx.strokeStyle = stem.color
    ctx.globalAlpha = 0.55
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.moveTo(0, midY)
    ctx.lineTo(w, midY)
    ctx.stroke()

    // High-density symmetric vertical peaks
    ctx.fillStyle = stem.color
    ctx.globalAlpha = 0.92
    const step = 2.5
    const count = Math.floor(w / step)
    for (let i = 0; i < count; i++) {
      const t = i / count
      // Musical phrase sections (intro silence, verse, chorus, breakdown, outro)
      let env = 0.35 + 0.55 * Math.abs(Math.sin(t * Math.PI * 3.2 + stem.seed))
      if (stem.id === 'other') {
        env = t > 0.72 || (t > 0.25 && t < 0.38) ? 0.65 : 0.04
      } else if (stem.id === 'vocals') {
        env = t < 0.12 || t > 0.92 ? 0.03 : Math.sin(t * Math.PI * 5) > -0.2 ? 0.75 : 0.08
      } else if (stem.id === 'bass') {
        env = t < 0.06 ? 0.04 : 0.68 * (0.5 + 0.5 * Math.sin(t * Math.PI * 6))
      } else if (stem.id === 'drums') {
        env = t < 0.03 ? 0.1 : 0.85
      }

      const transient = pseudoRand(seedBase + i * 1.91)
      const amp = Math.min(1, env * (0.25 + 0.85 * transient * transient))
      const peakH = Math.max(1, amp * (h * 0.44))
      if (peakH > 1.2) {
        ctx.fillRect(i * step, midY - peakH, 1.5, peakH * 2)
      }
    }
    ctx.globalAlpha = 1
  }

  function drawAllWaveforms() {
    STEMS.forEach((stem) => {
      const canvas = canvases.get(stem.id)
      if (canvas) drawWaveform(stem, canvas)
    })
  }

  /* ---- Render 6 authentic track lanes ---- */
  function renderTracks() {
    if (!tracksRoot) return
    const overlay = tracksRoot.querySelector('.timeline-overlay')

    STEMS.forEach((stem) => {
      const row = document.createElement('div')
      row.className = 'daw-track'
      row.dataset.stem = stem.id
      row.style.setProperty('--track-color', stem.color)

      const controls = document.createElement('div')
      controls.className = 'track-controls'
      controls.innerHTML = `
        <div class="track-head">
          <span class="track-name" title="${stem.label}">
            <span class="track-grip" aria-hidden="true">⋮⋮</span>
            <span class="track-stem-icon" aria-hidden="true">${stem.icon}</span>
            ${stem.label}
          </span>
          <div class="track-btns">
            <button type="button" class="ms-btn" data-role="mute" aria-pressed="false" aria-label="Mute ${stem.label}">M</button>
            <button type="button" class="ms-btn" data-role="solo" aria-pressed="false" aria-label="Solo ${stem.label}">S</button>
          </div>
        </div>
        <div class="track-slider-row">
          <span>VOL</span>
          <input class="track-slider" data-role="vol" type="range" min="0" max="100" value="${Math.round(stem.vol * 100)}" aria-label="${stem.label} volume" />
        </div>
        <div class="track-slider-row">
          <span>PAN</span>
          <input class="track-slider" data-role="pan" type="range" min="-100" max="100" value="0" aria-label="${stem.label} pan" />
        </div>
      `

      const lane = document.createElement('div')
      lane.className = 'track-lane'
      const canvas = document.createElement('canvas')
      canvas.className = 'waveform-canvas'
      lane.appendChild(canvas)
      canvases.set(stem.id, canvas)

      // Drag on waveform to create a loop range, or click to seek
      let dragging = false
      let dragAnchor = 0

      const ratioFromEvent = (e) => {
        const rect = lane.getBoundingClientRect()
        return Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))
      }

      lane.addEventListener('pointerdown', (e) => {
        dragging = true
        dragAnchor = ratioFromEvent(e)
        lane.setPointerCapture(e.pointerId)
      })

      lane.addEventListener('pointermove', (e) => {
        if (!dragging) return
        const cur = ratioFromEvent(e)
        const min = Math.min(dragAnchor, cur)
        const max = Math.max(dragAnchor, cur)
        if (max - min > 0.03) {
          state.loop = true
          state.loopStart = min
          state.loopEnd = max
          updateLoopUI()
        }
      })

      lane.addEventListener('pointerup', (e) => {
        if (!dragging) return
        dragging = false
        const cur = ratioFromEvent(e)
        if (Math.abs(cur - dragAnchor) <= 0.015) {
          state.progress = cur
          updatePlayheadUI()
        } else {
          state.progress = state.loopStart
          updatePlayheadUI()
        }
      })

      // Wire Mute / Solo / Vol / Pan
      controls.querySelector('[data-role="mute"]')?.addEventListener('click', () => {
        state.stems[stem.id].muted = !state.stems[stem.id].muted
        syncTrackStates()
      })

      controls.querySelector('[data-role="solo"]')?.addEventListener('click', () => {
        state.stems[stem.id].solo = !state.stems[stem.id].solo
        syncTrackStates()
      })

      controls.querySelector('[data-role="vol"]')?.addEventListener('input', (e) => {
        state.stems[stem.id].volume = Number(e.target.value) / 100
        syncAudioNodes()
      })

      controls.querySelector('[data-role="pan"]')?.addEventListener('input', (e) => {
        state.stems[stem.id].pan = Number(e.target.value) / 100
        syncAudioNodes()
      })

      row.appendChild(controls)
      row.appendChild(lane)
      tracksRoot.insertBefore(row, overlay)
    })
  }

  function syncTrackStates() {
    tracksRoot?.querySelectorAll('.daw-track').forEach((row) => {
      const id = row.dataset.stem
      if (!id) return
      const st = state.stems[id]
      const audible = isStemAudible(id)
      row.classList.toggle('is-muted', !audible)
      row.querySelector('[data-role="mute"]')?.setAttribute('aria-pressed', String(st.muted))
      row.querySelector('[data-role="solo"]')?.setAttribute('aria-pressed', String(st.solo))
    })
    syncAudioNodes()
  }

  function updateLoopUI() {
    if (loopRegionEl) {
      loopRegionEl.style.left = `${(state.loopStart * 100).toFixed(2)}%`
      loopRegionEl.style.width = `${((state.loopEnd - state.loopStart) * 100).toFixed(2)}%`
      loopRegionEl.classList.toggle('is-off', !state.loop)
    }
    if (loopBtn) {
      loopBtn.setAttribute('aria-pressed', String(state.loop))
      loopBtn.classList.toggle('active', state.loop)
    }
    if (loopReadoutEl) {
      const dur = currentSong().durationSec
      loopReadoutEl.textContent = `LOOP ${formatTime(state.loopStart * dur)}–${formatTime(state.loopEnd * dur)}`
      loopReadoutEl.style.opacity = state.loop ? '1' : '0.45'
    }
  }

  function updatePlayheadUI() {
    const dur = currentSong().durationSec
    if (playheadEl) {
      playheadEl.style.left = `${(state.progress * 100).toFixed(2)}%`
    }
    if (timecodeEl) {
      timecodeEl.innerHTML = `${formatTime(state.progress * dur)} <span>/ ${formatTime(dur)}</span>`
    }
    if (seekSlider) {
      seekSlider.value = String(Math.round(state.progress * 1000))
    }
  }

  /* ---- Lightweight Web Audio 6-stem demo groove (opt-in on Play) ---- */
  let audioCtx = null
  let masterGain = null
  const stemGains = {}
  const stemPanners = {}
  let stepTimer = null
  let stepIndex = 0

  function ensureAudio() {
    if (audioCtx) return
    const Ctx = window.AudioContext || window.webkitAudioContext
    if (!Ctx) return
    audioCtx = new Ctx()
    masterGain = audioCtx.createGain()
    masterGain.gain.value = state.masterVolume * 0.34
    masterGain.connect(audioCtx.destination)

    STEMS.forEach((s) => {
      const g = audioCtx.createGain()
      g.gain.value = state.stems[s.id].volume
      if (typeof audioCtx.createStereoPanner === 'function') {
        const panner = audioCtx.createStereoPanner()
        panner.pan.value = state.stems[s.id].pan
        g.connect(panner)
        panner.connect(masterGain)
        stemPanners[s.id] = panner
      } else {
        g.connect(masterGain)
      }
      stemGains[s.id] = g
    })
    syncAudioNodes()
  }

  function syncAudioNodes() {
    if (!audioCtx) return
    const now = audioCtx.currentTime
    if (masterGain) {
      masterGain.gain.setTargetAtTime(state.masterVolume * 0.34, now, 0.02)
    }
    STEMS.forEach((s) => {
      const g = stemGains[s.id]
      if (g) {
        const target = isStemAudible(s.id) ? state.stems[s.id].volume : 0
        g.gain.setTargetAtTime(target, now, 0.02)
      }
      const p = stemPanners[s.id]
      if (p) {
        p.pan.setTargetAtTime(state.stems[s.id].pan, now, 0.02)
      }
    })
  }

  function playTone(stemId, freq, type, duration, peak, time) {
    if (!audioCtx || !stemGains[stemId]) return
    const osc = audioCtx.createOscillator()
    const env = audioCtx.createGain()
    osc.type = type
    osc.frequency.setValueAtTime(freq, time)
    env.gain.setValueAtTime(0.0001, time)
    env.gain.exponentialRampToValueAtTime(peak, time + 0.012)
    env.gain.exponentialRampToValueAtTime(0.0001, time + duration)
    osc.connect(env)
    env.connect(stemGains[stemId])
    osc.start(time)
    osc.stop(time + duration + 0.02)
  }

  function playKick(time) {
    if (!audioCtx || !stemGains.drums) return
    const osc = audioCtx.createOscillator()
    const env = audioCtx.createGain()
    osc.frequency.setValueAtTime(140, time)
    osc.frequency.exponentialRampToValueAtTime(42, time + 0.12)
    env.gain.setValueAtTime(0.7, time)
    env.gain.exponentialRampToValueAtTime(0.001, time + 0.18)
    osc.connect(env)
    env.connect(stemGains.drums)
    osc.start(time)
    osc.stop(time + 0.2)
  }

  function playHat(time, accent) {
    if (!audioCtx || !stemGains.drums) return
    const bufferSize = Math.floor(audioCtx.sampleRate * 0.04)
    const buffer = audioCtx.createBuffer(1, bufferSize, audioCtx.sampleRate)
    const data = buffer.getChannelData(0)
    for (let i = 0; i < bufferSize; i++) data[i] = Math.random() * 2 - 1
    const src = audioCtx.createBufferSource()
    src.buffer = buffer
    const hp = audioCtx.createBiquadFilter()
    hp.type = 'highpass'
    hp.frequency.value = 6500
    const env = audioCtx.createGain()
    env.gain.setValueAtTime(accent ? 0.2 : 0.09, time)
    env.gain.exponentialRampToValueAtTime(0.001, time + 0.04)
    src.connect(hp)
    hp.connect(env)
    env.connect(stemGains.drums)
    src.start(time)
  }

  function triggerStep() {
    if (!audioCtx || !state.playing) return
    const song = currentSong()
    const t = audioCtx.currentTime + 0.01
    const s = stepIndex % 16

    if (s % 4 === 0) playKick(t)
    if (s % 2 === 1) playHat(t, s === 4 || s === 12)
    if (song.bass[s]) playTone('bass', song.bass[s], 'triangle', 0.24, 0.45, t)
    if (song.guitar[s]) playTone('guitar', song.guitar[s], 'sawtooth', 0.14, 0.13, t)

    if (s === 0 || s === 8) {
      const root = song.bass[s] ? song.bass[s] * 4 : 293.66
      playTone('piano', root, 'sine', 0.55, 0.15, t)
      playTone('piano', root * 1.2, 'sine', 0.55, 0.13, t)
      playTone('piano', root * 1.5, 'sine', 0.55, 0.11, t)
    }

    if (song.vocals[s]) playTone('vocals', song.vocals[s], 'sine', 0.28, 0.17, t)
    if (s === 0) playTone('other', 880, 'sine', 0.9, 0.08, t)

    stepIndex = (stepIndex + 1) % 16
  }

  function restartStepInterval() {
    if (stepTimer) clearInterval(stepTimer)
    const stepMs = Math.round((60 / currentSong().bpm / 4) * 1000)
    stepTimer = window.setInterval(triggerStep, stepMs)
  }

  let rafId = null
  let lastTs = 0

  function animatePlayhead(ts) {
    if (!state.playing) return
    if (!lastTs) lastTs = ts
    const dt = (ts - lastTs) / 1000
    lastTs = ts

    state.progress += dt / 36
    if (state.loop) {
      if (state.progress >= state.loopEnd || state.progress < state.loopStart) {
        state.progress = state.loopStart
      }
    } else if (state.progress >= 1) {
      state.progress = 0
    }

    updatePlayheadUI()
    rafId = requestAnimationFrame(animatePlayhead)
  }

  function setPlaying(next) {
    state.playing = next
    playBtn?.setAttribute('aria-pressed', String(next))
    if (playIcon) {
      playIcon.innerHTML = next
        ? '<rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/>'
        : '<polygon points="7 4 20 12 7 20 7 4"/>'
    }

    if (next) {
      ensureAudio()
      if (audioCtx && audioCtx.state === 'suspended') {
        audioCtx.resume().catch(() => {})
      }
      lastTs = 0
      rafId = requestAnimationFrame(animatePlayhead)
      triggerStep()
      restartStepInterval()
    } else {
      if (rafId) cancelAnimationFrame(rafId)
      if (stepTimer) clearInterval(stepTimer)
      rafId = null
      stepTimer = null
    }
  }

  playBtn?.addEventListener('click', () => setPlaying(!state.playing))

  stopBtn?.addEventListener('click', () => {
    setPlaying(false)
    state.progress = state.loop ? state.loopStart : 0
    updatePlayheadUI()
  })

  restartBtn?.addEventListener('click', () => {
    state.progress = 0
    updatePlayheadUI()
  })

  loopBtn?.addEventListener('click', () => {
    state.loop = !state.loop
    updateLoopUI()
  })

  seekSlider?.addEventListener('input', (e) => {
    state.progress = Number(e.target.value) / 1000
    updatePlayheadUI()
  })

  masterSlider?.addEventListener('input', (e) => {
    state.masterVolume = Number(e.target.value) / 100
    syncAudioNodes()
  })

  exportBtn?.addEventListener('click', () => {
    showToast('In the desktop app, Export Mix saves your custom stem balance straight to MP3.')
  })

  importBtn?.addEventListener('click', () => {
    showToast('Drop WAV, FLAC, MP3 files or paste a YouTube URL in the desktop app.')
  })

  renderSongList()
  renderTracks()
  syncTrackStates()
  updateLoopUI()
  updatePlayheadUI()
  requestAnimationFrame(drawAllWaveforms)
  window.addEventListener('resize', drawAllWaveforms)

  /* ---- 5. OS-aware Download Button & Live GitHub Releases Lookup ---- */
  const OS_META = {
    windows: {
      name: 'Windows',
      assetKey: 'win-exe',
      otherKey: 'linux-appimage',
      otherName: 'Linux (.AppImage)',
      icon: '<path d="M3 5.5 10.5 4.4v7.1H3zm8.5-1.2L21 3v8.5h-9.5zM3 12.5h7.5v7.1L3 18.5zm8.5 0H21V21l-9.5-1.3z"/>',
    },
    linux: {
      name: 'Linux',
      assetKey: 'linux-appimage',
      otherKey: 'win-exe',
      otherName: 'Windows (.exe)',
      icon: '<path d="M12.9 2.5c1 0 1.9.5 2.4 1.5.5.9.8 2 .9 3.2 0 .5.4 1 .8 1.6 1 1.4 2.2 3.1 2.4 5.3.1 1.3-.2 2.3-.8 2.9.3.4.5 1 .3 1.6-.1.5-.5.8-1 .9-.5.1-1 0-1.5-.1-.8-.2-1.6-.4-2.4-.2-.6.1-1.2.2-1.9.2s-1.3-.1-1.9-.2c-.8-.2-1.6 0-2.4.2-.5.1-1 .2-1.5.1-.5-.1-.9-.4-1-.9-.2-.6 0-1.2.3-1.6-.6-.6-.9-1.6-.8-2.9.2-2.2 1.4-3.9 2.4-5.3.4-.6.8-1.1.8-1.6.1-1.2.4-2.3.9-3.2.5-1 1.4-1.5 2.4-1.5zM9.7 12.6c-.6 0-1.1.6-1.1 1.3s.5 1.3 1.1 1.3 1.1-.6 1.1-1.3-.5-1.3-1.1-1.3zm4.6 0c-.6 0-1.1.6-1.1 1.3s.5 1.3 1.1 1.3 1.1-.6 1.1-1.3-.5-1.3-1.1-1.3z"/>',
    },
  }

  function detectOS() {
    const ua = navigator.userAgent || ''
    const platform =
      (navigator.userAgentData && navigator.userAgentData.platform) ||
      navigator.platform ||
      ''
    if (/Win/i.test(ua) || /Win/i.test(platform)) return 'windows'
    if (/Linux|X11|CrOS/i.test(ua) || /Linux/i.test(platform)) return 'linux'
    return null
  }

  const detectedOS = detectOS()

  function applyReleaseData(tagName, assetsMap) {
    const versionText = document.getElementById('version-text')
    const releaseTagLabel = document.getElementById('release-tag-label')
    const demoAppVersion = document.getElementById('demo-app-version')
    if (versionText && tagName) {
      versionText.textContent = `${tagName} · Free & Open Source`
    }
    if (releaseTagLabel && tagName) {
      releaseTagLabel.textContent = tagName
    }
    if (demoAppVersion && tagName) {
      demoAppVersion.textContent = tagName
    }

    Object.entries(assetsMap).forEach(([key, url]) => {
      if (!url) return
      document.querySelectorAll(`[data-asset="${key}"]`).forEach((el) => {
        el.setAttribute('href', url)
      })
    })

    const btn = document.getElementById('download-btn')
    const label = document.getElementById('download-label')
    const graphic = document.getElementById('os-icon-graphic')
    const hint = document.getElementById('download-hint')

    if (graphic) {
      graphic.innerHTML =
        '<path d="M12 3v10.6l3.3-3.3 1.4 1.4L12 16.4l-4.7-4.7 1.4-1.4 3.3 3.3V3h2zM5 19h14v2H5z"/>'
    }

    if (detectedOS && OS_META[detectedOS] && btn && label && graphic) {
      const meta = OS_META[detectedOS]
      btn.href = assetsMap[meta.assetKey] || FALLBACK_ASSETS[meta.assetKey]
      graphic.innerHTML = meta.icon
      btn.setAttribute('aria-label', `Download Ramses Studio for ${meta.name}`)
      label.textContent = `Download for ${meta.name}`

      const card = document.querySelector(`[data-platform-card="${detectedOS}"]`)
      const recTag = document.querySelector(`[data-rec-tag="${detectedOS}"]`)
      card?.classList.add('is-recommended')
      if (recTag) recTag.hidden = false

      if (hint) {
        const otherHref = assetsMap[meta.otherKey] || FALLBACK_ASSETS[meta.otherKey]
        hint.innerHTML = `${tagName} · Not on ${meta.name}? Grab <a href="${otherHref}">${meta.otherName}</a> or <a href="#download">all installers</a>.`
      }
    }
  }

  applyReleaseData(FALLBACK_VERSION, FALLBACK_ASSETS)

  async function fetchLatestRelease() {
    const cacheKey = 'ramses_latest_release_v1'
    try {
      const cached = sessionStorage.getItem(cacheKey)
      if (cached) {
        const parsed = JSON.parse(cached)
        if (Date.now() - parsed.ts < 10 * 60 * 1000) {
          applyReleaseData(parsed.tag, parsed.assets)
          return
        }
      }

      const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
        headers: { Accept: 'application/vnd.github+json' },
      })
      if (!res.ok) return
      const data = await res.json()
      const assets = Array.isArray(data.assets) ? data.assets : []

      const findAsset = (re) =>
        assets.find((a) => re.test(a.name))?.browser_download_url

      const resolved = {
        'win-exe': findAsset(/\.exe$/i) || FALLBACK_ASSETS['win-exe'],
        'win-zip': findAsset(/\.zip$/i) || data.html_url || FALLBACK_ASSETS['win-zip'],
        'linux-appimage': findAsset(/\.AppImage$/i) || FALLBACK_ASSETS['linux-appimage'],
        'linux-flatpak': findAsset(/\.flatpak$/i) || data.html_url || FALLBACK_ASSETS['linux-flatpak'],
        'linux-rpm': findAsset(/\.rpm$/i) || data.html_url || FALLBACK_ASSETS['linux-rpm'],
      }
      const tag = data.tag_name || FALLBACK_VERSION
      applyReleaseData(tag, resolved)
      sessionStorage.setItem(
        cacheKey,
        JSON.stringify({ ts: Date.now(), tag, assets: resolved }),
      )
    } catch {
      // Offline or rate-limited — fallback is already active
    }
  }

  fetchLatestRelease()
})()
