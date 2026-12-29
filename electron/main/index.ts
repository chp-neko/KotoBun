import { existsSync, mkdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import appIcon from '../../build/icon.png?asset'
import { BrowserWindow, Menu, app } from 'electron'
import { DictStore } from './dictionary/store'
import { DictionaryService } from './dictionary/service'
import { registerIpc } from './ipc'
import { profileDirectory, syncExplorerIcon } from './profile'
import { registerHandlers, registerSchemes } from './protocols'
import { APP_ORIGIN } from './security'
import { VideoRegistry } from './video'
import { createMainWindow, denyAllPermissions } from './window'

const profile = profileDirectory(app.getPath('appData'), process.env.SUBTRAINER_USER_DATA)
mkdirSync(profile, { recursive: true })
app.setPath('userData', profile)
app.setPath('sessionData', profile)
app.setName('KotoBun')

// 协议权限必须在 app ready 之前声明
registerSchemes()

// 开发时 electron-vite 会设置这个环境变量，指向 vite 开发服务器
const devUrl = process.env['ELECTRON_RENDERER_URL']

if (!app.requestSingleInstanceLock()) {
  // 已经有一个在运行：直接退出，由那个窗口接管
  app.quit()
} else {
  let mainWindow: BrowserWindow | null = null

  app.on('second-instance', () => {
    if (!mainWindow) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  })

  app.whenReady().then(() => {
    Menu.setApplicationMenu(null) // 不要系统菜单栏（按 Alt 会冒出来的那条）
    denyAllPermissions()

    const userData = app.getPath('userData')
    const mediaRoot = join(userData, 'dictionary-media')
    mkdirSync(mediaRoot, { recursive: true })

    const dictionaryDb = join(userData, 'dictionaries.db')
    const existingProfile = existsSync(dictionaryDb) || existsSync(join(userData, 'learning.db'))
    const store = new DictStore(dictionaryDb)
    const dictionaries = new DictionaryService(store, mediaRoot)
    const videos = new VideoRegistry()

    registerHandlers({ rendererRoot: join(import.meta.dirname, '../renderer'), mediaRoot, videos })
    registerIpc({ dictionaries, videos, devUrl })

    const open = () => {
      mainWindow = createMainWindow({ devUrl, loadUrl: devUrl ?? `${APP_ORIGIN}/index.html` })
      if (app.isPackaged && process.env.KOTOBUN_UPDATE_RESULT === 'upgraded') {
        const abortStartup = () => {
          if (process.env.KOTOBUN_UPDATE_RESULT === 'upgraded') app.quit()
        }
        mainWindow.webContents.once('render-process-gone', abortStartup)
        mainWindow.webContents.on('did-fail-load', (_event, code, _message, _url, mainFrame) => {
          if (mainFrame && code !== -3) abortStartup()
        })
      }
      mainWindow.on('closed', () => (mainWindow = null))
    }
    open()

    if (app.isPackaged && process.platform === 'win32' && basename(process.execPath) === 'KotoBun.exe') {
      void syncExplorerIcon(userData, basename(appIcon), existingProfile, async () => {
        const dir = app.getAppPath()
        const python = join(dir, 'tools/ocr_subs/.venv/Scripts/python.exe')
        await promisify(execFile)(python, ['-B', join(dir, 'update_worker.py'), 'refresh-icons'],
          { windowsHide: true, timeout: 10000 })
      })
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) open()
    })
    app.on('before-quit', () => store.close())
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}
