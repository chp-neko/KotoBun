/**
 * 自定义协议。
 *
 *  app://renderer/…            打包后的界面文件。页面不能用 file:// 来源（那样 fetch 读词典会被浏览器拒绝），
 *                              所以用自己的协议提供，顺便能给每个响应加上安全响应头。
 *  subtrainer-media://<编号>/… 词典里的图片。只读对应词典自己的目录。
 *  subtrainer-video://v/<编号> 视频。只认登记过的编号，支持 Range（拖进度条）。
 *
 * 协议必须在 app ready 之前声明权限（registerSchemes），ready 之后再注册处理器（registerHandlers）。
 */
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { protocol } from 'electron'
import { mimeFor, parseRange, safeJoin } from './http'
import { APP_HOST, APP_SCHEME } from './security'
import { MEDIA_SCHEME } from './dictionary/structured'
import { VIDEO_HOST, VIDEO_SCHEME, type VideoRegistry } from './video'

/** 界面的内容安全策略：只允许加载自己的脚本，禁止内联脚本、外部资源、插件 */
export const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  // Vue 的 :style 绑定和词典自带样式要用内联样式
  "style-src 'self' 'unsafe-inline'",
  `img-src 'self' data: blob: ${MEDIA_SCHEME}:`,
  `media-src 'self' blob: ${VIDEO_SCHEME}:`,
  "font-src 'self' data:",
  "connect-src 'self'",
  "frame-src https://player.bilibili.com",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ')

export function registerSchemes(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
    { scheme: MEDIA_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
    // stream：允许用在 <video> 上；standard + secure：保证相对地址、Range 请求行为正常
    { scheme: VIDEO_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
  ])
}

const notFound = () => new Response('Not Found', { status: 404 })
const forbidden = () => new Response('Forbidden', { status: 403 })

async function fileResponse(file: string, headers: Record<string, string>, method: string): Promise<Response> {
  let st
  try {
    st = await stat(file)
  } catch {
    return notFound()
  }
  if (!st.isFile()) return notFound()
  const h = { 'Content-Type': mimeFor(file), 'Content-Length': String(st.size), 'X-Content-Type-Options': 'nosniff', ...headers }
  if (method === 'HEAD') return new Response(null, { status: 200, headers: h })
  return new Response(Readable.toWeb(createReadStream(file)) as ReadableStream, { status: 200, headers: h })
}

export interface HandlerDeps {
  /** 打包后界面文件所在目录（out/renderer） */
  rendererRoot: string
  /** 词典图片目录 */
  mediaRoot: string
  videos: VideoRegistry
}

export function registerHandlers(deps: HandlerDeps): void {
  // ---- 界面
  protocol.handle(APP_SCHEME, async (req) => {
    const url = new URL(req.url)
    if (url.host !== APP_HOST) return forbidden()
    const rel = url.pathname === '/' ? '/index.html' : url.pathname
    const file = safeJoin(deps.rendererRoot, rel)
    if (!file) return forbidden()
    return fileResponse(file, { 'Content-Security-Policy': CSP, 'Cache-Control': 'no-cache' }, req.method)
  })

  // ---- 词典图片
  protocol.handle(MEDIA_SCHEME, async (req) => {
    const url = new URL(req.url)
    // 主机名就是词典编号，必须是纯数字
    if (!/^\d{1,9}$/.test(url.host)) return forbidden()
    const file = safeJoin(join(deps.mediaRoot, url.host), url.pathname)
    if (!file) return forbidden()
    // sandbox：就算是 svg 里夹了脚本，在这里也不会执行
    return fileResponse(file, { 'Content-Security-Policy': 'sandbox', 'Cache-Control': 'max-age=3600' }, req.method)
  })

  // ---- 视频
  protocol.handle(VIDEO_SCHEME, async (req) => {
    const url = new URL(req.url)
    if (url.host !== VIDEO_HOST) return forbidden()
    const id = url.pathname.replace(/^\//, '')
    const file = deps.videos.resolve(id)
    if (!file) return notFound()

    let size: number
    try {
      const st = await stat(file)
      if (!st.isFile()) return notFound()
      size = st.size
    } catch {
      return notFound() // 用户在播放过程中把文件移走了
    }

    // 允许应用页面用跨域方式读取视频画面，这样才能截取当前画面做封面
    const base = {
      'Content-Type': mimeFor(file),
      'Accept-Ranges': 'bytes',
      'X-Content-Type-Options': 'nosniff',
      'Access-Control-Allow-Origin': `${APP_SCHEME}://${APP_HOST}`,
    }
    const range = parseRange(req.headers.get('range'), size)
    if (range === 'invalid') return new Response(null, { status: 416, headers: { ...base, 'Content-Range': `bytes */${size}` } })
    if (req.method === 'HEAD') return new Response(null, { status: 200, headers: { ...base, 'Content-Length': String(size) } })

    const { start, end } = range ?? { start: 0, end: size - 1 }
    if (size === 0) return new Response(null, { status: 200, headers: { ...base, 'Content-Length': '0' } })
    const body = Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream
    return new Response(body, {
      status: range ? 206 : 200,
      headers: {
        ...base,
        'Content-Length': String(end - start + 1),
        ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}),
      },
    })
  })
}
