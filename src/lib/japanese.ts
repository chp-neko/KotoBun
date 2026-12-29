import { hasHan } from './subtitle/lang'

// --------------------------------------------------------------- 假名工具

/** 片假名 → 平假名 */
export function toHiragana(s: string): string {
  return s.replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60))
}

const isHiragana = (c: string) => /[ぁ-ゖ]/.test(c)

export interface RubyPart {
  text: string
  /** 只有汉字部分才有读音 */
  ruby?: string
}

/**
 * 把“带送假名的词”拆开，让读音只标在汉字上。
 *   食べ + たべ     → [食(た), べ]
 *   お願い + おねがい → [お, 願(ねが), い]
 *   今日 + きょう    → [今日(きょう)]
 */
export function splitRuby(surface: string, readingHira: string): RubyPart[] {
  if (!readingHira || !hasHan(surface)) return [{ text: surface }]

  const chars = Array.from(surface)
  const reading = Array.from(readingHira)

  // 去掉开头相同的平假名
  let head = ''
  while (chars.length > 1 && reading.length > 1 && isHiragana(chars[0]) && chars[0] === reading[0]) {
    head += chars.shift()!
    reading.shift()
  }
  // 去掉结尾相同的平假名（送假名）
  let tail = ''
  while (
    chars.length > 1 &&
    reading.length > 1 &&
    isHiragana(chars[chars.length - 1]) &&
    chars[chars.length - 1] === reading[reading.length - 1]
  ) {
    tail = chars.pop()! + tail
    reading.pop()
  }

  const core = chars.join('')
  const parts: RubyPart[] = []
  if (head) parts.push({ text: head })
  if (hasHan(core)) parts.push({ text: core, ruby: reading.join('') })
  else parts.push({ text: core })
  if (tail) parts.push({ text: tail })
  return parts
}

// ------------------------------------------------------------------- 分词

export interface Token {
  surface: string
  /** 基本形（辞书形），用于查词；未知时等于 surface */
  base: string
  /** 平假名读音，没有则为空串 */
  reading: string
  pos: string
  /** 是否可点击查词（助词、符号等也允许点击，仅排除空白和标点） */
  clickable: boolean
  ruby: RubyPart[]
}

const PUNCT_RE = /^[\s\p{P}\p{S}]+$/u

interface KuromojiToken {
  surface_form: string
  basic_form?: string
  reading?: string
  pos?: string
}

/** 把 kuromoji 的输出转成 Token，纯函数，便于测试 */
export function buildTokens(raw: KuromojiToken[]): Token[] {
  return raw.map((t) => {
    const surface = t.surface_form
    const basic = t.basic_form && t.basic_form !== '*' ? t.basic_form : surface
    const reading = t.reading && t.reading !== '*' ? toHiragana(t.reading) : ''
    const punct = PUNCT_RE.test(surface)
    return {
      surface,
      base: basic,
      reading: hasHan(surface) ? reading : '',
      pos: t.pos ?? '',
      clickable: !punct,
      ruby: hasHan(surface) && reading ? splitRuby(surface, reading) : [{ text: surface }],
    }
  })
}

export interface Tokenizer {
  tokenize(text: string): Token[]
}

/** 加载 kuromoji 分词器（词典约 17MB，首次加载需要几秒） */
export async function loadTokenizer(dicPath: string): Promise<Tokenizer> {
  // kuromoji 是 CommonJS 包，不同打包环境下导出可能挂在 default 上，两种都兼容
  type Lib = typeof import('@sglkc/kuromoji')
  const mod = (await import('@sglkc/kuromoji')) as unknown as Lib & { default?: Lib }
  const lib = mod.default ?? mod

  return new Promise((resolve, reject) => {
    lib.builder({ dicPath }).build((err, tk) => {
      if (err) return reject(err)
      resolve({
        tokenize: (text: string) => buildTokens(tk.tokenize(text)),
      })
    })
  })
}
