import type { SubtitleRange } from '../../../electron/shared/ipc'

/** 字幕时间轴转为播放时间轴。偏移后超出视频边界的部分不绘制。 */
export function playbackRanges(ranges: SubtitleRange[], offset: number, duration: number): SubtitleRange[] {
  if (!Number.isFinite(duration) || duration <= 0) return []
  const visible: SubtitleRange[] = []
  for (const [from, to] of ranges) {
    const start = Math.max(0, from + offset)
    const end = Math.min(duration, to + offset)
    if (end > start) visible.push([start, end])
  }
  return visible
}

export function rangeAt(ranges: SubtitleRange[], time: number) {
  return ranges.find(([start, end]) => start <= time && time < end)
}
