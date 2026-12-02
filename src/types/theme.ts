/** Shared theme definitions used by the app shell and the settings dialog. */
export const THEMES = [
  { id: 'midnight', label: 'Midnight', swatch: '#a9a0ff' },
  { id: 'adwaita', label: 'Adwaita Dark', swatch: '#3584e4' },
  { id: 'ocean', label: 'Ocean', swatch: '#55b2ff' },
  { id: 'ember', label: 'Ember', swatch: '#ff9e64' },
  { id: 'aurora', label: 'Aurora', swatch: '#4fd88f' },
  { id: 'orchid', label: 'Orchid', swatch: '#f386d8' },
] as const

export type ThemeId = (typeof THEMES)[number]['id']

export const THEME_STORAGE_KEY = 'ramses-studio-theme'

export const loadStoredTheme = (): ThemeId => {
  const stored = localStorage.getItem(THEME_STORAGE_KEY)
  return THEMES.some((theme) => theme.id === stored) ? (stored as ThemeId) : 'midnight'
}
