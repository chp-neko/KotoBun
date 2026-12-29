import { app, BrowserWindow, dialog, net } from 'electron'
import { execFile, spawn } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdtemp, readFile, realpath, rm, stat, unlink } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve, sep, isAbsolute } from 'node:path'
import { promisify } from 'node:util'
import { setTimeout as wait } from 'node:timers/promises'
import type { LearningData } from './learningData'
import type { BrowserData } from '../shared/learning'
import type { UpdateOffer, UpdateInfo, UpdateProgress } from '../shared/update'
import { atomicWrite } from './learningBackup'
import { checkManifest, getManifest, selectUpdate, transfer, updateFeed } from './updateManifest'
import config from '../../build/update-config.json'

// Respect the system proxy just like feedback uploads. Each call omits credentials.
const requestUpdate = (url: string, init: RequestInit) => net.fetch(url, init)
const run = promisify(execFile)
const root = dirname(process.execPath)
const appDir = join(root, 'resources/app')
const parent = dirname(root)
const stagePrefix = '.kotobun-update-'
function checkedStage(path: string) {
  return dirname(resolve(path)) === parent && /^\.kotobun-update-[a-zA-Z0-9]{6}$/.test(basename(path))
}
function inside(base: string, path: string) {
  const rel = relative(base, path)
  return !rel || (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel))
}

export class Updates {
  private settings = join(app.getPath('userData'), 'updates.json')
  private feed = config.feed
  private automatic = true
  private portable = app.isPackaged && process.platform === 'win32' && process.arch === 'x64'
    && basename(process.execPath) === 'KotoBun.exe' && existsSync(join(appDir, 'update_worker.py'))
  private busy = false
  private selected?: { release: UpdateOffer; source: URL | string }
  private abort?: AbortController
  private stage?: string
  private handoff = false

  constructor(private learning: LearningData, private working: () => boolean) {
    try {
      const saved = JSON.parse(readFileSync(this.settings, 'utf8'))
      if (typeof saved.feed === 'string' && typeof saved.automatic === 'boolean') {
        this.feed = updateFeed(saved.feed || config.feed)
        this.automatic = saved.automatic
      }
    } catch { /* New profiles use the bundled feed. */ }
    app.once('before-quit', () => {
      this.abort?.abort()
      if (this.stage && !this.handoff) void this.clean(this.stage)
    })
  }

  private info(): UpdateInfo {
    return { current: app.getVersion(), feed: this.feed, automatic: this.automatic, portable: this.portable }
  }

  startup(healthy: boolean) {
    const info = this.info()
    const stage = process.env.KOTOBUN_UPDATE_STAGE
    const result = process.env.KOTOBUN_UPDATE_RESULT
    if (this.portable && stage && checkedStage(stage) && existsSync(join(stage, 'commit'))) {
      if (result === 'upgraded' && healthy === true && !this.learning.pending()) {
        writeFileSync(join(stage, 'ready'), '', { flag: 'wx' })
        info.result = 'upgraded'
      } else if (result === 'reverted') info.result = 'reverted'
      else if (result === 'upgraded' && !healthy) {
        // The helper is waiting for a healthy renderer or a clean exit before rollback.
        setImmediate(() => app.quit())
      }
      delete process.env.KOTOBUN_UPDATE_STAGE
      delete process.env.KOTOBUN_UPDATE_RESULT
    }
    return info
  }

  private idle() {
    if (this.busy || this.handoff) throw Error('更新正在进行中')
  }
  configure(address: string, automatic: boolean) {
    this.idle()
    if (typeof address !== 'string' || typeof automatic !== 'boolean' || this.stage) throw Error('当前无法修改更新设置')
    const feed = updateFeed(address.trim())
    atomicWrite(this.settings, JSON.stringify({ feed, automatic }))
    this.feed = feed || config.feed
    this.automatic = automatic
    this.selected = undefined
    return this.info()
  }

  async check(win: BrowserWindow, local: boolean) {
    this.idle()
    if (this.stage) throw Error('更新已准备就绪')
    this.busy = true
    this.selected = undefined
    try {
      let text: string | null, directory = ''
      if (local) {
        const result = await dialog.showOpenDialog(win, { title: '选择与更新包放在一起的 latest.json',
          filters: [{ name: 'KotoBun 更新清单', extensions: ['json'] }], properties: ['openFile'] })
        if (result.canceled || !result.filePaths[0]) return false
        const path = result.filePaths[0]
        if ((await stat(path)).size > 32768) throw Error('更新清单过大')
        text = await readFile(path, 'utf8')
        directory = dirname(path)
      } else {
        if (!this.feed) throw Error('尚未设置更新地址')
        try { text = await getManifest(this.feed, requestUpdate) } catch { throw Error('检查更新失败，请检查网络和更新地址') }
      }
      if (text === null) return null
      const current = app.getVersion()
      const manifest = checkManifest(text, config.publicKey, current)
      if (!manifest) return null
      const release = selectUpdate(manifest, current, local)
      this.selected = { release, source: local ? join(directory, release.file) : new URL(release.file, this.feed) }
      return release
    } finally { this.busy = false }
  }

  cancel() { this.abort?.abort() }

  private async clean(path: string) {
    // Only staging directories created by this process, never an installed or previous version.
    if (checkedStage(path) && !existsSync(join(path, 'previous')) && !existsSync(join(path, 'commit'))) {
      await rm(path, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined)
    }
  }

  async download(report: (progress: UpdateProgress) => void, fullFallback = false) {
    this.idle()
    if (!this.portable || !this.selected || this.stage) throw Error('请从 Windows 便携版检查更新')
    const { source, release } = this.selected
    const delta = fullFallback ? undefined : release.delta
    const asset = delta ?? release
    const location = typeof source === 'string' ? source : new URL(asset.file, source)
    const controller = this.abort = new AbortController()
    let stage: string | undefined
    this.busy = true
    try {
      const base = await realpath(root)
      if (base.toLowerCase() !== resolve(root).toLowerCase()) throw Error('请直接从解压后的程序目录启动更新')
      const profile = await realpath(app.getPath('userData'))
      if (inside(base, profile) || inside(profile, base) || base === dirname(base)) throw Error('请将软件与用户资料放在独立目录中')
      stage = await mkdtemp(join(parent, stagePrefix)).catch(() => { throw Error('无法写入程序上级目录，请将软件移到可写位置') })
      const zip = join(stage, 'package.zip')
      try {
        controller.signal.throwIfAborted()
        await transfer(location, asset, zip, AbortSignal.any([controller.signal, AbortSignal.timeout(60 * 60 * 1000)]),
          received => report({ stage: 'transfer', received, total: asset.bytes }), requestUpdate)
        controller.signal.throwIfAborted()
      } catch {
        if (controller.signal.aborted) return 'cancelled' as const
        throw Error(delta ? '增量包下载或校验失败，请检查网络和磁盘空间。' : '完整包读取或校验失败，请检查文件、网络和磁盘空间。')
      }
      report({ stage: 'prepare', received: asset.bytes, total: asset.bytes })
      const python = join(appDir, 'tools/ocr_subs/.venv/Scripts/python.exe')
      try {
        await run(python, ['-I', '-B', join(appDir, 'update_worker.py'), delta ? 'prepare-delta' : 'prepare', root, stage, zip,
          asset.sha256, app.getVersion(), release.version], { windowsHide: true, timeout: 300000, signal: controller.signal })
      } catch {
        if (controller.signal.aborted) return 'cancelled' as const
        throw Error(delta ? '无法合并增量包，可能有本地程序文件缺失、被修改或磁盘空间不足。' : '解压或版本核对失败，请检查磁盘空间和更新包。')
      }
      await unlink(zip)
      this.stage = stage
    } finally {
      this.abort = undefined
      if (stage && !this.stage) await this.clean(stage)
      this.busy = false
    }
  }

  async install(win: BrowserWindow, data: BrowserData) {
    this.idle()
    const stage = this.stage
    if (!stage || !this.portable || !this.selected) throw Error('请先准备更新')
    this.busy = true
    try {
      const version = this.selected.release.version
      const result = await dialog.showMessageBox(win, { type: 'question', buttons: ['稍后', '备份并重启'],
        defaultId: 0, cancelId: 0, noLink: true, message: '安装 KotoBun ' + version + '？',
        detail: '将先备份学习记录，关闭应用并替换程序文件。旧程序保存在同级更新目录中。' })
      if (result.response !== 1) return
      if (this.working()) throw Error('请在字幕识别或词典导入完成后重试')
      if (existsSync(join(stage, 'waiting')) || existsSync(join(stage, 'commit'))) throw Error('上次安装中断，请重启应用后重新检查更新')
      this.learning.backupForUpdate(data)
      const helper = join(stage, 'helper')
      const child = spawn(join(helper, 'python.exe'), ['-B', join(helper, 'swap.py'), 'swap',
        root, stage, app.getVersion(), version, String(process.pid)],
        { cwd: helper, detached: true, stdio: 'ignore', windowsHide: true })
      let failed = false
      child.once('error', () => { failed = true })
      child.unref()
      for (let i = 0; i < 100 && !failed && child.exitCode === null; i++) {
        if (existsSync(join(stage, 'waiting'))) {
          writeFileSync(join(stage, 'commit'), '', { flag: 'wx' })
          this.handoff = true
          app.quit()
          return
        }
        await wait(100)
      }
      throw Error('无法启动更新程序，当前版本仍可使用')
    } finally { this.busy = false }
  }
}
