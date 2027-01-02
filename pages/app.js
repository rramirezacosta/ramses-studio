/* ==========================================================================
   Ramses Studio — Landing Page Interactivity
   - Interactive 6-stem DAW preview with opt-in Web Audio API synthesizer
   - Live desktop theme switcher (6 built-in themes)
   - OS-aware download CTA & live GitHub Releases API resolution
   - Scroll reveal observer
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

  /* ---- 3. Preview view tabs (Interactive Mixer vs Screenshot) ---- */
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
    })
  })

  /* ---- 4. Interactive 6-Stem DAW Preview ---- */
  const STEMS = [
    { id: 'bass', label: 'Bass', color: 'var(--stem-bass)', seed: 11, vol: 0.85 },
    { id: 'drums', label: 'Drums', color: 'var(--stem-drums)', seed: 23, vol: 0.9 },
    { id: 'guitar', label: 'Guitar', color: 'var(--stem-guitar)', seed: 37, vol: 0.8 },
    { id: 'piano', label: 'Piano', color: 'var(--stem-piano)', seed: 53, vol: 0.72 },
    { id: 'vocals', label: 'Vocals', color: 'var(--stem-vocals)', seed: 71, vol: 0.82 },
    { id: 'other', label: 'Other', color: 'var(--stem-other)', seed: 89, vol: 0.65 },
  ]

  const state = {
    playing: false,
    loop: true,
    progress: 0.28, // 0..1 across the timeline
    loopStart: 0.28,
    loopEnd: 0.62,
    durationSec: 172, // 2:52
    stems: Object.fromEntries(
      STEMS.map((s) => [s.id, { muted: false, solo: false, volume: s.vol }]),
    ),
  }

  const tracksRoot = document.getElementById('daw-tracks')
  const playheadEl = document.getElementById('playhead')
  const loopRegionEl = document.getElementById('loop-region')
  const playBtn = document.getElementById('demo-play-btn')
  const playIcon = document.getElementById('demo-play-icon')
  const playLabel = document.getElementById('demo-play-label')
  const loopBtn = document.getElementById('demo-loop-btn')
  const timecodeEl = document.getElementById('demo-timecode')

  function pseudoRand(seed) {
    let x = Math.sin(seed) * 10000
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

  function renderTracks() {
    if (!tracksRoot) return
    const overlay = tracksRoot.querySelector('.timeline-overlay')

    STEMS.forEach((stem) => {
      const row = document.createElement('div')
      row.className = 'daw-track'
      row.dataset.stem = stem.id
      row.style.setProperty('--track-color', stem.color)

      // Controls column
      const controls = document.createElement('div')
      controls.className = 'track-controls'
      controls.innerHTML = `
        <div class="track-head">
          <span class="track-name"><i class="track-dot" aria-hidden="true"></i>${stem.label}</span>
          <div class="track-btns">
            <button type="button" class="ms-btn" data-role="mute" aria-pressed="false" aria-label="Mute ${stem.label}">M</button>
            <button type="button" class="ms-btn" data-role="solo" aria-pressed="false" aria-label="Solo ${stem.label}">S</button>
          </div>
        </div>
        <div class="track-slider-row">
          <span>VOL</span>
          <input class="track-slider" type="range" min="0" max="100" value="${Math.round(stem.vol * 100)}" aria-label="${stem.label} volume" />
        </div>
      `

      // Waveform lane
      const lane = document.createElement('div')
      lane.className = 'track-lane'
      const bars = document.createElement('div')
      bars.className = 'wave-bars'
      const barCount = 56
      for (let i = 0; i < barCount; i++) {
        const bar = document.createElement('span')
        // Create musical phrasing envelopes per stem
        const phrase = Math.sin((i / barCount) * Math.PI * (2 + (stem.seed % 3))) * 0.4 + 0.6
        const noise = pseudoRand(stem.seed * 100 + i * 7.3)
        const h = Math.max(12, Math.round((0.18 + phrase * noise * 0.82) * 100))
        bar.style.height = `${h}%`
        bars.appendChild(bar)
      }
      lane.appendChild(bars)

      // Seek by clicking on waveform lane
      lane.addEventListener('click', (e) => {
        const rect = lane.getBoundingClientRect()
        const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))
        state.progress = ratio
        updatePlayheadUI()
      })

      // Wire Mute / Solo / Volume
      const muteBtn = controls.querySelector('[data-role="mute"]')
      const soloBtn = controls.querySelector('[data-role="solo"]')
      const slider = controls.querySelector('.track-slider')

      muteBtn?.addEventListener('click', () => {
        state.stems[stem.id].muted = !state.stems[stem.id].muted
        syncTrackStates()
      })

      soloBtn?.addEventListener('click', () => {
        state.stems[stem.id].solo = !state.stems[stem.id].solo
        syncTrackStates()
      })

      slider?.addEventListener('input', (e) => {
        state.stems[stem.id].volume = Number(e.target.value) / 100
        syncAudioGains()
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
    syncAudioGains()
  }

  function updatePlayheadUI() {
    if (playheadEl) {
      playheadEl.style.left = `${(state.progress * 100).toFixed(2)}%`
    }
    if (timecodeEl) {
      const cur = state.progress * state.durationSec
      timecodeEl.textContent = `${formatTime(cur)} / ${formatTime(state.durationSec)}`
    }
  }

  /* ---- Lightweight Web Audio 6-stem demo groove (opt-in on Play) ---- */
  let audioCtx = null
  let masterGain = null
  const stemGains = {}
  let stepTimer = null
  let stepIndex = 0

  function ensureAudio() {
    if (audioCtx) return
    const Ctx = window.AudioContext || window.webkitAudioContext
    if (!Ctx) return
    audioCtx = new Ctx()
    masterGain = audioCtx.createGain()
    masterGain.gain.value = 0.28
    masterGain.connect(audioCtx.destination)

    STEMS.forEach((s) => {
      const g = audioCtx.createGain()
      g.gain.value = state.stems[s.id].volume
      g.connect(masterGain)
      stemGains[s.id] = g
    })
    syncAudioGains()
  }

  function syncAudioGains() {
    if (!audioCtx) return
    const now = audioCtx.currentTime
    STEMS.forEach((s) => {
      const g = stemGains[s.id]
      if (!g) return
      const target = isStemAudible(s.id) ? state.stems[s.id].volume : 0
      g.gain.setTargetAtTime(target, now, 0.02)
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

  // 16-step musical pattern in D minor (112 BPM)
  const BASS_NOTES = [73.42, 0, 73.42, 87.31, 98.0, 0, 87.31, 0, 65.41, 0, 65.41, 73.42, 82.41, 0, 73.42, 0]
  const GUITAR_NOTES = [0, 293.66, 0, 349.23, 0, 440.0, 0, 349.23, 0, 261.63, 0, 329.63, 0, 392.0, 0, 329.63]
  const VOCAL_NOTES = [587.33, 0, 0, 523.25, 440.0, 0, 523.25, 0, 587.33, 0, 659.25, 0, 587.33, 0, 440.0, 0]

  function triggerStep() {
    if (!audioCtx || !state.playing) return
    const t = audioCtx.currentTime + 0.01
    const s = stepIndex % 16

    // Drums
    if (s % 4 === 0) playKick(t)
    if (s % 2 === 1) playHat(t, s === 4 || s === 12)

    // Bass
    if (BASS_NOTES[s]) playTone('bass', BASS_NOTES[s], 'triangle', 0.24, 0.45, t)

    // Guitar
    if (GUITAR_NOTES[s]) playTone('guitar', GUITAR_NOTES[s], 'sawtooth', 0.14, 0.14, t)

    // Piano chord stab on downbeats
    if (s === 0 || s === 8) {
      const root = s === 0 ? 293.66 : 261.63
      const third = s === 0 ? 349.23 : 329.63
      const fifth = s === 0 ? 440.0 : 392.0
      playTone('piano', root, 'sine', 0.55, 0.16, t)
      playTone('piano', third, 'sine', 0.55, 0.14, t)
      playTone('piano', fifth, 'sine', 0.55, 0.12, t)
    }

    // Vocals (warm sine/triangle lead)
    if (VOCAL_NOTES[s]) playTone('vocals', VOCAL_NOTES[s], 'sine', 0.28, 0.18, t)

    // Other (subtle atmospheric shimmer on bar start)
    if (s === 0) {
      playTone('other', 880, 'sine', 0.9, 0.08, t)
    }

    stepIndex = (stepIndex + 1) % 16
  }

  let rafId = null
  let lastTs = 0

  function animatePlayhead(ts) {
    if (!state.playing) return
    if (!lastTs) lastTs = ts
    const dt = (ts - lastTs) / 1000
    lastTs = ts

    state.progress += dt / 36 // smooth visible sweep speed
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
    if (playLabel) playLabel.textContent = next ? 'Pause Demo' : 'Play Demo'
    if (playIcon) {
      playIcon.innerHTML = next
        ? '<rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/>'
        : '<polygon points="6 4 20 12 6 20 6 4"/>'
    }

    if (next) {
      ensureAudio()
      if (audioCtx && audioCtx.state === 'suspended') {
        audioCtx.resume().catch(() => {})
      }
      lastTs = 0
      rafId = requestAnimationFrame(animatePlayhead)
      // 112 BPM sixteenth notes (~134 ms)
      triggerStep()
      stepTimer = window.setInterval(triggerStep, 134)
    } else {
      if (rafId) cancelAnimationFrame(rafId)
      if (stepTimer) clearInterval(stepTimer)
      rafId = null
      stepTimer = null
    }
  }

  playBtn?.addEventListener('click', () => setPlaying(!state.playing))

  loopBtn?.addEventListener('click', () => {
    state.loop = !state.loop
    loopBtn.setAttribute('aria-pressed', String(state.loop))
    loopRegionEl?.classList.toggle('is-off', !state.loop)
  })

  renderTracks()
  syncTrackStates()
  updatePlayheadUI()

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
    if (versionText && tagName) {
      versionText.textContent = `${tagName} · Free & Open Source`
    }
    if (releaseTagLabel && tagName) {
      releaseTagLabel.textContent = tagName
    }

    // Update download matrix links
    Object.entries(assetsMap).forEach(([key, url]) => {
      if (!url) return
      document.querySelectorAll(`[data-asset="${key}"]`).forEach((el) => {
        el.setAttribute('href', url)
      })
    })

    // Update hero CTA for detected OS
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

      // Highlight matching card in the Downloads Matrix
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

  // Apply instant fallback first
  applyReleaseData(FALLBACK_VERSION, FALLBACK_ASSETS)

  // Enhance with live GitHub Releases API (cached 10 min in sessionStorage)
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
