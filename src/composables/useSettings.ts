import { computed, reactive, toRefs, watch } from 'vue'
import type { DisplayMode } from '../types'
import { DEFAULT_GEOMETRY, type Geometry } from '../lib/hardsub'

/**
 * 设置分成两个互相隔离的部分：
 *
 * - 「原字幕」：烧在视频画面里的字幕。只能盖住（遮罩），没有文字。
 * - 「识别字幕」：我们识别出来的字幕，是文字，可以点词、改字体、拖动。
 *
 * 两边各有自己的显示模式、临时揭开开关和位置，改一边不会影响另一边。
 */
export interface Settings {
  // ---------------- 原字幕（遮罩）----------------
  /** 是否遮挡视频里烧录的字幕 */
  coverEnabled: boolean
  /** 原字幕的日文行、中文行：显示 / 模糊 / 隐藏 */
  origJaMode: DisplayMode
  origZhMode: DisplayMode
  /** 鼠标悬停或按住 Shift 时临时揭开被遮住的原字幕。默认关闭 */
  origReveal: boolean
  /** 遮罩的位置，要盖住原字幕 */
  maskGeometry: Geometry

  // ---------------- 识别字幕 ----------------
  jaMode: DisplayMode
  zhMode: DisplayMode
  /** 鼠标悬停或按住 Shift 时临时显示被模糊/隐藏的识别字幕 */
  reveal: boolean
  /** 识别字幕的位置。初始等于原字幕的位置，之后可以单独调整、拖动 */
  studyGeometry: Geometry

  /** 在汉字上方显示读音 */
  furigana: boolean
  highlightWords: boolean
  /** 每句结束后自动暂停（精听用） */
  pauseAtCueEnd: boolean
  practiceCount: number
  practiceGap: number
  /** 点击单词时自动暂停视频 */
  pauseOnWordClick: boolean

  // ---------------- 字体（识别字幕）----------------
  /** 预设 id，或 custom:字体名 */
  jaFont: string
  zhFont: string
  /** 字号，占画面高度的百分比。随画面缩放，所以全屏后和原字幕保持相对大小 */
  jaSize: number
  zhSize: number
  bold: boolean
  /** 字间距（em） */
  letterSpacing: number
}

const STORAGE_KEY = 'subtrainer.settings.v3'

const defaults: Settings = {
  coverEnabled: false,
  origJaMode: 'blur',
  origZhMode: 'blur',
  origReveal: false,
  maskGeometry: { ...DEFAULT_GEOMETRY },

  jaMode: 'show',
  zhMode: 'blur',
  reveal: true,
  studyGeometry: { ...DEFAULT_GEOMETRY },

  furigana: true,
  highlightWords: true,
  pauseAtCueEnd: false,
  practiceCount: 3,
  practiceGap: 2,
  pauseOnWordClick: true,

  jaFont: 'default',
  zhFont: 'default',
  jaSize: 4.2,
  zhSize: 4.2,
  bold: true,
  letterSpacing: 0.02,
}

function load(): Settings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) {
      const saved = JSON.parse(raw) as Partial<Settings>
      // 位置是嵌套对象，要单独合并，否则旧数据缺字段时会整个丢掉默认值
      return {
        ...defaults,
        ...saved,
        maskGeometry: { ...defaults.maskGeometry, ...(saved.maskGeometry ?? {}) },
        studyGeometry: { ...defaults.studyGeometry, ...(saved.studyGeometry ?? {}) },
      }
    }
  } catch {
    // 数据损坏时使用默认值
  }
  return { ...defaults, maskGeometry: { ...defaults.maskGeometry }, studyGeometry: { ...defaults.studyGeometry } }
}

export function useSettings() {
  const settings = reactive<Settings>(load())
  watch(
    settings,
    (v) => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(v))
      } catch {
        // 存储空间不足等情况忽略
      }
    },
    { deep: true },
  )
  return settings
}

/** 播放器和设置页共享字体。按集单独调整的字号只写入分集布局。 */
export function usePlayerSettings(base: Settings, hasEpisode: () => boolean) {
  type SizeKey = 'jaSize' | 'zhSize'
  const sizes = reactive<Partial<Pick<Settings, SizeKey>>>({})
  const size = (key: SizeKey) => computed({
    get: () => sizes[key] ?? base[key],
    set: (value: number) => {
      if (hasEpisode()) sizes[key] = value
      else base[key] = value
    },
  })
  // 切换剧集时恢复布局不能覆盖其他文件夹的默认位置或遮罩开关。
  const settings = reactive({
    ...toRefs(base), jaSize: size('jaSize'), zhSize: size('zhSize'),
    coverEnabled: base.coverEnabled, maskGeometry: { ...base.maskGeometry }, studyGeometry: { ...base.studyGeometry },
  })
  function resetSizes() {
    delete sizes.jaSize
    delete sizes.zhSize
  }
  return { settings, sizes, resetSizes }
}

/** 显示 → 模糊 → 隐藏 → 显示 */
export function nextMode(m: DisplayMode): DisplayMode {
  return m === 'show' ? 'blur' : m === 'blur' ? 'hide' : 'show'
}
