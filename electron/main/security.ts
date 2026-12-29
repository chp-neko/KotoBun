/**
 * 安全检查（纯函数，不依赖 Electron，有单元测试）。
 * 主进程的一切对外能力——读文件、打开链接、导入词典——入口都要先过这里。
 */
import { isAbsolute, extname } from 'node:path'

/** 打包后界面用的自定义协议和主机名 */
export const APP_SCHEME = 'app'
export const APP_HOST = 'renderer'
export const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`

export const VIDEO_EXTS = new Set(['.mp4', '.m4v', '.mkv', '.webm', '.mov', '.avi', '.ogv', '.ts', '.m2ts', '.flv', '.wmv', '.mpg', '.mpeg'])

/**
 * 请求是不是来自我们自己的界面。
 * 打包后是 app://renderer；开发时是 vite 开发服务器的地址。
 * 其他任何页面（比如将来误打开的外部网页）都不能调用我们的接口。
 */
export function isTrustedUrl(url: string | undefined, devUrl: string | undefined): boolean {
  if (!url) return false
  try {
    const u = new URL(url)
    if (u.protocol === `${APP_SCHEME}:` && u.host === APP_HOST) return true
    if (devUrl) {
      const d = new URL(devUrl)
      return u.origin === d.origin
    }
  } catch {
    /* 地址坏了就当不可信 */
  }
  return false
}

/** 只允许用系统浏览器打开 http(s) 链接。file:、javascript:、自定义协议一律拒绝 */
export function isAllowedExternalUrl(url: unknown): url is string {
  if (typeof url !== 'string' || url.length === 0 || url.length > 2000) return false
  try {
    const u = new URL(url)
    return (u.protocol === 'https:' || u.protocol === 'http:') && u.hostname !== '' && !u.username && !u.password
  } catch {
    return false
  }
}

function hasExt(p: unknown, exts: Set<string>): p is string {
  return typeof p === 'string' && p.length > 0 && p.length < 1024 && !p.includes('\0') && isAbsolute(p) && exts.has(extname(p).toLowerCase())
}

export const isZipPath = (p: unknown): p is string => hasExt(p, new Set(['.zip']))
export const isVideoPath = (p: unknown): p is string => hasExt(p, VIDEO_EXTS)

export function isPositiveInt(n: unknown): n is number {
  return typeof n === 'number' && Number.isSafeInteger(n) && n > 0
}

/** 查词请求里的字符串：必须是字符串，并且不能长得离谱 */
export function cleanQueryString(v: unknown, max = 100): string | null {
  if (typeof v !== 'string') return null
  const s = v.trim()
  return s.length <= max ? s : null
}
