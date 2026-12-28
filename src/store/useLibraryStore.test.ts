import { beforeEach, describe, expect, it } from 'vitest'
import type { SongRecord } from '../db/types'
import { getSongByName, useLibraryStore } from './useLibraryStore'

const record = (name: string): SongRecord => ({
  name,
  createdAt: 1,
  lastOpened: 1,
  duration: 120,
  stems: { vocals: 'vocals-id' },
})

describe('library store lookups', () => {
  beforeEach(() => {
    useLibraryStore.setState({
      records: new Map([['pink-floyd--time', record('pink-floyd--time')]]),
      songs: [
        {
          name: 'pink-floyd--time',
          stems: ['vocals'],
          duration: 120,
          lastOpened: 1,
        },
      ],
    })
  })

  it('finds songs by slug without subscribing', () => {
    expect(getSongByName('pink-floyd--time')?.stems).toEqual(['vocals'])
    expect(getSongByName('missing')).toBeUndefined()
    expect(useLibraryStore.getState().hasName('pink-floyd--time')).toBe(true)
  })

  it('produces the first free name for duplicates', () => {
    const { uniqueName, hasName } = useLibraryStore.getState()
    expect(uniqueName('pink-floyd--time')).toBe('pink-floyd--time-1')
    expect(uniqueName('new-song')).toBe('new-song')
    expect(hasName('pink-floyd--time-1')).toBe(false)
  })

  it('preserves remoteOnly when refreshing only the cover of a remote-only song', async () => {
    const remoteRecord: SongRecord = {
      name: 'remote--song',
      createdAt: 1,
      lastOpened: 1,
      duration: 100,
      stems: { vocals: null, drums: null },
      remoteOnly: true,
    }
    useLibraryStore.setState({
      records: new Map([['remote--song', remoteRecord]]),
      songs: [{ name: 'remote--song', stems: ['drums', 'vocals'], remoteOnly: true, duration: 100, lastOpened: 1 }],
      covers: new Map(),
    })

    const updated = await useLibraryStore.getState().applyStemFiles('remote--song', [], new Uint8Array([1, 2, 3]))
    expect(updated.remoteOnly).toBe(true)
    expect(useLibraryStore.getState().records.get('remote--song')?.remoteOnly).toBe(true)
  })
})
