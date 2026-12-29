import { afterEach, beforeEach, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LearningStore } from '../electron/main/learningStore'
import { schedule } from '../src/lib/review'
import type { StudyClip } from '../src/lib/studyBook'

let dir: string, file: string
let store: LearningStore
const note = { question: '何を？', answer: '映画', model: 'local' }
const example: StudyClip = { path: 'episode.mp4', cueStart: 1.4125, start: 0, end: 1.98, word: '見る',
  ja: 'もう見た？', zh: '已经看过了吗？', reading: 'みる', surface: '見た', kind: '单词', meaning: '看', learned: false }
const second: StudyClip = { ...example, path: '02.mp4', senses: ['观看', '看'], aiNotes: [note], learned: true }
const review = { rating: 'good', ratedAt: 1767686400000, due: 1767772800000, stage: 1 } as const

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'kotobun-learning-'))
  file = join(dir, 'learning.db')
  store = new LearningStore(file)
})
afterEach(() => {
  store.close()
  rmSync(dir, { recursive: true, force: true })
})

function access<T>(fn: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(file)
  try { return fn(db) } finally { db.close() }
}
const ids = () => access(db => db.prepare('SELECT video_id,term_id,id,saved_at_ms FROM study_clip ORDER BY id').all())

it('distinguishes first launch from a cleared library and preserves array order and optional fields across restarts', () => {
  expect(store.read()).toBeNull()
  const grammar = { ...example, word: '～た', kind: '语法', reading: '', aiNotes: [], senses: [], end: 0 }
  const sample = JSON.stringify([grammar, second, example])
  store.replace(sample)
  store.close()
  store = new LearningStore(file)
  expect(store.read()).toBe(sample)
  const reordered = JSON.stringify([example, second, grammar])
  store.replace(reordered)
  expect(store.read()).toBe(reordered)
  store.replace('[]')
  store.close()
  store = new LearningStore(file)
  expect(store.read()).toBe('[]')
})

it('retains IDs during retries, updates only the edited example and removes only associated notes', () => {
  const initial = JSON.stringify([example, example, second])
  store.replace(initial)
  const before = ids()
  expect(before).toHaveLength(2)
  expect(before[0].term_id).toBe(before[1].term_id)
  expect(before[0].video_id).not.toBe(before[1].video_id)
  store.replace(initial)
  expect(ids()).toEqual(before)
  expect(access(db => db.prepare('SELECT source_count, inserted_count, duplicate_count FROM migration_receipt').all()))
    .toEqual([{ source_count: 3, inserted_count: 2, duplicate_count: 1 }])
  const edited = { ...example, meaning: '我的释义', aiNotes: [{ ...note, answer: 'ドラマ' }] }
  store.replace(JSON.stringify([edited, second]))
  expect(ids()).toEqual(before)
  expect(access(db => db.prepare('SELECT revision FROM study_clip ORDER BY revision').all()))
    .toEqual([{ revision: 1 }, { revision: 2 }])
  store.replace(JSON.stringify([second]))
  expect(JSON.parse(store.read()!)).toEqual([second])
  expect(access(db => db.prepare('SELECT answer FROM clip_note').all())).toEqual([{ answer: note.answer }])
  expect(access(db => db.prepare('PRAGMA foreign_key_check').all())).toEqual([])
})

it('为旧数据库补充词条复习进度，同词多个出处共用，删除最后一条时清理', () => {
  const original = JSON.stringify([example, second])
  store.replace(original)
  const before = ids()
  store.close()
  access(db => db.exec('DROP TABLE term_review'))
  store = new LearningStore(file)
  expect(store.read()).toBe(original)
  const reviewed = [example, second].map(c => ({ ...c, review }))
  store.replace(JSON.stringify(reviewed))
  expect(ids()).toEqual(before)
  const rows = () => access(db => db.prepare('SELECT term_id, rating FROM term_review').all())
  expect(rows()).toEqual([{ term_id: before[0].term_id, rating: 'good' }])
  const changed = reviewed.map(c => ({ ...c, review: { ...review, stage: 0, rating: 'again' } }))
  store.replace(JSON.stringify(changed))
  store.close()
  store = new LearningStore(file)
  expect(JSON.parse(store.read()!)).toEqual(changed)
  store.replace(JSON.stringify([changed[1]]))
  expect(JSON.parse(store.read()!)).toEqual([changed[1]])
  expect(rows()).toEqual([{ term_id: before[0].term_id, rating: 'again' }])
  expect(access(db => db.prepare('SELECT revision FROM study_clip').get()?.revision)).toBe(1)
  store.replace(JSON.stringify([second]))
  expect(rows()).toEqual([])
  store.replace(JSON.stringify([changed[1]]))
  expect(rows()).toHaveLength(1)
  store.replace('[]')
  expect(rows()).toEqual([])
})

it('旧表补列后保留原排期，新旧记录混存，重启可接续 FSRS 评分', () => {
  const legacy = { ...example, review }
  const original = JSON.stringify([legacy])
  store.replace(original)
  const before = ids()
  store.close()
  access(db => db.exec('ALTER TABLE term_review DROP COLUMN fsrs_json'))
  store = new LearningStore(file)
  expect(store.read()).toBe(original)
  expect(ids()).toEqual(before)
  expect(access(db => db.prepare('SELECT fsrs_json FROM term_review').get()?.fsrs_json)).toBeNull()

  const next = schedule(undefined, 'good', review.ratedAt)
  const learned = { ...example, word: '聞く', reading: 'きく', review: next }
  const mixed = JSON.stringify([legacy, learned])
  store.replace(mixed)
  store.close()
  store = new LearningStore(file)
  expect(store.read()).toBe(mixed)
  const saved: StudyClip[] = JSON.parse(store.read()!)
  const again = schedule(saved[1].review, 'again', next.due)
  expect(again.fsrs?.reps).toBe(2)
  const updated = JSON.stringify([{ ...legacy, review: schedule(saved[0].review, 'good', review.due) },
    { ...learned, review: again }])
  store.replace(updated)
  expect(store.read()).toBe(updated)
})

it('只修改 FSRS 状态时写入新值，拒绝同词冲突及无效状态并保留上次进度', () => {
  const first = schedule(undefined, 'good', review.ratedAt)
  const f = first.fsrs!
  const snapshot = (fsrs: unknown) => JSON.stringify([{ ...example, review: { ...first, fsrs } }])
  store.replace(snapshot(f))
  const changed = { ...f, stability: f.stability + 0.5 }
  const saved = snapshot(changed)
  store.replace(saved)
  expect(store.read()).toBe(saved)
  expect(access(db => db.prepare('SELECT revision FROM study_clip').get()?.revision)).toBe(1)
  const conflict = [{ ...example, review: first }, { ...second, review: { ...first, fsrs: changed } }]
  expect(() => store.replace(JSON.stringify(conflict))).toThrow(/冲突/)
  for (const bad of [null, {}, { ...f, stability: 0 }, { ...f, difficulty: 11 }, { ...f, state: 0 },
    { ...f, elapsed_days: -1 }, { ...f, scheduled_days: 1.5 }, { ...f, learning_steps: '1' },
    { ...f, reps: 0 }, { ...f, lapses: f.reps + 1 }, { ...f, due: first.due }]) {
    expect(() => store.replace(snapshot(bad))).toThrow(/无效/)
  }
  expect(store.read()).toBe(saved)
})

it('拒绝异常时间、阶段、评分和同词冲突的进度，保留上一次收藏和复习进度', () => {
  const original = JSON.stringify([{ ...example, review }])
  store.replace(original)
  for (const invalid of [null, {}, { ...review, stage: 7 }, { ...review, stage: 1.1 },
    { ...review, rating: 'unknown' }, { ...review, due: review.ratedAt - 1 }, { ...review, ratedAt: -1 },
    { ...review, due: 1e16 }, { ...review, extra: true }, { ...review, rating: 'hard' }]) {
    const snapshot = [{ ...example, meaning: '编辑', review }, { ...second, review: invalid }]
    expect(() => store.replace(JSON.stringify(snapshot))).toThrow()
    expect(store.read()).toBe(original)
  }
})

it('recognizes a same-directory rename after reopening the store', () => {
  const path = join(dir, '初始名.mp4')
  writeFileSync(path, 'local test')
  store.replace(JSON.stringify([{ ...example, path }]))
  const before = ids()
  store.close()
  const renamed = join(dir, '新名.mp4')
  renameSync(path, renamed)
  store = new LearningStore(file)
  const changed = JSON.stringify([{ ...example, path: renamed }])
  store.replace(changed)
  expect(store.read()).toBe(changed)
  expect(ids()).toEqual(before)
})

it('retains each original spelling when multiple examples resolve to one video', () => {
  const first = { ...example, path: 'Season\\01.mp4' }
  const next = { ...example, path: 'season/01.MP4', cueStart: 2.5 }
  store.replace(JSON.stringify([first]))
  const both = JSON.stringify([first, next])
  store.replace(both)
  expect(store.read()).toBe(both)
  expect(new Set(ids().map(r => r.video_id)).size).toBe(1)
  store.replace(JSON.stringify([first]))
  expect(store.read()).toBe(JSON.stringify([first]))
})

it('rejects invalid snapshots and conflicting records without modifying the database', () => {
  const good = JSON.stringify([second])
  store.replace(good)
  const before = ids()
  for (const json of ['{', 'null', '{}', '[null]', '[{}]', ...[
    { ...example, cueStart: '1' }, { ...example, path: '' }, { ...example, start: 50 },
    { ...example, learned: 1 }, { ...example, unknown: true }, { ...example, senses: [1] },
    { ...example, kind: 'unknown' }, { ...example, aiNotes: [{ question: 'a' }] },
    { ...second, path: '02.MP4', meaning: '冲突' },
  ].map(bad => JSON.stringify([second, bad]))]) {
    expect(() => store.replace(json)).toThrow()
    expect(store.read()).toBe(good)
    expect(ids()).toEqual(before)
  }
})

it('rolls back earlier edits if a later note violates a database constraint', () => {
  const good = JSON.stringify([example, second])
  store.replace(good)
  const before = ids()
  const bad = [{ ...example, meaning: 'edited' }, { ...second, aiNotes: [note, { ...note, model: 'other' }] }]
  expect(() => store.replace(JSON.stringify(bad))).toThrow()
  expect(store.read()).toBe(good)
  expect(ids()).toEqual(before)
  store.replace(JSON.stringify([example]))
  expect(store.read()).toBe(JSON.stringify([example]))
})

it('refuses other databases and future versions without changing their contents', () => {
  for (const version of [0, 1, 2]) {
    const other = join(dir, version + '.db')
    const db = new DatabaseSync(other)
    db.exec("CREATE TABLE untouched(value TEXT); INSERT INTO untouched VALUES ('keep'); PRAGMA user_version = " + version)
    try {
      expect(() => new LearningStore(other)).toThrow()
      expect(db.prepare('SELECT * FROM untouched').get()).toEqual({ value: 'keep' })
      expect(db.prepare('SELECT name FROM sqlite_master').all()).toEqual([{ name: 'untouched' }])
      expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(version)
    } finally { db.close() }
  }
})
