import { create } from 'zustand'
import type { Song } from '../types/audio'
import type { ConfirmData } from '../types/dialogs'
import type { ModelStatus } from '../types/platform'

/** Which modal is open. Only one modal is active at a time. */
export type Dialog =
  | { kind: 'rename'; song: Song }
  | { kind: 'confirm'; data: ConfirmData }
  | { kind: 'duplicate'; name: string; display: string }
  | { kind: 'conflict'; name: string }
  | { kind: 'import' }
  | { kind: 'settings' }
  | { kind: 'about' }
  | { kind: 'ramWarning'; ramGb?: number }
  | { kind: 'modelDownload'; status: ModelStatus }
  | { kind: 'export' }

interface DialogStore {
  dialog: Dialog | undefined
  /** 0..1 while the approved model download streams, undefined before consent. */
  modelProgress: number | undefined
  /** Prefill for the import dialog when a YouTube URL was pasted into the window. */
  importUrl: string
  open: (dialog: Dialog) => void
  close: () => void
  setModelProgress: (progress: number | undefined) => void
  setImportUrl: (url: string) => void
}

export const useDialogStore = create<DialogStore>((set) => ({
  dialog: undefined,
  modelProgress: undefined,
  importUrl: '',
  open: (dialog) => set({ dialog }),
  close: () => set({ dialog: undefined }),
  setModelProgress: (modelProgress) => set({ modelProgress }),
  setImportUrl: (importUrl) => set({ importUrl }),
}))
