import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { createInterface } from 'node:readline'
import type { PreparedSubtitles, RestoredSubtitleTask, SubtitlePartial, SubtitleRegions, VideoHandle } from '../shared/ipc'
import { isVideoPath } from './security'

type Notify = (message: string, partial?: SubtitlePartial) => void
type State = 'queued' | 'running' | 'paused' | 'deleted'
type Task = {
  owner: string
  version: string
  percent?: number
  currentPath: () => string
  retry: boolean
  regions?: SubtitleRegions
  status: State
  message: string
  partial?: SubtitlePartial
  latest?: Notify
  url?: string
  priority?: number
  listeners: Set<Notify>
  result: Promise<PreparedSubtitles>
  resolve: (value: PreparedSubtitles) => void
  reject: (error: unknown) => void
}
type Attempt = { task: Task; interrupted: boolean; stop?: () => void; prioritize?: () => void; done?: Promise<void> }

function validPriority(seconds: number) {
  return Number.isFinite(seconds) && seconds >= 0 && seconds <= Number.MAX_SAFE_INTEGER / 1000
}

const partialPrefix = 'KOTOBUN_PARTIAL '
function readPartial(line: string): SubtitlePartial | undefined {
  if (line.length > 8 * 1024 * 1024) return
  try {
    const { ja, zh, through, ranges } = JSON.parse(line.slice(partialPrefix.length))
    if (typeof ja !== 'string' || typeof zh !== 'string' || !validPriority(through)) return
    // 旧版工作进程只能表示从头连续识别的台词。
    if (ranges === undefined) return through && (ja.trim() || zh.trim()) ? { ja, zh, through } : undefined
    if (!Array.isArray(ranges) || !ranges.length) return
    let end = 0
    for (const range of ranges) {
      if (!Array.isArray(range) || range.length !== 2 || !validPriority(range[0]) || !validPriority(range[1])
        || range[0] < end || range[0] >= range[1]) return
      end = range[1]
    }
    return { ja, zh, through, ranges }
  } catch {
    // 可忽略损坏的中间结果，仍由最终清单决定任务是否成功。
    return
  }
}

function emptyResult(message: string, cached: boolean): PreparedSubtitles {
  return { files: [], cached, message, emptyReason: message.includes('内封位图') ? 'bitmap' : 'no-text' }
}

const toolUnavailable = '字幕工具未能启动，请在「设置 → 诊断与反馈」检查运行环境'
function workerFailure(stderr: string): Error {
  // The final line alone may be a command-line installation hint, or contain a private path.
  if (/缺少日文识别模型|download_models\.py/.test(stderr)) {
    return Error('缺少日文识别模型，请在「设置 → 诊断与反馈」检查模型，或重新完整解压软件')
  }
  if (/找不到 ffmpeg|No module named|DLL load failed|can't open file/i.test(stderr)) return Error(toolUnavailable)
  if (/No space left|disk full|\[Errno 28\]|\[WinError 112\]/i.test(stderr)) {
    return Error('磁盘空间不足，请清理空间后重试')
  }
  if (/Permission denied|Access is denied|\[WinError 5\]/i.test(stderr)) {
    return Error('无法读写字幕文件，请检查视频和缓存目录的访问权限')
  }
  if (/ffmpeg 打不开这个文件|无法读取视频画面|无法打开视频/.test(stderr)) {
    return Error('无法读取视频，请检查文件是否完整、编码是否受支持，或手动导入字幕')
  }
  return Error('字幕处理已中断，请重试或在「设置 → 诊断与反馈」检查运行环境')
}

const digest = (text: string) => createHash('sha256').update(text).digest('hex')
const fileKey = (owner: string, info: { size: number; mtimeMs: number }) =>
  digest(JSON.stringify([1, owner, info.size, info.mtimeMs]))
async function versionKey(video: string, owner: string) {
  return fileKey(owner, await stat(video))
}

function validRegions(regions: SubtitleRegions) {
  return !!regions && [regions.ja, regions.zh].every(box =>
    Array.isArray(box) && box.length === 4 && box.every(v => Number.isFinite(v) && v >= 0 && v <= 1)
      && box[0] < box[2] && box[1] < box[3])
}

type SavedTask = { id: string; version: string; paused: boolean; retry: boolean; percent?: number; regions?: SubtitleRegions; priority?: number }
function validRecord(row: SavedTask): boolean {
  return !!row && typeof row.id === 'string' && /^[0-9a-f]{64}$/.test(row.id)
    && typeof row.version === 'string' && /^[0-9a-f]{64}$/.test(row.version)
    && typeof row.paused === 'boolean' && typeof row.retry === 'boolean'
    && (row.regions === undefined || row.retry && validRegions(row.regions))
    && (row.priority === undefined || validPriority(row.priority))
    && (row.percent === undefined || Number.isInteger(row.percent) && row.percent >= 0 && row.percent <= 99)
}

export class SubtitleJobs {
  private pending = new Map<string, Task>()
  private deleting = new Map<string, Promise<void>>()
  private active?: Attempt
  private closing = false
  private get queueFile() { return join(this.cache, '..', 'subtitle-queue.json') }

  constructor(private tools: string, private cache: string) {}

  get hasWork() { return this.active !== undefined || this.pending.size > 0 || this.deleting.size > 0 }

  busyFor(owner: string) {
    return this.pending.has(owner) || this.active?.task.owner === owner || this.deleting.has(owner)
  }

  // 跨盘复制可能只改变修改时间。仅迁移已验证视频的完整结果，保留旧目录供回退。
  async reuseCompleted(owner: string, previous: { size: number; mtimeMs: number }, video: string) {
    const before = join(this.cache, fileKey(owner, previous))
    const info = await stat(video)
    const after = join(this.cache, fileKey(owner, info))
    if (info.size !== previous.size || before === after || !existsSync(join(before, 'result.json'))) return
    const result = await this.result(before, true)
    if (!result.files.length || existsSync(join(after, 'result.json'))) return
    if (this.busyFor(owner)) throw Error('字幕任务尚未结束')
    await mkdir(after, { recursive: true })
    await writeFile(join(after, 'episode.id'), digest(owner), 'utf8')
    for (const { name, text } of result.files) await writeFile(join(after, name), text, { flag: 'wx' })
    const manifest = { files: result.files.map(f => f.name), message: result.message }
    await writeFile(join(after, 'result.json'), JSON.stringify(manifest), { flag: 'wx' })
  }

  counts() {
    const counts = { running: 0, queued: 0, paused: 0 }
    for (const task of this.pending.values()) {
      if (task.status !== 'deleted') counts[task.status]++
    }
    return counts
  }

  // The queue stores hashes only. A saved record never supplies a path or a playback URL.
  async recover(list: () => Promise<string[]>, cachePath: (path: string) => string): Promise<string> {
    if (!existsSync(this.queueFile)) return ''
    try {
      const file = JSON.parse(readFileSync(this.queueFile, 'utf8'))
      if (file?.schema !== 1 || !Array.isArray(file.tasks)) throw Error('字幕队列格式无效')
      const rows: SavedTask[] = file.tasks
      if (!rows.length) return ''
      const videos = new Map<string, { path: string; owner: string }>()
      for (const path of await list()) {
        if (!isVideoPath(path)) continue
        const owner = cachePath(path)
        videos.set(digest(owner), { path, owner })
      }
      if (this.closing) return ''
      let skipped = 0
      for (const row of rows) {
        const video = validRecord(row) && videos.get(row.id)
        if (!video || this.pending.has(video.owner)) { skipped++; continue }
        const { path, owner } = video
        let info
        try { info = statSync(path) } catch { skipped++; continue }
        if (!info?.isFile() || fileKey(owner, info) !== row.version) { skipped++; continue }
        const task = this.add(owner, row.version, () => path, row.retry, row.paused, row.regions)
        task.percent = row.percent
        task.priority = row.priority
      }
      if (skipped) {
        this.persist()
        return '已跳过 ' + skipped + ' 个无法匹配原视频的字幕任务，请核对视频库后重新加载。'
      }
      return ''
    } catch {
      return '无法恢复上次的字幕队列，请打开对应视频重试。已有字幕缓存仍保留。'
    }
  }

  // Attach the renderer before starting a worker so even a cache hit reaches the right episode.
  restored(register: (path: string) => VideoHandle) {
    const tasks: RestoredSubtitleTask[] = []
    let skipped = false
    for (const task of this.pending.values()) {
      try {
        const { path, name, url } = register(task.currentPath())
        tasks.push({ path, name, url, paused: task.status === 'paused', percent: task.percent })
      } catch {
        // A removable disk could disappear between the library scan and registration.
        if (!task.listeners.size) this.pending.delete(task.owner)
        skipped = true
      }
    }
    if (skipped) this.persist()
    return { tasks, skipped }
  }

  private persist(entries = [...this.pending.values()]) {
    const tasks: SavedTask[] = entries.map(task => ({
      id: digest(task.owner), version: task.version, retry: task.retry, paused: task.status === 'paused',
      percent: task.percent, regions: task.regions, priority: task.priority,
    }))
    const temp = this.queueFile + '.tmp'
    try {
      writeFileSync(temp, JSON.stringify({ schema: 1, tasks }), { flush: true })
      renameSync(temp, this.queueFile)
    } catch { throw Error('无法保存字幕任务，请检查用户目录和磁盘空间') }
  }

  private add(owner: string, version: string, currentPath: () => string, retry: boolean, paused: boolean, regions?: SubtitleRegions) {
    let resolve!: Task['resolve'], reject!: Task['reject']
    const result = new Promise<PreparedSubtitles>((res, rej) => { resolve = res; reject = rej })
    // Restored tasks may be closed before the renderer subscribes.
    void result.catch(() => {})
    const task: Task = { owner, version, currentPath, retry, status: paused ? 'paused' : 'queued',
      message: paused ? '已暂停' : '等待处理', listeners: new Set(), result, resolve, reject }
    if (regions) task.regions = { ja: [...regions.ja], zh: [...regions.zh] }
    this.pending.set(owner, task)
    return task
  }

  async hasCachedJapanese(video: string, owner = video): Promise<boolean> {
    try {
      const dir = join(this.cache, await versionKey(video, owner))
      const result = JSON.parse(await readFile(join(dir, 'result.json'), 'utf8'))
      return Array.isArray(result.files) && result.files.some((name: unknown) =>
        typeof name === 'string' && basename(name) === name && /\.ja\.srt$/i.test(name) && existsSync(join(dir, name)))
    } catch (error) {
      if (error instanceof SyntaxError || ['ENOENT', 'EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) return false
      throw error
    }
  }

  async cached(video: string, owner = video): Promise<PreparedSubtitles | null> {
    const dir = join(this.cache, await versionKey(video, owner))
    try {
      return await this.result(dir, true)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
  }

  async prepare(video: string, notify: Notify, retry: boolean, cachePath = video, currentPath = () => video,
    regions?: SubtitleRegions, playback?: { url: string; priority?: number }) {
    if (this.closing) throw new Error('应用正在关闭')
    if (playback?.priority !== undefined && !validPriority(playback.priority)) throw Error('字幕定位时间无效')
    if (this.deleting.has(cachePath)) throw new Error('字幕缓存正在删除')
    if (regions !== undefined && (retry !== true || !validRegions(regions))) throw Error('字幕识别区域无效，请重新调整中日文区域')
    let task = this.pending.get(cachePath)
    if (!task) {
      task = this.add(cachePath, fileKey(cachePath, statSync(video)), currentPath, retry, false, regions)
      task.priority = playback?.priority
      try { this.persist() } catch (error) {
        this.pending.delete(cachePath)
        throw error
      }
    }
    task.currentPath = currentPath
    task.listeners.add(notify)
    task.latest = notify
    task.url = playback?.url
    if (playback?.priority !== undefined) this.prioritize(cachePath, playback.url, playback.priority)
    notify(task.message)
    if (task.partial) notify(task.message, task.partial)
    this.pump()
    return task.result
  }

  // 定位只改变同一集的采样顺序，不创建任务，不改变暂停状态或队列顺序。
  prioritize(owner: string, url: string, seconds: number) {
    if (!validPriority(seconds)) throw Error('字幕定位时间无效')
    const task = this.pending.get(owner)
    if (!task || task.url !== url || task.priority === seconds) return
    task.priority = seconds
    const active = this.active
    if (active?.task === task && !active.interrupted) active.prioritize?.()
  }

  private update(task: Task, message: string) {
    task.message = message
    const times = /^进度 (\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?) 秒/.exec(message)
    if (times && Number(times[2]) > 0) task.percent = Math.min(99, Math.floor(100 * Number(times[1]) / Number(times[2])))
    task.listeners.forEach(cb => cb(message))
  }

  private pump() {
    if (this.active || this.closing) return
    const task = [...this.pending.values()].find(item => item.status === 'queued')
    if (!task || !task.listeners.size) return
    task.status = 'running'
    const attempt: Attempt = { task, interrupted: false }
    this.active = attempt
    attempt.done = this.run(attempt).then(result => {
      if (!attempt.interrupted && result) {
        this.pending.delete(task.owner)
        task.resolve(result)
      }
    }, error => {
      if (!attempt.interrupted) {
        this.pending.delete(task.owner)
        task.reject(error)
      }
    }).finally(() => {
      this.active = undefined
      if (!this.closing && !attempt.interrupted) {
        try { this.persist() } catch { console.warn('字幕队列保存失败，重启时可能重新检查已完成的任务') }
      }
      this.pump()
    })
  }

  private async run(attempt: Attempt) {
    const { task } = attempt
    const version = await versionKey(task.currentPath(), task.owner)
    if (version !== task.version) throw Error('视频文件已更改，请重新加载字幕')
    const dir = join(this.cache, version)
    if (attempt.interrupted) return
    await mkdir(dir, { recursive: true })
    // Allow removing every tracked revision, even if the video is now missing or modified.
    await writeFile(join(dir, 'episode.id'), digest(task.owner), 'utf8')
    if (attempt.interrupted) return
    if (!task.retry && existsSync(join(dir, 'result.json'))) {
      try { return await this.result(dir, true) } catch { /* rebuild incomplete results */ }
    }
    if (attempt.interrupted) return
    this.update(task, task.regions ? '正在识别画面字幕' : '正在提取内封字幕')
    const empty = await this.worker(task.currentPath(), dir, attempt)
    if (!attempt.interrupted) return empty ?? this.result(dir, false)
  }

  async control(video: string, action: 'pause' | 'resume' | 'delete', cachePath = video): Promise<void> {
    const deletion = this.deleting.get(cachePath)
    if (deletion) {
      if (action === 'delete') return deletion
      throw new Error('字幕缓存正在删除')
    }
    const task = this.pending.get(cachePath)
    if (action === 'delete') {
      if (task) {
        this.persist([...this.pending.values()].filter(t => t !== task))
        this.pending.delete(cachePath)
        task.status = 'deleted'
        task.reject(new Error('字幕任务已删除'))
      }
      const stopped = task && this.stop(task)
      const cleanup = Promise.resolve(stopped).then(() => this.clearCache(video, cachePath))
        .finally(() => this.deleting.delete(cachePath))
      this.deleting.set(cachePath, cleanup)
      return cleanup
    }
    if (!task) throw new Error('字幕任务已经结束')
    if (action === 'pause') {
      this.persist([...this.pending.values()].map(t => t === task ? { ...t, status: 'paused' } : t))
      task.status = 'paused'
      this.update(task, '已暂停')
      await this.stop(task)
    } else if (task.status === 'paused') {
      this.persist([...this.pending.values()].filter(t => t !== task).concat({ ...task, status: 'queued' }))
      task.status = 'queued'
      // Resume at the back of the queue.
      this.pending.delete(cachePath)
      this.pending.set(cachePath, task)
      this.update(task, '等待处理')
      this.pump()
    }
  }

  private stop(task: Task) {
    const active = this.active
    if (active?.task !== task) return
    if (!active.interrupted) {
      active.interrupted = true
      active.stop?.()
    }
    return active.done
  }

  private async clearCache(video: string, owner: string) {
    const current = await versionKey(video, owner).catch(() => undefined)
    const ownerId = digest(owner)
    const dirs = await readdir(this.cache, { withFileTypes: true }).catch((e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') return []
      throw e
    })
    for (const entry of dirs) {
      if (!entry.isDirectory() || !/^[0-9a-f]{64}$/.test(entry.name)) continue
      const dir = join(this.cache, entry.name)
      if (entry.name !== current) {
        const id = await readFile(join(dir, 'episode.id'), 'utf8').catch((e: NodeJS.ErrnoException) => {
          if (e.code === 'ENOENT') return ''
          throw e
        })
        if (id !== ownerId) continue
      }
      await rm(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 })
    }
  }

  close() {
    this.closing = true
    if (this.pending.size) {
      try { this.persist() } catch { console.warn('未能保存字幕任务的最新进度') }
    }
    for (const task of this.pending.values()) {
      task.reject(new Error('应用正在关闭'))
      this.stop(task)
    }
    this.pending.clear()
  }

  private async result(dir: string, cached: boolean): Promise<PreparedSubtitles> {
    const data = JSON.parse(await readFile(join(dir, 'result.json'), 'utf8'))
    if (!Array.isArray(data?.files) || typeof data.message !== 'string') throw new Error('字幕缓存无效')
    const files = []
    for (const name of data.files) {
      if (typeof name !== 'string' || basename(name) !== name || !/\.(srt|layout\.json)$/i.test(name)) {
        throw new Error('字幕缓存无效')
      }
      const text = await readFile(join(dir, name), 'utf8')
      if (text.trim()) files.push({ name, text })
    }
    // Existing manifests have no source field. OCR writes a layout alongside SRTs,
    // while extracted text tracks use .trackN[.ja|.zh].srt and no layout file.
    if (!files.some(file => /\.srt$/i.test(file.name))) {
      return emptyResult(data.files.length ? '未识别到可用字幕' : data.message, cached)
    }
    const result: PreparedSubtitles = { files, message: data.message, cached }
    if (files.some(file => /\.layout\.json$/i.test(file.name)) || data.message === '画面字幕已识别并加载') {
      result.source = 'ocr'
    } else if (files.some(file => /\.track\d+(?:\.(?:ja|zh))?\.srt$/i.test(file.name)) || data.message === '内封字幕已加载') {
      result.source = 'embedded'
    }
    return result
  }

  private worker(video: string, dir: string, attempt: Attempt): Promise<PreparedSubtitles | undefined> {
    const venv = join(this.tools, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
    const python = process.env.SUBTRAINER_PYTHON || (existsSync(venv) ? venv : 'python')
    return new Promise((resolve, reject) => {
      const args = ['-u', join(this.tools, 'prepare_video.py'), video, dir, '--controlled']
      const regions = attempt.task.regions
      if (regions) args.push('--ja-region', regions.ja.join(','), '--zh-region', regions.zh.join(','))
      const child = spawn(python, args, {
        cwd: this.tools, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
      })
      // Closing stdin requests a checkpoint; EOF also covers application termination.
      attempt.stop = () => child.stdin.end()
      child.stdin.on('error', () => { /* already exited */ })
      let blocked = false
      attempt.prioritize = () => {
        const seconds = attempt.task.priority
        if (seconds === undefined || blocked || !child.stdin.writable || attempt.interrupted) return
        // 管道暂时写满时只保留最新落点。
        if (!child.stdin.write('PRIORITY ' + seconds.toFixed(3) + '\n')) {
          blocked = true
          child.stdin.once('drain', () => {
            blocked = false
            if (attempt.task.priority !== seconds) attempt.prioritize?.()
          })
        }
      }
      attempt.prioritize()
      let error = ''
      child.stderr.setEncoding('utf8').on('data', s => { error = (error + s).slice(-2000) })
      const lines = createInterface({ input: child.stdout })
      lines.on('line', line => {
        if (attempt.interrupted) return
        const { task } = attempt
        if (line.startsWith(partialPrefix)) {
          const partial = readPartial(line)
          if (!partial || (!partial.ranges && task.partial && partial.through < task.partial.through)) return
          task.partial = partial
          // 重新打开同一集会登记新地址，只有最新订阅需要整份台词。
          task.latest?.(task.message, partial)
        } else if (/^(正在识别画面字幕|正在自动检测字幕位置|进度 |从上次的进度继续)/.test(line)) {
          this.update(task, line)
        }
      })
      child.once('error', () => reject(new Error(toolUnavailable)))
      child.once('close', code => {
        if (code === 0) return resolve(undefined)
        // Older Python workers reported this empty result via stderr without a manifest.
        const last = error.trim().split(/\r?\n/).at(-1)
        if (code === 1 && last === '内封轨未提取到文字，画面中也未识别到字幕') return resolve(emptyResult(last, false))
        reject(workerFailure(error))
      })
    })
  }
}
