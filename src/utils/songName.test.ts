import { describe, expect, it } from 'vitest'
import { parseSongName, songDisplayName, songFolderName, songNameFromSource } from './songName'

describe('song names', () => {
  it('parses the double-dash artist/title boundary', () => {
    expect(parseSongName('pink-floyd--the-dark-side')).toEqual({
      artist: 'pink floyd',
      title: 'the dark side',
    })
  })

  it('falls back to the first dash for legacy slugs', () => {
    expect(parseSongName('beatles-help')).toEqual({ artist: 'beatles', title: 'help' })
    expect(parseSongName('untitled')).toEqual({ title: 'untitled' })
  })

  it('round-trips artist and title into a slug', () => {
    const slug = songFolderName('Pink Floyd', 'The Dark Side')
    expect(slug).toBe('pink-floyd--the-dark-side')
    expect(parseSongName(slug).artist).toBe('pink floyd')
  })

  it('keeps the boundary when the artist has no title', () => {
    expect(songFolderName('Pink Floyd', '')).toBe('pink-floyd--')
  })

  it('renders display names and derives slugs from import sources', () => {
    expect(songDisplayName('pink-floyd--the-dark-side')).toBe('pink floyd – the dark side')
    expect(songNameFromSource('C:\\music\\Pink Floyd - Time.mp3')).toBe('pink-floyd--time')
    expect(songNameFromSource('/tmp/song.mp3')).toBe('song')
  })
})
