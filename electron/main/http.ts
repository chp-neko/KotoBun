/**
 * 自定义协议用到的 HTTP 细节（纯函数，不依赖 Electron，有单元测试）。
 *   - mimeFor：按扩展名给 Content-Type
 *   - parseRange：处理视频的 Range 请求（拖进度条靠它）
 *   - safeJoin：把请求里的路径安全地拼到某个根目录下，防止 ../ 跑出去
 */
import { extname, resolve, sep } from 'node:path'

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.ico': 'image/x-icon',
  // kuromoji 的词典是 gz 文件，由它自己解压。必须当成普通二进制返回，不能带 Content-Encoding
  '.gz': 'application/octet-stream',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mkv': 'video/x-matroska',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.ogv': 'video/ogg',
  '.avi': 'video/x-msvideo',
  '.ts': 'video/mp2t',
  '.m2ts': 'video/mp2t',
  '.flv': 'video/x-flv',
  '.wmv': 'video/x-ms-wmv',
  '.mpg': 'video/mpeg',
  '.mpeg': 'video/mpeg',
}

export function mimeFor(path: string): string {
  return MIME[extname(path).toLowerCase()] ?? 'application/octet-stream'
}

export interface ByteRange {
  start: number
  /** 含 */
  end: number
}

/**
 * 解析 Range 请求头。
 *  - 没有 Range、或者格式不认识、或者是多段范围：返回 null，调用方整个文件返回（HTTP 允许这样做）
 *  - 范围合法：返回 {start, end}，end 已限制在文件末尾以内
 *  - 范围越界（起点在文件之外）：返回 'invalid'，调用方应返回 416
 */
export function parseRange(header: string | null | undefined, size: number): ByteRange | 'invalid' | null {
  if (!header || size <= 0) return null
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!m) return null // 不认识的写法（包括 "bytes=0-1,5-9" 这种多段）
  const [, a, b] = m
  if (a === '' && b === '') return null
  if (a === '') {
    // 后缀写法 bytes=-500：取最后 500 字节
    const n = Number(b)
    if (!Number.isSafeInteger(n) || n <= 0) return 'invalid'
    return { start: Math.max(0, size - n), end: size - 1 }
  }
  const start = Number(a)
  if (!Number.isSafeInteger(start) || start >= size) return 'invalid'
  let end = b === '' ? size - 1 : Number(b)
  if (!Number.isSafeInteger(end) || end < start) return 'invalid'
  end = Math.min(end, size - 1)
  return { start, end }
}

/**
 * 把 URL 里的路径拼到 root 下面。
 * 拒绝：空段、.、..、反斜杠、盘符、空字符、解码后仍含 ../ 的写法。
 * 返回 null 表示不安全。
 */
export function safeJoin(root: string, urlPath: string): string | null {
  let segments: string[]
  try {
    segments = urlPath
      .split('/')
      .filter((s, i, arr) => !(s === '' && (i === 0 || i === arr.length - 1))) // 去掉开头和结尾的斜杠
      .map((s) => decodeURIComponent(s))
  } catch {
    return null // 百分号编码坏了
  }
  if (segments.length === 0) return null
  for (const s of segments) {
    if (s === '' || s === '.' || s === '..' || /[\\\0:]/.test(s)) return null
  }
  const base = resolve(root)
  const full = resolve(base, ...segments)
  return full.startsWith(base + sep) ? full : null
}
