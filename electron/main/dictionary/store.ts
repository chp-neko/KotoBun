/**
 * 词典数据库（Node 自带的 node:sqlite，不需要编译原生模块）。
 *
 * 只存词典，不存生词本；两者分开放，导入、删除词典不会影响用户的学习记录。
 */
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import type { LookupEntry, LookupRequest } from '../../shared/ipc'
import { compress, decompress } from './compress'
import { isKanaOnly, toHiragana, toKatakana } from './kana'
import { grammarCompletion, grammarLookupForms, grammarSearchText } from './grammarLookup'

export interface DictionaryMeta {
  title: string
  revision: string
  author: string
  url: string
  description: string
  sourceLanguage: string
  targetLanguage: string
  format: number
  /** 词典自带的样式（原样保存，显示时再清洗） */
  styles: string
}

export interface DictionaryRow extends DictionaryMeta {
  kind: 'word' | 'grammar'
  id: number
  enabled: boolean
  priority: number
  termCount: number
  importedAt: string
}

export interface TermRow {
  expression: string
  reading: string
  definitionTags: string
  rules: string
  score: number
  sequence: number
  termTags: string
  glossary: unknown[]
}

export interface LookupQuery {
  kind?: 'word' | 'grammar'
  includeRelatedGrammar?: LookupRequest['includeRelatedGrammar']
  /** 字幕里实际出现的写法，比如“食べ” */
  surface: string
  /** 基本形（辞书形），比如“食べる” */
  base: string
  /** 字幕读音。优先选择同形同读的词，词形未收录时再查假名。 */
  reading?: string
}

export type MatchKind = LookupEntry['match']

export interface LookupHit {
  dictId: number
  dictTitle: string
  expression: string
  reading: string
  definitionTags: string
  termTags: string
  score: number
  sequence: number
  glossary: unknown[]
  match: MatchKind
}

const MATCH_RANK: Record<MatchKind, number> = { exact: 4, base: 3, surface: 2, reading: 1, pattern: 1 }

const SCHEMA = `
CREATE TABLE IF NOT EXISTS dictionaries (
  -- AUTOINCREMENT：删掉最后一本词典后，新词典也不会拿到同一个编号。
  -- 否则浏览器缓存的旧词典图片、样式会串到新词典上
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  revision TEXT NOT NULL DEFAULT '',
  author TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  source_lang TEXT NOT NULL DEFAULT '',
  target_lang TEXT NOT NULL DEFAULT '',
  format INTEGER NOT NULL DEFAULT 3,
  styles TEXT NOT NULL DEFAULT '',
  zdict BLOB,
  enabled INTEGER NOT NULL DEFAULT 1,
  priority INTEGER NOT NULL DEFAULT 0,
  term_count INTEGER NOT NULL DEFAULT 0,
  imported_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS terms (
  id INTEGER PRIMARY KEY,
  dict_id INTEGER NOT NULL REFERENCES dictionaries(id) ON DELETE CASCADE,
  expression TEXT NOT NULL,
  reading TEXT NOT NULL,
  tags TEXT NOT NULL,
  rules TEXT NOT NULL,
  score INTEGER NOT NULL,
  sequence INTEGER NOT NULL,
  term_tags TEXT NOT NULL,
  glossary BLOB NOT NULL
);
CREATE INDEX IF NOT EXISTS terms_expression ON terms(expression);
CREATE INDEX IF NOT EXISTS terms_reading ON terms(reading);
CREATE INDEX IF NOT EXISTS terms_dict ON terms(dict_id);
CREATE TABLE IF NOT EXISTS tags (
  dict_id INTEGER NOT NULL REFERENCES dictionaries(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  sort_order INTEGER NOT NULL,
  notes TEXT NOT NULL,
  score INTEGER NOT NULL,
  PRIMARY KEY (dict_id, name)
);
`

type Row = Record<string, unknown>

export class DictStore {
  private readonly db: DatabaseSync
  /** 每本词典的压缩字典缓存。查词要反复用，不能每次都从库里读 */
  private readonly zdicts = new Map<number, Buffer | null>()

  /** path 传 ':memory:' 用于测试 */
  constructor(path: string) {
    this.db = new DatabaseSync(path)
    this.db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;')
    this.db.exec(SCHEMA)
    if (!this.db.prepare('PRAGMA table_info(dictionaries)').all().some(row => row.name === 'kind')) {
      this.db.exec("ALTER TABLE dictionaries ADD COLUMN kind TEXT NOT NULL DEFAULT 'word'")
    }
  }

  close(): void {
    this.db.close()
  }

  /** 把 WAL 日志合并回主文件并截断。导入大词典之后调用，否则磁盘上会多出一个很大的 -wal 文件 */
  checkpoint(): void {
    this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  }

  private zdictFor(dictId: number): Buffer | null {
    if (this.zdicts.has(dictId)) return this.zdicts.get(dictId) ?? null
    const row = this.db.prepare('SELECT zdict FROM dictionaries WHERE id = ?').get(dictId) as { zdict: Uint8Array | null } | undefined
    const z = row?.zdict ? Buffer.from(row.zdict) : null
    this.zdicts.set(dictId, z)
    return z
  }

  // ------------------------------------------------------------ 词典

  list(): DictionaryRow[] {
    const rows = this.db.prepare('SELECT * FROM dictionaries ORDER BY priority ASC, id ASC').all() as Row[]
    return rows.map(toDictionaryRow)
  }

  get(id: number): DictionaryRow | null {
    const row = this.db.prepare('SELECT * FROM dictionaries WHERE id = ?').get(id) as Row | undefined
    return row ? toDictionaryRow(row) : null
  }

  findByTitle(title: string, kind: 'word' | 'grammar' = 'word'): DictionaryRow | null {
    const row = this.db.prepare('SELECT * FROM dictionaries WHERE title = ? AND kind = ?').get(title, kind) as Row | undefined
    return row ? toDictionaryRow(row) : null
  }

  /** zdict：这本词典的压缩字典（见 compress.ts）。传 null 表示不用字典 */
  addDictionary(meta: DictionaryMeta, zdict: Buffer | null = null, kind: 'word' | 'grammar' = 'word'): number {
    const next = (this.db.prepare('SELECT COALESCE(MAX(priority), -1) + 1 AS p FROM dictionaries').get() as { p: number }).p
    const r = this.db
      .prepare(
        `INSERT INTO dictionaries (title, revision, author, url, description, source_lang, target_lang, format, styles, zdict, priority, imported_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(meta.title, meta.revision, meta.author, meta.url, meta.description, meta.sourceLanguage, meta.targetLanguage, meta.format, meta.styles, zdict, next, new Date().toISOString())
    const id = Number(r.lastInsertRowid)
    this.db.prepare('UPDATE dictionaries SET kind = ? WHERE id = ?').run(kind, id)
    this.zdicts.set(id, zdict)
    return id
  }

  setStyles(id: number, css: string): void {
    this.db.prepare('UPDATE dictionaries SET styles = ? WHERE id = ?').run(css, id)
  }

  setTermCount(id: number, count: number): void {
    this.db.prepare('UPDATE dictionaries SET term_count = ? WHERE id = ?').run(count, id)
  }

  setEnabled(id: number, enabled: boolean): void {
    this.db.prepare('UPDATE dictionaries SET enabled = ? WHERE id = ?').run(enabled ? 1 : 0, id)
  }

  /** 按给定顺序重新排优先级；没出现在列表里的词典排在后面，保持原有相对顺序 */
  reorder(idsInOrder: number[]): void {
    const rest = this.list().map((d) => d.id).filter((id) => !idsInOrder.includes(id))
    const all = [...idsInOrder.filter((id) => this.get(id)), ...rest]
    this.transaction(() => {
      const st = this.db.prepare('UPDATE dictionaries SET priority = ? WHERE id = ?')
      all.forEach((id, i) => st.run(i, id))
    })
  }

  remove(id: number): void {
    this.db.prepare('DELETE FROM dictionaries WHERE id = ?').run(id)
    this.zdicts.delete(id)
  }

  // ------------------------------------------------------------ 词条

  /** 小型内置词表一次写入，断电或磁盘写满时不留下空词典。 */
  addWordList(meta: DictionaryMeta, terms: TermRow[]): void {
    this.transaction(() => {
      const id = this.addDictionary(meta)
      this.writeTerms(id, terms)
      this.setTermCount(id, terms.length)
    })
  }

  insertTerms(dictId: number, terms: TermRow[]): void {
    this.transaction(() => this.writeTerms(dictId, terms))
  }

  private writeTerms(dictId: number, terms: TermRow[]): void {
    const st = this.db.prepare(
      'INSERT INTO terms (dict_id, expression, reading, tags, rules, score, sequence, term_tags, glossary) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    const zdict = this.zdictFor(dictId)
    for (const t of terms) {
      st.run(dictId, t.expression, t.reading, t.definitionTags, t.rules, t.score, t.sequence, t.termTags, compress(JSON.stringify(t.glossary), zdict))
    }
  }

  /**
   * 按序遍历一本词典里的释义（每 every 条取 1 条）。
   * 给校验和导出用：比如批量检查渲染结果是否合规。查词不走这里。
   */
  *glossaries(dictId: number, every = 1): Generator<unknown[]> {
    const zdict = this.zdictFor(dictId)
    const rows = this.db.prepare('SELECT glossary FROM terms WHERE dict_id = ? AND id % ? = 0').iterate(dictId, Math.max(1, every)) as IterableIterator<{ glossary: Uint8Array }>
    for (const r of rows) {
      try {
        const v = JSON.parse(decompress(r.glossary, zdict))
        if (Array.isArray(v)) yield v
      } catch {
        /* 坏数据跳过 */
      }
    }
  }

  insertTags(dictId: number, tags: { name: string; category: string; order: number; notes: string; score: number }[]): void {
    const st = this.db.prepare('INSERT OR REPLACE INTO tags (dict_id, name, category, sort_order, notes, score) VALUES (?, ?, ?, ?, ?, ?)')
    this.transaction(() => {
      for (const t of tags) st.run(dictId, t.name, t.category, t.order, t.notes, t.score)
    })
  }

  tagNotes(dictId: number): Record<string, string> {
    const rows = this.db.prepare('SELECT name, notes FROM tags WHERE dict_id = ?').all(dictId) as { name: string; notes: string }[]
    return Object.fromEntries(rows.map((r) => [r.name, r.notes]))
  }

  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN')
    try {
      const r = fn()
      this.db.exec('COMMIT')
      return r
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }

  // ------------------------------------------------------------ 查词

  /**
   * 查一个词。匹配方式：
   *   - 词形（expression）等于基本形或字幕里的写法；
   *   - 纯假名输入同时匹配词形与读音。含汉字时优先查原词和基本形；
   *   - 词形落空才用已知读音补查，避免把“子猫”和“仔猫”等同音词混在一起。
   * 词形和读音都匹配的条目优先，其余按词典优先级、匹配程度、词条分数和序号排序。
   */
  lookup(q: LookupQuery, limit = 60): LookupHit[] {
    const grammar = q.kind === 'grammar' ? grammarLookupForms(q.base, q.includeRelatedGrammar) : undefined
    const keys = grammar ? [...grammar.keys()] : [q.base, q.surface]
    const forms = uniq(keys.filter(s => s.trim() !== ''))
    if (forms.length === 0) return []
    const readingForms = q.kind === 'grammar' ? [] : uniq(forms.filter(isKanaOnly).flatMap((f) => [f, toHiragana(f), toKatakana(f)]))
    const expressions = (values: string[]) =>
      uniq(values.flatMap(f => isKanaOnly(f) ? [f, toHiragana(f), toKatakana(f)] : [f]))

    const query = (exprForms: string[], readingForms: string[]) => {
      const ph = (n: number) => Array(n).fill('?').join(',')
      let sql = `SELECT t.*, d.title AS dict_title, d.priority AS dict_priority
                 FROM terms t JOIN dictionaries d ON d.id = t.dict_id
                 WHERE d.enabled = 1 AND (t.expression IN (${ph(exprForms.length)})`
      const params: string[] = [...exprForms]
      if (readingForms.length > 0) {
        sql += ` OR t.reading IN (${ph(readingForms.length)})`
        params.push(...readingForms)
      }
      sql += ') AND d.kind = ?'
      params.push(q.kind ?? 'word')
      return this.db.prepare(sql).all(...params) as Row[]
    }

    const wantReading = q.reading ? toHiragana(q.reading.trim()) : ''
    let rows = query(expressions(forms), readingForms)
    if (!rows.length && grammar) {
      const completion = grammarCompletion(q.base)
      if (completion.length) rows = query(expressions(completion), [])
    }
    if (!rows.length && !grammar && isKanaOnly(wantReading) && /[ぁ-ゖ]/u.test(wantReading)
      && !readingForms.includes(wantReading) && forms.some(form => /\p{Script=Han}/u.test(form))) {
      const kana = uniq([wantReading, toKatakana(wantReading)])
      // MDX 经常用纯假名作索引，其他词典会把读音单独保存在 reading 列。
      // 排除汉字完全不同的同音词，例如“橋”没有收录时不能替它选“箸”。
      const kanji = new Set(forms.join('').match(/\p{Script=Han}/gu))
      rows = query(kana, kana).filter(row => {
        const head = String(row.expression)
        return isKanaOnly(head) || [...head].some(char => kanji.has(char))
      })
    }

    const hits = rows.map((r) => {
      const expression = String(r.expression)
      const reading = String(r.reading)
      let match: MatchKind
      const baseMatch = toHiragana(expression) === toHiragana(q.base)
      if (wantReading && (baseMatch || expression === q.surface) && toHiragana(reading) === wantReading) {
        match = 'exact'
      } else if (baseMatch) {
        match = 'base'
      } else if (expression === q.surface) {
        match = 'surface'
      } else {
        match = grammar ? 'pattern' : 'reading'
      }
      return { r, expression, reading, match }
    })

    hits.sort((a, b) => {
      if (grammar) {
        const rank = (value: string) => grammar.get(value) ?? grammar.get(toHiragana(value)) ?? Infinity
        const byHeadword = rank(a.expression) - rank(b.expression)
        if (byHeadword) return byHeadword
      }
      const exact = Number(b.match === 'exact') - Number(a.match === 'exact')
      if (exact) return exact
      const pa = Number(a.r.dict_priority)
      const pb = Number(b.r.dict_priority)
      if (pa !== pb) return pa - pb
      const ra = MATCH_RANK[a.match]
      const rb = MATCH_RANK[b.match]
      if (ra !== rb) return rb - ra
      const sa = Number(a.r.score)
      const sb = Number(b.r.score)
      if (sa !== sb) return sb - sa
      return Number(a.r.sequence) - Number(b.r.sequence)
    })

    // MDX 交叉索引可能让原写法和还原后的词头指向同一条正文。保留排序最靠前的，
    // 同词头的不同释义和不同词典的记录仍各自显示。
    const distinct: typeof hits = []
    const articles = new Set<string>()
    for (const hit of hits) {
      if (distinct.length >= limit) break
      if (grammar && hits.length > 1) {
        const digest = createHash('sha256').update(hit.r.glossary as Uint8Array).digest('hex')
        const key = hit.r.dict_id + ':' + digest
        if (articles.has(key)) continue
        articles.add(key)
      }
      distinct.push(hit)
    }
    return distinct.map(({ r, expression, reading, match }) => ({
      dictId: Number(r.dict_id),
      dictTitle: String(r.dict_title),
      expression,
      reading,
      definitionTags: String(r.tags),
      termTags: String(r.term_tags),
      score: Number(r.score),
      sequence: Number(r.sequence),
      glossary: this.parseGlossary(r.glossary as Uint8Array, Number(r.dict_id)),
      match,
    }))
  }

  /** 仅手动搜索时读取已启用文法书的词头，不解压正文，也不扫描单词书。 */
  relatedGrammar(input: string, hits: LookupHit[]): string[] {
    const query = grammarSearchText(input)
    const primary = hits.length ? grammarSearchText(hits[0].expression) : query
    // 复合句型以「ばかり」为共同成分，但不把它们都作为当前句型的释义。
    const stem = primary.includes('ばかり') ? 'ばかり' : query
    if (!/^[\p{Script=Han}ぁ-ゖー]{2,20}$/u.test(stem) || !/[ぁ-ゖ]/u.test(stem)) return []
    const skip = new Set([query, ...hits.map(h => grammarSearchText(h.expression))])
    const rows = this.db.prepare(
      'SELECT DISTINCT t.expression FROM dictionaries d JOIN terms t ON t.dict_id = d.id ' +
      "WHERE d.kind = 'grammar' AND d.enabled = 1 AND length(t.expression) <= 40 " +
      'AND (instr(t.expression, ?) > 0 OR instr(t.expression, ?) > 0) ' +
      'ORDER BY length(t.expression), t.expression LIMIT 64',
    ).all(stem, toKatakana(stem))
    const candidates: string[] = []
    for (const row of rows) {
      const original = String(row.expression)
      const key = grammarSearchText(original)
      if (skip.has(key) || !key.includes(stem) || /^(?:助詞|数量詞)/.test(key)) continue
      skip.add(key)
      candidates.push(original)
    }
    // 短词头、常见完整句型优先，同时保留原词头供二次精确检索。
    const score = (head: string) => {
      const key = grammarSearchText(head)
      const prefix = key.startsWith(query) ? 2 : Number(key.startsWith(stem))
      return key.length - prefix - (/(?:だ|いる|する|なる)$/.test(key) ? 4 : 0)
    }
    return candidates.sort((a, b) => score(a) - score(b)).slice(0, 8)
  }

  private parseGlossary(blob: Uint8Array, dictId: number): unknown[] {
    try {
      const v = JSON.parse(decompress(blob, this.zdictFor(dictId)))
      return Array.isArray(v) ? v : []
    } catch {
      return [] // 一条坏数据不能让整次查词失败
    }
  }
}

function uniq<T>(a: T[]): T[] {
  return [...new Set(a)]
}

function toDictionaryRow(r: Row): DictionaryRow {
  return {
    id: Number(r.id),
    kind: r.kind === 'grammar' ? 'grammar' : 'word',
    title: String(r.title),
    revision: String(r.revision),
    author: String(r.author),
    url: String(r.url),
    description: String(r.description),
    sourceLanguage: String(r.source_lang),
    targetLanguage: String(r.target_lang),
    format: Number(r.format),
    styles: String(r.styles),
    enabled: Number(r.enabled) === 1,
    priority: Number(r.priority),
    termCount: Number(r.term_count),
    importedAt: String(r.imported_at),
  }
}
