/**
 * 用真实的词典包验证。文件很大（几十 MB、几十万词条），不放进仓库，
 * 通过环境变量 SUBTRAINER_TEST_DICT 指定路径；没有这个文件时整组测试自动跳过。
 *
 *   SUBTRAINER_TEST_DICT=/path/to/jitendex-yomitan-zh-....zip npx vitest run tests/dictionary-real.test.ts
 *
 * 当前验证的是 greyindex/jitendex-yomitan-zh 的 v2026.08.11-zh.4。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DictStore } from '../electron/main/dictionary/store'
import { importYomitanZip, type ImportResult } from '../electron/main/dictionary/yomitan'
import { glossaryItemToHtml, glossaryTexts } from '../electron/main/dictionary/structured'

const ZIP = process.env.SUBTRAINER_TEST_DICT ?? '/tmp/dict/zh.zip'
const has = existsSync(ZIP)

describe.skipIf(!has)('真实词典：Jitendex 日中辞典', () => {
  let dir: string
  let store: DictStore
  let result: ImportResult
  let importMs = 0
  let dbBytes = 0
  let walBytes = 0

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'subtrainer-real-'))
    const dbPath = join(dir, 'dict.db')
    store = new DictStore(dbPath)
    const t0 = Date.now()
    result = await importYomitanZip(ZIP, store, { mediaRoot: join(dir, 'media') })
    importMs = Date.now() - t0
    // 磁盘上实际占用 = 主文件 + WAL 日志（导入后应该已经合并，WAL 是空的）
    dbBytes = statSync(dbPath).size
    walBytes = existsSync(dbPath + '-wal') ? statSync(dbPath + '-wal').size : 0
  }, 600_000)

  afterAll(() => {
    store?.close()
    if (dir) rmSync(dir, { recursive: true, force: true })
  })

  it('导入成功，词条数和发布说明一致（435,448 条，含变体和重定向）', () => {
    console.log(
      `  导入耗时 ${(importMs / 1000).toFixed(1)} 秒，数据库 ${(dbBytes / 1048576).toFixed(0)} MB（WAL 日志 ${(walBytes / 1048576).toFixed(1)} MB），图片等媒体文件 ${result.mediaCount} 个，跳过 ${result.skippedFiles} 个`,
    )
    // 压缩前是 586 MB；预设字典压缩之后应该小得多。给一个宽松的上限，防止以后改坏了没人发现
    expect(dbBytes + walBytes).toBeLessThan(150 * 1024 * 1024)
    expect(result.title).toContain('Jitendex')
    expect(result.termCount).toBe(435_448)
    expect(store.get(result.dictId)!.termCount).toBe(435_448)
    expect(result.mediaCount).toBeGreaterThan(200) // HanaMinA 的 svg 字形
  })

  it('常用词都能查到，并且有中文释义', () => {
    const words: [string, string, string][] = [
      ['子猫', 'こねこ', '猫'],
      ['食べる', 'たべる', '吃'],
      ['勉強', 'べんきょう', '学习'],
      ['学校', 'がっこう', '学校'],
      ['友達', 'ともだち', '朋友'],
      ['行く', 'いく', '去'],
      ['大丈夫', 'だいじょうぶ', ''],
      ['ありがとう', 'ありがとう', '谢'],
    ]
    for (const [w, reading, expectInGloss] of words) {
      const hits = store.lookup({ surface: w, base: w, reading })
      expect(hits.length, `查不到 ${w}`).toBeGreaterThan(0)
      const text = hits.flatMap((h) => glossaryTexts(h.glossary, 20)).join(' | ')
      expect(text.length, `${w} 没有释义`).toBeGreaterThan(0)
      if (expectInGloss) expect(text, `${w} 的释义里没有“${expectInGloss}”：${text.slice(0, 120)}`).toContain(expectInGloss)
    }
  })

  it('同形不同读（行く：いく / ゆく）按读音挑对', () => {
    const yuku = store.lookup({ surface: '行く', base: '行く', reading: 'ゆく' })
    expect(yuku[0].reading).toBe('ゆく')
    expect(yuku[0].match).toBe('exact')
    const iku = store.lookup({ surface: '行く', base: '行く', reading: 'いく' })
    expect(iku[0].reading).toBe('いく')
  })

  it('查词速度：平均每次不到 20 毫秒', () => {
    const words = ['子猫', '食べる', '勉強', '学校', '友達', '行く', '大丈夫', 'ありがとう', '猫', '雪']
    store.lookup({ surface: '猫', base: '猫' }) // 预热
    const t0 = performance.now()
    const N = 300
    for (let i = 0; i < N; i++) {
      const w = words[i % words.length]
      store.lookup({ surface: w, base: w, reading: undefined })
    }
    const avg = (performance.now() - t0) / N
    console.log(`  平均每次查词 ${avg.toFixed(2)} 毫秒（${N} 次）`)
    expect(avg).toBeLessThan(20)
  })

  it('每一条词条渲染出来的 HTML 都只含白名单标签、没有脚本、没有事件属性', () => {
    const ctx = { dictId: result.dictId }
    const allowed = new Set(['div', 'span', 'ul', 'ol', 'li', 'ruby', 'rt', 'rp', 'a', 'br', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'img', 'details', 'summary'])
    const tagRe = /<\/?([a-zA-Z][a-zA-Z0-9]*)/g
    const attrRe = /\s(on[a-z]+|srcdoc|formaction)\s*=/i

    // 每 3 条取 1 条，约 14.5 万条，足够覆盖各种结构且不会太慢
    const rows = store.glossaries(result.dictId, 3)
    let n = 0
    let imgs = 0
    let internalLinks = 0
    let externalLinks = 0
    for (const glossary of rows) {
      for (const item of glossary) {
        const html = glossaryItemToHtml(item, ctx)
        n++
        for (const m of html.matchAll(tagRe)) expect(allowed.has(m[1].toLowerCase()), `出现了非白名单标签 <${m[1]}>`).toBe(true)
        expect(html).not.toMatch(/javascript:|<script|<iframe|<object|<embed/i)
        expect(attrRe.test(html), '出现了事件属性').toBe(false)
        if (html.includes('<img')) {
          imgs++
          expect(html).toMatch(/src="subtrainer-media:\/\/\d+\//)
        }
        if (html.includes('data-lookup=')) internalLinks++
        if (html.includes('data-external=')) externalLinks++
        // 所有 href 都只能是 #
        for (const m of html.matchAll(/href="([^"]*)"/g)) expect(m[1]).toBe('#')
      }
    }
    console.log(`  检查了 ${n} 个释义块：图片 ${imgs} 个，词典内部链接 ${internalLinks} 个，外部链接 ${externalLinks} 个，全部合规`)
    expect(n).toBeGreaterThan(100_000)
  }, 300_000)
})
