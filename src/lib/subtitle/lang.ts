import type { Lang } from '../../types'

const KANA_RE = /[぀-ゟ゠-ヿㇰ-ㇿｦ-ﾟ]/g
const HAN_RE = /[㐀-䶿一-鿿豈-﫿]/g

/**
 * 只在简体中文里使用、日语里不用（日语用的是另一种字形）的常见字。
 * 用来识别“只有一两个假名（如外来语人名）的中文句子”。
 */
const SIMPLIFIED_ONLY_RE = /[这们说对时为么进动过还发开关门问间样]/

function count(re: RegExp, s: string): number {
  return s.match(re)?.length ?? 0
}

/**
 * 判断单行文本的语言。
 * - 含有假名 → 日语（除非是几乎纯中文、只夹杂个别假名）
 * - 只有汉字 → 中文（纯汉字的短日语句子会被误判，由上下文合并时容错）
 * - 其他 → other
 */
export function detectLineLang(line: string): Lang {
  const kana = count(KANA_RE, line)
  const han = count(HAN_RE, line)

  if (kana > 0) {
    if (kana <= 2 && han >= 8 && SIMPLIFIED_ONLY_RE.test(line)) return 'zh'
    return 'ja'
  }
  if (han > 0) return 'zh'
  return 'other'
}

const JA_NAME_RE = /[.\-_ [(](ja|jp|jpn|jap|japanese|日文|日语|日語|日本語)[\])]*\.[a-z0-9]+$/i
const ZH_NAME_RE =
  /[.\-_ [(](zh|zh-hans|zh-hant|zh-cn|zh-tw|chs|cht|cn|chi|chinese|中文|简体|繁体|简中|繁中)[\])]*\.[a-z0-9]+$/i

/** 从文件名判断字幕语言，例如 “xxx.ja.srt”“xxx.zh.srt”。判断不出来返回 auto */
export function guessLangFromFileName(name: string): 'auto' | 'ja' | 'zh' {
  const parts = name.split(/[\\/]/)
  const file = parts.at(-1)!
  if (JA_NAME_RE.test(file)) return 'ja'
  if (ZH_NAME_RE.test(file)) return 'zh'
  // 显式文件名标记优先，其次看字幕文件直属的语言目录。
  const folder = parts.at(-2)
  if (folder) {
    const tag = '.' + folder.replace('_', '-') + '.srt'
    if (JA_NAME_RE.test(tag)) return 'ja'
    if (ZH_NAME_RE.test(tag)) return 'zh'
  }
  return 'auto'
}

/** 是否含有汉字 */
export function hasHan(s: string): boolean {
  return count(HAN_RE, s) > 0
}
