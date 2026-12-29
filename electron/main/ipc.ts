/**
 * 主进程里响应界面请求的处理器。
 *
 * 每个处理器都做三件事：
 *   1. 确认请求来自我们自己的界面（isTrustedUrl）；
 *   2. 检查参数的类型和范围，不信任界面传来的任何东西；
 *   3. 出错时只返回能看懂的信息，不把内部路径、堆栈发给界面。
 */
import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeImage, shell, type IpcMainInvokeEvent, type NativeImage, type WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { applyWindowTheme } from './window'
import { safeStorage } from 'electron'
import { SentenceAI } from './sentenceAI'
import { BilibiliStudy } from './bilibiliStudy'
import { IPC, type AppInfo, type DictImportRequest, type FrameRegion, type LookupRequest, type SubtitleRegions, type VideoHandle } from '../shared/ipc'
import type { DictionaryService } from './dictionary/service'
import { inspectDictionaryFolder } from './dictionary/eb'
import {
  cleanQueryString,
  isAllowedExternalUrl,
  isPositiveInt,
  isTrustedUrl,
  isVideoPath,
  isZipPath,
  VIDEO_EXTS,
} from './security'
import { isMojiUrl, openLookupWindow } from './lookupWindow'
import type { VideoRegistry } from './video'
import { basename, isAbsolute, join } from 'node:path'
import { VideoLibrary, readCompanions } from './library'
import { SubtitleJobs } from './subtitleJobs'
import { BilibiliImports, videoLink } from './bilibili'
import { VideoIdentityIndex } from './videoIdentity'
import type { RelinkPlan } from '../shared/ipc'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { pythonExecutable } from './python'
import { LearningData } from './learningData'
import { Updates } from './updates'
import { readBackup } from './learningBackup'
import type { BrowserData } from '../shared/learning'
import { mkdir, stat, writeFile } from 'node:fs/promises'
import { buildReport, SessionIssues } from './diagnostics'
import { feedbackEndpoint } from '../shared/feedback'
import { submitFeedback } from './feedback'

export interface IpcDeps {
  dictionaries: DictionaryService
  videos: VideoRegistry
  /** 开发时 vite 开发服务器的地址（打包后为 undefined） */
  devUrl: string | undefined
}

function windowOf(e: IpcMainInvokeEvent): BrowserWindow | undefined {
  return BrowserWindow.fromWebContents(e.sender) ?? undefined
}

const runPython = promisify(execFile)

function isBilibiliPlayer(url: string) {
  const parsed = URL.parse(url)
  return parsed?.origin === 'https://player.bilibili.com' && parsed.pathname === '/player.html'
}

export function registerIpc(deps: IpcDeps): void {
  const issues = new SessionIssues()
  /** 包一层：先验证来源，再执行；出错时抛出的是简短信息 */
  const handle = <A extends unknown[], R>(channel: string, fn: (e: IpcMainInvokeEvent, ...args: A) => R | Promise<R>) => {
    ipcMain.handle(channel, async (e, ...args) => {
      if (!isTrustedUrl(e.senderFrame?.url, deps.devUrl)) throw new Error('拒绝：请求来源不可信')
      try {
        return await fn(e, ...(args as A))
      } catch (error) {
        const interrupted = channel === IPC.videoPrepare && error instanceof Error
          && ['应用正在关闭', '字幕任务已删除'].includes(error.message)
        if (!interrupted) issues.record(channel, error)
        throw error
      }
    })
  }

  const learning = new LearningData(app.getPath('userData'), deps.devUrl ? new URL(deps.devUrl).origin : 'app://renderer')
  app.once('will-quit', () => learning.close())
  let importing = 0
  const updates = new Updates(learning, () => jobs.hasWork || importing > 0 || readingFrame)
  const mainWindow = (e: IpcMainInvokeEvent) => {
    const win = windowOf(e)
    if (!win || e.senderFrame !== e.sender.mainFrame) throw Error('请在主窗口操作')
    return win
  }
  handle(IPC.updateStartup, (e, healthy: boolean) => { mainWindow(e); return updates.startup(healthy) })
  handle(IPC.updateConfigure, (e, feed: string, automatic: boolean) => {
    mainWindow(e)
    return updates.configure(feed, automatic)
  })
  handle(IPC.updateCheck, (e, local: boolean) => updates.check(mainWindow(e), local === true))
  handle(IPC.updateDownload, (e, fullFallback: unknown) => {
    mainWindow(e)
    return updates.download(p => { if (!e.sender.isDestroyed()) e.sender.send(IPC.updateProgress, p) }, fullFallback === true)
  })
  handle(IPC.updateCancel, e => { mainWindow(e); updates.cancel() })
  handle(IPC.updateInstall, (e, browser: BrowserData) => updates.install(mainWindow(e), browser))
  handle(IPC.learningOpen, (_e, legacy: string | null, browser?: BrowserData) => learning.open(legacy, browser))
  handle(IPC.learningSave, (_e, previous: string, next: string) => learning.save(previous, next))
  handle(IPC.learningPending, () => learning.pending())
  handle(IPC.learningBegin, (_e, data: BrowserData | null) => learning.begin(data))
  handle(IPC.learningFinish, (_e, rollback: boolean) => learning.finish(rollback))
  handle(IPC.learningBackups, async () => {
    await mkdir(learning.directory, { recursive: true })
    if (await shell.openPath(learning.directory)) throw Error('无法打开自动备份目录')
  })
  const filters = [{ name: 'KotoBun 学习备份', extensions: ['kotobun'] }]
  handle(IPC.learningExport, async (e, data: BrowserData) => {
    const win = windowOf(e)
    if (!win) throw Error('请从学习窗口导出')
    const file = await dialog.showSaveDialog(win, {
      title: '导出学习数据', filters,
      defaultPath: 'KotoBun-' + new Date().toISOString().replace(/[:.]/g, '-') + '.kotobun',
    })
    if (file.canceled || !file.filePath) return false
    if (!/\.kotobun$/i.test(file.filePath)) throw Error('请保留 .kotobun 文件扩展名')
    learning.export(file.filePath, data)
    return true
  })
  handle(IPC.learningSelect, async e => {
    const win = windowOf(e)
    if (!win) throw Error('请从学习窗口恢复')
    const file = await dialog.showOpenDialog(win, { title: '选择学习备份', filters, properties: ['openFile'] })
    if (file.canceled || !file.filePaths.length) return false
    const snapshot = readBackup(file.filePaths[0])
    const count = JSON.parse(snapshot.clips).length
    const confirmation = await dialog.showMessageBox(win, {
      type: 'warning', title: '恢复学习数据', message: '用这份备份替换当前学习数据？',
      detail: basename(file.filePaths[0]) + '\n' + count + ' 条收藏，' + snapshot.browser.manual.length + ' 份手动字幕。\n\n将替换收藏、观看记录、分集设置、手动字幕和字幕语料。程序会先备份当前数据，再重新加载窗口。视频和词典保留。',
      buttons: ['取消', '备份当前数据并恢复'], defaultId: 0, cancelId: 0, noLink: true,
    })
    if (confirmation.response !== 1) return false
    learning.select(snapshot)
    return true
  })

  handle(IPC.appTheme, (e, theme: unknown) => {
    const win = windowOf(e)
    if (win && (theme === 'light' || theme === 'dark')) applyWindowTheme(win, theme)
  })
  const ai = new SentenceAI(join(app.getPath('userData'), 'sentence-ai.json'), safeStorage)
  handle(IPC.aiGet, () => ai.get())
  handle(IPC.aiCheck, (_e, config: unknown) => ai.check(config))
  handle(IPC.aiSet, (_e, config: unknown, key: unknown) => ai.set(config, key))
  handle(IPC.aiCancel, (e, id: unknown) => ai.cancel(e.sender.id, id))
  handle(IPC.aiAsk, async (e, request: unknown) => {
    const owner = e.sender.id
    const abort = () => ai.cancel(owner)
    e.sender.once('destroyed', abort)
    try { return await ai.ask(owner, request) }
    finally { e.sender.removeListener('destroyed', abort) }
  })

  // ------------------------------------------------------------ 词典

  handle(IPC.dictList, () => deps.dictionaries.list())
  handle(IPC.dictInstallStarter, () => {
    if (importing) throw Error('正在导入其他词典，请稍后再试')
    deps.dictionaries.installStarter()
  })

  handle(IPC.dictImport, async (e, req?: DictImportRequest) => {
    const acceptsBook = (p: unknown): p is string =>
      typeof p === 'string' && p.length < 1024 && !p.includes('\0') && isAbsolute(p)
      && (/^catalogs?$/i.test(basename(p)) || /(?:\.mdx|\.tar\.gz|\.tgz)$/i.test(p) || isZipPath(p))
    let paths: string[]
    const kind = req?.kind === 'grammar' ? 'grammar' : 'word'
    if (req?.paths !== undefined) {
      if (!Array.isArray(req.paths) || req.paths.length === 0 || req.paths.length > 20 || !req.paths.every(acceptsBook)) {
        throw new Error('请选择 1～20 个词典文件（ZIP、TAR.GZ、TGZ、MDX 或辞书目录文件）')
      }
      paths = req.paths
    } else {
      const win = windowOf(e)
      const title = kind === 'grammar' ? '导入文法' : '导入词书'
      const prompt = (options: Electron.MessageBoxOptions) => win
        ? dialog.showMessageBox(win, options)
        : dialog.showMessageBox(options)
      const { response } = await prompt({
        type: 'question', title, message: '选择导入方式',
        buttons: ['选择文件', '选择文件夹', '取消'], defaultId: 0, cancelId: 2, noLink: true,
      })
      if (response !== 0 && response !== 1) return []
      const folder = response === 1
      const options: Electron.OpenDialogOptions = folder
        ? { title: '选择辞书文件夹', properties: ['openDirectory'] }
        : {
            title: '选择词典压缩包、MDX 或辞书目录文件',
            properties: ['openFile', 'multiSelections'],
            filters: [{ name: '词典文件', extensions: ['*'] }],
          }
      const selected = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
      if (selected.canceled || !selected.filePaths.length) return []
      if (folder) {
        const books = await inspectDictionaryFolder(selected.filePaths[0])
        if (books.length > 4) {
          const fileOptions: Electron.OpenDialogOptions = {
            title: '找到多本辞书，请选择要导入的文件',
            defaultPath: selected.filePaths[0],
            properties: ['openFile'],
          }
          const file = win ? await dialog.showOpenDialog(win, fileOptions) : await dialog.showOpenDialog(fileOptions)
          if (file.canceled || !file.filePaths.length) return []
          if (!file.filePaths.every(acceptsBook)) throw new Error('请选择词典文件')
          paths = file.filePaths
        } else {
          const single = books.length === 1
          const confirmation = await prompt({
            type: 'question', title, message: single ? books[0].title : '选择要导入的辞书',
            buttons: [...(single ? ['导入'] : books.map(book => book.title)), '取消'],
            defaultId: 0, cancelId: books.length, noLink: true,
          })
          const book = books[confirmation.response]
          if (!book) return []
          paths = [book.path]
        }
      } else {
        if (!selected.filePaths.every(acceptsBook)) throw new Error('请选择 ZIP、TAR.GZ、TGZ、MDX、CATALOG 或 CATALOGS')
        paths = selected.filePaths
      }
    }
    importing++
    try {
      const result = await deps.dictionaries.import(paths, req?.replace === true, (p) => {
        if (!e.sender.isDestroyed()) e.sender.send(IPC.dictProgress, p)
      }, kind)
      for (const item of result) if (item.code === 'ERROR') issues.record(IPC.dictImport)
      return result.map(item => ({ ...item, kind }))
    } finally { importing-- }
  })

  handle(IPC.dictSetEnabled, (_e, id: unknown, enabled: unknown) => {
    if (!isPositiveInt(id) || typeof enabled !== 'boolean') throw new Error('参数不对')
    deps.dictionaries.setEnabled(id, enabled)
  })

  handle(IPC.dictReorder, (_e, ids: unknown) => {
    if (!Array.isArray(ids) || ids.length > 200 || !ids.every(isPositiveInt)) throw new Error('参数不对')
    deps.dictionaries.reorder(ids as number[])
  })

  handle(IPC.dictRemove, async (_e, id: unknown) => {
    if (!isPositiveInt(id)) throw new Error('参数不对')
    await deps.dictionaries.remove(id)
  })

  handle(IPC.dictLookup, (_e, req: unknown) => {
    const r = req as Partial<LookupRequest> | null
    const surface = cleanQueryString(r?.surface)
    const base = cleanQueryString(r?.base)
    const reading = r?.reading === undefined ? undefined : cleanQueryString(r.reading)
    if (surface === null || base === null || reading === null) throw new Error('参数不对')
    return deps.dictionaries.lookup({
      surface, base, reading,
      kind: r?.kind === 'grammar' ? 'grammar' : 'word',
      includeRelatedGrammar: r?.includeRelatedGrammar === true,
    })
  })

  // ------------------------------------------------------------ 视频

  const identities = new VideoIdentityIndex(join(app.getPath('userData'), 'video-identities.json'))
  const library = new VideoLibrary(join(app.getPath('userData'), 'video-folders.json'), identities)
  const resolveRenames = async (paths: string[]) => {
    const renames = await identities.resolve(paths)
    if (renames.length) {
      library.renameFiles(renames)
      for (const { from, to } of renames) deps.videos.rename(from, to)
    }
    return renames
  }
  handle(IPC.videoResolveRenames, (_e, paths: unknown) => {
    if (!Array.isArray(paths) || paths.length > 512 || !paths.every(isVideoPath)) throw new Error('视频路径参数无效')
    return resolveRenames(paths)
  })
  handle(IPC.libraryList, () => library.list())
  function trackedVideos(paths: unknown) {
    if (!Array.isArray(paths) || paths.length > 50000) throw Error('视频记录无效')
    const known = new Map(identities.knownPaths().map(path => [path.toLowerCase(), path]))
    return [...new Set(paths.filter(isVideoPath).map(path => known.get(path.toLowerCase()) ?? path))]
  }
  handle(IPC.libraryMissing, async (e, paths: unknown) => {
    mainWindow(e)
    const sources = library.sources()
    const videos = [...new Set([...sources.files, ...trackedVideos(paths)])]
    const missing: string[] = []
    for (let i = 0; i < videos.length; i += 32) {
      const batch = videos.slice(i, i + 32)
      const present = await Promise.all(batch.map(p => stat(p).then(info => info.isFile(), () => false)))
      missing.push(...batch.filter((_, j) => !present[j]))
    }
    return missing
  })
  // 目标只接受当前窗口原生选择框的返回值。确认时重新核对文件和匹配结果。
  let proposal: { plan: RelinkPlan; sender: WebContents; extra: string[] } | undefined
  handle(IPC.libraryPlanRelink, async (e, from: unknown, folder: unknown, paths: unknown) => {
    const win = mainWindow(e)
    const extra = trackedVideos(paths)
    const sources = library.sources()
    if (typeof from !== 'string' || typeof folder !== 'boolean' ||
        (folder ? !sources.folders.includes(from) : !isVideoPath(from) ||
          ![...sources.files, ...extra, ...identities.knownPaths()].includes(from))) throw Error('请选择已失联的视频或文件夹')
    proposal = undefined
    const pick = await dialog.showOpenDialog(win, folder
      ? { title: '选择移动后的文件夹', properties: ['openDirectory'] }
      : { title: '选择移动后的视频', properties: ['openFile'], filters: [{ name: '视频', extensions: [...VIDEO_EXTS].map(x => x.slice(1)) }] })
    if (pick.canceled || !pick.filePaths.length) return null
    const to = pick.filePaths[0]
    const result = await library.planRelink(from, to, folder, extra)
    if (folder && !result.changes.length && result.skipped) throw Error('没有找到能确认的同一集。请核对目录层级，或展开失联视频逐集定位。')
    const plan = { id: randomUUID(), from, to, folder, ...result }
    proposal = { plan, sender: e.sender, extra }
    return plan
  })
  handle(IPC.libraryCommitRelink, async (e, id: unknown) => {
    mainWindow(e)
    if (!proposal || proposal.sender !== e.sender || proposal.plan.id !== id) throw Error('请重新选择视频位置')
    const { plan, extra } = proposal
    proposal = undefined
    const { from, to, folder, changes, skipped, unverified } = plan
    const check = await library.planRelink(from, to, folder, extra)
    if (check.skipped !== skipped || check.unverified !== unverified || JSON.stringify(check.changes) !== JSON.stringify(changes)) {
      throw Error('视频或记录已变化，请重新选择位置')
    }
    const originals = changes.map(item => ({ ...item, owner: identities.cachePath(item.from), stamp: identities.lastStamp(item.from) }))
    if (originals.some(item => jobs.busyFor(item.owner) || jobs.busyFor(identities.cachePath(item.to)))) {
      throw Error('这些视频还有字幕任务，请在任务结束后重新关联')
    }
    await library.commitRelink(from, to, folder, changes, unverified > 0)
    let cacheWarnings = 0
    for (const item of originals) {
      deps.videos.rename(item.from, item.to)
      if (!unverified && item.stamp) {
        try { await jobs.reuseCompleted(item.owner, item.stamp, item.to) }
        catch { cacheWarnings++ }
      }
    }
    return { cacheWarnings }
  })
  const tools = join(import.meta.dirname, '../../tools/ocr_subs')
  const imports = new BilibiliImports(join(app.getPath('userData'), 'B站视频'), tools)
  handle(IPC.libraryImportLink, async (_e, url: unknown) => {
    const { key } = videoLink(url)
    const path = await library.linkedFile(key) ?? await imports.import(url)
    if (typeof path !== 'string') return path
    library.setFolder(path, true, true)
    return path
  })
  handle(IPC.libraryBindLink, async (e, url: unknown) => {
    const { key } = videoLink(url)
    const win = windowOf(e)
    const options: Electron.OpenDialogOptions = {
      title: '为 ' + key + ' 选择本地视频', properties: ['openFile'],
      filters: [{ name: '视频', extensions: [...VIDEO_EXTS].map(ext => ext.slice(1)) }],
    }
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    if (result.canceled || !result.filePaths.length) return null
    const path = result.filePaths[0]
    if (!isVideoPath(path)) throw new Error('请选择受支持的视频文件')
    library.setFolder(path, true, true, key)
    return path
  })
  handle(IPC.libraryAdd, async (e, kind?: 'files' | 'folder') => {
    const win = windowOf(e)
    const files = kind === 'files'
    const options: Electron.OpenDialogOptions = files
      ? { title: '添加视频到库', properties: ['openFile','multiSelections'], filters: [{ name: '视频', extensions: [...VIDEO_EXTS].map(x => x.slice(1)) }] }
      : { title: '添加视频文件夹', properties: ['openDirectory'] }
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    if (result.canceled) return false
    for (const path of result.filePaths) library.setFolder(path, true, files)
    return result.filePaths.length > 0
  })
  handle(IPC.libraryRemove, (_e, folder: unknown) => {
    if (typeof folder !== 'string') throw new Error('文件夹参数无效')
    library.setFolder(folder, false)
  })
  const registeredPath = (url: unknown) => {
    const match = typeof url === 'string' && /^subtrainer-video:\/\/v\/([a-f0-9-]{36})$/.exec(url)
    const path = match && deps.videos.resolve(match[1])
    if (!path) throw new Error('视频尚未登记')
    return path
  }
  handle(IPC.videoCompanions, (_e, url: unknown, layoutOnly?: boolean, choice?: import('../shared/ipc').CompanionChoice) =>
    readCompanions(registeredPath(url), layoutOnly === true, choice))
  let readingFrame = false
  async function readFrame(args: string[], image?: Buffer) {
    const task = runPython(pythonExecutable(tools), [join(tools, 'frame_lookup.py'), ...args], {
      windowsHide: true, timeout: 60_000, maxBuffer: 256 * 1024, env: { ...process.env, PYTHONUTF8: '1' },
    })
    if (image) {
      const stdin = task.child.stdin
      stdin?.once('error', () => { /* Process startup and worker errors are handled by task. */ })
      stdin?.end(image)
    }
    const { stdout } = await task
    const line: unknown = JSON.parse(stdout.trim().split(/\r?\n/).at(-1) || 'null')
    if (typeof line !== 'string') throw new Error()
    return line
  }
  handle(IPC.videoFrameText, async (_e, url: unknown, seconds: number, region: number[], reviewEnd?: number) => {
    const path = registeredPath(url)
    if (!Number.isFinite(seconds) || seconds < 0 || !Array.isArray(region) || region.length !== 4 ||
      (reviewEnd !== undefined && (!Number.isFinite(reviewEnd) || reviewEnd <= seconds)) ||
      !region.every(n => Number.isFinite(n) && n >= 0 && n <= 1) ||
      region[0] >= region[2] || region[1] >= region[3]) throw new Error('字幕区域或播放时间无效')
    if (readingFrame) throw new Error('正在识别上一帧，请稍后重试')
    readingFrame = true
    try {
      const args = [path, String(seconds), region.join(',')]
      if (reviewEnd !== undefined) args.push(String(reviewEnd))
      return await readFrame(args)
    } catch {
      throw new Error('识别当前画面失败，请检查视频、日语识别模型和 Python 环境')
    } finally {
      readingFrame = false
    }
  })
  const snapshots = new WeakMap<WebContents, { id: string; image: NativeImage }>()
  const originalStudy = new BilibiliStudy()
  const saveSnapshot = (sender: WebContents, shot: NativeImage) => {
    const image = nativeImage.createFromBuffer(shot.toPNG())
    const id = randomUUID()
    snapshots.set(sender, { id, image })
    return { id, preview: image.toDataURL() }
  }
  handle(IPC.originalStudy, async (e, url: unknown) => {
    const owner = windowOf(e)
    if (!owner || e.senderFrame !== e.sender.mainFrame) throw new Error('请在学习窗口中打开原站')
    const shot = await originalStudy.open(owner, url)
    if (shot === 'blocked') return shot
    return shot && saveSnapshot(e.sender, shot)
  })
  handle(IPC.clipboardSubtitleText, async e => {
    if (!windowOf(e)?.isFocused() || e.senderFrame !== e.sender.mainFrame) throw new Error('请在学习窗口中粘贴字幕截图')
    if (readingFrame) throw new Error('正在识别上一帧，请稍后重试')
    readingFrame = true
    try {
      const item = (await clipboard.read()).find(entry => entry.types.includes('image/png'))
      if (!item) throw new Error('剪贴板里没有图片，请先截取日文字幕行')
      const png = await item.getType('image/png')
      if (png.size > 8 * 1024 * 1024) throw new Error('截图过大，请只截取字幕行')
      const crop = Buffer.from(await png.arrayBuffer())
      if (crop.length < 24 || crop.readUInt32BE(16) * crop.readUInt32BE(20) > 4096 * 2160) {
        throw new Error('截图尺寸无效，请只截取字幕行')
      }
      return await readFrame(['--image-stdin'], crop).catch(() => {
        throw new Error('字幕截图识别失败，请检查日语识别模型和 Python 环境')
      })
    } finally {
      readingFrame = false
    }
  })
  handle(IPC.closeOriginalStudy, () => originalStudy.close())
  handle(IPC.captureOnlineFrame, async e => {
    const win = windowOf(e)
    const frame = e.senderFrame
    if (!win?.isVisible() || win.isMinimized() || frame !== e.sender.mainFrame) throw new Error('请在可见的学习窗口中截取画面')
    if (!frame.frames.some(child => isBilibiliPlayer(child.url))) throw new Error('请等待 B 站播放器加载后重试')
    const box = await frame.executeJavaScript(`(() => {
      const player = Array.from(document.querySelectorAll('iframe')).find(el => {
        const u = URL.parse(el.src);
        return u?.origin === 'https://player.bilibili.com' && u.pathname === '/player.html';
      });
      if (!player) return null;
      const r = player.getBoundingClientRect();
      if (r.width < 8 || r.height < 8 || r.left < 0 || r.top < 0 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1) return null;
      return r.toJSON();
    })()`) as FrameRegion | null
    if (!box) throw new Error('请将播放器完整显示在窗口内后重试')
    const zoom = e.sender.getZoomFactor()
    const shot = await e.sender.capturePage({
      x: Math.round(box.x * zoom), y: Math.round(box.y * zoom),
      width: Math.round(box.width * zoom), height: Math.round(box.height * zoom),
    })
    if (shot.isEmpty()) throw new Error('当前画面无法截图，请重试')
    // Detach the device scale so crop coordinates below are always physical pixels.
    return saveSnapshot(e.sender, shot)
  })
  handle(IPC.videoOnlineFrameText, async (e, id: string, region: FrameRegion) => {
    const snapshot = snapshots.get(e.sender)
    if (!snapshot || snapshot.id !== id || e.senderFrame !== e.sender.mainFrame) throw new Error('画面已更新，请重新截取')
    if (!region || ![region.x, region.y, region.width, region.height].every(Number.isFinite) ||
      region.x < 0 || region.y < 0 || region.width <= 0 || region.height <= 0 ||
      region.x + region.width > 1.000001 || region.y + region.height > 1.000001) throw new Error('请在定格画面内框选字幕')
    const size = snapshot.image.getSize()
    const x = Math.floor(region.x * size.width), y = Math.floor(region.y * size.height)
    const width = Math.min(size.width, Math.ceil((region.x + region.width) * size.width)) - x
    const height = Math.min(size.height, Math.ceil((region.y + region.height) * size.height)) - y
    if (width < 8 || height < 8) throw new Error('选区太小，请框住完整的日文字幕行')
    if (readingFrame) throw new Error('正在识别上一帧，请稍后重试')
    readingFrame = true
    try {
      const crop = snapshot.image.crop({ x, y, width, height }).toPNG()
      if (crop.length > 8 * 1024 * 1024) throw new Error('选区过大，请缩小到日文字幕行')
      return await readFrame(['--image-stdin'], crop).catch(() => {
        throw new Error('识别当前画面失败，请检查日语识别模型和 Python 环境')
      })
    } finally {
      readingFrame = false
    }
  })
  const jobs = new SubtitleJobs(tools, join(app.getPath('userData'), 'subtitles'))
  let checking: Promise<string> | undefined
  let preview = ''
  let uploading = false
  handle(IPC.feedbackSubmit, async (e, report: unknown, message: unknown) => {
    mainWindow(e)
    if (uploading) return 'limited'
    uploading = true
    try { return await submitFeedback(feedbackEndpoint, preview, report, message) }
    finally { uploading = false }
  })
  handle(IPC.diagnosticsPreview, async e => {
    mainWindow(e)
    checking ??= buildReport({
      appVersion: app.getVersion(), packaged: app.isPackaged, tools, issues,
      queue: () => jobs.counts(),
      dictionaries: () => deps.dictionaries.list().filter(d => d.enabled).length,
    }).finally(() => { checking = undefined })
    preview = await checking
    return preview
  })
  handle(IPC.diagnosticsSave, async (e, report: unknown) => {
    const win = mainWindow(e)
    if (!preview || preview !== report) throw Error('请先重新生成报告')
    const snapshot = preview
    const result = await dialog.showSaveDialog(win, {
      title: '保存诊断报告',
      defaultPath: 'KotoBun-diagnostics-' + Date.now() + '.txt',
      filters: [{ name: '文本报告', extensions: ['txt'] }],
    })
    if (result.canceled || !result.filePath) return false
    if (!/\.txt$/i.test(result.filePath)) throw Error('请选择文本文件')
    try { await writeFile(result.filePath, snapshot, { encoding: 'utf8', flag: 'wx' }) }
    catch { throw Error('请使用新的文件名并检查保存位置') }
    return true
  })
  const recovery = jobs.recover(async () => (await library.list()).videos.map(v => v.path),
    path => identities.cachePath(path))
  handle(IPC.subtitleRecovery, async e => {
    mainWindow(e)
    const warning = await recovery
    const { tasks, skipped } = jobs.restored(path => deps.videos.register(path))
    return { tasks, warning: warning || (skipped ? '部分字幕任务的视频已离线，请检查视频库后重试。' : '') }
  })
  handle(IPC.libraryCachedEpisodes, async () => {
    const { videos } = await library.list()
    const paths: string[] = []
    for (const { path } of videos) {
      if (await jobs.hasCachedJapanese(path, identities.cachePath(path))) paths.push(path)
    }
    return paths
  })
  app.once('before-quit', () => jobs.close())
  handle(IPC.videoCached, (_e, url: unknown) => {
    const path = registeredPath(url)
    return jobs.cached(path, identities.cachePath(path))
  })
  handle(IPC.subtitleControl, async (_e, url: unknown, action: unknown) => {
    await recovery
    if (action !== 'pause' && action !== 'resume' && action !== 'delete') throw new Error('字幕任务操作无效')
    const path = registeredPath(url)
    return jobs.control(path, action, identities.cachePath(path))
  })
  handle(IPC.subtitlePriority, async (e, url: string, seconds: number) => {
    mainWindow(e)
    await recovery
    const path = registeredPath(url)
    jobs.prioritize(identities.cachePath(path), url, seconds)
  })
  handle(IPC.videoPrepare, async (e, url: string, retry?: boolean, regions?: SubtitleRegions, priority?: number) => {
    await recovery
    const path = registeredPath(url)
    return jobs.prepare(path, (message, partial) => {
      if (!e.sender.isDestroyed()) e.sender.send(IPC.subtitleProgress, url, message, partial)
    }, retry === true, identities.cachePath(path), () => registeredPath(url), regions, { url, priority })
  })

  const toHandle = (path: string, preview = false): VideoHandle => {
    const v = deps.videos.register(path)
    if (!preview) library.setFolder(v.path, true, true)
    return { url: v.url, name: v.name, path: v.path }
  }

  handle(IPC.videoOpenDialog, async (e): Promise<VideoHandle | null> => {
    const win = windowOf(e)
    const opts = {
      title: '选择视频',
      properties: ['openFile'] as 'openFile'[],
      filters: [
        { name: '视频', extensions: [...VIDEO_EXTS].map((x) => x.slice(1)) },
        { name: '所有文件', extensions: ['*'] },
      ],
    }
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (r.canceled || r.filePaths.length === 0) return null
    return toHandle(r.filePaths[0])
  })

  handle(IPC.videoRegister, async (_e, path: unknown, mode?: unknown): Promise<VideoHandle> => {
    if (!isVideoPath(path)) throw new Error('不是受支持的视频文件')
    const renames = await resolveRenames([path])
    return toHandle(renames[0]?.to ?? path, mode === 'preview')
  })

  // ------------------------------------------------------------ 其他

  handle(IPC.shellOpenExternal, async (_e, url: unknown) => {
    if (!isAllowedExternalUrl(url)) throw new Error('只能打开 http 或 https 链接')
    await shell.openExternal(url)
  })

  handle(IPC.lookupOpen, (_e, url: unknown) => {
    if (!isMojiUrl(url)) throw new Error('只能打开 MOJi 辞書的链接')
    openLookupWindow(url)
  })

  handle(
    IPC.appInfo,
    (): AppInfo => ({
      version: app.getVersion(),
      platform: process.platform,
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
    }),
  )
}
