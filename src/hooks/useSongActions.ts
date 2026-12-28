import { useCallback, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { AudioEngine } from '../audio/AudioEngine'
import { encodeMp3 } from '../components/stemsplitter/audio/mp3'
import { encodeWav } from '../components/stemsplitter/audio/wav'
import type { Translate } from '../i18n'
import { deletePracticeState, renamePracticeState } from '../store/practice'
import { useDialogStore } from '../store/useDialogStore'
import { useSyncStore } from '../store/useSyncStore'
import type { Song, TrackState } from '../types/audio'
import type { ConfirmData } from '../types/dialogs'
import { errorMessage } from '../utils/errorMessage'
import { songDisplayName, songFolderName } from '../utils/songName'

type LibraryActions = {
  hasName: (name: string) => boolean
  deleteSong: (name: string) => Promise<void>
  renameSongName: (oldName: string, newName: string) => Promise<void>
  getStemBuffer: (name: string, stemName: string) => Promise<ArrayBuffer>
}

interface Params {
  engine: AudioEngine
  library: LibraryActions
  activeSong?: string
  setActiveSong: (name?: string) => void
  tracks: TrackState[]
  setDownloading: (value?: { name: string; percent: number }) => void
  clearActive: () => void
  confirm: (data: ConfirmData) => void
  setError: (message?: string) => void
  setNotice: (message?: string) => void
  t: Translate
}

/** Library mutations (rename/delete/bulk Drive actions) and audio exports. */
export function useSongActions({
  engine,
  library,
  activeSong,
  setActiveSong,
  tracks,
  setDownloading,
  clearActive,
  confirm,
  setError,
  setNotice,
  t,
}: Params) {
  const sync = useSyncStore(
    useShallow((store) => ({
      connected: store.connected,
      syncedNames: store.syncedNames,
      backupSong: store.backupSong,
      removeBackup: store.removeBackup,
      freeUpSpace: store.freeUpSpace,
      downloadSong: store.downloadSong,
      downloadAllSongs: store.downloadAllSongs,
      renameRemoteSong: store.renameRemoteSong,
    })),
  )
  const [exportingMix, setExportingMix] = useState(false)
  const [exportingStems, setExportingStems] = useState(false)

  const openRename = useCallback((song: Song) => {
    useDialogStore.getState().open({ kind: 'rename', song })
  }, [])

  const renameSong = useCallback(
    async (song: Song, artist: string, title: string) => {
      const newName = songFolderName(artist, title)
      if (!newName || newName === song.name) return
      try {
        if (library.hasName(newName)) throw new Error('A song with that name already exists')
        if (song.remoteOnly) {
          // The remote backup must move with it; that needs a live connection.
          if (!sync.connected) throw new Error(t('renameNeedsDrive'))
          await sync.renameRemoteSong(song.name, newName)
        } else {
          await library.renameSongName(song.name, newName)
          useSyncStore.getState().scheduleSync()
        }
        await renamePracticeState(song.name, newName)
        if (activeSong === song.name) setActiveSong(newName)
      } catch (reason) {
        setError(t('renameFailed', { name: song.name, message: errorMessage(reason, t('unknownRenameError')) }))
      }
    },
    [activeSong, library, setActiveSong, setError, sync, t],
  )

  const deleteSong = useCallback(
    (song: Song) => {
      confirm({
        title: t('deleteSongTitle'),
        body: t('deleteSongBody', { name: songDisplayName(song.name) }),
        action: async () => {
          try {
            await library.deleteSong(song.name)
            await deletePracticeState(song.name)
            if (activeSong === song.name) clearActive()
            useSyncStore.getState().scheduleSync()
          } catch (reason) {
            setError(
              t('deleteSongFailed', { name: song.name, message: errorMessage(reason, t('unknownDeletionError')) }),
            )
          }
        },
      })
    },
    [activeSong, clearActive, confirm, library, setError, t],
  )

  const bulkDeleteSongs = useCallback(
    (songsToDelete: Song[]) => {
      if (!songsToDelete.length) return
      confirm({
        title: t('deleteSongTitle'),
        body: t('deleteSongsBody', { count: songsToDelete.length }),
        action: async () => {
          let currentSongName = songsToDelete[0]?.name ?? ''
          let deletedActive = false
          let deletedAny = false
          try {
            for (const song of songsToDelete) {
              currentSongName = song.name
              await library.deleteSong(song.name)
              await deletePracticeState(song.name)
              deletedAny = true
              if (song.name === activeSong) deletedActive = true
            }
          } catch (reason) {
            setError(
              t('deleteSongFailed', {
                name: currentSongName,
                message: errorMessage(reason, t('unknownDeletionError')),
              }),
            )
          } finally {
            if (deletedActive) clearActive()
            if (deletedAny) useSyncStore.getState().scheduleSync()
          }
        },
      })
    },
    [activeSong, clearActive, confirm, library, setError, t],
  )

  const bulkSyncSongs = useCallback((songsToSync: Song[]) => {
    void (async () => {
      for (const song of songsToSync) {
        const state = useSyncStore.getState()
        if (!state.connected) break
        if (!song.remoteOnly && !state.syncedNames.has(song.name)) {
          await state.backupSong(song.name)
        }
      }
    })()
  }, [])

  const bulkEvictSongs = useCallback((songsToEvict: Song[]) => {
    void (async () => {
      for (const song of songsToEvict) {
        const state = useSyncStore.getState()
        if (!song.remoteOnly && state.syncedNames.has(song.name)) {
          await state.freeUpSpace(song.name)
        }
      }
    })()
  }, [])

  const downloadAllRemote = useCallback(() => {
    if (!sync.connected) {
      setError(t('driveSongOffline'))
      return
    }
    setDownloading({ name: '', percent: 0 })
    void useSyncStore
      .getState()
      .downloadAllSongs((name, percent) => setDownloading({ name, percent }))
      .then(() => setDownloading(undefined))
      .catch((reason) => {
        setError(t('loadSongFailed', { name: 'Google Drive', message: errorMessage(reason, String(reason)) }))
        setDownloading(undefined)
      })
  }, [sync.connected, setDownloading, setError, t])

  const bulkDownloadSongs = useCallback(
    (songsToDownload: Song[]) => {
      const remote = songsToDownload.filter((song) => song.remoteOnly)
      if (!remote.length) return
      if (!sync.connected) {
        setError(t('driveSongOffline'))
        return
      }
      setDownloading({ name: '', percent: 0 })
      void (async () => {
        try {
          for (const song of remote) {
            await sync.downloadSong(song.name, (percent) => setDownloading({ name: song.name, percent }))
          }
        } catch (reason) {
          setError(t('loadSongFailed', { name: 'Google Drive', message: errorMessage(reason, String(reason)) }))
        } finally {
          setDownloading(undefined)
        }
      })()
    },
    [sync, setDownloading, setError, t],
  )

  const exportMix = useCallback(async () => {
    if (!activeSong || !tracks.length || exportingMix) return
    setExportingMix(true)
    setError(undefined)
    setNotice(undefined)
    try {
      const mix = await engine.renderMix()
      if (!mix) return
      const mp3 = await encodeMp3(encodeWav(mix))
      const savedPath = await window.api.exportMix(activeSong, mp3)
      if (savedPath) setNotice(t('mixExported', { path: savedPath }))
    } catch (reason) {
      setError(t('exportFailed', { message: errorMessage(reason, t('unknownExportError')) }))
    } finally {
      setExportingMix(false)
    }
  }, [activeSong, tracks, exportingMix, engine, setError, setNotice, t])

  const exportStems = useCallback(async () => {
    if (!activeSong || !tracks.length || exportingStems) return
    setExportingStems(true)
    setError(undefined)
    setNotice(undefined)
    try {
      const stems = await Promise.all(
        tracks.map(async (track) => ({
          name: track.name,
          data: new Uint8Array(await library.getStemBuffer(activeSong, track.name)),
        })),
      )
      const savedPath = await window.api.exportStems(activeSong, stems)
      if (savedPath) setNotice(t('stemsExported', { path: savedPath }))
    } catch (reason) {
      setError(t('exportFailed', { message: errorMessage(reason, t('unknownExportError')) }))
    } finally {
      setExportingStems(false)
    }
  }, [activeSong, tracks, exportingStems, library, setError, setNotice, t])

  return {
    exportingMix,
    exportingStems,
    openRename,
    renameSong,
    deleteSong,
    bulkDeleteSongs,
    bulkSyncSongs,
    bulkEvictSongs,
    downloadAllRemote,
    bulkDownloadSongs,
    exportMix,
    exportStems,
  }
}
