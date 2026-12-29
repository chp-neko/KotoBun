/**
 * 导入 Yomitan 格式的词典包（.zip）。
 *
 * 支持：term_bank（词条）、tag_bank（标签）、styles.css、图片等媒体文件。
 * 暂不支持：kanji_bank、term_meta_bank（词频）。遇到会跳过并在结果里报告数量。
 *
 * 词典包来自用户自己下载的文件，不可信，所以：
 *   - 拒绝路径穿越（../、绝对路径、盘符）；
 *   - 限制单个文件和总的解压大小，防止解压炸弹；
 *   - 导入中途失败，清理掉已写入的数据和文件，不留半本词典。
 */
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import yauzl from 'yauzl'
import { trainDictionary } from './compress'
import { safeMediaPath } from './structured'
import { DictStore, type DictionaryMeta, type TermRow } from './store'

export const LIMITS = {
  maxEntries: 300_000,
  /** 单个 JSON 文件解压后的上限 */
  maxJsonBytes: 300 * 1024 * 1024,
  /** 单个媒体文件的上限 */
  maxMediaBytes: 50 * 1024 * 1024,
  /** 整个包解压后的总上限 */
  maxTotalBytes: 4 * 1024 * 1024 * 1024,
}

const MEDIA_EXT = /\.(png|jpe?g|gif|webp|avif|bmp|svg|mp3|ogg|oga|wav|m4a|aac|opus)$/i
const IGNORED_BANKS = /^(kanji_bank|kanji_meta_bank|term_meta_bank)_\d+\.json$/

export type ImportStage = 'reading' | 'terms' | 'media' | 'done'

export interface ImportProgress {
  stage: ImportStage
  done: number
  total: number
}

export interface ImportOptions {
  kind?: 'word' | 'grammar'
  /** 保存词典图片的目录，里面按词典编号建子目录 */
  mediaRoot: string
  /** 已有同名词典时：true 导入完成后替换，false 抛出 DuplicateDictionaryError */
  replace?: boolean
  onProgress?: (p: ImportProgress) => void
  signal?: AbortSignal
}

export interface ImportResult {
  dictId: number
  title: string
  termCount: number
  mediaCount: number
  skippedFiles: number
  replaced: boolean
}

export class DictionaryImportError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DictionaryImportError'
  }
}

export class DuplicateDictionaryError extends DictionaryImportError {
  constructor(
    public readonly title: string,
    public readonly existingId: number,
  ) {
    super(`已经导入过同名词典“${title}”`)
    this.name = 'DuplicateDictionaryError'
  }
}

// ------------------------------------------------------------------ 解析

export interface ParsedIndex extends DictionaryMeta {
  /** 词条格式：1 是旧格式（释义直接跟在后面），2、3 是新格式 */
  legacy: boolean
}

export function parseIndex(json: unknown): ParsedIndex {
  if (!json || typeof json !== 'object' || Array.isArray(json)) throw new DictionaryImportError('index.json 的内容不对')
  const o = json as Record<string, unknown>
  const str = (v: unknown) => (typeof v === 'string' ? v : '')
  const title = str(o.title).trim()
  if (!title) throw new DictionaryImportError('词典包缺少标题（index.json 里没有 title）')
  const version = typeof o.format === 'number' ? o.format : typeof o.version === 'number' ? o.version : 3
  if (![1, 2, 3].includes(version)) throw new DictionaryImportError(`不支持的词典格式版本：${version}`)
  return {
    title,
    revision: str(o.revision),
    author: str(o.author),
    url: str(o.url),
    description: str(o.description),
    sourceLanguage: str(o.sourceLanguage),
    targetLanguage: str(o.targetLanguage),
    format: version,
    styles: '',
    legacy: version === 1,
  }
}

/** 把词条的一行（数组）变成结构化数据。格式不对的行返回 null，不让一条坏数据中断整本词典 */
export function parseTermEntry(e: unknown, legacy: boolean): TermRow | null {
  if (!Array.isArray(e) || e.length < 6) return null
  const [expression, reading, tags, rules, score] = e
  if (typeof expression !== 'string' || expression === '') return null
  let glossary: unknown[]
  let sequence = 0
  let termTags = ''
  if (legacy) {
    glossary = e.slice(5)
  } else {
    if (!Array.isArray(e[5])) return null
    glossary = e[5]
    sequence = typeof e[6] === 'number' ? e[6] : 0
    termTags = typeof e[7] === 'string' ? e[7] : ''
  }
  return {
    expression,
    reading: typeof reading === 'string' && reading !== '' ? reading : expression,
    definitionTags: typeof tags === 'string' ? tags : '',
    rules: typeof rules === 'string' ? rules : '',
    score: typeof score === 'number' && Number.isFinite(score) ? Math.trunc(score) : 0,
    sequence,
    termTags,
    glossary,
  }
}

// ------------------------------------------------------------------ 读 zip

export interface Zip {
  entries: yauzl.Entry[]
  read(entry: yauzl.Entry, maxBytes: number): Promise<Buffer>
  close(): void
}

export function openZip(path: string): Promise<Zip> {
  return new Promise((resolveZip, reject) => {
    // strictFileNames：文件名里有反斜杠、绝对路径、.. 就直接报错
    yauzl.open(path, { lazyEntries: true, validateEntrySizes: true, strictFileNames: true, autoClose: false }, (err, zip) => {
      if (err || !zip) return reject(new DictionaryImportError(`不是有效的 zip 文件：${err?.message ?? '无法打开'}`))
      const entries: yauzl.Entry[] = []
      zip.on('entry', (e: yauzl.Entry) => {
        if (!e.fileName.endsWith('/')) entries.push(e)
        if (entries.length > LIMITS.maxEntries) {
          zip.close()
          return reject(new DictionaryImportError('词典包里的文件太多，已拒绝'))
        }
        zip.readEntry()
      })
      zip.on('error', (e: Error) => reject(new DictionaryImportError(`读取 zip 失败：${e.message}`)))
      zip.on('end', () => {
        resolveZip({
          entries,
          close: () => zip.close(),
          read: (entry, maxBytes) =>
            new Promise<Buffer>((res, rej) => {
              if (entry.uncompressedSize > maxBytes) return rej(new DictionaryImportError(`文件过大，已拒绝：${entry.fileName}`))
              zip.openReadStream(entry, (e, stream) => {
                if (e || !stream) return rej(new DictionaryImportError(`读取失败：${entry.fileName}`))
                const chunks: Buffer[] = []
                let size = 0
                stream.on('data', (c: Buffer) => {
                  size += c.length
                  if (size > maxBytes) {
                    stream.destroy()
                    rej(new DictionaryImportError(`文件解压后过大，已拒绝：${entry.fileName}`))
                    return
                  }
                  chunks.push(c)
                })
                stream.on('end', () => res(Buffer.concat(chunks)))
                stream.on('error', (er: Error) => rej(new DictionaryImportError(`读取失败：${entry.fileName}（${er.message}）`)))
              })
            }),
        })
      })
      zip.readEntry()
    })
  })
}

function bankNumber(name: string, prefix: string): number | null {
  const m = new RegExp(`^${prefix}_(\\d+)\\.json$`).exec(name)
  return m ? Number(m[1]) : null
}

function parseJson(buf: Buffer, name: string): unknown {
  try {
    return JSON.parse(buf.toString('utf8').replace(/^﻿/, ''))
  } catch {
    throw new DictionaryImportError(`${name} 不是有效的 JSON`)
  }
}

/** 在若干个均匀分布的 term_bank 里各抽一批词条，训练这本词典的压缩字典 */
async function trainFromBanks(zip: Zip, banks: yauzl.Entry[], legacy: boolean): Promise<Buffer | null> {
  const picks = Math.min(6, banks.length)
  const samples: Buffer[] = []
  for (let i = 0; i < picks; i++) {
    const entry = banks[picks === 1 ? 0 : Math.round((i * (banks.length - 1)) / (picks - 1))]
    let rows: unknown
    try {
      rows = parseJson(await zip.read(entry, LIMITS.maxJsonBytes), entry.fileName)
    } catch {
      continue // 这个文件有问题，正式导入时会报错；训练字典不必为此中断
    }
    if (!Array.isArray(rows)) continue
    const step = Math.max(1, Math.floor(rows.length / 400))
    for (let j = 0; j < rows.length; j += step) {
      const t = parseTermEntry(rows[j], legacy)
      if (t) samples.push(Buffer.from(JSON.stringify(t.glossary)))
    }
  }
  return trainDictionary(samples)
}

// ------------------------------------------------------------------ 导入

export async function importYomitanZip(zipPath: string, store: DictStore, opts: ImportOptions): Promise<ImportResult> {
  opts.onProgress?.({ stage: 'reading', done: 0, total: 1 })
  const zip = await openZip(zipPath)
  try {
    return await importYomitanArchive(zip, store, opts)
  } finally {
    zip.close()
  }
}

export async function importYomitanArchive(zip: Zip, store: DictStore, opts: ImportOptions): Promise<ImportResult> {
  const progress = (stage: ImportStage, done: number, total: number) => opts.onProgress?.({ stage, done, total })
  const checkAbort = () => {
    if (opts.signal?.aborted) throw new DictionaryImportError('已取消导入')
  }

  let dictId: number | null = null
  const mediaDir = () => (dictId === null ? '' : join(opts.mediaRoot, String(dictId)))

  try {
    // 总大小：按声明的解压大小累加，超了就拒绝（validateEntrySizes 保证声明和实际一致）
    const total = zip.entries.reduce((n, e) => n + e.uncompressedSize, 0)
    if (total > LIMITS.maxTotalBytes) throw new DictionaryImportError('词典包解压后太大，已拒绝')

    const byName = new Map(zip.entries.map((e) => [e.fileName, e]))
    const indexEntry = byName.get('index.json')
    if (!indexEntry) throw new DictionaryImportError('不是 Yomitan 词典包：根目录里没有 index.json（注意不要解压，直接选 zip 文件）')
    const meta = parseIndex(parseJson(await zip.read(indexEntry, LIMITS.maxJsonBytes), 'index.json'))

    const dup = store.findByTitle(meta.title, opts.kind)
    if (dup && !opts.replace) throw new DuplicateDictionaryError(meta.title, dup.id)

    const styleEntry = byName.get('styles.css')
    if (styleEntry) meta.styles = (await zip.read(styleEntry, 5 * 1024 * 1024)).toString('utf8')

    const termBanks = zip.entries
      .map((e) => ({ e, n: bankNumber(e.fileName, 'term_bank') }))
      .filter((x): x is { e: yauzl.Entry; n: number } => x.n !== null)
      .sort((a, b) => a.n - b.n)
    if (termBanks.length === 0) throw new DictionaryImportError('词典包里没有词条（找不到 term_bank_*.json）')
    const tagBanks = zip.entries.filter((e) => bankNumber(e.fileName, 'tag_bank') !== null)
    const media = zip.entries.filter((e) => safeMediaPath(e.fileName) !== null && MEDIA_EXT.test(e.fileName))
    const skipped = zip.entries.filter((e) => IGNORED_BANKS.test(e.fileName)).length

    // 训练压缩字典：从分布在各处的几个文件里抽样（只看开头的文件，会学到不具代表性的结构）
    const zdict = await trainFromBanks(zip, termBanks.map((b) => b.e), meta.legacy)
    dictId = store.addDictionary(meta, zdict, opts.kind)

    for (const e of tagBanks) {
      const rows = parseJson(await zip.read(e, LIMITS.maxJsonBytes), e.fileName)
      if (!Array.isArray(rows)) continue
      store.insertTags(
        dictId,
        rows
          .filter((r): r is unknown[] => Array.isArray(r) && typeof r[0] === 'string')
          .map((r) => ({
            name: String(r[0]),
            category: typeof r[1] === 'string' ? r[1] : '',
            order: typeof r[2] === 'number' ? r[2] : 0,
            notes: typeof r[3] === 'string' ? r[3] : '',
            score: typeof r[4] === 'number' ? r[4] : 0,
          })),
      )
    }

    let count = 0
    for (let i = 0; i < termBanks.length; i++) {
      checkAbort()
      const { e } = termBanks[i]
      const rows = parseJson(await zip.read(e, LIMITS.maxJsonBytes), e.fileName)
      if (!Array.isArray(rows)) throw new DictionaryImportError(`${e.fileName} 的内容不是数组`)
      const terms: TermRow[] = []
      for (const row of rows) {
        const t = parseTermEntry(row, meta.legacy)
        if (t) terms.push(t)
      }
      store.insertTerms(dictId, terms)
      count += terms.length
      progress('terms', i + 1, termBanks.length)
      // 让出事件循环，界面和进度才能更新
      await new Promise<void>((r) => setImmediate(r))
    }

    if (count === 0) throw new DictionaryImportError('词典里没有可用的词条')
    store.setTermCount(dictId, count)
    store.checkpoint() // 合并 WAL，不然磁盘上会留一个和词典一样大的日志文件

    let mediaCount = 0
    const root = resolve(mediaDir())
    for (let i = 0; i < media.length; i++) {
      checkAbort()
      const e = media[i]
      const rel = safeMediaPath(e.fileName)
      if (!rel) continue
      const target = resolve(root, rel)
      if (target !== root && !target.startsWith(root + sep)) continue // 双保险：最终路径必须还在词典目录里
      const data = await zip.read(e, LIMITS.maxMediaBytes)
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, data)
      mediaCount++
      if (i % 20 === 0) progress('media', i + 1, media.length)
    }

    let replaced = false
    if (dup) {
      // 新的已经完整导入成功，才删旧的：中途失败不会丢掉原来能用的词典
      store.remove(dup.id)
      await rm(join(opts.mediaRoot, String(dup.id)), { recursive: true, force: true })
      replaced = true
    }

    progress('done', 1, 1)
    return { dictId, title: meta.title, termCount: count, mediaCount, skippedFiles: skipped, replaced }
  } catch (err) {
    if (dictId !== null) {
      // 失败：清理这次写进去的所有东西
      try {
        store.remove(dictId)
      } catch {
        /* 清理失败不要盖住真正的错误 */
      }
      await rm(mediaDir(), { recursive: true, force: true }).catch(() => undefined)
    }
    throw err
  }
}
