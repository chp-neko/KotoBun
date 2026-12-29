import { describe, expect, it } from 'vitest'
import { detectLineLang, guessLangFromFileName } from '../src/lib/subtitle/lang'

describe('guessLangFromFileName', () => {
  it('语言子目录可补充标记，文件自己的语言标记优先', () => {
    expect(guessLangFromFileName('Subs/ja/01.srt')).toBe('ja')
    expect(guessLangFromFileName('字幕/简中/01.ass')).toBe('zh')
    expect(guessLangFromFileName('Subs/ja/01.zh.srt')).toBe('zh')
  })

  it('识别 .ja / .zh 后缀，包括文件名里有方括号和中文的情况', () => {
    expect(guessLangFromFileName('[1992.11.23][028][探病 捉迷藏 出门去].ja.srt')).toBe('ja')
    expect(guessLangFromFileName('[1992.11.23][028][探病 捉迷藏 出门去].zh.srt')).toBe('zh')
    expect(guessLangFromFileName('movie.JPN.ass')).toBe('ja')
    expect(guessLangFromFileName('movie.chs.srt')).toBe('zh')
    expect(guessLangFromFileName('movie [简体].srt')).toBe('zh')
  })

  it('没有语言标记时返回 auto，不会被片名里的字母误导', () => {
    expect(guessLangFromFileName('movie.srt')).toBe('auto')
    expect(guessLangFromFileName('japan trip.srt')).toBe('auto')
    expect(guessLangFromFileName('china.srt')).toBe('auto')
  })
})

describe('detectLineLang', () => {
  it('含假名的行是日语', () => {
    expect(detectLineLang('今日はいい天気ですね')).toBe('ja')
    expect(detectLineLang('コーヒーをください')).toBe('ja')
  })

  it('只有汉字的行是中文', () => {
    expect(detectLineLang('今天天气真好')).toBe('zh')
  })

  it('夹杂个别假名（如人名）的中文句子仍是中文', () => {
    expect(detectLineLang('我觉得这个叫ミク的角色对我们来说非常重要')).toBe('zh')
  })

  it('英文和符号归为 other', () => {
    expect(detectLineLang('Hello, world')).toBe('other')
    expect(detectLineLang('♪')).toBe('other')
  })
})
