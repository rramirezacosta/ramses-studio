import { execFile as execFileCallback } from 'node:child_process'
import { readdir, stat, statfs } from 'node:fs/promises'
import type { Dirent } from 'node:fs'
import { promisify } from 'node:util'
import { app, BrowserWindow, ipcMain, Menu, shell, session } from 'electron'
import { totalmem } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { registerStemImportIpc } from './ipc/stemImport'
import { registerMixIpc } from './ipc/mixExport'
import { registerDriveIpc } from './drive/ipc'
import { registerAutoUpdater, registerUpdaterIpc } from './autoUpdater'
import pkg from '../package.json'

if (process.argv.includes('--version')) {
  console.log(pkg.version)
  process.exit(0)
}

if (process.platform === 'linux') app.commandLine.appendSwitch('enable-features', 'Vulkan')

let mainWindow: BrowserWindow | undefined
const __dirname = dirname(fileURLToPath(import.meta.url))
const execFile = promisify(execFileCallback)
const windowButtons = ['minimize', 'maximize', 'close'] as const
type WindowButton = (typeof windowButtons)[number]
type WindowButtonLayout = { left: WindowButton[]; right: WindowButton[] }

const defaultWindowButtonLayout: WindowButtonLayout = { left: [], right: ['minimize', 'maximize', 'close'] }

const appIconPath = () => app.isPackaged
  ? join(process.resourcesPath, 'icons', 'app_512.png')
  : join(app.getAppPath(), 'build', 'icons', 'app_512.png')

function parseWindowButtons(buttons: string) {
  return buttons.split(',').filter((button): button is WindowButton => (windowButtons as readonly string[]).includes(button))
}

async function getWindowButtonLayout(): Promise<WindowButtonLayout> {
  const desktop = `${process.env.XDG_CURRENT_DESKTOP ?? ''}:${process.env.DESKTOP_SESSION ?? ''}`.toLowerCase()
  if (process.platform !== 'linux' || !desktop.includes('gnome')) return defaultWindowButtonLayout

  try {
    const { stdout } = await execFile('gsettings', ['get', 'org.gnome.desktop.wm.preferences', 'button-layout'])
    const [left = '', right = ''] = stdout.trim().replace(/^'|'$/g, '').split(':', 2)
    return { left: parseWindowButtons(left), right: parseWindowButtons(right) }
  } catch (error) {
    console.warn('Could not read the GNOME window button layout.', error)
    return defaultWindowButtonLayout
  }
}

/** Sum file sizes under a directory without following symlinks. */
async function directorySize(path: string): Promise<number> {
  let entries: Dirent[]
  try {
    entries = await readdir(path, { withFileTypes: true })
  } catch {
    return 0
  }
  let total = 0
  for (const entry of entries) {
    const fullPath = join(path, entry.name)
    if (entry.isDirectory()) {
      total += await directorySize(fullPath)
    } else if (entry.isFile()) {
      try {
        total += (await stat(fullPath)).size
      } catch {
        // Files can disappear while we are walking; ignore them.
      }
    }
  }
  return total
}

/** Fallback for navigator.storage.estimate(), which is unavailable for some origins. */
async function storageEstimate(): Promise<{ usage: number; quota: number }> {
  const root = app.getPath('userData')
  const usage = await directorySize(root)
  const { bsize, blocks } = await statfs(root)
  return { usage, quota: Number(bsize) * Number(blocks) }
}

function registerSystemIpc() {
  ipcMain.handle('system:ram', () => totalmem())
  ipcMain.handle('system:storage-estimate', () => storageEstimate())
}

function registerWindowIpc() {
  ipcMain.handle('window:button-layout', () => getWindowButtonLayout())
  ipcMain.handle('window:minimize', (event) => BrowserWindow.fromWebContents(event.sender)?.minimize())
  ipcMain.handle('window:toggle-maximize', (event) => {
    const window = BrowserWindow.fromWebContents(event.sender)
    if (!window) return false
    if (window.isMaximized()) {
      window.unmaximize()
      return false
    }
    window.maximize()
    return true
  })
  ipcMain.handle('window:close', (event) => BrowserWindow.fromWebContents(event.sender)?.close())
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: '#11131a',
    icon: appIconPath(),
    frame: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, 'preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  })
  mainWindow.setMenuBarVisibility(false)
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url)
    }
    return { action: 'deny' }
  })

  const devServerUrl = process.env.VITE_DEV_SERVER_URL
  if (devServerUrl) {
    void mainWindow.loadURL(devServerUrl)
  } else {
    void mainWindow.loadFile(join(__dirname, '../dist/index.html'))
  }

  // Restore the default browser context menu for text inputs
  mainWindow.webContents.on('context-menu', (_event, params) => {
    if (params.isEditable) {
      const menu = Menu.buildFromTemplate([
        { role: 'cut', label: 'Cut' },
        { role: 'copy', label: 'Copy' },
        { role: 'paste', label: 'Paste' },
        { type: 'separator' },
        { role: 'selectAll', label: 'Select All' },
      ])
      menu.popup({ window: mainWindow, x: params.x, y: params.y })
    }
  })
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null)
  registerSystemIpc()
  registerStemImportIpc()
  registerMixIpc()
  registerWindowIpc()
  registerDriveIpc()
  registerUpdaterIpc()
  registerAutoUpdater()
  createWindow()
})

app.on('window-all-closed', () => {
  app.quit()
})
