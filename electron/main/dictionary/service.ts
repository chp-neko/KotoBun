/**
 * 词典服务：把存储、导入、渲染串起来，对外只返回可以直接发给界面的数据。
 * 不依赖 Electron，所以可以直接在单元测试里用。
 */
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { STARTER_TITLE } from '../../shared/ipc'
import starter from './starter.json'
import type { DictImportItem, DictProgress, DictionaryInfo, LookupEntry, LookupRequest, LookupResult } from '../../shared/ipc'
import { DictStore, type DictionaryRow } from './store'
import { DictionaryImportError, DuplicateDictionaryError, importYomitanArchive, openZip, type ImportOptions } from './yomitan'
import { glossaryItemToHtml, glossaryTexts, scopeCss } from './structured'
import { importEb, importEbZip } from './eb'
import { renderEbArticle } from './ebArticle'
import { importMdictFile, importMdictTarGz, importMdictZip } from './mdict'

const NOTE_MAX = 400

function toInfo(d: DictionaryRow): DictionaryInfo {
  return {
    id: d.id,
    kind: d.kind,
    title: d.title,
    revision: d.revision,
    author: d.author,
    url: d.url,
    description: d.description,
    sourceLanguage: d.sourceLanguage,
    targetLanguage: d.targetLanguage,
    enabled: d.enabled,
    priority: d.priority,
    termCount: d.termCount,
    importedAt: d.importedAt,
  }
}

export class DictionaryService {
  /** 词典编号 → 清洗后的样式。样式只在导入时变化，缓存起来 */
  private readonly cssCache = new Map<number, string>()

  constructor(
    private readonly store: DictStore,
    private readonly mediaRoot: string,
  ) {}

  list(): DictionaryInfo[] {
    return this.store.list().map(toInfo)
  }

  installStarter(): void {
    const existing = this.store.findByTitle(STARTER_TITLE, 'word')
    if (existing) {
      if (existing.author !== 'KotoBun' || existing.revision !== 'starter-1') {
        throw Error('已有同名词书，请在词典管理中检查。原词书已保留。')
      }
      this.store.setEnabled(existing.id, true)
      return
    }
    this.store.addWordList({
      title: STARTER_TITLE, author: 'KotoBun', revision: 'starter-1',
      description: '日常会话常用词与简明中文释义，适合初次体验字幕查词。可另行导入更完整的词典。',
      url: '', styles: '', sourceLanguage: 'ja', targetLanguage: 'zh', format: 3,
    }, starter.map(([expression, reading, meaning], i) => ({
      expression, reading, glossary: [meaning], sequence: i + 1,
      definitionTags: '', rules: '', termTags: '', score: 0,
    })))
  }

  /** 逐个导入。某一个失败不影响其他的，每个文件各自返回结果 */
  async import(paths: string[], replace: boolean, onProgress?: (p: DictProgress) => void, kind: 'word' | 'grammar' = 'word'): Promise<DictImportItem[]> {
    const out: DictImportItem[] = []
    for (const path of paths) {
      try {
        const options: ImportOptions = {
          mediaRoot: this.mediaRoot,
          replace,
          kind,
          onProgress: (p) => onProgress?.({ path, ...p }),
        }
        const importer = /(?:^|[\\/])catalogs?$/i.test(path) ? importEb
          : /\.mdx$/i.test(path) ? importMdictFile
          : /(?:\.tar\.gz|\.tgz)$/i.test(path) ? importMdictTarGz
          : undefined
        const r = importer
          ? await importer(path, this.store, options)
          : await this.importZip(path, options)
        this.cssCache.clear() // 替换同名词典时编号会变，保险起见全部清掉
        out.push({ path, ok: true, title: r.title, termCount: r.termCount, replaced: r.replaced })
      } catch (e) {
        if (e instanceof DuplicateDictionaryError) {
          out.push({ path, ok: false, code: 'DUPLICATE', title: e.title, error: e.message })
        } else {
          // 只把我们自己写的、能看懂的错误原文给用户；其他未知错误给一句通用提示，不泄露内部细节
          const msg = e instanceof DictionaryImportError ? e.message : '导入失败，文件可能已损坏'
          out.push({ path, ok: false, code: 'ERROR', error: msg })
        }
      }
    }
    return out
  }

  private async importZip(path: string, options: ImportOptions) {
    options.onProgress?.({ stage: 'reading', done: 0, total: 1 })
    const zip = await openZip(path)
    try {
      if (zip.entries.some(entry => entry.fileName === 'index.json')) return await importYomitanArchive(zip, this.store, options)
      if (zip.entries.some(entry => /\.mdx$/i.test(entry.fileName))) return await importMdictZip(zip, this.store, options)
      return await importEbZip(zip, this.store, options)
    } finally {
      zip.close()
    }
  }

  setEnabled(id: number, enabled: boolean): void {
    this.store.setEnabled(id, enabled)
  }

  reorder(idsInOrder: number[]): void {
    this.store.reorder(idsInOrder)
  }

  async remove(id: number): Promise<void> {
    this.store.remove(id)
    this.cssCache.delete(id)
    await rm(join(this.mediaRoot, String(id)), { recursive: true, force: true })
  }

  lookup(req: LookupRequest): LookupResult {
    const hits = this.store.lookup(req, 60)
    const styles: Record<number, string> = {}
    const notes: Record<number, string> = {}
    const electronicBooks = new Set<number>()
    for (const id of new Set(hits.map((h) => h.dictId))) {
      const d = this.store.get(id)
      if (!d) continue
      if (d.format === 0) electronicBooks.add(id)
      let css = this.cssCache.get(id)
      if (css === undefined) {
        css = d.styles ? scopeCss(d.styles, id) : ''
        this.cssCache.set(id, css)
      }
      if (css) styles[id] = css
      if (d.description) notes[id] = d.description.slice(0, NOTE_MAX)
    }
    const entries: LookupEntry[] = hits.map((h) => ({
      dictId: h.dictId,
      dictTitle: h.dictTitle,
      expression: h.expression,
      reading: h.reading,
      match: h.match,
      ...(electronicBooks.has(h.dictId)
        ? renderEbArticle(h.glossary, req.kind === 'grammar')
        : {
          html: h.glossary.map((g) => glossaryItemToHtml(g, { dictId: h.dictId })).join(''),
          summary: glossaryTexts(h.glossary, Infinity),
        }),
    }))
    const result: LookupResult = { entries, styles, notes }
    if (req.kind === 'grammar' && req.includeRelatedGrammar) {
      result.relatedGrammar = this.store.relatedGrammar(req.base, hits)
    }
    return result
  }
}
