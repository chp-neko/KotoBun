import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { DictStore } from '../electron/main/dictionary/store'
import { DictionaryService } from '../electron/main/dictionary/service'
import { STARTER_TITLE } from '../electron/shared/ipc'
import {
  DictionaryImportError,
  DuplicateDictionaryError,
  importYomitanZip,
  parseIndex,
  parseTermEntry,
} from '../electron/main/dictionary/yomitan'
import { glossaryTexts, safeCssValue, safeMediaPath, scopeCss, toHtml } from '../electron/main/dictionary/structured'
import { isKanaOnly, toHiragana, toKatakana } from '../electron/main/dictionary/kana'
import { detectGrammar } from '../src/lib/grammar'
import { wordSenses } from '../src/lib/wordSenses'

// ------------------------------------------------------------------ 造一个迷你词典包

type Files = Record<string, string | Uint8Array>

function makeZip(files: Files): Uint8Array {
  const out: Record<string, Uint8Array> = {}
  for (const [k, v] of Object.entries(files)) out[k] = typeof v === 'string' ? strToU8(v) : v
  return zipSync(out)
}

const INDEX = (title = '测试词典', extra: object = {}) =>
  JSON.stringify({ title, revision: '1', format: 3, sourceLanguage: 'ja', targetLanguage: 'zh', ...extra })

/** 释义写成 Jitendex 那种结构：带 data.content 标记 */
const sc = (...texts: string[]) => ({
  type: 'structured-content',
  content: [
    {
      tag: 'div',
      data: { content: 'sense-group' },
      content: [
        { tag: 'span', data: { content: 'part-of-speech-info' }, title: 'noun', content: 'n' },
        { tag: 'ul', data: { content: 'glossary' }, content: texts.map((t) => ({ tag: 'li', content: t })) },
      ],
    },
  ],
})

// [词形, 读音, 词类, 规则, 分数, 释义[], 序号, 标签]
const TERMS = [
  ['子猫', 'こねこ', '', '', 10, [sc('小猫', '幼猫')], 1, ''],
  ['仔猫', 'こねこ', '', '', 5, [sc('小猫（异体）')], 2, ''],
  ['猫', 'ねこ', '', '', 20, [sc('猫')], 3, ''],
  ['食べる', 'たべる', 'v1', 'v1', 30, [sc('吃')], 4, ''],
  ['ネコ', 'ねこ', '', '', 1, [sc('猫（片假名）')], 5, ''],
  ['行く', 'いく', 'v5', 'v5', 50, [sc('去')], 6, ''],
  ['行く', 'ゆく', 'v5', 'v5', 40, [sc('逝去；前往（文）')], 7, ''],
]

let dir: string
let store: DictStore

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'subtrainer-dict-'))
  store = new DictStore(':memory:')
})
afterEach(() => {
  store.close()
  rmSync(dir, { recursive: true, force: true })
})

function writeZip(name: string, files: Files): string {
  const p = join(dir, name)
  writeFileSync(p, makeZip(files))
  return p
}

const media = () => join(dir, 'media')

describe('离线入门词典', () => {
  it('按需安装，支持查读音和词形，还能停用、重启用、删除及重装', async () => {
    const service = new DictionaryService(store, media())
    expect(service.list()).toHaveLength(0)
    service.installStarter()
    const [book] = service.list()
    expect(book.termCount).toBeGreaterThan(200)
    const query = () => service.lookup({ base: '見る', surface: '見', reading: 'みる' }).entries
    expect(query()[0].summary.join('')).toContain('看')
    expect(service.lookup({ base: 'えいが', surface: 'えいが' }).entries[0].expression).toBe('映画')
    service.setEnabled(book.id, false)
    expect(query()).toHaveLength(0)
    service.installStarter()
    service.installStarter()
    expect(service.list()).toEqual([book])
    await service.remove(book.id)
    expect(query()).toHaveLength(0)
    service.installStarter()
    expect(query()).toHaveLength(1)
  })

  it('保留已导入的同名外部词书', () => {
    const service = new DictionaryService(store, media())
    const id = store.addDictionary({ title: STARTER_TITLE, revision: 'user', author: '', url: '', description: '',
      sourceLanguage: 'ja', targetLanguage: 'zh', format: 3, styles: '' })
    service.setEnabled(id, false)
    expect(() => service.installStarter()).toThrow(/同名/)
    expect(service.list()).toMatchObject([{ id, revision: 'user', enabled: false }])
  })
})

// ------------------------------------------------------------------ 解析

describe('parseIndex / parseTermEntry', () => {
  it('读取词典信息，格式默认是 3', () => {
    const i = parseIndex({ title: '  X ', revision: '2', sourceLanguage: 'ja' })
    expect(i.title).toBe('X')
    expect(i.format).toBe(3)
    expect(i.legacy).toBe(false)
  })

  it('没有标题、格式版本不认识、内容不是对象：都拒绝', () => {
    expect(() => parseIndex({})).toThrow(DictionaryImportError)
    expect(() => parseIndex({ title: 'x', format: 9 })).toThrow(/不支持/)
    expect(() => parseIndex([])).toThrow(DictionaryImportError)
    expect(() => parseIndex(null)).toThrow(DictionaryImportError)
  })

  it('新格式词条：读音为空时用词形，序号和标签照取', () => {
    const t = parseTermEntry(['猫', '', 'n', '', 3.9, ['x'], 7, 'P'], false)!
    expect(t).toMatchObject({ expression: '猫', reading: '猫', score: 3, sequence: 7, termTags: 'P', glossary: ['x'] })
  })

  it('旧格式（版本 1）：释义直接跟在后面', () => {
    const t = parseTermEntry(['猫', 'ねこ', 'n', '', 1, '释义一', '释义二'], true)!
    expect(t.glossary).toEqual(['释义一', '释义二'])
    expect(t.sequence).toBe(0)
  })

  it('坏数据返回 null，不会抛错', () => {
    expect(parseTermEntry('x', false)).toBeNull()
    expect(parseTermEntry(['', 'a', '', '', 0, []], false)).toBeNull()
    expect(parseTermEntry(['a', 'a', '', '', 0, 'not-array'], false)).toBeNull()
    expect(parseTermEntry(['a', 'a'], false)).toBeNull()
  })
})

// ------------------------------------------------------------------ 导入

describe('importYomitanZip', () => {
  it('导入词条、标签、样式和图片', async () => {
    const zip = writeZip('ok.zip', {
      'index.json': INDEX(),
      'term_bank_1.json': JSON.stringify(TERMS.slice(0, 4)),
      'term_bank_2.json': JSON.stringify(TERMS.slice(4)),
      'tag_bank_1.json': JSON.stringify([['v1', 'partOfSpeech', 0, '一段动词', 0]]),
      'styles.css': 'li { color: red; }',
      'img/a.png': new Uint8Array([137, 80, 78, 71]),
    })
    const events: string[] = []
    const r = await importYomitanZip(zip, store, { mediaRoot: media(), onProgress: (p) => events.push(p.stage) })

    expect(r).toMatchObject({ title: '测试词典', termCount: 7, mediaCount: 1, replaced: false })
    const d = store.get(r.dictId)!
    expect(d.termCount).toBe(7)
    expect(d.styles).toContain('color: red')
    expect(store.tagNotes(r.dictId)).toEqual({ v1: '一段动词' })
    expect(existsSync(join(media(), String(r.dictId), 'img', 'a.png'))).toBe(true)
    expect(events[0]).toBe('reading')
    expect(events.at(-1)).toBe('done')
  })

  it('不是词典包（没有 index.json）：给出能看懂的提示', async () => {
    const zip = writeZip('bad.zip', { 'term_bank_1.json': '[]' })
    await expect(importYomitanZip(zip, store, { mediaRoot: media() })).rejects.toThrow(/index\.json/)
  })

  it('不是 zip 文件：报错', async () => {
    const p = join(dir, 'x.zip')
    writeFileSync(p, 'this is not a zip')
    await expect(importYomitanZip(p, store, { mediaRoot: media() })).rejects.toThrow(/zip/)
  })

  it('没有词条：拒绝，并且不留下空词典', async () => {
    const zip = writeZip('empty.zip', { 'index.json': INDEX(), 'term_bank_1.json': '[]' })
    await expect(importYomitanZip(zip, store, { mediaRoot: media() })).rejects.toThrow(/没有可用的词条/)
    expect(store.list()).toHaveLength(0)
  })

  it('导入到一半发现坏文件：整本回滚，数据库和图片目录都干净', async () => {
    const zip = writeZip('half.zip', {
      'index.json': INDEX(),
      'term_bank_1.json': JSON.stringify(TERMS),
      'term_bank_2.json': '{ 这不是 json',
      'img/a.png': new Uint8Array([1, 2, 3]),
    })
    await expect(importYomitanZip(zip, store, { mediaRoot: media() })).rejects.toThrow(/不是有效的 JSON/)
    expect(store.list()).toHaveLength(0)
    expect(store.lookup({ surface: '猫', base: '猫' })).toEqual([]) // 第一个文件里写进去的词条也被清掉了
    expect(existsSync(join(media(), '1'))).toBe(false)
  })

  it('同名词典：默认拒绝；选择替换时，新的成功之后才删旧的', async () => {
    const a = writeZip('a.zip', { 'index.json': INDEX('甲'), 'term_bank_1.json': JSON.stringify([TERMS[2]]) })
    const first = await importYomitanZip(a, store, { mediaRoot: media() })

    const b = writeZip('b.zip', { 'index.json': INDEX('甲'), 'term_bank_1.json': JSON.stringify([TERMS[3]]) })
    await expect(importYomitanZip(b, store, { mediaRoot: media() })).rejects.toBeInstanceOf(DuplicateDictionaryError)
    expect(store.list()).toHaveLength(1) // 旧的还在

    // 替换，但新包是坏的：旧的必须还在
    const broken = writeZip('c.zip', { 'index.json': INDEX('甲'), 'term_bank_1.json': 'oops' })
    await expect(importYomitanZip(broken, store, { mediaRoot: media(), replace: true })).rejects.toThrow()
    expect(store.list().map((d) => d.id)).toEqual([first.dictId])
    expect(store.lookup({ surface: '猫', base: '猫' })).toHaveLength(1)

    const ok = await importYomitanZip(b, store, { mediaRoot: media(), replace: true })
    expect(ok.replaced).toBe(true)
    expect(store.list().map((d) => d.id)).toEqual([ok.dictId])
    expect(store.lookup({ surface: '猫', base: '猫' })).toEqual([]) // 旧词条没了
    expect(store.lookup({ surface: '食べる', base: '食べる' })).toHaveLength(1)
  })

  it('路径穿越的图片：不会写到词典目录之外', async () => {
    // zip 里放一个名字带 ../ 的文件。fflate 允许造出来，真实攻击者也能造
    const zip = writeZip('evil.zip', {
      'index.json': INDEX(),
      'term_bank_1.json': JSON.stringify([TERMS[2]]),
      '../../evil.png': new Uint8Array([1, 2, 3]),
    })
    // 不管是被 yauzl 拒绝，还是被我们的路径检查跳过，结果都必须是：目录外没有文件
    try {
      await importYomitanZip(zip, store, { mediaRoot: media() })
    } catch (e) {
      expect(e).toBeInstanceOf(DictionaryImportError)
    }
    expect(existsSync(join(dir, '..', 'evil.png'))).toBe(false)
    expect(existsSync(join(dir, 'evil.png'))).toBe(false)
    expect(existsSync(join(media(), '..', 'evil.png'))).toBe(false)
  })

  it('不认识的文件类型（脚本、可执行文件）不会被当成媒体写出来', async () => {
    const zip = writeZip('types.zip', {
      'index.json': INDEX(),
      'term_bank_1.json': JSON.stringify([TERMS[2]]),
      'run.js': 'alert(1)',
      'x.html': '<script>alert(1)</script>',
      'ok.png': new Uint8Array([1]),
    })
    const r = await importYomitanZip(zip, store, { mediaRoot: media() })
    expect(r.mediaCount).toBe(1)
    expect(existsSync(join(media(), String(r.dictId), 'run.js'))).toBe(false)
    expect(existsSync(join(media(), String(r.dictId), 'x.html'))).toBe(false)
  })

  it('解压炸弹：声明的总大小超限就拒绝，不去解压', async () => {
    // 我们无法在测试里造出 4GB 的包，所以把上限临时调小来验证检查逻辑本身
    const { LIMITS } = await import('../electron/main/dictionary/yomitan')
    const old = LIMITS.maxTotalBytes
    LIMITS.maxTotalBytes = 100
    try {
      const zip = writeZip('big.zip', { 'index.json': INDEX(), 'term_bank_1.json': JSON.stringify(TERMS) })
      await expect(importYomitanZip(zip, store, { mediaRoot: media() })).rejects.toThrow(/太大/)
      expect(store.list()).toHaveLength(0)
    } finally {
      LIMITS.maxTotalBytes = old
    }
  })

  it('可以取消', async () => {
    const zip = writeZip('cancel.zip', {
      'index.json': INDEX(),
      'term_bank_1.json': JSON.stringify(TERMS.slice(0, 3)),
      'term_bank_2.json': JSON.stringify(TERMS.slice(3)),
    })
    const ctrl = new AbortController()
    const p = importYomitanZip(zip, store, { mediaRoot: media(), signal: ctrl.signal, onProgress: (e) => e.stage === 'terms' && ctrl.abort() })
    await expect(p).rejects.toThrow(/取消/)
    expect(store.list()).toHaveLength(0)
  })

  it('词典优先级按导入顺序递增，可以重排、停用、删除', async () => {
    const mk = (t: string) => writeZip(`${t}.zip`, { 'index.json': INDEX(t), 'term_bank_1.json': JSON.stringify([TERMS[2]]) })
    const a = await importYomitanZip(mk('甲'), store, { mediaRoot: media() })
    const b = await importYomitanZip(mk('乙'), store, { mediaRoot: media() })
    expect(store.list().map((d) => d.title)).toEqual(['甲', '乙'])
    expect(store.lookup({ surface: '猫', base: '猫' }).map((h) => h.dictTitle)).toEqual(['甲', '乙'])

    store.reorder([b.dictId, a.dictId])
    expect(store.lookup({ surface: '猫', base: '猫' }).map((h) => h.dictTitle)).toEqual(['乙', '甲'])

    store.setEnabled(b.dictId, false)
    expect(store.lookup({ surface: '猫', base: '猫' }).map((h) => h.dictTitle)).toEqual(['甲'])

    store.remove(a.dictId)
    expect(store.lookup({ surface: '猫', base: '猫' })).toEqual([])
    expect(store.list().map((d) => d.title)).toEqual(['乙'])
  })
})

// ------------------------------------------------------------------ 查词

describe('DictStore.lookup', () => {
  beforeEach(async () => {
    const zip = writeZip('d.zip', { 'index.json': INDEX(), 'term_bank_1.json': JSON.stringify(TERMS) })
    await importYomitanZip(zip, store, { mediaRoot: media() })
  })

  it('用基本形查：字幕里是“食べ”，基本形“食べる”能查到', () => {
    const hits = store.lookup({ surface: '食べ', base: '食べる', reading: 'たべ' })
    expect(hits.map((h) => h.expression)).toEqual(['食べる'])
    expect(hits[0].match).toBe('base')
  })

  it('同形不同读：读音对得上的排前面，并标为 exact', () => {
    const yuku = store.lookup({ surface: '行く', base: '行く', reading: 'ゆく' })
    expect(yuku.map((h) => h.reading)).toEqual(['ゆく', 'いく'])
    expect(yuku[0].match).toBe('exact')
    // 没给读音时，按词条分数排：いく（50）在前
    expect(store.lookup({ surface: '行く', base: '行く' }).map((h) => h.reading)).toEqual(['いく', 'ゆく'])
  })

  it('查汉字词，不会把“读音相同的别的词”查出来', () => {
    const hits = store.lookup({ surface: '子猫', base: '子猫', reading: 'こねこ' })
    expect(hits.map((h) => h.expression)).toEqual(['子猫']) // 没有“仔猫”
  })

  it('查假名词：读音相同的词条也要出来（片假名和平假名互通）', () => {
    const hits = store.lookup({ surface: 'ねこ', base: 'ねこ' })
    expect(hits.map((h) => h.expression).sort()).toEqual(['ネコ', '猫'].sort())
    const kata = store.lookup({ surface: 'ネコ', base: 'ネコ' })
    expect(kata.map((h) => h.expression)).toContain('猫') // 片假名查，也能通过读音找到“猫”
  })

  it('字幕里的混写词查空后联查假名词头，收藏保留原词和词典释义', async () => {
    const zip = writeZip('variants.zip', {
      'index.json': INDEX('异写'),
      'term_bank_1.json': JSON.stringify([
        ['まっすぐ', 'まっすぐ', '', '', 10, [sc('直，笔直', '直接')], 1, ''],
        ['真っ直ぐ', '真っ直ぐ', '', '', 10, [sc('直，笔直')], 2, ''],
        ['箸', 'はし', '', '', 10, [sc('筷子')], 3, ''],
        ['カワイイ', 'カワイイ', '', '', 5, [sc('可爱')], 4, ''],
        ['気付く', 'きづく', '', '', 1, [sc('注意到')], 5, ''],
      ]),
    })
    await importYomitanZip(zip, store, { mediaRoot: media() })
    const service = new DictionaryService(store, media())
    const input = { surface: '真っすぐ', base: '真っすぐ', reading: 'まっすぐ' }
    const { entries } = service.lookup(input)
    expect(entries.map(e => [e.expression, e.match])).toEqual([['まっすぐ', 'reading']])
    expect(wordSenses(input.base, input.surface, input.reading, entries)).toEqual(['直，笔直', '直接'])
    expect(store.lookup({ ...input, reading: 'マッスグ' })).toHaveLength(1)
    const katakana = service.lookup({ base: 'マッスグ', surface: 'マッスグ' })
    expect(wordSenses('マッスグ', 'マッスグ', '', katakana.entries)).toEqual(['直，笔直', '直接'])
    expect(store.lookup({ ...input, kind: 'grammar' })).toEqual([])
    expect(store.lookup({ ...input, reading: undefined })).toEqual([])
    expect(store.lookup({ ...input, surface: '真っ直ぐ', base: '真っ直ぐ' }).map(h => h.expression)).toEqual(['真っ直ぐ'])
    expect(store.lookup({ surface: '可愛い', base: '可愛い', reading: 'かわいい' })[0].expression).toBe('カワイイ')
    expect(store.lookup({ surface: '気づく', base: '気づく', reading: 'きづく' })[0].expression).toBe('気付く')
    expect(store.lookup({ surface: '橋', base: '橋', reading: 'はし' })).toEqual([])
    store.setEnabled(entries[0].dictId, false)
    expect(service.lookup(input).entries).toEqual([])
  })

  it('原写法（surface）也参与匹配', () => {
    const hits = store.lookup({ surface: '猫', base: '*' })
    expect(hits.map((h) => h.expression)).toEqual(['猫'])
    expect(hits[0].match).toBe('surface')
  })

  it('查不到、空输入：返回空数组', () => {
    expect(store.lookup({ surface: '不存在', base: '不存在' })).toEqual([])
    expect(store.lookup({ surface: ' ', base: '' })).toEqual([])
  })

  it('恶意输入当普通文字处理，不会破坏查询（防注入）', () => {
    expect(store.lookup({ surface: "x' OR '1'='1", base: "'; DROP TABLE terms; --" })).toEqual([])
    expect(store.lookup({ surface: '猫', base: '猫' })).toHaveLength(1) // 表还在
  })

  it('返回的释义是解析好的数组', () => {
    const [h] = store.lookup({ surface: '猫', base: '猫' })
    expect(Array.isArray(h.glossary)).toBe(true)
    expect(glossaryTexts(h.glossary)).toEqual(['猫'])
  })
})

describe('语法词头匹配', () => {
  async function importGrammar(title: string, expressions: string[]) {
    const terms = expressions.map((expression, i) => [expression, '', '', '', 0, [expression], i, ''])
    await importYomitanZip(writeZip(`${title}.zip`, {
      'index.json': INDEX(title), 'term_bank_1.json': JSON.stringify(terms),
    }), store, { mediaRoot: media(), kind: 'grammar' })
  }

  it('直接检索可还原口语、活用、汉字写法和辞书独有词头，并保持原词头优先', async () => {
    const examples = [
      ['読んじゃってた', 'てしまう'], ['といた', 'ておく'], ['てなかった', 'ている'],
      ['て 頂けませんか？', 'ていただく'], ['てもらえ', 'てもらう'], ['運んでもらえて', 'てもらう'],
      ['したりしました', 'たり'], ['わけじゃなかった', 'わけではない'],
      ['なきゃいけなかった', 'なければならない'], ['に違いありませんでした', 'にちがいない'],
      ['にあたりました', 'にあたる'], ['みたいでした', 'みたいだ'],
    ]
    await importGrammar('文型辞典', [...new Set(examples.map(([, head]) => head)), 'たりとも', 'ていた'])
    const search = (text: string) => store.lookup({ kind: 'grammar', base: text, surface: text }).map(h => h.expression)
    for (const [text, head] of examples) expect(search(text), text).toEqual([head])
    expect(search('ていた')).toEqual(['ていた', 'ている'])
    expect(search('できた')).toEqual([])
    expect(store.lookup({ kind: 'word', base: '読んじゃってた', surface: '読んじゃってた' })).toEqual([])
  })

  it('补全语法词头，支持字幕原句和词典标题，不能混入另一种意思', async () => {
    await importGrammar('文型辞典', ['たばかりだ', 'ばかり', 'ばかりか', 'ばかりに', 'つもりだ', '〜てばかりいる', 'てしまう'])
    const lookup = (base: string) => store.lookup({ kind: 'grammar', base, surface: base, includeRelatedGrammar: true })
    const find = (base: string) => lookup(base).map(h => h.expression)
    for (const text of ['たばかり', 'たばかりです', 'たばかりの', 'たばかりで', 'たばかりなのに', 'たばかりだ',
      'Ｖ－たばかりだ', 'タバカリ', '～た ばかり。', 'さっき着いたばかりです。', '読んだばかりの本', '来たばっかりだ']) {
      expect(find(text), text).toEqual(['たばかりだ'])
    }
    expect(lookup('たばかり')[0].match).toBe('pattern')
    expect(find('たばかりに')).toEqual(['ばかりに'])
    expect(find('たばかりか')).not.toContain('たばかりだ')
    expect(find('遊んでばかりいます')).toEqual(['〜てばかりいる'])
    expect(find('つもり')).toEqual(['つもりだ'])
    expect(find('てばかり')).toEqual(['〜てばかりいる'])
    expect(find('でばかりいます')).toEqual(['〜てばかりいる'])
    expect(find('ばっかり')).toEqual(['ばかり'])
    await importGrammar('同名词头', ['つもり'])
    expect(find('つもり')).toEqual(['つもり'])
    expect(find('このあいだ買ったばかりなのに、テレビが壊れてしまった。')).toEqual(['たばかりだ', 'てしまう'])
    expect(store.lookup({ base: 'たばかり', surface: 'たばかり' })).toEqual([])
    await importGrammar('第二本', ['たばかり'])
    expect(find('たばかり')[0]).toBe('たばかり')
    expect(find('たばかりだ')[0]).toBe('たばかりだ')
  })

  it('交叉索引只展示一次，同词头不同释义及其他词典均保留', async () => {
    const terms = [['たばかりだ', '刚刚'], ['たばかり', '刚刚'], ['たばかりだ', '另一个用法']]
      .map(([head, meaning], i) => [head, '', '', '', 0, [meaning], i, ''])
    for (const name of ['辞典甲', '辞典乙']) {
      await importYomitanZip(writeZip(name + '.zip', {
        'index.json': INDEX(name), 'term_bank_1.json': JSON.stringify(terms),
      }), store, { mediaRoot: media(), kind: 'grammar' })
    }
    const rows = store.lookup({ kind: 'grammar', base: 'たばかりだ', surface: 'たばかりだ' })
    expect(rows.map(h => h.expression)).toEqual(Array(4).fill('たばかりだ'))
    expect(rows.map(h => h.glossary[0])).toEqual(['刚刚', '另一个用法', '刚刚', '另一个用法'])
  })

  it('只对手动检索推荐已启用的相关语法词头，去重并保持结果可点击', async () => {
    const service = new DictionaryService(store, media())
    await importGrammar('文型辞典', ['ばかり', 'たばかりだ', 'ばかりに', 'ばかりか', '～てばかりいる', 'ことにする'])
    await importGrammar('补充辞典', ['〜ばかりに', '〜るばかりだ'])
    const extra = store.list().find(d => d.title === '补充辞典')!
    const query = { base: 'ばかり', surface: 'ばかり', kind: 'grammar' } as const
    const search = (base: string) => service.lookup({ ...query, base, surface: base, includeRelatedGrammar: true })
    expect(service.lookup(query).relatedGrammar).toBeUndefined()
    expect(service.lookup({ ...query, kind: 'word', includeRelatedGrammar: true }).relatedGrammar).toBeUndefined()
    const found = search('ばかり')
    expect(found.entries.map(x => x.expression)).toEqual(['ばかり'])
    expect(found.relatedGrammar).toHaveLength(5)
    for (const item of found.relatedGrammar!) {
      expect(search(item).entries.map(x => x.expression)).toContain(item)
    }
    expect(search('ばか').entries).toEqual([])
    expect(search('ばか').relatedGrammar).toContain('ばかり')
    expect(search('こと').relatedGrammar).toEqual(['ことにする'])
    expect(search('ば').relatedGrammar).toEqual([])
    expect(search('%%').relatedGrammar).toEqual([])
    store.setEnabled(extra.id, false)
    expect(search('バカリ').relatedGrammar).toEqual(expect.arrayContaining(['たばかりだ', 'ばかりに', 'ばかりか', '～てばかりいる']))
    expect(search('ばかり').relatedGrammar).not.toContain('〜るばかりだ')
    expect(search('さっき着いたばかりです').relatedGrammar).not.toContain('たばかりだ')
  })

  it('字幕里的 ～たりする 能打开词典里的 たり 原文，词头完全匹配时优先', async () => {
    await importGrammar('文型辞典', ['たり', 'たりとも'])
    const hit = detectGrammar('だから シャーペン1本買うのに 1か月近くかかったりする。')
      .find(hit => hit.label === '～たりする')!
    const query = { kind: 'grammar', base: hit.label, surface: hit.surface } as const
    expect(store.lookup(query).map(h => h.glossary)).toEqual([['たり']])
    await importGrammar('表現辞典', ['〜たりする'])
    expect(store.lookup(query).map(h => h.expression)).toEqual(['〜たりする', 'たり'])
  })

  it('查已识别的句型时，字幕的活用形式不能带入另一个词条', async () => {
    const query = { kind: 'grammar', base: '～ている', surface: 'ていた' } as const
    await importGrammar('仅副索引', ['ていた'])
    expect(store.lookup(query)).toEqual([])
    await importGrammar('文型辞典', ['ている'])
    expect(store.lookup(query).map(h => h.expression)).toEqual(['ている'])
  })

  it.each([['くらい', 'ぐらい'], ['ぐらい', 'くらい']])('搜索 %s 也能找到仅以 %s 收录的语法', async (query, variant) => {
    const lookup = () => store.lookup({ kind: 'grammar', base: query, surface: query }).map(hit => hit.expression)
    await importGrammar('文型辞典', [variant])
    expect(lookup()).toEqual([variant])
    await importGrammar('表現辞典', [query])
    expect(lookup()).toEqual([query, variant])
  })

  it('でしょう保留原词头并显示其参见的だろう正文', async () => {
    await importGrammar('文型辞典', ['だろう', 'でしょう', 'だろうか'])
    const [hit] = detectGrammar('これは何の主題歌でしょう？')
    expect(store.lookup({ kind: 'grammar', base: hit.label, surface: hit.surface })
      .map(h => h.expression)).toEqual(['でしょう', 'だろう'])
  })

  it('从てもらえる找到收录可能形的てもらう条目', async () => {
    await importGrammar('文型辞典', ['てもらう', 'てもらおう'])
    expect(store.lookup({ kind: 'grammar', base: '～てもらえる', surface: 'でもらえ' })
      .map(hit => hit.expression)).toEqual(['てもらう'])
  })

  it('得る和得ない支持假名及合并词头，相关句型只随手动搜索返回', async () => {
    await importGrammar('文型辞典', ['うる', 'える', 'ざるをえない', 'えない', 'をきんじえない', 'にたえない'])
    await importGrammar('表現辞典', ['〜得る / 〜得ない', '～得る'])
    const query = { kind: 'grammar', base: '得る', surface: '得る' } as const
    expect(store.lookup(query).map(h => h.expression)).toEqual(['～得る', 'うる', 'える', 'えない', '〜得る / 〜得ない'])
    expect(store.lookup({ ...query, includeRelatedGrammar: true }).map(h => h.expression))
      .toEqual(['～得る', 'うる', 'える', 'えない', '〜得る / 〜得ない', 'ざるをえない', 'をきんじえない'])
    expect(store.lookup({ kind: 'grammar', base: '得ない', surface: '得ない' }).map(h => h.expression))
      .toContain('えない')
    expect(store.lookup({ kind: 'grammar', base: '～ざるを得ない', surface: 'ざるを得ない' }).map(h => h.expression))
      .toEqual(['ざるをえない'])
  })
})

// ------------------------------------------------------------------ 渲染与安全

describe('toHtml（白名单渲染）', () => {
  const ctx = { dictId: 7 }

  it('保留常见标签和 data 标记，data 变成 data-sc-*', () => {
    const html = toHtml({ tag: 'ul', data: { content: 'glossary' }, content: [{ tag: 'li', content: '小猫' }] }, ctx)
    expect(html).toBe('<ul data-sc-content="glossary"><li>小猫</li></ul>')
  })

  it('文字一律转义', () => {
    expect(toHtml('<script>alert(1)</script> & "x"', ctx)).toBe('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;x&quot;')
  })

  it('危险标签被丢掉，但里面的文字保留', () => {
    const html = toHtml({ tag: 'script', content: 'alert(1)' }, ctx)
    expect(html).not.toContain('<script')
    expect(toHtml({ tag: 'iframe', content: '内容' }, ctx)).toBe('内容')
    expect(toHtml({ tag: 'object', content: [{ tag: 'embed' }] }, ctx)).not.toContain('<')
  })

  it('事件属性、未知属性都不会输出', () => {
    const html = toHtml({ tag: 'div', onclick: 'alert(1)', onerror: 'x', id: 'a', class: 'b', content: 'x' } as never, ctx)
    expect(html).toBe('<div>x</div>')
  })

  it('属性值里的引号被转义，跳不出属性', () => {
    const html = toHtml({ tag: 'span', title: '"><img src=x onerror=alert(1)>', data: { 'x': '" onmouseover="alert(1)' }, content: 'a' }, ctx)
    expect(html).not.toMatch(/<img/)
    expect(html).not.toMatch(/" onmouseover/)
    expect(html).toContain('&quot;')
  })

  it('data 的键名不合法时丢弃', () => {
    const html = toHtml({ tag: 'div', data: { 'a b': '1', 'x"y': '2', ok: '3' }, content: '' }, ctx)
    expect(html).toBe('<div data-sc-ok="3"></div>')
  })

  it('链接：词典内部引用变成 data-lookup，外部链接变成 data-external，javascript: 之类被丢掉', () => {
    const internal = toHtml({ tag: 'a', href: '?query=%E7%8C%AB&wildcards=off&primary_reading=%E3%81%AD%E3%81%93', content: '猫' }, ctx)
    expect(internal).toContain('data-lookup="猫"')
    expect(internal).toContain('data-lookup-reading="ねこ"')
    expect(internal).toContain('href="#"')

    const external = toHtml({ tag: 'a', href: 'https://www.edrdg.org/x?a=1&b=2', content: 'JMdict' }, ctx)
    expect(external).toContain('data-external="https://www.edrdg.org/x?a=1&amp;b=2"')
    expect(external).toContain('href="#"')

    for (const bad of ['javascript:alert(1)', 'data:text/html,<script>', 'file:///etc/passwd', 'vbscript:x', '//evil.com']) {
      const h = toHtml({ tag: 'a', href: bad, content: 'x' }, ctx)
      expect(h).toBe('<a href="#">x</a>')
    }
  })

  it('内联样式只放行白名单属性，并过滤危险的值', () => {
    const html = toHtml(
      { tag: 'li', style: { listStyleType: '"＊"', fontWeight: 'bold', background: 'red', color: 'red', width: '100px', fontSize: 'expression(alert(1))', marginTop: 'url(http://x)' }, content: 'a' },
      ctx,
    )
    expect(html).toContain('list-style-type:&quot;＊&quot;')
    expect(html).toContain('font-weight:bold')
    expect(html).not.toMatch(/background|color:red|width|expression|url/)
  })

  it('图片：生成自定义协议的地址；路径不安全时整个图片丢掉', () => {
    const ok = toHtml({ tag: 'img', path: 'graphics/猫 1.svg', width: 1.5, height: 2, sizeUnits: 'em', alt: '猫' }, ctx)
    expect(ok).toContain('src="subtrainer-media://7/graphics/%E7%8C%AB%201.svg"')
    expect(ok).toContain('width:1.5em')
    for (const bad of ['../secret.png', '/etc/passwd', 'C:/x.png', 'a/../../b.png', 'a\\b.png', '', 'a//b.png']) {
      expect(toHtml({ tag: 'img', path: bad }, ctx)).toBe('')
    }
    expect(toHtml({ tag: 'img', src: 'http://evil/x.png' } as never, ctx)).toBe('') // 没有 path 就不画
  })

  it('表格的 colSpan 只接受合理的整数', () => {
    expect(toHtml({ tag: 'td', colSpan: 2, content: 'a' }, ctx)).toBe('<td colspan="2">a</td>')
    expect(toHtml({ tag: 'td', colSpan: 99999, rowSpan: -1, content: 'a' }, ctx)).toBe('<td>a</td>')
    expect(toHtml({ tag: 'td', colSpan: '2" onclick="x', content: 'a' } as never, ctx)).toBe('<td>a</td>')
  })

  it('嵌套太深时截断，不会栈溢出', () => {
    let n: unknown = '底'
    for (let i = 0; i < 5000; i++) n = { tag: 'div', content: n }
    expect(() => toHtml(n as never, ctx)).not.toThrow()
  })

  it('空值和奇怪的类型不会抛错', () => {
    expect(toHtml(null, ctx)).toBe('')
    expect(toHtml(undefined, ctx)).toBe('')
    expect(toHtml(42, ctx)).toBe('42')
    expect(toHtml([null, 'a', { tag: 'li' }, [['b']]] as never, ctx)).toBe('a<li></li>b')
  })
})

describe('safeMediaPath / safeCssValue', () => {
  it('只接受干净的相对路径', () => {
    expect(safeMediaPath('a/b/c.png')).toBe('a/b/c.png')
    for (const bad of ['', '..', '../a', 'a/..', './a', '/a', 'a//b', 'C:\\a', 'C:a', 'a\\b', 'a\u0000b', 5, null, 'x'.repeat(400)]) {
      expect(safeMediaPath(bad as never)).toBeNull()
    }
  })

  it('CSS 值拒绝能逃逸或加载外部内容的写法', () => {
    expect(safeCssValue('bold')).toBe('bold')
    expect(safeCssValue(1.5)).toBe('1.5')
    for (const bad of ['red; background: url(x)', 'url(http://x)', 'expression(1)', 'a}b{c', '</style>', '', 'javascript:x', 'x'.repeat(100), { a: 1 }]) {
      expect(safeCssValue(bad as never)).toBeNull()
    }
  })
})

describe('scopeCss', () => {
  it('限定在这一本词典的范围内，并保留正常规则', () => {
    const css = scopeCss('li[data-sc-content="sense"] { padding-left: 0.25em; & ul { list-style: none } }', 3)
    expect(css.startsWith('[data-dict="3"] {')).toBe(true)
    expect(css).toContain('padding-left: 0.25em')
    expect(css).toContain('& ul')
  })

  it('去掉注释、@import、@font-face（含花括号配对）、外部 url，保留 data: 图片', () => {
    const css = scopeCss(
      `/* 注释 */ @import url("https://evil.com/x.css"); @charset "utf-8";
       @font-face { font-family: X; src: url(a.woff); }
       p { background: url(https://evil.com/t.gif); color: red }
       q { background: url(data:image/png;base64,AAAA) }
       @keyframes k { from { top: 0 } to { top: 1px } }
       span { color: blue }`,
      1,
    )
    expect(css).not.toMatch(/import|charset|font-face|keyframes|evil\.com|\/\*/)
    expect(css).toContain('background: none')
    expect(css).toContain('data:image/png;base64,AAAA')
    expect(css).toContain('color: red')
    expect(css).toContain('span { color: blue }')
  })

  it('去掉 expression()、behavior、-moz-binding', () => {
    const css = scopeCss('p { width: expression(alert(1)); behavior: url(x.htc); -moz-binding: url(x); color: red }', 1)
    expect(css).not.toMatch(/expression|behavior|binding/)
    expect(css).toContain('color: red')
  })

  it('编号只会是数字', () => {
    expect(scopeCss('p{}', Number('1" onload="x'))).toContain('[data-dict="NaN"]')
  })
})

describe('glossaryTexts', () => {
  it('Jitendex 风格：只取释义，不含词性标签', () => {
    expect(glossaryTexts([sc('小猫', '幼猫')])).toEqual(['小猫', '幼猫'])
  })

  it('没有 glossary 标记的词典：退回整段文字；字符串和 text 类型也支持', () => {
    expect(glossaryTexts(['直接是字符串', { type: 'text', text: '文本类型' }, { type: 'structured-content', content: ['混合', { tag: 'b', content: '内容' }] }])).toEqual([
      '直接是字符串',
      '文本类型',
      '混合内容',
    ])
  })

  it('注音（rt）不算正文；数量有上限', () => {
    const ruby = { type: 'structured-content', content: [{ tag: 'ruby', content: ['猫', { tag: 'rt', content: 'ねこ' }] }] }
    expect(glossaryTexts([ruby])).toEqual(['猫'])
    expect(glossaryTexts(Array(30).fill('x'), 5)).toHaveLength(5)
  })

  it('坏数据不会抛错', () => {
    expect(glossaryTexts([null, 5, {}, { type: 'structured-content' }] as never)).toEqual([])
  })
})

describe('compress', () => {
  const sample = (i: number) =>
    Buffer.from(
      JSON.stringify([
        {
          type: 'structured-content',
          content: [
            {
              tag: 'div',
              data: { content: 'sense-group' },
              content: [
                { tag: 'span', title: 'noun', data: { class: 'tag', code: 'n', content: 'part-of-speech-info' }, content: 'noun' },
                { tag: 'div', data: { content: 'sense' }, content: { tag: 'ul', data: { content: 'glossary' }, content: { tag: 'li', content: `释义编号${i}，随便写点不同的内容` } } },
              ],
            },
            { tag: 'div', data: { content: 'attribution' }, content: { tag: 'a', href: `https://www.edrdg.org/jmwsgi/entr.py?svc=jmdict&q=${1000000 + i}`, content: 'JMdict' } },
          ],
        },
      ]),
    )

  it('压缩后能原样还原，有字典没字典都行', async () => {
    const { compress, decompress, trainDictionary } = await import('../electron/main/dictionary/compress')
    const samples = Array.from({ length: 200 }, (_, i) => sample(i))
    const zdict = trainDictionary(samples)!
    expect(zdict).not.toBeNull()
    expect(zdict.length).toBeLessThanOrEqual(32 * 1024)
    for (const z of [zdict, null]) {
      const text = JSON.stringify({ a: '猫🐱', b: [1, 2, 3], c: 'x'.repeat(5000) })
      expect(decompress(compress(text, z), z)).toBe(text)
    }
  })

  it('预设字典能让结构相似的释义压得小得多', async () => {
    const { compress, trainDictionary } = await import('../electron/main/dictionary/compress')
    const train = Array.from({ length: 300 }, (_, i) => sample(i))
    const test = Array.from({ length: 200 }, (_, i) => sample(1000 + i)) // 训练集里没有的
    const zdict = trainDictionary(train)!
    const plain = test.reduce((n, b) => n + compress(b.toString(), null).length, 0)
    const withDict = test.reduce((n, b) => n + compress(b.toString(), zdict).length, 0)
    expect(withDict).toBeLessThan(plain * 0.6)
  })

  it('样本太少或太小：不训练字典（返回 null），照常压缩', async () => {
    const { compress, decompress, trainDictionary } = await import('../electron/main/dictionary/compress')
    expect(trainDictionary([])).toBeNull()
    expect(trainDictionary([Buffer.from('短')])).toBeNull()
    expect(trainDictionary(Array.from({ length: 50 }, () => Buffer.from('x'.repeat(50))))).toBeNull() // 全都太短
    expect(decompress(compress('abc', null), null)).toBe('abc')
  })

  it('用错了字典会解压失败或者得到乱码，而不是悄悄给出错误内容', async () => {
    const { compress, decompress, trainDictionary } = await import('../electron/main/dictionary/compress')
    const a = trainDictionary(Array.from({ length: 100 }, (_, i) => sample(i)))!
    const b = trainDictionary(Array.from({ length: 100 }, (_, i) => Buffer.from(JSON.stringify({ k: 'z'.repeat(300 + i) }))))!
    const packed = compress(sample(5).toString(), a)
    let out: string | null = null
    try {
      out = decompress(packed, b)
    } catch {
      out = null
    }
    expect(out).not.toBe(sample(5).toString())
  })

  it('glossaries() 遍历出来的也是还原后的原内容，every 控制间隔', async () => {
    const terms = Array.from({ length: 40 }, (_, i) => [`词${i}`, `ご${i}`, '', '', i, [sc(`义${i}`)], i, ''])
    const zip = writeZip('g.zip', { 'index.json': INDEX('遍历'), 'term_bank_1.json': JSON.stringify(terms) })
    const { dictId } = await importYomitanZip(zip, store, { mediaRoot: media() })
    const all = [...store.glossaries(dictId)]
    expect(all).toHaveLength(40)
    expect(glossaryTexts(all[3])[0]).toMatch(/^义\d+$/)
    expect([...store.glossaries(dictId, 4)].length).toBe(10)
    expect([...store.glossaries(dictId, 0)]).toHaveLength(40) // 0 当作 1，不会除零
  })

  it('入库后查词，释义经过压缩又还原，内容不变', async () => {
    const terms = Array.from({ length: 60 }, (_, i) => [`词${i}`, `ご${i}`, '', '', i, [sc(`义${i}`)], i, ''])
    const zip = writeZip('z.zip', { 'index.json': INDEX('压缩'), 'term_bank_1.json': JSON.stringify(terms) })
    await importYomitanZip(zip, store, { mediaRoot: media() })
    for (const i of [0, 17, 59]) {
      const [h] = store.lookup({ surface: `词${i}`, base: `词${i}` })
      expect(glossaryTexts(h.glossary)).toEqual([`义${i}`])
    }
  })
})

describe('kana', () => {
  it('平片假名转换与判断', () => {
    expect(toHiragana('タベル')).toBe('たべる')
    expect(toKatakana('ねこ')).toBe('ネコ')
    expect(toHiragana('コーヒー')).toBe('こーひー')
    expect(isKanaOnly('ネコ')).toBe(true)
    expect(isKanaOnly('猫')).toBe(false)
    expect(isKanaOnly('')).toBe(false)
    expect(isKanaOnly('ね猫')).toBe(false)
  })
})
