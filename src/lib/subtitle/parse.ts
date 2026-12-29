import type { RawCue } from '../../types'

export type SubtitleFormat = 'srt' | 'vtt' | 'ass'

/** 根据内容和文件名判断字幕格式 */
export function detectFormat(text: string, fileName = ''): SubtitleFormat {
  const head = text.slice(0, 2000)
  if (/^﻿?WEBVTT/.test(head)) return 'vtt'
  if (/\[Script Info\]|\[Events\]/i.test(text.slice(0, 20000))) return 'ass'
  const ext = fileName.toLowerCase().split('.').pop()
  if (ext === 'ass' || ext === 'ssa') return 'ass'
  if (ext === 'vtt') return 'vtt'
  return 'srt'
}

export function parseSubtitle(text: string, fileName = ''): RawCue[] {
  const clean = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n')
  const format = detectFormat(clean, fileName)
  const cues = format === 'ass' ? parseAss(clean) : parseSrtLike(clean)
  return dedupe(cues).sort((a, b) => a.start - b.start || a.end - b.end)
}

// ---------------------------------------------------------------- SRT / VTT

// 00:01:02,345 --> 00:01:05,678   （VTT 的小时可省略，毫秒分隔符可能是 . 或 ,）
const TIME_LINE_RE =
  /(?:(\d+):)?(\d{1,2}):(\d{1,2})[,.](\d{1,3})\s*-->\s*(?:(\d+):)?(\d{1,2}):(\d{1,2})[,.](\d{1,3})/

function toSeconds(h: string | undefined, m: string, s: string, ms: string): number {
  // 毫秒位数可能不足 3 位，按小数处理（"5" -> 0.5）
  const frac = Number('0.' + ms.padEnd(3, '0').slice(0, 3))
  return Number(h ?? 0) * 3600 + Number(m) * 60 + Number(s) + frac
}

export function parseSrtLike(text: string): RawCue[] {
  const cues: RawCue[] = []
  const blocks = text.split(/\n{2,}/)

  for (const block of blocks) {
    const lines = block.split('\n')
    const timeIdx = lines.findIndex((l) => TIME_LINE_RE.test(l))
    if (timeIdx === -1) continue
    const m = TIME_LINE_RE.exec(lines[timeIdx])!
    const start = toSeconds(m[1], m[2], m[3], m[4])
    const end = toSeconds(m[5], m[6], m[7], m[8])

    const body = lines
      .slice(timeIdx + 1)
      .map(cleanMarkup)
      .filter((l) => l.trim() !== '')
      .join('\n')
    if (body === '') continue
    cues.push({ start, end, text: body })
  }
  return cues
}

/** 去掉 HTML 标签、ASS 样式标签 {\an8}，并解码常见实体 */
function cleanMarkup(line: string): string {
  return line
    .replace(/\{\\[^}]*\}/g, '')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .trim()
}

// ---------------------------------------------------------------------- ASS

function assTime(s: string): number {
  // h:mm:ss.cc
  const m = /^(\d+):(\d{1,2}):(\d{1,2})[.](\d{1,3})$/.exec(s.trim())
  if (!m) return NaN
  return toSeconds(m[1], m[2], m[3], m[4])
}

export function parseAss(text: string): RawCue[] {
  const cues: RawCue[] = []
  const lines = text.split('\n')

  let inEvents = false
  let fields: string[] = []

  for (const raw of lines) {
    const line = raw.trim()
    if (/^\[.*\]$/.test(line)) {
      inEvents = /^\[events\]$/i.test(line)
      continue
    }
    if (!inEvents) continue

    if (/^format:/i.test(line)) {
      fields = line
        .slice(line.indexOf(':') + 1)
        .split(',')
        .map((f) => f.trim().toLowerCase())
      continue
    }
    // 只处理 Dialogue；Comment 是被注释掉的行
    if (!/^dialogue:/i.test(line) || fields.length === 0) continue

    const body = line.slice(line.indexOf(':') + 1).trimStart()
    // Text 是最后一个字段，里面可能含逗号，所以按字段数限制切分
    const parts = splitLimit(body, ',', fields.length)
    const get = (name: string) => parts[fields.indexOf(name)] ?? ''

    const start = assTime(get('start'))
    const end = assTime(get('end'))
    if (Number.isNaN(start) || Number.isNaN(end)) continue

    const rawText = get('text')
    // 绘图命令（\p1）是矢量图形，不是文字
    if (/\\p[1-9]/.test(rawText)) continue

    const clean = rawText
      .replace(/\{[^}]*\}/g, '')
      .replace(/\\[Nn]/g, '\n')
      .replace(/\\h/g, ' ')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l !== '')
      .join('\n')
    if (clean === '') continue

    cues.push({ start, end, text: clean })
  }
  return cues
}

/** 最多切成 limit 段，最后一段保留剩余全部内容 */
function splitLimit(s: string, sep: string, limit: number): string[] {
  const out: string[] = []
  let rest = s
  while (out.length < limit - 1) {
    const i = rest.indexOf(sep)
    if (i === -1) break
    out.push(rest.slice(0, i))
    rest = rest.slice(i + 1)
  }
  out.push(rest)
  return out
}

// -------------------------------------------------------------------- 通用

/** ASS 常有多层重复（描边、阴影），去掉时间和文本完全相同的条目 */
function dedupe(cues: RawCue[]): RawCue[] {
  const seen = new Set<string>()
  const out: RawCue[] = []
  for (const c of cues) {
    const key = `${c.start.toFixed(3)}|${c.end.toFixed(3)}|${c.text}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(c)
  }
  return out
}
