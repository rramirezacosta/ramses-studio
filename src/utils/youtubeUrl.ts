export type YouTubeUrlError = 'invalidYouTubeUrl' | 'notYouTubeUrl' | 'unsupportedYouTubePlaylist'

export function validateYouTubeUrl(value: string): YouTubeUrlError | undefined {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return 'invalidYouTubeUrl'
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'invalidYouTubeUrl'

  const host = url.hostname.toLowerCase()
  if (!(host === 'youtube.com' || host.endsWith('.youtube.com') || host === 'youtu.be')) {
    return 'notYouTubeUrl'
  }
  const path = url.pathname.toLowerCase().replace(/\/+$/, '')
  if (path === '/playlist' || url.searchParams.has('list')) return 'unsupportedYouTubePlaylist'
}
