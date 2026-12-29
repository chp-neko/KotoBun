/**
 * 硬字幕（烧在画面里的字幕）的位置。
 *
 * 所有坐标都是相对画面的比例（0~1），这样视频缩放、全屏、打开侧边栏后位置都不会错。
 */

/** x0, y0, x1, y1 */
export type Box = [number, number, number, number]

/** 识别工具生成的 `<视频名>.layout.json` 解析后的结果 */
export interface LayoutFile {
  /** 中文行、日文行文字所在的位置 */
  zh: Box
  ja: Box
  /** 位置是否紧贴文字（自动检测）；false 表示只是识别用的大致区域 */
  exact: boolean
}

/** 遮罩和识别字幕共用的几何：两行共用水平范围，各自有纵向的位置和高度 */
export interface Geometry {
  x: number
  w: number
  zhY: number
  zhH: number
  jaY: number
  jaH: number
}

function isBox(v: unknown): v is Box {
  return (
    Array.isArray(v) &&
    v.length === 4 &&
    v.every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1) &&
    v[0] < v[2] &&
    v[1] < v[3]
  )
}

/** 复核用 OCR 原始裁剪范围，不能用用户调过的遮罩或紧贴文字的显示范围。 */
export function japaneseOcrRegion(text: string): Box | null {
  try {
    const layout = JSON.parse(text)
    return layout?.version === 1 && isBox(layout.ja?.region) ? layout.ja.region : null
  } catch {
    return null
  }
}

/** 解析位置文件。不是位置文件（比如误拖进来的缓存 json）时返回 null，不会抛错 */
export function parseLayoutJson(text: string): LayoutFile | null {
  let d: unknown
  try {
    d = JSON.parse(text)
  } catch {
    return null
  }
  if (!d || typeof d !== 'object') return null
  const o = d as { version?: unknown; exact?: unknown; zh?: { text?: unknown }; ja?: { text?: unknown } }
  if (o.version !== 1) return null
  const zh = o.zh?.text
  const ja = o.ja?.text
  if (!isBox(zh) || !isBox(ja)) return null
  return { zh, ja, exact: o.exact === true }
}

const clamp01 = (n: number) => Math.min(Math.max(n, 0), 1)

/**
 * 由位置文件算出遮罩的几何。紧贴文字的位置要留一点余量，才能把文字连同描边完全盖住；
 * 只有粗略区域时（手动指定的识别区域）已经带了余量，不再加。
 */
export function geometryFromLayout(l: LayoutFile): Geometry {
  const padX = l.exact ? 0.02 : 0
  const padY = l.exact ? 0.006 : 0
  const x0 = clamp01(Math.min(l.zh[0], l.ja[0]) - padX)
  const x1 = clamp01(Math.max(l.zh[2], l.ja[2]) + padX)
  const line = (b: Box) => {
    const y0 = clamp01(b[1] - padY)
    const y1 = clamp01(b[3] + padY)
    return { y: y0, h: y1 - y0 }
  }
  const zh = line(l.zh)
  const ja = line(l.ja)
  return { x: x0, w: x1 - x0, zhY: zh.y, zhH: zh.h, jaY: ja.y, jaH: ja.h }
}

/**
 * 按原字幕的大小推荐识别字幕的字号（占画面高度的百分比）。
 * 检测到的文字框比字本身略大，乘 0.75 得到接近原字幕的字号。
 */
export function suggestSizes(l: LayoutFile): { zh: number; ja: number } {
  const size = (b: Box) => Math.round((b[3] - b[1]) * 100 * 0.75 * 10) / 10
  const clampSize = (n: number) => Math.min(Math.max(n, 2), 8)
  return { zh: clampSize(size(l.zh)), ja: clampSize(size(l.ja)) }
}

/** 没有位置文件、也不是硬字幕视频时，识别字幕放在画面底部这两个位置 */
export const BOTTOM_GEOMETRY: Geometry = { x: 0.05, w: 0.9, jaY: 0.8, jaH: 0.075, zhY: 0.875, zhH: 0.075 }

/** 默认的原字幕位置（按《蜡笔小新》的布局量的，只是起点，建议导入位置文件） */
export const DEFAULT_GEOMETRY: Geometry = { x: 0.08, w: 0.84, zhY: 0.86, zhH: 0.085, jaY: 0.945, jaH: 0.055 }

/** 两行字幕合起来占的范围（识别字幕作为一个整体拖动时用） */
export function groupBounds(g: Geometry): { x: number; w: number; top: number; bottom: number } {
  return {
    x: g.x,
    w: g.w,
    top: Math.min(g.zhY, g.jaY),
    bottom: Math.max(g.zhY + g.zhH, g.jaY + g.jaH),
  }
}

function clampTo(v: number, lo: number, hi: number): number {
  // lo > hi（比如宽度已经超过画面）时以 lo 为准，不让结果乱跳
  return Math.min(Math.max(v, lo), Math.max(lo, hi))
}

/**
 * 把整组字幕平移 (dx, dy)，dx、dy 是占画面宽高的比例。
 * 平移后整组字幕仍然完整留在画面内：碰到边界就停住，不会拖出画面外找不回来。
 * 两行的相对位置（行距）保持不变。
 */
export function moveGeometry(g: Geometry, dx: number, dy: number): Geometry {
  const b = groupBounds(g)
  const cdx = clampTo(dx, -g.x, 1 - (g.x + g.w))
  const cdy = clampTo(dy, -b.top, 1 - b.bottom)
  return { ...g, x: g.x + cdx, zhY: g.zhY + cdy, jaY: g.jaY + cdy }
}

export function rectStyle(x: number, y: number, w: number, h: number): Record<string, string> {
  return { left: x * 100 + '%', top: y * 100 + '%', width: w * 100 + '%', height: h * 100 + '%' }
}
