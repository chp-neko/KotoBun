/** 语言类别：日语 / 中文 / 其他（英文、符号等） */
export type Lang = 'ja' | 'zh' | 'other'

/** 解析字幕文件得到的原始条目，时间单位：秒 */
export interface RawCue {
  start: number
  end: number
  /** 可能包含多行，用 \n 分隔 */
  text: string
}

/** 按语言拆分后的片段 */
export interface Segment {
  start: number
  end: number
  lang: Lang
  text: string
}

/** 合并后用于显示的一条双语字幕 */
export interface Cue {
  id: number
  start: number
  end: number
  /** 日语文本，多行用 \n 分隔，没有则为空串 */
  ja: string
  zh: string
  other: string
}

/** 每集只保存手动改过的句子和语言。 */
export type CueEdits = Record<string, Partial<Pick<Cue, 'ja' | 'zh'>>>

/** 字幕文件的语言：auto 表示逐行按字符判断，ja / zh 表示整个文件都按该语言处理 */
export type LangSetting = 'auto' | 'ja' | 'zh'

export type SubtitleSource = '外挂字幕' | '手动导入' | '内封字幕' | '画面识别 OCR' | '字幕缓存'

/** 已加载的字幕文件 */
export interface SubtitleFile {
  id: number
  name: string
  source: SubtitleSource
  cues: RawCue[]
  lang: LangSetting
}

/** 界面展示用：带各语言片段数量的统计 */
export interface SubtitleFileInfo extends SubtitleFile {
  stats: { ja: number; zh: number; other: number }
}

export type DisplayMode = 'show' | 'blur' | 'hide'
