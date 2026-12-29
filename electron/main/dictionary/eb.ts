import { readdir, readFile, stat, rm } from 'node:fs/promises'
import { basename, dirname, join, posix, relative, sep } from 'node:path'
import { inflateSync } from 'node:zlib'
import { setImmediate as yieldTurn } from 'node:timers/promises'
import type { DictStore, TermRow } from './store'
import { DictionaryImportError, DuplicateDictionaryError, type ImportOptions, type Zip } from './yomitan'

const page = 2048
const limit = 256 * 1024 * 1024
const catalogueLimit = 1024 * 1024
const isCatalogue = (name: string) => /^catalogs?$/i.test(name)
const invalid = (reason: string): never => { throw new DictionaryImportError(reason) }
const jis = new TextDecoder('euc-jp')
const gb = new TextDecoder('gb18030')
const cache = new Map<number, string>()

function character(a: number, b: number, narrow: boolean, shogakukan: boolean): string {
  if (a > 0x7e) {
    // These private glyphs are specific to the Shogakukan edition.
    if (shogakukan) {
      return glyphs[a * 256 + b] ?? '□'
    }
    return '□'
  }
  const key = a * 256 + b + (narrow ? 65536 : 0)
  let s = cache.get(key)
  if (s === undefined) {
    s = (b >= 0x80 ? gb : jis).decode(Uint8Array.of(a | 128, b | 128))
    if (narrow) s = s.normalize('NFKC')
    cache.set(key, s)
  }
  return s
}

const glyphs: Record<number, string> = {
  0xa663: '【', 0xa664: '】', 0xa44c: '〔', 0xa44d: '〕', 0xa44e: '［', 0xa44f: '］',
  0xa42c: 'ā', 0xa42d: 'á', 0xa42e: 'ǎ', 0xa42f: 'à',
  0xa430: 'ī', 0xa431: 'í', 0xa432: 'ǐ', 0xa433: 'ì',
  0xa434: 'ū', 0xa435: 'ú', 0xa436: 'ǔ', 0xa437: 'ù',
  0xa438: 'ē', 0xa439: 'é', 0xa43a: 'ě', 0xa43b: 'è',
}

async function volume(file: string, bytes: Buffer): Promise<Buffer> {
  if (!file.toLowerCase().endsWith('.ebz')) return bytes
  if (bytes.length < 24 || bytes.toString('ascii', 0, 5) !== 'EBZip') invalid('无法识别 EBZip 文件头')
  const size = bytes.readUIntBE(9, 5)
  const block = page * 2 ** (bytes[5] & 15)
  if (size < page || size > limit || block > 65536) invalid('不支持的 EBZip 分块或大小')
  const width = size < 65536 ? 2 : size < 16777216 ? 3 : 4
  const out = Buffer.alloc(size)
  for (let offset = 0, index = 22; offset < size; offset += block, index += width) {
    const start = bytes.readUIntBE(index, width)
    const end = bytes.readUIntBE(index + width, width)
    if (start >= end || end > bytes.length || end - start > block) invalid('EBZip 分块索引损坏')
    const chunk = bytes.subarray(start, end)
    const raw = chunk.length === block ? chunk : inflateSync(chunk, { maxOutputLength: block })
    if (raw.length < Math.min(block, size - offset)) invalid('EBZip 正文缺页')
    raw.copy(out, offset)
    if (offset % (block * 512) === 0) await yieldTurn()
  }
  return out
}

// EB text uses two-byte characters interleaved with length-specific control records.
const controls = new Map<number, number>([
  ...[2,4,5,6,7,10,0x0e,0x0f,0x10,0x11,0x12,0x13,0x16,0x17,0x1c,0x1d,0x5c,0x61,0x65,0xe1,0xfe,0xff].map(n => [n, 2] as const),
  ...[9,0x41,0x45,0xe0].map(n => [n, 4] as const),
  [0x32,2], [0x33,2], [0x3c,20], [0x52,8], [0x53,10], [0x62,8],
])

function decodeEntry(data: Buffer, start: number, end: number, shogakukan: boolean) {
  let text = '', keyword = '', inKeyword = false, narrow = false
  for (let i = start; i + 1 < end;) {
    const a = data[i], b = data[i + 1]
    if (a === 31) {
      if (b === 3) break
      // Older editions omit the two-byte argument to begin-reference.
      const length = b === 0x42 ? (data[i + 2] === 0 ? 4 : 2) : controls.get(b)
      const code = '0x1F' + b.toString(16).toUpperCase().padStart(2, '0')
      if (length === undefined) throw new DictionaryImportError('暂未支持的电子辞书正文控制码 ' + code)
      if (i + length > end) throw new DictionaryImportError('电子辞书正文控制码 ' + code + ' 的参数不完整')
      if (b === 4 || b === 5) narrow = b === 4
      if (b === 0x41 || b === 0x61) inKeyword = b === 0x41
      if (b === 10) text += '\n'
      i += length
    } else {
      if (a >= 0x21 && b >= 0x21) {
        const s = character(a, b, narrow, shogakukan)
        text += s
        if (inKeyword) keyword += s
      }
      i += 2
    }
  }
  return { text: text.trim(), keyword: keyword.trim() }
}

function keys(keyword: string, text: string, grammar: boolean) {
  if (grammar) {
    return [...new Set(keyword.normalize('NFKC').replace(/^\d+\s*/, '').split('/').map(s => s.trim().replace(/^[*~〜]+/, '').trim()).filter(Boolean))]
  }
  const written = text.split('\n', 1)[0].match(/【([^【】]+)】/)
  return written ? written[1].split(/[・／]/).filter(Boolean) : [keyword]
}

function parseCatalogue(name: string, catalogue: Buffer) {
  const epwing = name.toUpperCase() === 'CATALOGS'
  if (catalogue.length < 100 || catalogue.readUInt16BE(0) !== 1) invalid('目前支持单分册 EB / EPWING 辞书')
  const end = epwing ? 98 : 48
  const titleBytes = catalogue.subarray(18, end)
  const title = jis.decode(titleBytes.map(b => b ? b | 128 : 0)).split('\0')[0].trim()
  const dir = catalogue.toString('ascii', end, end + 8).replace(/[\0 ]+$/, '')
  if (!title || !/^[a-z0-9_-]+$/i.test(dir)) invalid('电子辞书目录无效')
  const stem = epwing ? 'HONMON' : 'START'
  const bodyPath = epwing ? posix.join(dir, 'DATA', stem) : posix.join(dir, stem)
  return { title, bodyPath }
}

function checkBody(name: string, size: number) {
  if (size < (name.toLowerCase().endsWith('.ebz') ? 24 : page)) invalid('电子辞书正文文件不完整')
  if (size > limit) invalid('电子辞书超过单册 256 MiB 限制')
}

async function inspectEb(path: string) {
  const info = await stat(path).catch(() => undefined)
  if (!info?.isFile()) throw new DictionaryImportError('无法读取电子辞书目录文件')
  if (info.size > catalogueLimit) invalid('电子辞书目录文件过大')
  const catalogue = await readFile(path).catch(() => invalid('无法读取电子辞书目录文件'))
  const { title, bodyPath } = parseCatalogue(basename(path), catalogue)
  const bodyDir = join(dirname(path), posix.dirname(bodyPath))
  const stem = posix.basename(bodyPath)
  const names = await readdir(bodyDir).catch(() => [])
  for (const name of [stem, stem + '.EBZ']) {
    const actual = names.find(entry => entry.toUpperCase() === name)
    if (!actual) continue
    const file = join(bodyDir, actual)
    const body = await stat(file).catch(() => undefined)
    if (!body?.isFile()) continue
    checkBody(file, body.size)
    return { title, file }
  }
  throw new DictionaryImportError('缺少正文文件 ' + bodyPath + ' 或其 .ebz 版本')
}

export async function inspectDictionaryFolder(folder: string) {
  const parent = dirname(folder)
  let folders = [folder]
  let scanned = 0
  for (let depth = 0; depth <= 4 && folders.length; depth++) {
    const next: string[] = []
    const found: { path: string; title: string }[] = []
    let problem: unknown
    for (const current of folders) {
      if (++scanned > 256) invalid('所选目录包含太多子文件夹，请选择词典所在的子文件夹')
      const entries = await readdir(current, { withFileTypes: true }).catch(() => {
        if (current === folder) invalid('无法读取所选辞书文件夹')
        return []
      })
      for (const entry of entries) {
        const path = join(current, entry.name)
        if (entry.isDirectory()) next.push(path)
        else if (isCatalogue(entry.name) && (entry.isFile() || entry.isSymbolicLink())) {
          try { found.push({ path, title: (await inspectEb(path)).title }) }
          catch (error) { problem ??= error }
        } else if (entry.isFile() && /\.mdx$/i.test(entry.name)) {
          found.push({ path, title: entry.name })
        }
      }
    }
    if (found.length) return found.sort((a, b) => a.title.localeCompare(b.title))
    if (problem) throw problem
    folders = next
  }
  // The file picker can land in the inner volume directory of a book.
  if (parent !== folder) {
    for (const entry of await readdir(parent).catch(() => [])) {
      if (!isCatalogue(entry)) continue
      const path = join(parent, entry)
      const book = await inspectEb(path).catch(() => undefined)
      if (!book) continue
      const within = relative(folder, book.file)
      if (within && within !== '..' && !within.startsWith('..' + sep)) return [{ path, title: book.title }]
    }
  }
  return invalid('所选文件夹中没有找到 MDX 文件或 EB / EPWING 辞书目录。压缩包请用「选择文件」导入')
}

export async function importEb(path: string, store: DictStore, opts: ImportOptions) {
  opts.onProgress?.({ stage: 'reading', done: 0, total: 1 })
  const { title, file } = await inspectEb(path)
  return importEbBook(title, file, () => readFile(file), store, opts)
}

export async function importEbZip(zip: Zip, store: DictStore, opts: ImportOptions) {
  const catalogues = zip.entries.filter(entry => isCatalogue(posix.basename(entry.fileName)))
  if (!catalogues.length) {
    invalid('ZIP 中没有找到 EB / EPWING 目录、MDX 文件或 Yomitan 词典索引')
  }
  if (catalogues.length > 1) invalid('ZIP 内有多个辞书目录，请使用只包含一本辞书的 ZIP')
  const entry = catalogues[0]
  const { title, bodyPath } = parseCatalogue(posix.basename(entry.fileName), await zip.read(entry, catalogueLimit))
  const expected = posix.join(posix.dirname(entry.fileName), bodyPath).toUpperCase()
  const file = zip.entries.find(item => item.fileName.toUpperCase() === expected)
    ?? zip.entries.find(item => item.fileName.toUpperCase() === expected + '.EBZ')
  if (!file) throw new DictionaryImportError('ZIP 内缺少正文文件 ' + bodyPath + ' 或其 .ebz 版本')
  checkBody(file.fileName, file.uncompressedSize)
  return importEbBook(title, file.fileName, () => zip.read(file, limit), store, opts)
}

async function importEbBook(title: string, file: string, read: () => Promise<Buffer>, store: DictStore, opts: ImportOptions) {
  const dup = store.findByTitle(title, opts.kind)
  if (dup && !opts.replace) throw new DuplicateDictionaryError(title, dup.id)
  const data = await volume(file, await read())
  let body: Buffer | undefined
  for (let i = 0; i < data[1]; i++) {
    const pos = 16 + i * 16
    if (data[pos] !== 0) continue
    const start = (data.readUInt32BE(pos + 2) - 1) * page
    const endByte = start + data.readUInt32BE(pos + 6) * page
    if (start < page || endByte > data.length) invalid('电子辞书正文范围无效')
    body = data.subarray(start, endByte)
    break
  }
  if (!body) throw new DictionaryImportError('找不到电子辞书正文')
  const marker = Buffer.from([31,9,0,1,31,0x41])
  let pos = body.indexOf(marker)
  if (pos < 0) invalid('无法识别这本书的词条边界')
  const id = store.addDictionary({ title, revision: '', author: '', url: '', description: '', sourceLanguage: '', targetLanguage: '', format: 0, styles: '' }, null, opts.kind)
  let count = 0
  const shogakukan = title.includes('小学館') && title.includes('中日')
  try {
    store.setEnabled(id, false)
    let batch: TermRow[] = []
    while (pos >= 0) {
      const next = body.indexOf(marker, pos + marker.length)
      const { keyword, text } = decodeEntry(body, pos, next < 0 ? body.length : next, shogakukan)
      if (keyword && text) {
        const expressions = keys(keyword, text, opts.kind === 'grammar')
        for (const expression of expressions) batch.push({ expression, reading: opts.kind === 'grammar' ? expression : keyword, glossary: [text], sequence: count, score: 0, rules: '', termTags: '', definitionTags: '' })
        if (expressions.length) count++
      }
      if (batch.length >= 400 || next < 0) {
        store.insertTerms(id, batch)
        batch = []
        opts.onProgress?.({ stage: 'terms', done: next < 0 ? body.length : next, total: body.length })
        await yieldTurn()
      }
      pos = next
    }
    if (!count) invalid('辞书中没有可检索的词条')
    store.setTermCount(id, count)
    store.setEnabled(id, true)
    store.checkpoint()
    if (dup) store.remove(dup.id)
  } catch (err) {
    store.remove(id)
    throw err
  }
  if (dup) await rm(join(opts.mediaRoot, String(dup.id)), { recursive: true, force: true })
  opts.onProgress?.({ stage: 'done', done: 1, total: 1 })
  return { title, termCount: count, replaced: !!dup }
}
