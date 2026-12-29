import { createHash, randomUUID } from 'node:crypto'
import { gzipSync, gunzipSync } from 'node:zlib'
import { readFileSync, statSync, renameSync, writeFileSync, unlinkSync } from 'node:fs'
import { activityKey, coverKey, episodePrefix, seriesPrefix, managedKey, type BrowserData } from '../shared/learning'
import { LearningStore } from './learningStore'

export interface Snapshot {
  browser: BrowserData
  clips: string
}
const fileLimit = 128 * 1024 * 1024
const expandedLimit = 256 * 1024 * 1024
const tooLarge = '学习数据超过 256 MiB 或压缩后仍超过 128 MiB。请退出应用并将整个用户配置目录复制到其他磁盘，保留原数据。'
const digest = (s: string) => createHash('sha256').update(s).digest('hex')
const invalid = '备份中的学习记录不完整或格式错误'
function check(ok: unknown): asserts ok {
  if (!ok) throw Error(invalid)
}
function record(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}
const string = (v: unknown) => typeof v === 'string'
const numeric = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const count = (v: unknown) => numeric(v) && v >= 0
const pathKey = (s: string) => s.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()

function validateBrowser(data: BrowserData) {
  check(data && record(data.storage) && Array.isArray(data.manual) && Array.isArray(data.corpus))
  for (const [key, raw] of Object.entries(data.storage)) {
    check(managedKey(key) && string(raw))
    const v = JSON.parse(raw)
    check(record(v))
    if (key === activityKey) {
      check(record(v.days) && record(v.words) && Array.isArray(v.recents) && v.recents.length <= 50)
      for (const [date, d] of Object.entries(v.days)) {
        check(/^\d{4}-\d\d-\d\d$/.test(date) && record(d) && count(d.watchSec) && count(d.chars))
      }
      check(Object.values(v.words).every(count))
      for (const r of v.recents) {
        check(r && string(r.path) && string(r.name) && count(r.lastOpened) && count(r.position) && count(r.duration))
        check(r.thumb === undefined || string(r.thumb))
      }
    } else if (key === coverKey) {
      check(string(v.image) && string(v.path))
    } else {
      if (key.startsWith(seriesPrefix)) {
        check(key.length > seriesPrefix.length && key.endsWith('/') && typeof v.autoNext === 'boolean')
        if ('layout' in v) {
          const layout = v.layout
          check(record(layout) && typeof layout.coverEnabled === 'boolean')
          for (const box of [layout.maskGeometry, layout.studyGeometry]) {
            check(record(box) && ['x', 'w', 'jaY', 'jaH', 'zhY', 'zhH'].every(k => numeric(box[k]) && box[k] >= 0 && box[k] <= 1))
          }
          for (const size of [layout.jaSize, layout.zhSize]) check(size === undefined || numeric(size) && size >= 2 && size <= 8)
        }
        continue
      }
      check(key.length > episodePrefix.length)
      if ('position' in v) check(count(v.position))
      if ('offset' in v) check(numeric(v.offset))
      if ('subtitleChoice' in v) check(['ask','load','mask'].includes(String(v.subtitleChoice)))
      if ('companionChoice' in v) {
        const choice = v.companionChoice
        check(record(choice) && Array.isArray(choice.options) && choice.options.every(string) &&
          Array.isArray(choice.selected) && choice.selected.every(string))
      }
      if ('removed' in v) check(Array.isArray(v.removed) && v.removed.every(string))
      if ('languages' in v) check(record(v.languages) && Object.values(v.languages).every(x => ['auto','ja','zh'].includes(String(x))))
      if ('layout' in v) check(record(v.layout) && record(v.layout.maskGeometry) && record(v.layout.studyGeometry))
      if ('ocrFixes' in v) check(record(v.ocrFixes) && Object.values(v.ocrFixes).every(string))
      if ('cueEdits' in v) check(record(v.cueEdits) && Object.values(v.cueEdits).every(c => record(c) && Object.values(c).every(string)))
    }
  }
  const keys = new Set<string>()
  for (const file of data.manual) {
    check(file && string(file.episode) && file.episode.startsWith(episodePrefix) && file.episode.length > episodePrefix.length)
    check(string(file.name) && file.name.length && !/[\\/\0]/.test(file.name) && count(file.modified))
    check(string(file.content) && Buffer.from(file.content, 'base64').toString('base64') === file.content)
    keys.add(JSON.stringify([file.episode, file.name.toLowerCase()]))
  }
  check(keys.size === data.manual.length)
  keys.clear()
  for (const ep of data.corpus) {
    check(ep && string(ep.path) && ep.path.length && numeric(ep.offset) && Array.isArray(ep.cues))
    for (const c of ep.cues) check(c && numeric(c.id) && numeric(c.start) && numeric(c.end) && string(c.ja) && string(c.zh) && string(c.other))
    keys.add(pathKey(ep.path))
  }
  check(keys.size === data.corpus.length)
}

export function encodeBackup(snapshot: Snapshot) {
  validateBrowser(snapshot.browser)
  const payload = JSON.stringify({ format: 'KotoBun', version: 1, createdAt: new Date().toISOString(), ...snapshot })
  const text = `{"payload":${payload},"sha256":"${digest(payload)}"}`
  const bytes = Buffer.byteLength(text)
  // 0.2.1 可读取的备份仍沿用 JSON 格式，更大的备份压缩后保留相同的摘要和数据结构。
  if (bytes <= fileLimit) return text
  if (bytes > expandedLimit) throw Error(tooLarge)
  try {
    return gzipSync(text, { level: 1, maxOutputLength: fileLimit })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') throw Error(tooLarge)
    throw error
  }
}

function unpack(data: string | Buffer) {
  if (Buffer.byteLength(data) > fileLimit) throw Error('请选择 128 MiB 以内的 .kotobun 备份文件')
  if (typeof data === 'string') return data
  if (data[0] !== 0x1f || data[1] !== 0x8b) return data.toString('utf8')
  try {
    return gunzipSync(data, { maxOutputLength: expandedLimit }).toString('utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') throw Error('解压后的备份超过 256 MiB，请选择其他备份')
    throw Error('压缩备份损坏或不完整，请重新复制或选择其他备份')
  }
}

export function decodeBackup(data: string | Buffer): Snapshot {
  const text = unpack(data)
  let file
  try { file = JSON.parse(text) } catch { throw Error('无法读取备份，请选择完整的 KotoBun 学习备份') }
  const p = file?.payload
  if (p?.format !== 'KotoBun' || p.version !== 1) throw Error('不支持此备份格式或版本')
  if (file.sha256 !== digest(JSON.stringify(p))) throw Error('备份校验失败，文件可能损坏')
  check(typeof p.clips === 'string')
  validateBrowser(p.browser)
  // Check the complete clip transaction against an empty database before touching live data.
  const test = new LearningStore(':memory:')
  try {
    test.replace(p.clips)
    // A legacy archive may contain exact duplicates. Restore the validated, deduplicated list.
    p.clips = test.read()!
  } finally { test.close() }
  return { browser: p.browser, clips: p.clips }
}

export function readBackup(path: string) {
  if (statSync(path).size > fileLimit) throw Error('请选择 128 MiB 以内的 .kotobun 备份文件')
  return decodeBackup(readFileSync(path))
}

export function atomicWrite(path: string, content: string | Buffer) {
  const staging = path + '.' + randomUUID() + '.tmp'
  try {
    writeFileSync(staging, content, { flag: 'wx', mode: 0o600, flush: true })
    renameSync(staging, path)
  } catch (e) {
    try { unlinkSync(staging) } catch { /* no staged file */ }
    throw e
  }
}
