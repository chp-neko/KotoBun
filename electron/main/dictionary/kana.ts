/** 假名转换。词典里读音大多是平假名，字幕里的词可能是片假名，查词前统一一下。 */

export function toHiragana(s: string): string {
  return s.replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60))
}

export function toKatakana(s: string): string {
  return s.replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60))
}

/** 整个词都是假名（含长音符号、中点） */
export function isKanaOnly(s: string): boolean {
  return s.length > 0 && /^[ぁ-ゖァ-ヺー・ヽヾゝゞ]+$/.test(s)
}
