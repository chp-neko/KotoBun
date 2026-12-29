import { BrowserWindow, shell } from 'electron'
import { isAllowedExternalUrl } from './security'

/** 查词窗口只允许打开 MOJi 自己的网站，别的链接一律交给系统浏览器 */
const MOJI_HOSTS = ['mojidict.com', 'www.mojidict.com']

export function isMojiUrl(url: unknown): url is string {
  if (!isAllowedExternalUrl(url)) return false
  const u = new URL(url)
  return u.protocol === 'https:' && MOJI_HOSTS.includes(u.hostname)
}

let win: BrowserWindow | null = null

/**
 * 在一个独立的应用内窗口里查词：窗口只有一个，再次查词时只换网址（覆盖上一次），
 * 不会越开越多。用单独的持久化分区，登录状态保留下来，也不和应用自己的页面共享任何数据。
 */
export function openLookupWindow(url: string): void {
  if (!isMojiUrl(url)) throw new Error('只能打开 MOJi 辞書的链接')

  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore()
    void win.loadURL(url)
    win.show()
    win.focus()
    return
  }

  const w = new BrowserWindow({
    width: 520,
    height: 760,
    minWidth: 360,
    minHeight: 400,
    title: 'MOJi 辞書',
    backgroundColor: '#ffffff',
    autoHideMenuBar: true,
    webPreferences: {
      partition: 'persist:moji',
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
    },
  })
  win = w
  w.on('closed', () => {
    if (win === w) win = null
  })

  // 站内跳转留在窗口里；离开 MOJi 的链接、新窗口请求都交给系统浏览器
  w.webContents.setWindowOpenHandler(({ url: target }) => {
    if (isMojiUrl(target)) void w.loadURL(target)
    else if (isAllowedExternalUrl(target)) void shell.openExternal(target)
    return { action: 'deny' }
  })
  w.webContents.on('will-navigate', (e, target) => {
    if (isMojiUrl(target)) return
    e.preventDefault()
    if (isAllowedExternalUrl(target)) void shell.openExternal(target)
  })
  w.webContents.session.setPermissionRequestHandler((_wc, _perm, cb) => cb(false))

  void w.loadURL(url)
}
