import { describe, expect, it } from 'vitest'
import { detectFormat, parseSubtitle } from '../src/lib/subtitle/parse'

describe('SRT', () => {
  const srt = `1
00:00:01,000 --> 00:00:03,500
こんにちは
你好

2
00:00:04,000 --> 00:00:06,250
<i>元気ですか？</i>
你好吗？
`

  it('解析时间和文本', () => {
    const cues = parseSubtitle(srt, 'a.srt')
    expect(cues).toHaveLength(2)
    expect(cues[0]).toEqual({ start: 1, end: 3.5, text: 'こんにちは\n你好' })
    expect(cues[1].start).toBe(4)
    expect(cues[1].end).toBeCloseTo(6.25)
  })

  it('去掉 HTML 标签并兼容 CRLF 和 BOM', () => {
    const cues = parseSubtitle('﻿' + srt.replace(/\n/g, '\r\n'), 'a.srt')
    expect(cues[1].text).toBe('元気ですか？\n你好吗？')
  })

  it('忽略没有时间轴的块', () => {
    expect(parseSubtitle('随便一些文字\n\n另一段', 'x.srt')).toEqual([])
  })
})

describe('VTT', () => {
  const vtt = `WEBVTT

NOTE 这是注释

00:01.000 --> 00:02.000
こんにちは

1:00:00.500 --> 1:00:01.000 align:start
さようなら
`
  it('识别格式并支持省略小时', () => {
    expect(detectFormat(vtt, 'x.txt')).toBe('vtt')
    const cues = parseSubtitle(vtt)
    expect(cues).toHaveLength(2)
    expect(cues[0].start).toBe(1)
    expect(cues[1].start).toBe(3600.5)
  })
})

describe('ASS', () => {
  const ass = `[Script Info]
Title: test

[V4+ Styles]
Format: Name, Fontname
Style: Default,Arial

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:01.00,0:00:03.00,JP,,0,0,0,,{\\an8}こんにちは、世界\\N你好，世界
Dialogue: 0,0:00:01.00,0:00:03.00,JP,,0,0,0,,{\\an8}こんにちは、世界\\N你好，世界
Comment: 0,0:00:05.00,0:00:06.00,JP,,0,0,0,,被注释掉的行
Dialogue: 0,0:00:07.00,0:00:08.00,Sign,,0,0,0,,{\\p1}m 0 0 l 10 10{\\p0}
Dialogue: 0,0:01:00.50,0:01:02.00,JP,,0,0,0,,逗号,在文本里,也要保留
`
  it('解析 Dialogue，去掉样式标签，换行符转换，重复层去重', () => {
    const cues = parseSubtitle(ass, 'x.ass')
    expect(cues).toHaveLength(2)
    expect(cues[0]).toEqual({ start: 1, end: 3, text: 'こんにちは、世界\n你好，世界' })
  })

  it('跳过 Comment 和绘图命令', () => {
    const texts = parseSubtitle(ass, 'x.ass').map((c) => c.text)
    expect(texts.some((t) => t.includes('被注释'))).toBe(false)
    expect(texts.some((t) => t.includes('m 0 0'))).toBe(false)
  })

  it('文本里的逗号不会截断', () => {
    const cues = parseSubtitle(ass, 'x.ass')
    expect(cues[1].text).toBe('逗号,在文本里,也要保留')
    expect(cues[1].start).toBe(60.5)
  })
})
