/**
 * 读取文本文件并自动判断编码。
 * 中日字幕常见编码：UTF-8、GBK（简体中文）、Shift_JIS（日文）、Big5（繁体中文）。
 */
export async function readTextFile(file: File): Promise<string> {
  const buf = await file.arrayBuffer()
  return decodeText(new Uint8Array(buf))
}

export function decodeText(bytes: Uint8Array): string {
  // BOM 优先
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes)
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes)

  // UTF-8 严格模式：不是合法 UTF-8 会抛错
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    // 继续尝试其他编码
  }

  // 依次尝试，选“乱码最少”的结果
  const candidates = ['gb18030', 'shift_jis', 'big5']
  let best = ''
  let bestScore = Infinity
  for (const enc of candidates) {
    try {
      const text = new TextDecoder(enc).decode(bytes)
      const score = (text.match(/�/g)?.length ?? 0) + penaltyForRareChars(text)
      if (score < bestScore) {
        bestScore = score
        best = text
      }
    } catch {
      // 浏览器不支持该编码，跳过
    }
  }
  return best || new TextDecoder('utf-8').decode(bytes)
}

/**
 * 用错误的编码解码时，常出现大量生僻字和私用区字符。
 * 统计这类字符作为“像不像乱码”的粗略评分。
 */
function penaltyForRareChars(text: string): number {
  let n = 0
  for (const ch of text) {
    const c = ch.codePointAt(0)!
    const isPrivate = c >= 0xe000 && c <= 0xf8ff
    const isRareCjk = c >= 0x3400 && c <= 0x4dbf // CJK 扩展 A
    const isHalfKana = c >= 0xff61 && c <= 0xff9f // 半角片假名
    if (isPrivate || isRareCjk || isHalfKana) n++
  }
  return n
}
