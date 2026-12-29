import { createReadStream, existsSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Plugin } from 'vite'

/**
 * kuromoji 的词典是 .gz 文件，由 kuromoji 自己在浏览器里解压。
 * 但 Vite 的开发/预览服务器会给 .gz 文件加上 `Content-Encoding: gzip`，
 * 浏览器就会先自动解压一遍，kuromoji 再解压就报 "invalid gzip data"。
 * 这里把 /dict/*.gz 当作普通二进制文件原样返回。
 *
 * 桌面版打包后由自定义协议（electron/main/protocols.ts）提供同样的行为；
 * 部署到网页服务器时同理：不要给 /dict/ 下的 .gz 文件加 Content-Encoding。
 */
export function serveDictAsBinary(): Plugin {
  const makeHandler = (dir: () => string) => (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const url = (req.url ?? '').split('?')[0]
    if (!url.startsWith('/dict/') || !url.endsWith('.gz') || url.includes('..')) return next()
    const file = resolve(dir(), '.' + url)
    if (!existsSync(file)) return next()
    res.setHeader('Content-Type', 'application/octet-stream')
    res.setHeader('Content-Length', statSync(file).size)
    res.setHeader('Cache-Control', 'no-cache')
    createReadStream(file).pipe(res)
  }

  return {
    name: 'serve-dict-as-binary',
    configureServer(server) {
      server.middlewares.use(makeHandler(() => resolve(server.config.root, 'public')))
    },
    configurePreviewServer(server) {
      server.middlewares.use(makeHandler(() => resolve(server.config.root, server.config.build.outDir)))
    },
  }
}
