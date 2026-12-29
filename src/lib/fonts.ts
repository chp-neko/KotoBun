/**
 * 字幕字体。
 *
 * 浏览器不能列出本机所有字体（除了 Chromium 的 queryLocalFonts，需要用户授权），所以提供一组常见字体
 * 的预设，每个预设是一串“按顺序尝试”的字体名，本机没装的会自动跳到下一个。另外可以手动输入任意字体名。
 */

import type { Settings } from '../composables/useSettings'

export type FontKind = 'ja' | 'zh'

export function subtitleFontStyle(kind: FontKind, settings: Settings, height: number) {
  const ja = kind === 'ja'
  return {
    fontSize: height * (ja ? settings.jaSize : settings.zhSize) / 100 + 'px',
    fontFamily: fontStack(kind, ja ? settings.jaFont : settings.zhFont),
    fontWeight: settings.bold ? (ja ? '700' : '500') : '400',
    letterSpacing: settings.letterSpacing + 'em',
  }
}

export interface FontPreset {
  id: string
  label: string
  stack: string
}

export const JA_FONTS: FontPreset[] = [
  {
    id: 'default',
    label: '系统默认（黑体）',
    stack: "'Yu Gothic UI','Yu Gothic','Meiryo','Hiragino Sans','Noto Sans CJK JP','Noto Sans JP',sans-serif",
  },
  { id: 'yugothic', label: '游ゴシック（Yu Gothic）', stack: "'Yu Gothic','YuGothic','Hiragino Kaku Gothic ProN',sans-serif" },
  { id: 'meiryo', label: 'メイリオ（Meiryo）', stack: "Meiryo,'メイリオ','Yu Gothic UI',sans-serif" },
  {
    id: 'mincho',
    label: '游明朝（Yu Mincho，明朝体）',
    stack: "'Yu Mincho','YuMincho','Hiragino Mincho ProN','MS Mincho','Noto Serif CJK JP',serif",
  },
  {
    id: 'kyokasho',
    label: '教科书体（UD Digi Kyokasho）',
    stack: "'UD Digi Kyokasho N-R','UD デジタル 教科書体 N-R','UD Digi Kyokasho NK-R','Yu Mincho',serif",
  },
  {
    id: 'rounded',
    label: '圆体（Rounded）',
    stack: "'Hiragino Maru Gothic ProN','M PLUS Rounded 1c','Yu Gothic UI',sans-serif",
  },
  { id: 'msgothic', label: 'MS ゴシック', stack: "'MS Gothic','MS PGothic','Yu Gothic UI',monospace" },
]

export const ZH_FONTS: FontPreset[] = [
  {
    id: 'default',
    label: '系统默认（微软雅黑）',
    stack: "'Microsoft YaHei UI','Microsoft YaHei','PingFang SC','Noto Sans CJK SC','Source Han Sans SC',sans-serif",
  },
  { id: 'simhei', label: '黑体（SimHei）', stack: "SimHei,'Heiti SC','Microsoft YaHei',sans-serif" },
  { id: 'simsun', label: '宋体（SimSun）', stack: "SimSun,'Songti SC','Noto Serif CJK SC',serif" },
  { id: 'kaiti', label: '楷体（KaiTi）', stack: "KaiTi,'Kaiti SC',STKaiti,'Noto Serif CJK SC',serif" },
  { id: 'fangsong', label: '仿宋（FangSong）', stack: "FangSong,STFangsong,'Noto Serif CJK SC',serif" },
  { id: 'sourcehan', label: '思源黑体（Source Han Sans）', stack: "'Source Han Sans SC','Noto Sans CJK SC','Microsoft YaHei',sans-serif" },
]

const CUSTOM_PREFIX = 'custom:'

/** 去掉可能破坏 CSS 的字符。字体名只是用户输入的文字，不能当成代码 */
export function sanitizeFontName(name: string): string {
  return name.replace(/["'\\;{}<>()]/g, '').trim().slice(0, 80)
}

export function customValue(name: string): string {
  return CUSTOM_PREFIX + sanitizeFontName(name)
}

export function isCustom(value: string): boolean {
  return value.startsWith(CUSTOM_PREFIX)
}

export function customName(value: string): string {
  return isCustom(value) ? value.slice(CUSTOM_PREFIX.length) : ''
}

/** 把设置里保存的值（预设 id 或 custom:字体名）变成可以直接用于 CSS font-family 的字符串 */
export function fontStack(kind: FontKind, value: string): string {
  const presets = kind === 'ja' ? JA_FONTS : ZH_FONTS
  if (isCustom(value)) {
    const name = sanitizeFontName(customName(value))
    // 自定义字体放在最前面，没装时仍然能退回到系统默认
    if (name) return `"${name}", ${presets[0].stack}`
  }
  return (presets.find((p) => p.id === value) ?? presets[0]).stack
}
