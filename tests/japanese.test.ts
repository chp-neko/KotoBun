import { describe, expect, it } from 'vitest'
import { buildTokens, splitRuby, toHiragana } from '../src/lib/japanese'

describe('toHiragana', () => {
  it('片假名转平假名，其他字符不变', () => {
    expect(toHiragana('タベル')).toBe('たべる')
    expect(toHiragana('コーヒー')).toBe('こーひー')
  })
})

describe('splitRuby', () => {
  it('纯汉字整体标注', () => {
    expect(splitRuby('今日', 'きょう')).toEqual([{ text: '今日', ruby: 'きょう' }])
  })

  it('送假名不标注', () => {
    expect(splitRuby('食べ', 'たべ')).toEqual([{ text: '食', ruby: 'た' }, { text: 'べ' }])
  })

  it('前缀和后缀都能分离', () => {
    expect(splitRuby('お願い', 'おねがい')).toEqual([
      { text: 'お' },
      { text: '願', ruby: 'ねが' },
      { text: 'い' },
    ])
  })

  it('没有汉字时原样返回', () => {
    expect(splitRuby('ありがとう', 'ありがとう')).toEqual([{ text: 'ありがとう' }])
  })
})

describe('buildTokens', () => {
  it('转换 kuromoji 的输出', () => {
    const tokens = buildTokens([
      { surface_form: '食べ', basic_form: '食べる', reading: 'タベ', pos: '動詞' },
      { surface_form: '。', basic_form: '。', reading: '。', pos: '記号' },
    ])
    expect(tokens[0]).toMatchObject({ surface: '食べ', base: '食べる', reading: 'たべ', clickable: true })
    expect(tokens[0].ruby).toEqual([{ text: '食', ruby: 'た' }, { text: 'べ' }])
    expect(tokens[1].clickable).toBe(false)
  })

  it('basic_form 为 * 时退回表面形', () => {
    const [t] = buildTokens([{ surface_form: 'ミク', basic_form: '*', reading: 'ミク', pos: '名詞' }])
    expect(t.base).toBe('ミク')
    expect(t.reading).toBe('') // 没有汉字不需要注音
  })
})
