import { join } from 'node:path'
import { BrowserWindow, app, session } from 'electron'
import { isTrustedUrl } from './security'
import appIcon from '../../build/icon.png?asset'

export interface WindowOptions {
  devUrl: string | undefined
  loadUrl: string
}

/** 顶部栏的高度。界面里的顶栏（src/App.vue）必须和它一致，窗口控制按钮才会对齐 */
export const TOP_BAR_HEIGHT = 56

// Match the renderer's top bar and canvas in style.css.
const light = { background: '#f6f7f9', color: '#ffffff', symbolColor: '#23252b' }
const dark = { background: '#131315', color: '#19191c', symbolColor: '#f4f3f1' }

export function applyWindowTheme(win: BrowserWindow, theme: 'light' | 'dark') {
  const colors = theme === 'light' ? light : dark
  win.setBackgroundColor(colors.background)
  if (process.platform !== 'darwin') {
    win.setTitleBarOverlay({ color: colors.color, symbolColor: colors.symbolColor, height: TOP_BAR_HEIGHT })
  }
}

export function createMainWindow(opts: WindowOptions): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    show: false, // 内容画好之后再显示，避免先闪一下白屏
    backgroundColor: light.background,
    title: app.getName(),
    icon: appIcon,
    // 去掉系统标题栏，顶部由界面自己画；最小化、最大化、关闭按钮用系统的叠加层，
    // 这样 Windows 11 上鼠标停在最大化按钮上弹出分屏布局的行为仍然保留
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: light.color, symbolColor: light.symbolColor, height: TOP_BAR_HEIGHT },
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true, // 界面里的代码和预加载脚本互相隔离
      sandbox: true, // 界面进程在系统沙箱里运行
      nodeIntegration: false, // 界面里不能用 Node
      webSecurity: true,
      allowRunningInsecureContent: false,
      spellcheck: false,
      devTools: !app.isPackaged, // 正式版不开放开发者工具
    },
  })

  win.once('ready-to-show', () => win.show())

  // 任何想新开窗口的行为（target=_blank、window.open）一律拒绝。外部链接由界面通过 shell.openExternal 请求，经过校验后才打开
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))

  // 窗口里只能停留在我们自己的页面，不允许被导航到别处
  win.webContents.on('will-navigate', (e, url) => {
    if (!isTrustedUrl(url, opts.devUrl)) e.preventDefault()
  })
  win.webContents.on('will-attach-webview', (e) => e.preventDefault())

  // 开发时 F12 打开开发者工具
  if (!app.isPackaged) {
    win.webContents.on('before-input-event', (_e, input) => {
      if (input.type === 'keyDown' && input.key === 'F12') win.webContents.toggleDevTools()
    })
  }

  void win.loadURL(opts.loadUrl)
  return win
}

/** 界面不需要任何系统权限（摄像头、麦克风、通知、地理位置……），一律拒绝 */
export function denyAllPermissions(): void {
  const s = session.defaultSession
  s.setPermissionRequestHandler((_wc, _perm, cb) => cb(false))
  s.setPermissionCheckHandler(() => false)
}
