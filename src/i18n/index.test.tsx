import { describe, expect, it } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useSettingsStore } from '../store/useSettingsStore'
import { useTranslation } from './index'

describe('useTranslation', () => {
  it('interpolates variables into the current language', () => {
    useSettingsStore.setState({ language: 'en' })
    const { result, rerender } = renderHook(() => useTranslation())
    expect(result.current('splittingPercent', { percent: 42 })).toBe('Splitting 42%')

    act(() => {
      useSettingsStore.setState({ language: 'es' })
    })
    rerender()
    expect(result.current('splittingPercent', { percent: 42 })).toBe('Dividiendo 42%')
  })

  it('interpolates counts from the active dictionary', () => {
    useSettingsStore.setState({ language: 'en' })
    const { result } = renderHook(() => useTranslation())
    expect(result.current('selectedCount', { count: 3 })).toBe('3 selected')
  })
})
