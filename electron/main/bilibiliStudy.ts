import { BrowserWindow, dialog, Menu, type NativeImage } from 'electron'
import { videoLink } from '../shared/bilibili'
import type { FrameRegion } from '../shared/ipc'

/** Only the official watch page runs here. It has no KotoBun preload. */
export class BilibiliStudy {
  private win?: BrowserWindow
  private url = ''
  private finish?: (image: NativeImage | 'blocked' | null) => void

  close() {
    this.win?.close()
  }

  async open(owner: BrowserWindow, value: unknown): Promise<NativeImage | 'blocked' | null> {
    const { url } = videoLink(value)
    if (this.url !== url) this.close()
    if (!this.win) {
      const win = new BrowserWindow({
        width: 1200, height: 820, parent: owner, title: 'B 站原站学习',
        webPreferences: { partition: 'persist:bilibili-study', sandbox: true, nodeIntegration: false, contextIsolation: true },
      })
      this.win = win
      this.url = url
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      win.webContents.session.setPermissionRequestHandler((_c, _p, done) => done(false))
      win.webContents.session.setPermissionCheckHandler(() => false)
      const allowed = (target: string) => {
        const u = URL.parse(target)
        return u?.protocol === 'https:' && (u.hostname === 'bilibili.com' || u.hostname.endsWith('.bilibili.com'))
      }
      win.webContents.on('will-navigate', (event, target) => { if (!allowed(target)) event.preventDefault() })
      win.webContents.on('did-navigate', (_event, target, status) => {
        if (status !== 412 || !allowed(target) || this.win !== win) return
        this.finish?.('blocked')
        this.finish = undefined
        win.destroy()
        if (!owner.isDestroyed()) owner.focus()
      })
      win.webContents.on('will-redirect', (event, target, _inPlace, main) => { if (main && !allowed(target)) event.preventDefault() })
      let capturing = false
      const capture = async () => {
        if (capturing || !this.finish || !win.isVisible()) return
        capturing = true
        try {
          if (videoLink(win.webContents.getURL()).url !== url) throw new Error('请先回到当前分 P')
          // Capture only visible player pixels. Do not read the media source or cookies.
          const rect = await win.webContents.executeJavaScript(`(() => {
            const video = Array.from(document.querySelectorAll('video')).find(v => v.readyState >= 2 && v.clientWidth > 40 && v.clientHeight > 40);
            if (!video) return null;
            const b = video.getBoundingClientRect();
            const x = Math.max(0, Math.ceil(b.left)), y = Math.max(0, Math.ceil(b.top));
            const width = Math.min(innerWidth, Math.floor(b.right)) - x, height = Math.min(innerHeight, Math.floor(b.bottom)) - y;
            return width > 8 && height > 8 ? {x,y,width,height} : null;
          })()`) as FrameRegion | null
          if (!rect) throw new Error('请先播放视频，并将画面滚动到可见位置')
          const z = win.webContents.getZoomFactor()
          const shot = await win.webContents.capturePage({ x: Math.round(rect.x*z), y: Math.round(rect.y*z),
            width: Math.round(rect.width*z), height: Math.round(rect.height*z) })
          if (shot.isEmpty()) throw new Error('当前画面无法截图')
          await win.webContents.executeJavaScript("document.querySelectorAll('video').forEach(v => v.pause())")
          win.hide()
          this.finish?.(shot)
          this.finish = undefined
          owner.focus()
        } catch (e) {
          if (!win.isDestroyed()) {
            await dialog.showMessageBox(win, { message: e instanceof Error ? e.message : '当前画面无法截图' })
          }
        } finally { capturing = false }
      }
      win.setMenu(Menu.buildFromTemplate([{ label: '定格查词 (F2)', accelerator: 'F2', click: () => void capture() },
        { label: '返回学习页', click: () => win.close() }]))
      win.webContents.on('before-input-event', (e, input) => {
        if (input.type === 'keyDown' && input.key === 'F2') { e.preventDefault(); void capture() }
      })
      win.on('closed', () => {
        if (this.win !== win) return
        this.finish?.(null)
        this.finish = undefined
        this.win = undefined
      })
      void win.loadURL(url).catch(() => { /* The browser displays its navigation error. */ })
    }
    this.win.show()
    this.win.focus()
    this.win.webContents.focus()
    this.finish?.(null)
    return new Promise(resolve => { this.finish = resolve })
  }
}
