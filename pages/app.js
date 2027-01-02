/* ==========================================================================
   Ramses Studio — Landing Page Script
   - Scroll reveal observer
   - Studio theme switcher (6 desktop app themes)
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

  /* ---- 3. OS-aware Download Button & Live GitHub Releases Lookup ---- */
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
