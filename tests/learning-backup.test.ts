import { expect, it, afterEach } from 'vitest'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LearningData } from '../electron/main/learningData'
import { decodeBackup, encodeBackup, readBackup } from '../electron/main/learningBackup'
import { episodePrefix, seriesPrefix, type BrowserData } from '../electron/shared/learning'
import { DEFAULT_GEOMETRY } from '../src/lib/hardsub'
import { schedule } from '../src/lib/review'

const record = { path: 'D:/剧集/01.mp4', start: 3.1, end: 4.2, cueStart: 3, ja: '見る', zh: '看', word: '見る',
  surface: '見る', reading: 'みる', kind: '单词', meaning: '看', learned: false }
const json = JSON.stringify([record])
const episode = episodePrefix + record.path.toLowerCase()
const browser: BrowserData = {
  storage: { [episode]: JSON.stringify({ position: 4.2, cueEdits: { '3': { ja: '見る' } } }) },
  manual: [{ episode, name: '01.srt', content: 'AP+A', modified: 100 }],
  corpus: [{ path: record.path, offset: -1, cues: [{ id: 0, start: 3, end: 4, ja: '見る', zh: '看', other: '' }] }],
}
const other: BrowserData = { storage: {}, manual: [], corpus: [] }
const roots: string[] = []
const opened = new Set<LearningData>()
it('备份恢复文件夹布局与连播选择，拒绝异常字幕坐标', () => {
  const settings = { autoNext: true, layout: { maskGeometry: { ...DEFAULT_GEOMETRY }, studyGeometry: DEFAULT_GEOMETRY, coverEnabled: true, jaSize: 4.6 } }
  const snapshot = () => ({ clips: json, browser: { ...browser, storage: { ...browser.storage, [seriesPrefix + 'd:/剧集/']: JSON.stringify(settings) } } })
  expect(decodeBackup(encodeBackup(snapshot()))).toEqual(snapshot())
  settings.layout.maskGeometry.jaY = -1
  expect(() => decodeBackup(encodeBackup(snapshot()))).toThrow()
})
function create(profile = mkdtempSync(join(tmpdir(), 'kotobun-restore-')), origin = 'app://renderer') {
  roots.push(profile)
  const store = new LearningData(profile, origin)
  opened.add(store)
  return store
}
function close(store: LearningData) { store.close(); opened.delete(store) }
afterEach(() => {
  for (const db of opened) close(db)
  for (const path of new Set(roots.splice(0))) rmSync(path, { recursive: true, force: true, maxRetries: 3 })
})
it('旧版收藏跨页面来源迁移，备份保留字幕，过时窗口不能覆盖新写入', () => {
  const old = create(undefined, 'http://localhost:5173')
  expect(JSON.parse(old.open(json, browser).clips)).toEqual([record])
  const copy = readBackup(join(old.directory, readdirSync(old.directory)[0]))
  expect(copy).toEqual({ browser, clips: json })
  const root = roots[0]
  close(old)
  const next = create(root)
  expect(next.open(null).clips).toBe(json)
  next.save(json, '[]')
  expect(() => next.save(json, json)).toThrow()
  expect(next.open(null).clips).toBe('[]')
})
it('中断后只有原始来源可回退，保留旧例句与字幕', () => {
  const db = create()
  db.open(json, browser)
  db.select({ clips: '[]', browser: other })
  expect(db.begin(browser).data).toEqual(other)
  expect(() => db.save(json, '[]')).toThrow()
  close(db)
  const wrong = create(roots[0], 'http://localhost:5173')
  expect(() => wrong.begin(null)).toThrow(/上次/)
  close(wrong)
  const restarted = create(roots[0])
  expect(restarted.pending()).toBe('rollback')
  expect(restarted.begin(null)).toEqual({ data: browser, rollback: true })
  restarted.finish(true)
  expect(restarted.pending()).toBe(false)
  expect(restarted.open(null).clips).toBe(json)
})
it('有效备份可重复恢复，恢复前副本保留原内容', () => {
  const db = create()
  for (let i = 0; i < 2; i++) {
    db.select(decodeBackup(encodeBackup({ clips: json, browser })))
    expect(db.begin(i ? browser : other)).toEqual({ data: browser, rollback: false })
    db.finish(false)
    expect(db.open(null).clips).toBe(json)
  }
  expect(readdirSync(db.directory).map(f => readBackup(join(db.directory,f)).clips).sort()).toEqual(['[]',json].sort())
})
it('跨设备恢复复习进度，恢复未包含进度的旧备份时清除旧进度', () => {
  const source = create()
  const file = join(roots[0], '复习.kotobun')
  const review = { rating: 'hard', ratedAt: 1767686400000, due: 1767772800000, stage: 2 }
  const reviewed = JSON.stringify([{ ...record, review }])
  source.open(json, browser)
  source.save(json, reviewed)
  source.export(file, browser)
  close(source)
  const target = create()
  target.select(readBackup(file))
  expect(target.begin(other)).toEqual({ data: browser, rollback: false })
  target.finish(false)
  expect(JSON.parse(target.open(null).clips)).toEqual([{ ...record, review }])
  target.select(decodeBackup(encodeBackup({ clips: json, browser })))
  target.begin(browser)
  target.finish(false)
  expect(target.open(null).clips).toBe(json)
  expect(readdirSync(target.directory).map(f => readBackup(join(target.directory, f)).clips)).toContain(reviewed)
})

it('混合备份保留 FSRS 与旧排期，恢复同一排期的旧备份时清除 FSRS 状态', () => {
  const source = create()
  const file = join(roots[0], 'FSRS.kotobun')
  const review = schedule(undefined, 'good', 1767686400000)
  const { rating, ratedAt, due, stage } = review
  const old = { rating, ratedAt, due, stage }
  const legacy = { ...record, word: '読む', reading: 'よむ', review: old }
  const mixed = JSON.stringify([{ ...record, review }, legacy])
  source.open(mixed, browser)
  source.export(file, browser)
  close(source)

  const target = create()
  target.select(readBackup(file))
  target.begin(other)
  target.finish(false)
  expect(target.open(null).clips).toBe(mixed)
  const invalid = JSON.stringify([{ ...record, review: { ...review, fsrs: { ...review.fsrs, state: 4 } } }])
  expect(() => decodeBackup(encodeBackup({ clips: invalid, browser }))).toThrow(/无效/)
  const restored = JSON.stringify([{ ...record, review: old }, legacy])
  target.select(decodeBackup(encodeBackup({ clips: restored, browser })))
  target.begin(browser)
  target.finish(false)
  expect(target.open(null).clips).toBe(restored)
})

it('拒绝破损、不兼容、未知存储键与重复文件，保留原库', () => {
  const text = encodeBackup({ clips: json, browser })
  if (typeof text !== 'string') throw Error('普通备份应保留旧版 JSON 格式')
  expect(() => decodeBackup(text.replace('見る','別'))).toThrow(/校验/)
  expect(() => decodeBackup(text.replace('"version":1','"version":99'))).toThrow(/版本/)
  expect(() => encodeBackup({ clips: json, browser: { ...browser, storage: { arbitrary: '{}' } } })).toThrow()
  expect(() => encodeBackup({ clips: json, browser: { ...browser, manual: [...browser.manual,...browser.manual] } })).toThrow()
  const db = create()
  db.open(json, browser)
  expect(() => db.save(json,'[{}]')).toThrow()
  expect(db.open(null).clips).toBe(json)
})

it('原始 JSON 与 gzip 文件都可恢复，压缩内容仍须通过 SHA-256 校验', () => {
  const db = create()
  const file = join(roots[0], '学习.kotobun')
  db.open(json, browser)
  db.export(file, browser)
  const text = readFileSync(file, 'utf8')
  expect(JSON.parse(text).payload.version).toBe(1)
  const compressed = gzipSync(text)
  writeFileSync(file, compressed)
  expect(readBackup(file)).toEqual({ browser, clips: json })
  expect(() => decodeBackup(compressed.subarray(0, -1))).toThrow(/压缩备份/)
  expect(() => decodeBackup(gzipSync(text.replace('見る','別')))).toThrow(/校验/)
  expect(db.pending()).toBe(false)
  expect(db.open(null).clips).toBe(json)
})

// This exercises the actual file limits. Keep the memory-heavy fixture out of normal parallel test runs.
it.runIf(process.env.KOTOBUN_TEST_LARGE_BACKUP === '1')('超过 128 MiB 的语料可以更新前备份并回读，超限解压会停止', () => {
  const db = create()
  const ja = 'あ'.repeat(88 * 1024)
  const cues = Array.from({ length: 512 }, (_, id) => ({ ...browser.corpus[0].cues[0], id, ja }))
  const large = { ...browser, corpus: [{ ...browser.corpus[0], cues }] }
  db.backupForUpdate(large)
  const file = join(db.directory, readdirSync(db.directory)[0])
  const data = readFileSync(file)
  expect(data.length).toBeLessThan(128 * 1024 * 1024)
  const saved = readBackup(file).browser.corpus[0].cues
  expect(saved.length).toBe(cues.length)
  expect(saved.at(-1)).toEqual(cues.at(-1))
  expect(() => decodeBackup(Buffer.concat([data, data]))).toThrow(/解压后的备份超过/)
}, 60_000)
