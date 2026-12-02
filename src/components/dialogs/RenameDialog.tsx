import { useState } from 'react'
import { ModalDialog } from '../ui/ModalDialog'
import { useTranslation } from '../../i18n'
import { parseSongName } from '../../utils/songName'
import type { Song } from '../../types/audio'

interface RenameDialogProps {
  song: Song
  onSave: (artist: string, title: string) => void
  onCancel: () => void
}

/** Modal dialog for renaming a song's artist and title. */
export function RenameDialog({ song, onSave, onCancel }: RenameDialogProps) {
  const t = useTranslation()
  const parts = parseSongName(song.name)
  const [artist, setArtist] = useState(parts.artist ?? '')
  const [title, setTitle] = useState(parts.title)

  return (
    <ModalDialog onClose={onCancel} labelledBy="rename-title">
      <form
        className="rename-dialog"
        onSubmit={(event) => {
          event.preventDefault()
          onSave(artist, title)
        }}
      >
        <div className="dialog-header">
          <h2 id="rename-title">{t('renameSong')}</h2>
          <button type="button" className="dialog-close" onClick={onCancel} aria-label={t('close')}>
            ×
          </button>
        </div>
        <label htmlFor="rename-artist">{t('artistName')}</label>
        <input id="rename-artist" value={artist} onChange={(event) => setArtist(event.target.value)} autoFocus />
        <label htmlFor="rename-title">{t('songTitle')}</label>
        <input id="rename-title" value={title} onChange={(event) => setTitle(event.target.value)} />
        <div className="dialog-actions">
          <button type="button" onClick={onCancel}>
            {t('cancel')}
          </button>
          <button type="submit" className="primary-button">
            {t('save')}
          </button>
        </div>
      </form>
    </ModalDialog>
  )
}
