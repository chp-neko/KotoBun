import { createReadStream, createWriteStream } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, join, posix } from 'node:path'
import { createRequire } from 'node:module'
import { setImmediate as yieldTurn } from 'node:timers/promises'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createGunzip } from 'node:zlib'
import tar from 'tar-stream'
import { parseFragment, type DefaultTreeAdapterMap } from 'parse5'
import { safeMediaPath } from './structured'
import { cssLimit, MdictSheets, type SheetFile } from './mdictSheets'
import type { DictStore, TermRow } from './store'
import { DictionaryImportError, DuplicateDictionaryError, type ImportOptions, type Zip } from './yomitan'

interface Key {
  keyText: string
  recordStartOffset: number
  original_idx: number
}

interface Reader {
  header: Record<string, string>
  keyList: Key[]
  recordBlockInfoList: { decompAccumulator: number; decompSize: number }[]
  _reduce_record_block(start: number): number
  _decode_record_block_by_rb_id(block: number, key: string, start: number, end: number): { definition: string }
}

const load = createRequire(import.meta.url)
const limit = 256 * 1024 * 1024
const imageLimit = 10 * 1024 * 1024
const imageExtension = /\.(png|jpe?g|gif|webp|bmp|avif)$/i

function openMdict(file: string, resource = false) {
  try {
    const { default: Mdict } = load('js-mdict') as { default: new (path: string) => Reader }
    const reader = new Mdict(file)
    if (!reader.keyList.length) throw new Error('empty dictionary')
    const keys = [...reader.keyList].sort((a, b) => a.original_idx - b.original_idx)
    const lastBlock = reader.recordBlockInfoList.at(-1)
    if (!lastBlock) throw new Error('missing records')
    const length = lastBlock.decompAccumulator + lastBlock.decompSize
    if (!resource && length > 4 * limit) {
      throw new DictionaryImportError('MDict 解压后的词条数据过大')
    }
    return {
      header: reader.header,
      keys,
      read(index: number) {
        const key = keys[index]
        const start = key.recordStartOffset
        const end = keys[index + 1]?.recordStartOffset ?? length
        if (start < 0 || end < start || end > length) throw new DictionaryImportError('MDict 词条索引损坏')
        if (end === start) return ''
        const block = reader._reduce_record_block(start)
        if (reader.recordBlockInfoList[block].decompSize > 32 * 1024 * 1024) {
          throw new DictionaryImportError('MDict 解压后的数据块过大')
        }
        const definition = reader._decode_record_block_by_rb_id(block, key.keyText, start, end).definition
        return definition.replace(/\0+$/, '')
      },
    }
  } catch (error) {
    if (error instanceof DictionaryImportError) throw error
    throw new DictionaryImportError('无法读取 MDict 文件，请检查文件是否完整、是否需要注册码')
  }
}

function resourcePath(name: string): string | null {
  return safeMediaPath(name.trim().replace(/\\/g, '/').replace(/^\//, '').replace(/^(?:\.\/)+/, ''))
}

type HtmlNode = DefaultTreeAdapterMap['childNode']
type Content = string | { tag: string; content?: Content[]; path?: string; alt?: string; mdict?: Record<string, string>; data?: Record<string, string> }
const dropTags = new Set(['script', 'style', 'template', 'link', 'iframe', 'object', 'embed', 'svg', 'noscript', 'audio', 'source'])
const blockTags = new Set(['article', 'blockquote', 'hr', 'pre', 'dd', 'dt', 'dl'])

function convertHtml(html: string, images: Map<string, string>, sheets: MdictSheets) {
  function convert(node: HtmlNode, depth: number): Content[] {
    if (depth > 35) return []
    if (node.nodeName === '#text' && 'value' in node) return [node.value]
    if (!('tagName' in node)) return []
    if (node.tagName === 'link') sheets.reference(node.attrs)
    if (dropTags.has(node.tagName)) return []
    const tag = node.tagName
    if (tag === 'a' && node.attrs.some(attr => attr.name === 'href' && /^\s*sound:/i.test(attr.value))) return []
    if (tag === 'img') {
      const src = resourcePath(node.attrs.find(a => a.name === 'src')?.value ?? '')
      const path = src && images.get(src.toLowerCase())
      return path ? [{ tag, path, alt: node.attrs.find(a => a.name === 'alt')?.value }] : []
    }
    const content = node.childNodes.flatMap(child => convert(child, depth + 1))
    if (tag === 'a') return content
    const mdict = Object.fromEntries(node.attrs.filter(attr => ['class', 'data-orgtag', 'type'].includes(attr.name)).map(attr => [attr.name, attr.value]))
    const data = mdict['data-orgtag'] === 'meaning' ? { content: 'glossary' } : undefined
    return [{ tag: blockTags.has(tag) ? 'div' : tag, content, mdict, data }]
  }
  const children = parseFragment(html).childNodes.flatMap(node => convert(node, 0))
  return children.length ? [{ tag: 'div', mdict: { class: 'mdict-content' }, content: children }] : []
}

interface LooseImage {
  path: string
  file: string
}

async function importMdictBook(file: string, titleHint: string, resources: string[], store: DictStore, opts: ImportOptions, looseImages: LooseImage[], styles: SheetFile[]) {
  const sheets = new MdictSheets(titleHint, styles)
  const book = openMdict(file)
  const title = book.header.Title?.trim() || titleHint
  const duplicate = store.findByTitle(title, opts.kind)
  if (duplicate && !opts.replace) throw new DuplicateDictionaryError(title, duplicate.id)
  const dictId = store.addDictionary({
    title, revision: book.header.CreationDate ?? '', author: '', url: '',
    description: book.header.Description ?? '', sourceLanguage: '', targetLanguage: '', format: 4, styles: '',
  }, null, opts.kind)
  const mediaDir = join(opts.mediaRoot, String(dictId))
  try {
    store.setEnabled(dictId, false)
    const images = new Map<string, string>()
    if (looseImages.length) await mkdir(mediaDir, { recursive: true })
    for (const image of looseImages) {
      const key = image.path.toLowerCase()
      if (images.has(key)) continue
      const localName = String(images.size) + extname(image.path).toLowerCase()
      await copyFile(image.file, join(mediaDir, localName))
      images.set(key, localName)
    }
    let mediaBytes = 0
    for (const resource of resources) {
      const atlas = openMdict(resource, true)
      for (const [index, key] of atlas.keys.entries()) {
        const path = resourcePath(key.keyText)
        if (!path || !imageExtension.test(path) || images.has(path.toLowerCase())) continue
        const size = atlas.keys[index + 1]?.recordStartOffset
        if (size !== undefined && size - key.recordStartOffset > imageLimit) continue
        const content = Buffer.from(atlas.read(index), 'base64')
        if (!content.length || content.length > imageLimit) continue
        mediaBytes += content.length
        if (mediaBytes > limit) throw new DictionaryImportError('MDict 插图总大小超过限制')
        await mkdir(mediaDir, { recursive: true })
        const localName = String(images.size) + extname(path).toLowerCase()
        await writeFile(join(mediaDir, localName), content)
        images.set(path.toLowerCase(), localName)
      }
    }

    const indexes = new Map(book.keys.map((key, i) => [key.keyText.trim(), i]))
    const definitions = new Map<number, Content[]>()
    let terms: TermRow[] = []
    let termCount = 0
    for (const [index, key] of book.keys.entries()) {
      if (opts.signal?.aborted) throw new DictionaryImportError('已取消导入')
      let target = index
      const visited = new Set<number>()
      while (!definitions.has(target)) {
        if (visited.has(target) || visited.size >= 32) break
        visited.add(target)
        const text = book.read(target).trim()
        const link = text.match(/^@@@LINK=([^\r\n]+)$/)?.[1]?.trim()
        if (!link) {
          definitions.set(target, convertHtml(text, images, sheets))
          break
        }
        const next = indexes.get(link)
        if (next === undefined) break
        target = next
      }
      const content = definitions.get(target)
      if (content?.length) {
        const expression = key.keyText.trim()
        const normalized = opts.kind === 'grammar' ? expression.replace(/^[～〜~＊*]+/, '').trim() : expression
        if (normalized) {
          terms.push({ expression: normalized, reading: normalized, definitionTags: '', rules: '', score: 0, sequence: index, termTags: '', glossary: [{ type: 'structured-content', content }] })
          termCount++
        }
      }
      if ((index + 1) % 200 === 0 || index + 1 === book.keys.length) {
        store.insertTerms(dictId, terms)
        terms = []
        definitions.clear()
        opts.onProgress?.({ stage: 'terms', done: index + 1, total: book.keys.length })
        await yieldTurn()
      }
    }
    if (!termCount) throw new DictionaryImportError('MDict 词典里没有可导入的词条')
    const css = await sheets.read()
    if (css) store.setStyles(dictId, css)
    store.setTermCount(dictId, termCount)
    store.setEnabled(dictId, true)
    store.checkpoint()
    if (duplicate) store.remove(duplicate.id)
    if (duplicate) await rm(join(opts.mediaRoot, String(duplicate.id)), { recursive: true, force: true }).catch(() => undefined)
    opts.onProgress?.({ stage: 'done', done: 1, total: 1 })
    return { title, termCount, replaced: !!duplicate }
  } catch (error) {
    store.remove(dictId)
    await rm(mediaDir, { recursive: true, force: true }).catch(() => undefined)
    throw error
  }
}

const isResource = (file: string, stem: string) => {
  const name = file.toLowerCase()
  const prefix = stem.toLowerCase()
  return name === prefix + '.mdd' || (name.startsWith(prefix + '.') && /^\.\d+\.mdd$/.test(name.slice(prefix.length)))
}

export async function importMdictTarGz(path: string, store: DictStore, opts: ImportOptions) {
  opts.onProgress?.({ stage: 'reading', done: 0, total: 1 })
  const temp = await mkdtemp(join(tmpdir(), 'kotobun-mdict-'))
  try {
    const files: LooseImage[] = []
    const extract = tar.extract()
    let expanded = 0
    const bounded = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        expanded += chunk.length
        if (expanded > limit) callback(new DictionaryImportError('词典压缩包解压后超过 256 MiB'))
        else callback(null, chunk)
      },
    })
    extract.on('entry', (header, stream, next) => {
      const name = safeMediaPath(header.name.replace(/^(?:\.\/)+/, ''))
      const size = header.size ?? 0
      if (header.type !== 'file' || !name || name.split('/').some(part => part.startsWith('.'))
        || (!/\.(mdx|mdd)$/i.test(name) && !(/\.css$/i.test(name) && size <= cssLimit) && !(imageExtension.test(name) && size <= imageLimit))) {
        stream.once('end', next)
        stream.resume()
        return
      }
      const file = join(temp, String(files.length) + extname(name).toLowerCase())
      files.push({ path: name, file })
      void pipeline(stream, createWriteStream(file, { flags: 'wx' })).then(() => next(), next)
    })
    try {
      await pipeline(createReadStream(path), createGunzip(), bounded, extract, { signal: opts.signal })
    } catch (error) {
      if (error instanceof DictionaryImportError) throw error
      if (opts.signal?.aborted) throw new DictionaryImportError('已取消导入')
      throw new DictionaryImportError('无法读取 TAR.GZ 词典包，请检查压缩包是否完整')
    }
    const books = files.filter(entry => /\.mdx$/i.test(entry.path))
    if (books.length !== 1) throw new DictionaryImportError('请选择包含一本 MDX 词典的 TAR.GZ 压缩包')
    const book = books[0]
    const stem = book.path.slice(0, -4)
    const directory = posix.dirname(book.path)
    const resources = files.filter(entry => isResource(entry.path, stem)).map(entry => entry.file)
    const images = files.filter(entry => imageExtension.test(entry.path)).flatMap(entry => {
      const name = safeMediaPath(posix.relative(directory, entry.path))
      return name ? [{ path: name, file: entry.file }] : []
    })
    const styles = files.filter(entry => posix.dirname(entry.path) === directory && /\.css$/i.test(entry.path))
      .map(entry => ({ name: posix.basename(entry.path), read: () => readFile(entry.file) }))
    return await importMdictBook(book.file, posix.basename(stem), resources, store, opts, images, styles)
  } finally {
    await rm(temp, { recursive: true, force: true }).catch(() => undefined)
  }
}

export async function importMdictZip(zip: Zip, store: DictStore, opts: ImportOptions) {
  const books = zip.entries.filter(entry => /\.mdx$/i.test(entry.fileName))
  if (books.length !== 1) throw new DictionaryImportError('请选择只包含一本 MDX 词典的 ZIP')
  const book = books[0]
  const stem = book.fileName.slice(0, -4)
  const resources = zip.entries.filter(entry => isResource(entry.fileName, stem))
  if ([book, ...resources].reduce((sum, entry) => sum + entry.uncompressedSize, 0) > limit) {
    throw new DictionaryImportError('MDict 文件和资源合计超过 256 MiB')
  }
  const temp = await mkdtemp(join(tmpdir(), 'kotobun-mdict-'))
  try {
    const file = join(temp, 'book.mdx')
    await writeFile(file, await zip.read(book, limit))
    const files: string[] = []
    for (const [index, entry] of resources.entries()) {
      const resource = join(temp, String(index) + '.mdd')
      await writeFile(resource, await zip.read(entry, limit))
      files.push(resource)
    }
    const styles = zip.entries.filter(entry => posix.dirname(entry.fileName) === posix.dirname(book.fileName)
      && /\.css$/i.test(entry.fileName) && entry.uncompressedSize <= cssLimit)
      .map(entry => ({ name: posix.basename(entry.fileName), read: () => zip.read(entry, cssLimit) }))
    return await importMdictBook(file, posix.basename(stem), files, store, opts, [], styles)
  } finally {
    await rm(temp, { recursive: true, force: true }).catch(() => undefined)
  }
}

export async function importMdictFile(file: string, store: DictStore, opts: ImportOptions) {
  opts.onProgress?.({ stage: 'reading', done: 0, total: 1 })
  const folder = dirname(file)
  const stem = basename(file).slice(0, -4)
  const entries = await readdir(folder, { withFileTypes: true })
  const resources = entries.filter(entry => entry.isFile() && isResource(entry.name, stem)).map(entry => join(folder, entry.name))
  const info = await stat(file)
  if (!info.isFile()) throw new DictionaryImportError('请选择 MDX 文件')
  if (info.size > limit) throw new DictionaryImportError('MDX 正文超过 256 MiB')
  const styles = entries.filter(entry => entry.isFile() && /\.css$/i.test(entry.name)).map(entry => ({
    name: entry.name,
    async read() {
      const path = join(folder, entry.name)
      return (await stat(path)).size <= cssLimit ? readFile(path) : Buffer.alloc(0)
    },
  }))
  return importMdictBook(file, stem, resources, store, opts, [], styles)
}
