import { lstat, readdir, open, realpath, stat } from 'node:fs/promises'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, join, relative, isAbsolute, resolve, sep } from 'node:path'
import type { Dirent } from 'node:fs'
import type { LibraryListing, Companions, CompanionChoice } from '../shared/ipc'
import { matchSubtitles } from './subtitleMatch'
import { VIDEO_EXTS, isVideoPath } from './security'
import { decodeText } from '../../src/lib/decode'
import type { VideoIdentityIndex } from './videoIdentity'

const isVideo = (name: string) => VIDEO_EXTS.has(extname(name).toLowerCase())
const stem = (name: string) => basename(name, extname(name)).toLowerCase()

// 视频库只读目录项。在用户要求加载本集字幕时，再打开选中的文件。
const subtitleFile = /\.(?:srt|vtt|ass|ssa)$/i
const subtitleDir = /^(?:subs?|subtitles?|字幕(?:文件|组)?|外挂字幕|中日字幕|中日双语字幕|字幕档|字幕檔)$/i
const languageDir = /^(?:ja|jp|jpn|zh|chs|cht|zh[-_](?:cn|tw|hans|hant)|中文|日语|日文|日本語|简体|繁体|简中|繁中|中日双语)$/i

async function subtitleIndex(dir: string, entries: Dirent[]) {
  const names = entries.filter(e => e.isFile()).map(e => e.name)
  const videos = names.filter(isVideo)
  const subtitles = names.filter(n => subtitleFile.test(n))
  async function collect(relative: string, languages: boolean) {
    const files = await readdir(join(dir, relative), { withFileTypes: true }).catch(() => [])
    for (const file of files) {
      const name = relative + '/' + file.name
      if (file.isFile() && subtitleFile.test(file.name)) subtitles.push(name)
      if (languages && file.isDirectory() && languageDir.test(file.name)) await collect(name, false)
    }
  }
  if (videos.length) {
    for (const entry of entries) {
      if (entry.isDirectory() && subtitleDir.test(entry.name.trim())) await collect(entry.name, true)
    }
  }
  const matches = matchSubtitles(videos, subtitles.sort())
  return { videos, matches }
}

type SubtitleIndex = Awaited<ReturnType<typeof subtitleIndex>>

function subtitleFlags(index: SubtitleIndex, name: string) {
  const group = index.matches.get(name)
  const candidates = group?.candidates ?? []
  return {
    hasSubtitles: !!group?.automatic.length || !!candidates.length,
    ...(candidates.length && { subtitleCandidates: candidates }),
  }
}

interface Sources { folders: string[]; files: string[]; links?: Record<string, string> }
type Relink = { from: string; to: string }

const pathKey = (path: string) => resolve(path).toLowerCase()
const uniquePaths = (paths: string[]) => [...new Map(paths.map(path => [pathKey(path), path])).values()]

function inside(folder: string, path: string) {
  const rel = relative(folder, path)
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)
}

async function checkSelection(sources: Sources, from: string, to: string, folder: boolean) {
  if (!isAbsolute(from) || !isAbsolute(to) || pathKey(from) === pathKey(to)) throw Error('请选择新的位置')
  if (folder) {
    if (!sources.folders.some(path => pathKey(path) === pathKey(from))) throw Error('原文件夹已不在视频库中，请刷新')
  } else if (!isVideoPath(from) || !isVideoPath(to)) throw Error('请选择受支持的视频文件')
  const original = await lstat(from).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw Error('无法核对原位置，请检查访问权限')
  })
  if (original) throw Error('原位置仍然存在，请刷新视频库')
  const target = await lstat(to).catch(() => undefined)
  if (folder ? !target?.isDirectory() : !target?.isFile()) throw Error('所选位置不可用，请重新选择')
}

export class VideoLibrary {
  constructor(private readonly config: string, private readonly identities?: VideoIdentityIndex) {}

  sources(): Sources {
    try {
      const value: unknown = JSON.parse(readFileSync(this.config, 'utf8'))
      const paths = (v: unknown): v is string[] => Array.isArray(v) && v.every(p => typeof p === 'string')
      if (paths(value)) return { folders: value, files: [] }
      if (value && typeof value === 'object' && 'folders' in value && 'files' in value && paths(value.folders) && paths(value.files)) {
        const links = 'links' in value && value.links && typeof value.links === 'object'
          ? Object.fromEntries(Object.entries(value.links).filter(([, path]) => isVideoPath(path))) : undefined
        return { folders: value.folders, files: value.files, links }
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { folders: [], files: [] }
    }
    throw new Error('视频库目录配置读取失败')
  }

  private save(sources: Sources) {
    writeFileSync(this.config + '.tmp', JSON.stringify(sources))
    renameSync(this.config + '.tmp', this.config)
  }

  async planRelink(from: string, to: string, folder: boolean, extraPaths: string[] = []) {
    const sources = this.sources()
    await checkSelection(sources, from, to, folder)
    if (!folder) {
      const verdict = await this.identities?.checkRelink(from, to)
      if (verdict === 'conflict') throw Error('所选视频与原视频不符，或已有独立记录，请重新选择')
      return { changes: [{ from, to }], unverified: verdict === 'match' ? 0 : 1, skipped: 0 }
    }

    // 只对曾登记或有学习记录的视频核验身份。其他新视频随目录正常入库。
    const known = uniquePaths([...(this.identities?.knownPaths() ?? []), ...sources.files,
      ...Object.values(sources.links ?? {}), ...extraPaths].filter(path => isVideoPath(path) && inside(from, path)))
    const changes: Relink[] = []
    const root = await realpath(to)
    for (const path of known) {
      const target = join(to, relative(from, path))
      const actual = await realpath(target).catch(() => undefined)
      if (!actual || !inside(root, actual) || !(await lstat(target).catch(() => undefined))?.isFile()) continue
      if (await this.identities?.checkRelink(path, target) === 'match') changes.push({ from: path, to: target })
    }
    return { changes, unverified: 0, skipped: known.length - changes.length }
  }

  async commitRelink(from: string, to: string, folder: boolean, changes: Relink[], allowUnverified: boolean) {
    const sources = this.sources()
    await checkSelection(sources, from, to, folder)
    if (!folder && (changes.length !== 1 || changes[0].from !== from || changes[0].to !== to)) {
      throw Error('视频关联已失效，请重新选择')
    }
    if (folder) {
      const root = await realpath(to)
      for (const change of changes) {
        const target = await realpath(change.to).catch(() => undefined)
        if (!isVideoPath(change.from) || !isVideoPath(change.to) || !inside(from, change.from)
            || join(to, relative(from, change.from)) !== change.to || !target || !inside(root, target)) {
          throw Error('目录内容有变化，请重新选择')
        }
      }
      const moved = []
      for (const path of sources.folders) {
        const target = join(to, relative(from, path))
        // 同时登记过子目录时，保留对应子目录的独立来源。缺少的子目录仍可单独找回。
        moved.push(inside(from, path) && (await lstat(target).catch(() => undefined))?.isDirectory() ? target : path)
      }
      sources.folders = uniquePaths(moved)
    }
    const mapping = new Map(changes.map(change => [pathKey(change.from), change.to]))
    const movedFile = (path: string) => mapping.get(pathKey(path)) ?? path
    if (sources.links) sources.links = Object.fromEntries(Object.entries(sources.links).map(([key, path]) => [key, movedFile(path)]))
    const files = sources.files.map(movedFile)
    if (!folder && !sources.folders.some(root => inside(root, to))) files.push(to)
    sources.files = uniquePaths(files)
    if (changes.length) {
      if (!this.identities) throw Error('无法核验视频记录')
      await this.identities.relink(changes, !folder && allowUnverified)
    }
    this.save(sources)
  }

  async linkedFile(key: string): Promise<string | undefined> {
    const path = this.sources().links?.[key]
    if (!path) return
    const renames = await this.identities?.resolve([path]) ?? []
    if (renames.length) this.renameFiles(renames)
    const target = renames[0]?.to ?? path
    if ((await stat(target).catch(() => undefined))?.isFile()) return target
  }

  setFolder(path: string, add: boolean, file = false, linkKey?: string) {
    if (file && add) this.identities?.remember(path)
    const sources = this.sources()
    const bind = add && file && linkKey && sources.links?.[linkKey] !== path
    if (bind) (sources.links ??= {})[linkKey] = path
    if (file && add && sources.folders.some(folder => inside(folder, path))) {
      if (bind) this.save(sources)
      return
    }
    const list = file ? sources.files : sources.folders
    const index = list.findIndex(f => f.toLowerCase() === path.toLowerCase())
    if (add && index < 0) list.push(path)
    else if (!add && index >= 0) list.splice(index, 1)
    else if (!bind) return
    this.save(sources)
  }

  async list(): Promise<LibraryListing> {
    const renames = await this.identities?.resolve(this.sources().files)
    if (renames?.length) this.renameFiles(renames)
    const { folders, files } = this.sources()
    const listing: LibraryListing = { folders, videos: [], unavailable: [] }
    const visited = new Set<string>()
    for (const folder of folders) {
      const pending = [folder]
      while (pending.length) {
        const dir = pending.pop()!
        const key = dir.toLowerCase()
        if (visited.has(key)) continue
        visited.add(key)
        let entries
        try {
          entries = await readdir(dir, { withFileTypes: true })
        } catch {
          listing.unavailable.push(dir)
          continue
        }
        const index = await subtitleIndex(dir, entries)
        for (const name of index.videos) {
          listing.videos.push({ path: join(dir, name), name, folder, ...subtitleFlags(index, name) })
        }
        for (const e of entries) if (e.isDirectory() && !e.isSymbolicLink()) pending.push(join(dir, e.name))
      }
    }
    const scanned = new Set(listing.videos.map(v => v.path.toLowerCase()))
    const loose = new Map<string, SubtitleIndex>()
    for (const path of files) {
      if (scanned.has(path.toLowerCase())) continue
      const name = basename(path)
      try {
        const dir = dirname(path)
        let index = loose.get(dir)
        if (!index) {
          index = await subtitleIndex(dir, await readdir(dir, { withFileTypes: true }))
          loose.set(dir, index)
        }
        const actual = index.videos.find(n => n.toLowerCase() === name.toLowerCase())
        if (!actual) { listing.unavailable.push(path); continue }
        listing.videos.push({ path, name, folder: '', ...subtitleFlags(index, actual) })
      } catch { listing.unavailable.push(path) }
    }
    listing.videos.sort((a, b) => a.path.localeCompare(b.path, 'zh-CN', { numeric: true }))
    return listing
  }

  renameFiles(renames: { from: string; to: string }[]) {
    const sources = this.sources()
    const mapping = new Map(renames.map(r => [r.from, r.to]))
    const links = Object.entries(sources.links ?? {})
    if (!sources.files.some(path => mapping.has(path)) && !links.some(([, path]) => mapping.has(path))) return
    if (sources.links) sources.links = Object.fromEntries(links.map(([key, path]) => [key, mapping.get(path) ?? path]))
    sources.files = [...new Set(sources.files.map(path => mapping.get(path) ?? path))]
    this.save(sources)
  }
}

export async function readCompanions(video: string, layoutOnly = false, choice?: CompanionChoice): Promise<Companions> {
  const dir = dirname(video)
  const entries = await readdir(dir, { withFileTypes: true })
  const layoutName = stem(video) + '.layout.json'
  const names = entries.filter(e => e.isFile() && e.name.toLowerCase() === layoutName).map(e => e.name)
  const result: Companions = { files: [], errors: [] }
  if (!layoutOnly) {
    const index = await subtitleIndex(dir, entries)
    const actual = index.videos.find(name => name.toLowerCase() === basename(video).toLowerCase())
    const group = actual && index.matches.get(actual)
    if (group) {
      const { automatic, candidates } = group
      names.push(...automatic)
      if (candidates.length) {
        result.candidates = candidates
        // IPC 只传选择意向。只从重新扫描到的候选项取文件名，列表变动后重新确认。
        if (Array.isArray(choice?.options) && Array.isArray(choice.selected) &&
            choice.options.length === candidates.length && candidates.every((name, i) => choice.options[i] === name) &&
            choice.selected.every(name => candidates.includes(name))) {
          names.push(...candidates.filter(name => choice.selected.includes(name)))
          result.confirmed = true
        }
      }
    }
  }
  let remaining = 32 * 1024 * 1024
  for (const name of names.sort()) {
    try {
      const file = await open(join(dir, name), 'r')
      try {
        const { size } = await file.stat()
        if (size > Math.min(remaining, 8 * 1024 * 1024)) throw new Error('字幕文件过大')
        const data = Buffer.alloc(size)
        let offset = 0
        while (offset < size) {
          const { bytesRead } = await file.read(data, offset, size - offset, offset)
          if (!bytesRead) break
          offset += bytesRead
        }
        remaining -= size
        result.files.push({ name, text: decodeText(data.subarray(0, offset)) })
      } finally {
        await file.close()
      }
    } catch {
      result.errors.push(name + ' 无法自动加载，请手动导入')
    }
  }
  return result
}
