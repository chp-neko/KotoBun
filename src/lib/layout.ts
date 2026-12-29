import type { Geometry } from './hardsub'

export interface Rect {
  left: number
  top: number
  width: number
  height: number
}

/**
 * 视频用 object-fit: contain 显示时，画面实际占据的区域（相对于 video 元素左上角）。
 * 视频比容器宽时上下留黑边，反之左右留黑边。
 */
export function containRect(boxW: number, boxH: number, videoW: number, videoH: number): Rect {
  if (boxW <= 0 || boxH <= 0 || videoW <= 0 || videoH <= 0) {
    return { left: 0, top: 0, width: boxW, height: boxH }
  }
  const scale = Math.min(boxW / videoW, boxH / videoH)
  const width = videoW * scale
  const height = videoH * scale
  return { left: (boxW - width) / 2, top: (boxH - height) / 2, width, height }
}

export interface SubtitleSize {
  width: number
  height: number
}

/**
 * 按实际画面和排版后的文字尺寸安排双语字幕。位置框给出期望中心，
 * 通过字形的自然高度为注音和多行字幕预留空间。
 */
export function fitSubtitleLayout(frame: Rect, g: Geometry, sizes: Record<'ja' | 'zh', SubtitleSize>) {
  const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v))
  const margin = Math.min(frame.width * .01, frame.height * .008, 8)
  const width = clamp(g.w * frame.width, 0, frame.width - 2 * margin)
  const left = frame.left + clamp((g.x + g.w / 2) * frame.width - width / 2, margin, frame.width - margin - width)
  const minY = frame.top + margin
  const maxY = frame.top + frame.height - margin

  function line(size: SubtitleSize, y: number, h: number) {
    const scale = size.width > width ? width / size.width : 1
    const center = frame.top + frame.height * (y + h / 2)
    return { center, scale, height: size.height * scale, top: center }
  }
  const ja = line(sizes.ja, g.jaY, g.jaH)
  const zh = line(sizes.zh, g.zhY, g.zhH)
  const [upper, lower] = ja.center < zh.center ? [ja, zh] : [zh, ja]
  const gap = ja.height && zh.height ? margin : 0
  const total = ja.height + zh.height
  const available = maxY - minY - gap
  // 极窄画面或很多显式换行时，整组等比缩小到可用高度。
  const vertical = total > available ? available / total : 1
  for (const row of [upper, lower]) {
    row.scale *= vertical
    row.height *= vertical
    row.top = clamp(row.center - row.height / 2, minY, maxY - row.height)
  }
  const overlap = upper.top + upper.height + gap - lower.top
  if (upper.height && lower.height && overlap > 0) {
    // 优先各让一半；贴边时由还有空间的那行让出余量。
    upper.top = clamp(upper.top - overlap / 2, minY, maxY - upper.height - gap - lower.height)
    lower.top = upper.top + upper.height + gap
  }
  return { left, width, ja, zh }
}

/** 硬字幕遮罩的设置，全部是相对画面的比例（0 到 1），这样缩放、全屏后位置不变 */
export interface MaskSpec {
  x: number
  w: number
  y: number
  h: number
}

/** 把比例换算成容器里的像素矩形，并限制在画面范围内 */
export function maskRect(content: Rect, spec: MaskSpec): Rect {
  const x = clamp01(spec.x)
  const y = clamp01(spec.y)
  const w = Math.min(Math.max(spec.w, 0), 1 - x)
  const h = Math.min(Math.max(spec.h, 0), 1 - y)
  return {
    left: content.left + content.width * x,
    top: content.top + content.height * y,
    width: content.width * w,
    height: content.height * h,
  }
}

/** 播放时额外覆盖长句和描边。黄框、识别裁剪和保存的布局仍用原始矩形。 */
export function maskCoverage(content: Rect, row: Rect, other: Rect, blur: boolean) {
  const above = row.top < other.top
  const gap = above ? other.top - row.top - row.height : row.top - other.top - other.height
  // 靠近另一行的一侧最多用掉一半空隙，保留单独显示或临时揭开另一行的能力。
  const middle = Math.max(0, gap / 2)
  const padX = content.width * 0.06
  const padY = row.height * 0.14
  const fadeX = blur ? content.width * 0.02 : 0
  const fadeY = blur ? row.height * 0.16 : 0
  const left = Math.min(row.left - content.left, padX + fadeX)
  const right = Math.min(content.left + content.width - row.left - row.width, padX + fadeX)
  const top = Math.min(row.top - content.top, padY + fadeY, above ? Infinity : middle)
  const bottom = Math.min(content.top + content.height - row.top - row.height, padY + fadeY, above ? middle : Infinity)
  return {
    rect: {
      left: row.left - left,
      top: row.top - top,
      width: row.width + left + right,
      height: row.height + top + bottom,
    },
    // 画面边缘或两行相接时，先缩小羽化区，绝不在要遮住的文字上渐变。
    fadeLeft: Math.max(0, left - padX),
    fadeRight: Math.max(0, right - padX),
    fadeTop: Math.max(0, top - padY),
    fadeBottom: Math.max(0, bottom - padY),
  }
}

export function pointInRect(px: number, py: number, r: Rect): boolean {
  return px >= r.left && px <= r.left + r.width && py >= r.top && py <= r.top + r.height
}

function clamp01(n: number): number {
  return Math.min(Math.max(n, 0), 1)
}

export function formatTime(t: number): string {
  if (!Number.isFinite(t) || t < 0) t = 0
  const s = Math.floor(t)
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  const mm = String(m).padStart(2, '0')
  const ss = String(sec).padStart(2, '0')
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`
}
