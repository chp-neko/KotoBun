import { createHash, randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import { isAbsolute, posix } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import schema from '../../docs/design/learning.sql?raw'
import type { StudyClip } from '../../src/lib/studyBook'

type Note = NonNullable<StudyClip['aiNotes']>[number]
type Review = NonNullable<StudyClip['review']>
type RecordRow = { id: string; video: string; clip: StudyClip }
const source = 'subtrainer.studyBook.v1'
const pathKey = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
const termKey = (c: StudyClip) => JSON.stringify([c.kind, c.word, c.reading])
const clipKey = (c: StudyClip, video = pathKey(c.path)) => JSON.stringify([video, termKey(c), c.cueStart])
const strings = ['path', 'word', 'reading', 'surface', 'ja', 'zh', 'meaning'] as const
const fields = new Set([...strings, 'kind', 'start', 'end', 'cueStart', 'learned', 'senses', 'aiNotes', 'review'])
const validText = (v: unknown): v is string => typeof v === 'string' && !/[\0\uD800-\uDFFF]/u.test(v)

function validFsrs(f: NonNullable<Review['fsrs']>) {
  return !!f && typeof f === 'object' && Object.keys(f).length === 8
    && Number.isFinite(f.stability) && f.stability >= 0.001 && f.stability <= 36500
    && Number.isFinite(f.difficulty) && f.difficulty >= 1 && f.difficulty <= 10
    && [f.elapsed_days, f.scheduled_days, f.learning_steps, f.reps, f.lapses].every(n => Number.isSafeInteger(n) && n >= 0)
    && f.reps > 0 && f.lapses <= f.reps && [1, 2, 3].includes(f.state)
}

function validReview(r: Review) {
  return !!r && typeof r === 'object'
    && (r.fsrs === undefined ? Object.keys(r).length === 4 : Object.keys(r).length === 5 && validFsrs(r.fsrs))
    && Number.isInteger(r.stage) && r.stage >= 0 && r.stage <= 6
    && Number.isSafeInteger(r.ratedAt) && Number.isSafeInteger(r.due)
    && r.ratedAt >= 0 && r.due >= r.ratedAt && r.due <= 8640000000000000
    && ['again', 'hard', 'good'].includes(r.rating)
}

function readReview(row: Record<string, unknown>): Review {
  const review: Review = { rating: row.rating as Review['rating'], ratedAt: row.rated_at_ms as number,
    due: row.due_ms as number, stage: row.stage as number }
  if (row.fsrs_json !== null) review.fsrs = JSON.parse(row.fsrs_json as string)
  return review
}

function validClip(input: unknown): input is StudyClip {
  const c = input as StudyClip
  return !!c && typeof c === 'object' && Object.keys(c).every(k => fields.has(k))
    && strings.every(k => validText(c[k])) && !!pathKey(c.path) && !!c.word.trim()
    && ['单词', '表达', '语法'].includes(c.kind) && typeof c.learned === 'boolean'
    && (c.review === undefined || validReview(c.review))
    && [c.start, c.end, c.cueStart].every(Number.isFinite) && c.start >= 0 && c.end >= c.start
    && (c.senses === undefined || (Array.isArray(c.senses) && c.senses.every(validText)))
    && (c.aiNotes === undefined || (Array.isArray(c.aiNotes) && c.aiNotes.every(n => n
      && validText(n.model) && validText(n.question) && validText(n.answer) && Object.keys(n).length === 3)))
}

function parseClips(json: string) {
  let data: unknown
  try { data = JSON.parse(json) } catch { throw new Error('收藏数据不是有效的 JSON') }
  if (!Array.isArray(data)) throw new Error('收藏数据必须是列表')
  const distinct = new Map<string, StudyClip>()
  for (const [index, c] of data.entries()) {
    if (!validClip(c)) throw new Error('第 ' + (index + 1) + ' 条收藏的字段或时间区间无效')
    const key = clipKey(c)
    const existing = distinct.get(key)
    if (existing && !isDeepStrictEqual(existing, c)) throw new Error('同一出处有内容不同的收藏，请核对后重试')
    distinct.set(key, c)
  }
  return { clips: [...distinct.values()], count: data.length }
}

// 与 VideoIdentityIndex 采用同样的身份规则。离线或网络路径可保留原文，不主动打开网络文件。
function fileIdentity(path: string) {
  if (!isAbsolute(path) || /^[\\/]{2}/.test(path)) return null
  try {
    const info = statSync(path, { bigint: true })
    if (info.isFile() && info.ino && info.birthtimeNs && info.nlink === 1n) {
      return [info.dev, info.ino, info.birthtimeNs].join(':')
    }
  } catch { /* 保留不可用来源的例句 */ }
  return null
}

export class LearningStore {
  private readonly db: DatabaseSync

  constructor(file: string) {
    const db = this.db = new DatabaseSync(file)
    try {
      db.exec('PRAGMA foreign_keys = ON')
      const version = db.prepare('PRAGMA user_version').get()?.user_version
      if (version === 0 && !db.prepare('SELECT 1 FROM sqlite_master LIMIT 1').get()) db.exec(schema)
      else if (version !== 1) throw new Error('学习数据库版本不兼容，请保留原文件并检查软件版本')
      const count = db.prepare(`SELECT count(*) AS n FROM sqlite_master WHERE type='table'
        AND name IN ('video_source','study_term','study_clip','clip_note','migration_receipt')`).get()?.n
      if (count !== 5 || db.prepare('PRAGMA foreign_key_check').get()) {
        throw new Error('学习数据库结构或关联不完整，请从备份恢复')
      }
      // 只补充原始数组顺序、可选字段及其顺序。词条、原句、笔记仍按 V1 关系表保存。
      db.exec(`CREATE TABLE IF NOT EXISTS desktop_clip (
        clip_id TEXT PRIMARY KEY REFERENCES study_clip(id) ON DELETE CASCADE,
        ordinal INTEGER NOT NULL, keys_json TEXT NOT NULL, original_path TEXT
      ) STRICT`)
      // 为已有 V1 库补表。复习进度跟随词条，删除某条例句不会抹去其他出处的进度。
      db.exec(`CREATE TABLE IF NOT EXISTS term_review (
        term_id TEXT PRIMARY KEY REFERENCES study_term(id) ON DELETE CASCADE,
        stage INTEGER NOT NULL CHECK (stage BETWEEN 0 AND 6),
        due_ms INTEGER NOT NULL CHECK (due_ms BETWEEN rated_at_ms AND 8640000000000000),
        rated_at_ms INTEGER NOT NULL CHECK (rated_at_ms >= 0),
        rating TEXT NOT NULL CHECK (rating IN ('again','hard','good'))
      ) STRICT`)
      // 保留旧排期，词条下次评分时再写入 FSRS 状态。
      if (!db.prepare("SELECT 1 FROM pragma_table_info('term_review') WHERE name='fsrs_json'").get()) {
        db.exec(`ALTER TABLE term_review ADD COLUMN fsrs_json TEXT
          CHECK (fsrs_json IS NULL OR (json_valid(fsrs_json) AND json_type(fsrs_json) = 'object'))`)
      }
    } catch (e) {
      db.close()
      throw e
    }
  }

  close() { this.db.close() }

  private initialized(): boolean {
    return !!this.db.prepare('SELECT 1 FROM migration_receipt LIMIT 1').get()
  }

  private records(): RecordRow[] {
    const notes = new Map<string, Note[]>()
    for (const row of this.db.prepare('SELECT * FROM clip_note ORDER BY id').all()) {
      const id = row.clip_id as string
      const list = notes.get(id) ?? []
      list.push({ question: row.question as string, answer: row.answer as string, model: row.model as string })
      notes.set(id, list)
    }
    return this.db.prepare(`SELECT c.*, t.kind, t.word, t.reading, v.path, d.keys_json, d.original_path,
      r.stage, r.due_ms, r.rated_at_ms, r.rating, r.fsrs_json
      FROM study_clip c JOIN study_term t ON c.term_id=t.id JOIN video_source v ON c.video_id=v.id
      LEFT JOIN desktop_clip d ON d.clip_id=c.id
      LEFT JOIN term_review r ON r.term_id=t.id
      ORDER BY d.ordinal NULLS LAST, c.saved_at_ms, c.rowid`).all().map(row => {
      const id = row.id as string
      const path = row.path as string
      const alias = row.original_path as string | null
      const clip: StudyClip = {
        path: alias && pathKey(alias) === pathKey(path) ? alias : path,
        start: row.start_sec as number, end: row.end_sec as number, cueStart: row.cue_start_sec as number,
        ja: row.ja as string, zh: row.zh as string, word: row.word as string, surface: row.surface as string,
        reading: row.reading as string, kind: row.kind as StudyClip['kind'], meaning: row.meaning as string,
        learned: row.learned === 1, senses: JSON.parse(row.senses_json as string), aiNotes: notes.get(id) ?? [],
      }
      if (row.stage !== null) clip.review = readReview(row)
      const keys: (keyof StudyClip)[] = row.keys_json ? JSON.parse(row.keys_json as string) : Object.keys(clip)
      if (keys.includes('review') && !clip.review) throw Error('复习进度缺失，请核对学习库备份')
      // 兼容由其他 V1 写入方新增的释义、笔记。
      if (clip.senses?.length && !keys.includes('senses')) keys.push('senses')
      if (clip.aiNotes?.length && !keys.includes('aiNotes')) keys.push('aiNotes')
      const value = Object.fromEntries(keys.map(k => [k, clip[k]]))
      if (!validClip(value)) throw new Error('学习库中有无效收藏，请核对备份')
      return { id, video: row.video_id as string, clip: value }
    })
  }

  read(): string | null {
    const rows = this.records()
    // 用户删除最后一条后返回 []，不能再次从旧版本自动导入。
    return rows.length || this.initialized() ? JSON.stringify(rows.map(r => r.clip)) : null
  }

  private videos(clips: StudyClip[], now: number) {
    const paths = new Map(clips.map(c => [pathKey(c.path), c.path]))
    const known = this.db.prepare("SELECT id,path,path_key,file_identity FROM video_source WHERE state <> 'replaced'").all()
    const byPath = new Map(known.map(row => [row.path_key as string, row]))
    const videos = new Map<string, { id: string; path: string }>()
    const insert = this.db.prepare(`INSERT INTO video_source (id,path,path_key,file_identity,state,updated_at_ms)
      VALUES (?,?,?,?,?,?)`)
    const update = this.db.prepare(`UPDATE video_source SET path=?,path_key=?,file_identity=?,state=?,updated_at_ms=? WHERE id=?`)
    for (const [key, path] of paths) {
      let row = byPath.get(key)
      if (row?.path === path) {
        videos.set(key, { id: row.id as string, path })
        continue
      }
      const identity = fileIdentity(path)
      if (!row && identity) {
        const matches = known.filter(v => v.file_identity === identity && !paths.has(v.path_key as string)
          && posix.dirname(v.path_key as string) === posix.dirname(key))
        if (matches.length === 1) row = matches[0]
      }
      const id = row ? row.id as string : randomUUID()
      const state = identity ? 'bound' : 'missing'
      if (row) update.run(path, key, identity ?? row.file_identity, state, now, id)
      else insert.run(id, path, key, identity, state, now)
      videos.set(key, { id, path })
    }
    return videos
  }

  replace(json: string): void {
    const { clips, count } = parseClips(json)
    const db = this.db
    db.exec('BEGIN IMMEDIATE')
    try {
      const now = Date.now()
      const previous = this.records()
      const remaining = new Map(previous.map(row => [clipKey(row.clip, row.video), row]))
      const videos = this.videos(clips, now)
      const terms = new Map(db.prepare('SELECT * FROM study_term').all().map(row =>
        [JSON.stringify([row.kind, row.word, row.reading]), row.id as string]))
      const addTerm = db.prepare('INSERT INTO study_term(id,kind,word,reading) VALUES(?,?,?,?)')
      const addClip = db.prepare(`INSERT INTO study_clip(id,term_id,video_id,cue_start_sec,saved_at_ms,
        start_sec,end_sec,surface,ja,zh,meaning,senses_json,learned) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      const updateClip = db.prepare(`UPDATE study_clip SET start_sec=?,end_sec=?,surface=?,ja=?,zh=?,
        meaning=?,senses_json=?,learned=?,revision=revision+1 WHERE id=?`)
      const setLayout = db.prepare(`INSERT OR REPLACE INTO desktop_clip(clip_id,ordinal,keys_json,original_path)
        VALUES(?,?,?,?)`)
      const deleteNotes = db.prepare('DELETE FROM clip_note WHERE clip_id=?')
      const addNote = db.prepare('INSERT INTO clip_note(clip_id,question,answer,model) VALUES(?,?,?,?)')
      const reviews = new Map<string, Review>()
      for (const [index, c] of clips.entries()) {
        const video = videos.get(pathKey(c.path))!
        const key = clipKey(c, video.id)
        const old = remaining.get(key)
        remaining.delete(key)
        const id = old?.id ?? randomUUID()
        const values = [c.start, c.end, c.surface, c.ja, c.zh, c.meaning, JSON.stringify(c.senses ?? []), Number(c.learned)]
        if (!old) {
          let term = terms.get(termKey(c))
          if (!term) {
            term = randomUUID()
            addTerm.run(term, c.kind, c.word, c.reading)
            terms.set(termKey(c), term)
          }
          addClip.run(id, term, video.id, c.cueStart, now - (clips.length - 1 - index), ...values)
        } else if (!isDeepStrictEqual(old.clip, c)) {
          // 仅评分时，不修改原句的版本号。
          const { review: _previousReview, ...before } = old.clip
          const { review: _review, ...after } = c
          if (!isDeepStrictEqual(before, after)) updateClip.run(...values, id)
        }
        if (c.review) {
          const term = terms.get(termKey(c))!
          const seen = reviews.get(term)
          if (seen && !isDeepStrictEqual(seen, c.review)) throw Error('同一词条有冲突的复习进度，请核对后重试')
          reviews.set(term, c.review)
        }
        if (!isDeepStrictEqual(old?.clip.aiNotes, c.aiNotes)) {
          deleteNotes.run(id)
          for (const n of c.aiNotes ?? []) addNote.run(id, n.question, n.answer, n.model)
        }
        if (!old || previous[index] !== old || old.clip.path !== c.path || c.path !== video.path ||
          Object.keys(old.clip).join() !== Object.keys(c).join()) {
          setLayout.run(id, index, JSON.stringify(Object.keys(c)), c.path === video.path ? null : c.path)
        }
      }
      const remove = db.prepare('DELETE FROM study_clip WHERE id=?')
      for (const row of remaining.values()) remove.run(row.id)
      if (remaining.size) db.exec('DELETE FROM study_term WHERE NOT EXISTS (SELECT 1 FROM study_clip WHERE term_id=study_term.id)')
      const clearReview = db.prepare('DELETE FROM term_review WHERE term_id=?')
      for (const row of db.prepare('SELECT * FROM term_review').all()) {
        const term = row.term_id as string
        const r = reviews.get(term)
        if (!r) clearReview.run(term)
        else if (isDeepStrictEqual(r, readReview(row))) reviews.delete(term)
      }
      const writeReview = db.prepare(`INSERT INTO term_review(term_id,stage,due_ms,rated_at_ms,rating,fsrs_json)
        VALUES(?,?,?,?,?,?) ON CONFLICT(term_id) DO UPDATE SET
        stage=excluded.stage,due_ms=excluded.due_ms,rated_at_ms=excluded.rated_at_ms,rating=excluded.rating,
        fsrs_json=excluded.fsrs_json`)
      for (const [term, r] of reviews) {
        writeReview.run(term, r.stage, r.due, r.ratedAt, r.rating, r.fsrs ? JSON.stringify(r.fsrs) : null)
      }
      if (!this.initialized()) {
        db.prepare(`INSERT INTO migration_receipt(source_key,source_sha256,source_count,inserted_count,duplicate_count,imported_at_ms)
          VALUES(?,?,?,?,?,?)`).run(source, createHash('sha256').update(json).digest('hex'), count, clips.length, count - clips.length, now)
      }
      if (!isDeepStrictEqual(this.records().map(r => r.clip), clips)) throw new Error('收藏写入校验失败')
      db.exec('COMMIT')
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
  }
}
