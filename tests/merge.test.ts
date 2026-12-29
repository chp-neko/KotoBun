import { describe, expect, it } from 'vitest'
import { findActiveCueIndex, mergeSegments, toSegments } from '../src/lib/subtitle/merge'
import type { RawCue } from '../src/types'

const merge = (...files: RawCue[][]) => mergeSegments(files.flatMap((f) => toSegments(f)))

describe('单文件中日混排', () => {
  it('同一条里的日文和中文被拆开再配对', () => {
    const cues = merge([
      { start: 1, end: 3, text: 'こんにちは\n你好' },
      { start: 4, end: 6, text: '元気ですか？\n你好吗？' },
    ])
    expect(cues).toHaveLength(2)
    expect(cues[0]).toMatchObject({ ja: 'こんにちは', zh: '你好' })
    expect(cues[1]).toMatchObject({ ja: '元気ですか？', zh: '你好吗？' })
  })

  it('中文在前日文在后也能识别', () => {
    const cues = merge([{ start: 0, end: 2, text: '谢谢\nありがとう' }])
    expect(cues[0]).toMatchObject({ ja: 'ありがとう', zh: '谢谢' })
  })
})

describe('日文、中文两个独立文件', () => {
  it('嵌套短句不应遮蔽更早开始的长句，独立中文也能匹配后续原文', () => {
    const cues = merge([
      { start: 1, end: 10, text: '長い台詞' },
      { start: 2, end: 3, text: 'はい' },
      { start: 4, end: 5, text: 'そう' },
    ], [{ start: 8, end: 9, text: '长句' }, { start: 12, end: 14, text: '独立' }],
    [{ start: 12, end: 14, text: 'ABC' }])
    expect(cues[0].zh).toBe('长句')
    expect(cues[3]).toMatchObject({ zh: '独立', other: 'ABC' })
  })

  it('时间轴略有偏差也能按重叠配对', () => {
    const ja: RawCue[] = [
      { start: 1.0, end: 3.0, text: 'おはよう' },
      { start: 5.0, end: 7.0, text: 'おやすみ' },
    ]
    const zh: RawCue[] = [
      { start: 1.2, end: 3.3, text: '早上好' },
      { start: 5.1, end: 6.8, text: '晚安' },
    ]
    const cues = merge(ja, zh)
    expect(cues).toHaveLength(2)
    expect(cues[0]).toMatchObject({ ja: 'おはよう', zh: '早上好' })
    expect(cues[1]).toMatchObject({ ja: 'おやすみ', zh: '晚安' })
  })

  it('中文对不上的句子单独成条，不丢内容', () => {
    const ja: RawCue[] = [{ start: 1, end: 2, text: 'おはよう' }]
    const zh: RawCue[] = [
      { start: 1, end: 2, text: '早上好' },
      { start: 10, end: 12, text: '独白' },
    ]
    const cues = merge(ja, zh)
    expect(cues).toHaveLength(2)
    expect(cues[1]).toMatchObject({ ja: '', zh: '独白', start: 10 })
  })

  it('一条长中文覆盖两条日文时，两条日文都挂上译文', () => {
    const ja: RawCue[] = [
      { start: 1, end: 2, text: 'あのね' },
      { start: 2, end: 3, text: '聞いて' },
    ]
    const zh: RawCue[] = [{ start: 1, end: 3, text: '那个，听我说' }]
    const cues = merge(ja, zh)
    expect(cues.map((c) => c.zh)).toEqual(['那个，听我说', '那个，听我说'])
  })

  it('两个文件里重复的日文只保留一条', () => {
    const a: RawCue[] = [{ start: 1, end: 2, text: 'こんにちは' }]
    const cues = merge(a, a)
    expect(cues).toHaveLength(1)
  })
})

describe('指定文件语言', () => {
  it('纯汉字的日文句子，自动判断会当成中文，指定为日文后才正确', () => {
    const ja: RawCue[] = [{ start: 1, end: 2, text: '病院' }]
    const zh: RawCue[] = [{ start: 1, end: 2, text: '医院' }]

    // 自动判断：两个文件都被当成中文，没有日文
    const auto = mergeSegments([...toSegments(ja), ...toSegments(zh)])
    expect(auto[0].ja).toBe('')

    const forced = mergeSegments([...toSegments(ja, 'ja'), ...toSegments(zh, 'zh')])
    expect(forced).toHaveLength(1)
    expect(forced[0]).toMatchObject({ ja: '病院', zh: '医院' })
  })

  it('指定语言后，不含汉字假名的行（♪、英文）仍归为 other', () => {
    const segs = toSegments([{ start: 0, end: 1, text: '♪\n良くない' }], 'ja')
    expect(segs.map((s) => [s.lang, s.text])).toEqual([
      ['ja', '良くない'],
      ['other', '♪'],
    ])
  })
})

describe('只有中文或只有日文', () => {
  it('只有中文时以中文为基准', () => {
    const cues = merge([{ start: 1, end: 2, text: '你好' }])
    expect(cues).toHaveLength(1)
    expect(cues[0]).toMatchObject({ ja: '', zh: '你好' })
  })
})

describe('findActiveCueIndex', () => {
  const cues = merge([
    { start: 1, end: 3, text: 'あ' },
    { start: 5, end: 8, text: 'い' },
    { start: 6, end: 7, text: 'う' }, // 与上一条重叠
  ])

  it('区间内返回对应下标，区间外返回 -1', () => {
    expect(findActiveCueIndex(cues, 0.5)).toBe(-1)
    expect(findActiveCueIndex(cues, 2)).toBe(0)
    expect(findActiveCueIndex(cues, 4)).toBe(-1)
    expect(findActiveCueIndex(cues, 5.5)).toBe(1)
  })

  it('重叠时优先返回较晚开始的', () => {
    expect(findActiveCueIndex(cues, 6.5)).toBe(2)
  })

  it('较晚的条目结束后，回退到仍在显示的较早条目', () => {
    expect(findActiveCueIndex(cues, 7.5)).toBe(1)
  })
})
