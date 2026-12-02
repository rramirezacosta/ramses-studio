import { useCallback, useEffect, useState } from 'react'
import { estimateStorage } from '../utils/estimateStorage'

/** Browser/native storage estimate, refreshed on mount and while Settings is open. */
export function useStorageEstimate(settingsOpen: boolean) {
  const [storage, setStorage] = useState<{ usage: number; quota: number }>()
  const refresh = useCallback(() => {
    void estimateStorage().then((estimate) => {
      if (estimate) setStorage(estimate)
    })
  }, [])

  useEffect(() => refresh(), [refresh])
  useEffect(() => {
    if (settingsOpen) refresh()
  }, [settingsOpen, refresh])

  return storage
}
