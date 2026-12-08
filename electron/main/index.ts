import { app, BrowserWindow, shell } from 'electron'
import path from 'node:path'
import { ensureDefaults } from './store'
import { refreshMcp, registerIpc } from './ipc'

app.setName('Kawan')

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  let mainWindow: BrowserWindow | null = null

  function createWindow(): void {
    mainWindow = new BrowserWindow({
      width: 1360,
      height: 900,
      minWidth: 1040,
      minHeight: 680,
      show: false,
      backgroundColor: '#0a0b0d',
      title: 'Kawan',
      autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(__dirname, '../preload/index.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true
      }
    })

    mainWindow.once('ready-to-show', () => mainWindow?.show())

    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:/i.test(url)) void shell.openExternal(url)
      return { action: 'deny' }
    })

    // Keep the app frame on app URLs; send everything the model links to the real browser.
    mainWindow.webContents.on('will-navigate', (event, url) => {
      const current = mainWindow?.webContents.getURL()
      if (url === current) return
      event.preventDefault()
      if (/^https?:/i.test(url)) void shell.openExternal(url)
    })

    if (process.env.ELECTRON_RENDERER_URL) {
      void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
    } else {
      void mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'))
    }
  }

  app.on('second-instance', () => {
    if (!mainWindow) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  })

  app.whenReady().then(async () => {
    await ensureDefaults()
    registerIpc()
    createWindow()
    void refreshMcp()

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}
