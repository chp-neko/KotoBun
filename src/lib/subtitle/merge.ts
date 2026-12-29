import type { Cue, Lang, LangSetting, RawCue, Segment } from '../../types'
import { detectLineLang } from './lang'

/**
 * 把一个字幕文件的条目按语言拆开。
 * 同一条里的多行会按语言分组，例如：
 *   日文一行 + 中文一行  →  一个 ja 片段 + 一个 zh 片段（时间相同）
 *
 * forced 为 ja / zh 时，整个文件都按该语言处理（纯汉字的日文句子靠字符判断会被当成中文）。
 * 不含汉字和假名的行（♪、纯英文）仍然归为 other。
 */
export function toSegments(cues: RawCue[], forced: LangSetting = 'auto'): Segment[] {
  const out: Segment[] = []
  for (const cue of cues) {
    const groups: Record<Lang, string[]> = { ja: [], zh: [], other: [] }
    for (const line of cue.text.split('\n')) {
      const t = line.trim()
      if (t === '') continue
      const detected = detectLineLang(t)
      groups[forced !== 'auto' && detected !== 'other' ? forced : detected].push(t)
    }
    for (const lang of ['ja', 'zh', 'other'] as const) {
      if (groups[lang].length > 0) {
        out.push({ start: cue.start, end: cue.end, lang, text: groups[lang].join('\n') })
      }
    }
  }
  return out
}

/** 统计一个文件里各语言的片段数 */
export function countByLang(segments: Segment[]): { ja: number; zh: number; other: number } {
  const stats = { ja: 0, zh: 0, other: 0 }
  for (const s of segments) stats[s.lang]++
  return stats
}

function overlap(a: { start: number; end: number }, b: { start: number; end: number }): number {
  return Math.min(a.end, b.end) - Math.max(a.start, b.start)
}

/** 追加文本，已存在则忽略 */
function appendText(existing: string, add: string): string {
  if (existing === '') return add
  if (existing.split('\n').includes(add)) return existing
  return existing + '\n' + add
}

/**
 * 把多个文件的片段合并成双语字幕。
 *
 * 以日语片段为基准（没有日语时退而用中文），把其他语言的片段按时间重叠挂到对应基准条目上；
 * 对不上的片段单独成条，保证内容不丢失。
 * 这样既支持“一个文件里中日混排”，也支持“日文、中文各一个文件且时间轴略有不同”。
 */
export function mergeSegments(segments: Segment[]): Cue[] {
  const byLang = (l: Lang) => segments.filter((s) => s.lang === l)
  const ja = byLang('ja')
  const zh = byLang('zh')
  const other = byLang('other')

  const baseLang: Lang = ja.length > 0 ? 'ja' : zh.length > 0 ? 'zh' : 'other'
  const base = byLang(baseLang).sort((a, b) => a.start - b.start || a.end - b.end)

  const cues: Cue[] = []
  const baseKey = new Set<string>()
  for (const s of base) {
    // 不同文件里的相同日语片段合并成一条
    const key = `${s.start.toFixed(2)}|${s.end.toFixed(2)}|${s.text}`
    if (baseKey.has(key)) continue
    baseKey.add(key)
    cues.push({
      id: 0,
      start: s.start,
      end: s.end,
      ja: baseLang === 'ja' ? s.text : '',
      zh: baseLang === 'zh' ? s.text : '',
      other: baseLang === 'other' ? s.text : '',
    })
  }

  // 对不上基准条目的片段先放这里，一轮结束后再并入，避免打乱 cues 的排序（下面依赖排序提前结束）
  let pending: Cue[] = []
  // 每批 OCR 都要合并时间轴。用前缀最晚结束时间跳过已经结束的句子，
  // 同时保留开始得早、覆盖多条短句的长字幕。
  const ends: number[] = []

  const attach = (seg: Segment, field: 'ja' | 'zh' | 'other') => {
    const segDur = Math.max(seg.end - seg.start, 0.001)
    const matched: Cue[] = []
    let best: Cue | null = null
    let bestOv = 0

    if (!ends.length) {
      let latest = 0
      for (const cue of cues) ends.push(latest = Math.max(latest, cue.end))
    }
    let lo = 0
    let hi = ends.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (ends[mid] <= seg.start) lo = mid + 1
      else hi = mid
    }
    for (let i = lo; i < cues.length; i++) {
      const cue = cues[i]
      // 基准条目已按开始时间排序，之后的都不可能重叠，可以提前结束
      if (cue.start >= seg.end) break
      const ov = overlap(cue, seg)
      if (ov <= 0) continue
      const minDur = Math.max(Math.min(cue.end - cue.start, segDur), 0.001)
      if (ov >= 0.1 && ov / minDur >= 0.5) matched.push(cue)
      if (ov > bestOv) {
        bestOv = ov
        best = cue
      }
    }

    // 没有明显对应的，退一步挂到重叠最多的条目上（至少重叠一点点）
    const targets = matched.length > 0 ? matched : best && bestOv >= 0.2 * Math.min(segDur, best.end - best.start) ? [best] : []

    if (targets.length === 0) {
      pending.push({
        id: 0,
        start: seg.start,
        end: seg.end,
        ja: field === 'ja' ? seg.text : '',
        zh: field === 'zh' ? seg.text : '',
        other: field === 'other' ? seg.text : '',
      })
      return
    }
    for (const t of targets) t[field] = appendText(t[field], seg.text)
  }

  const flush = () => {
    if (!pending.length) return
    ends.length = 0
    cues.push(...pending)
    pending = []
    cues.sort((a, b) => a.start - b.start || a.end - b.end)
  }

  if (baseLang !== 'ja') {
    for (const s of ja) attach(s, 'ja')
    flush()
  }
  if (baseLang !== 'zh') {
    for (const s of zh) attach(s, 'zh')
    flush()
  }
  if (baseLang !== 'other') {
    for (const s of other) attach(s, 'other')
    flush()
  }

  cues.forEach((c, i) => (c.id = i))
  return cues
}

/**
 * 找出 t 时刻正在显示的字幕下标，没有则返回 -1。
 * cues 需要已按开始时间排序。
 */
export function findActiveCueIndex(cues: Cue[], t: number): number {
  const idx = findLastStartedIndex(cues, t)
  // 条目可能互相重叠，往回找几条仍未结束的
  for (let i = idx; i >= 0 && i > idx - 6; i--) {
    if (cues[i].end > t) return i
  }
  return -1
}

/** 最后一个已经开始（start <= t）的条目下标，没有则返回 -1。用于“上一句/下一句/重播”导航 */
export function findLastStartedIndex(cues: Cue[], t: number): number {
  let lo = 0
  let hi = cues.length - 1
  let idx = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (cues[mid].start <= t) {
      idx = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return idx
}
