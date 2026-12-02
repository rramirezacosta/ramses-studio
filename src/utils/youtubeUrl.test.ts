import { describe, expect, it } from 'vitest'
import { validateYouTubeUrl } from './youtubeUrl'

describe('validateYouTubeUrl', () => {
  it('accepts standard and short YouTube links', () => {
    expect(validateYouTubeUrl('https://www.youtube.com/watch?v=abc')).toBeUndefined()
    expect(validateYouTubeUrl('https://youtu.be/abc')).toBeUndefined()
  })

  it('rejects malformed URLs, other hosts and playlists', () => {
    expect(validateYouTubeUrl('not a url')).toBe('invalidYouTubeUrl')
    expect(validateYouTubeUrl('ftp://youtube.com/watch?v=abc')).toBe('invalidYouTubeUrl')
    expect(validateYouTubeUrl('https://example.com/watch?v=abc')).toBe('notYouTubeUrl')
    expect(validateYouTubeUrl('https://youtube.com/playlist')).toBe('unsupportedYouTubePlaylist')
    expect(validateYouTubeUrl('https://youtube.com/watch?v=abc&list=PL123')).toBe('unsupportedYouTubePlaylist')
  })
})
