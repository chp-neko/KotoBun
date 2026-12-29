import { createHash, verify } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { DeltaRelease, Release, UpdateOffer } from '../shared/update'

export function updateFeed(value: string) {
  if (!value) return ''
  let url: URL
  try { url = new URL(value) } catch { throw Error('请输入完整的 HTTPS 更新清单地址') }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
      url.pathname.endsWith('/') || value.length > 2048) throw Error('请使用不含登录信息或参数的 HTTPS 更新清单地址')
  return url.href
}
function versionParts(version: string) {
  if (typeof version !== 'string' || !/^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/.test(version)) {
    throw Error('版本号无效')
  }
  return version.split('.').map(Number)
}
function isUpgrade(from: string, to: string) {
  const before = versionParts(from)
  const after = versionParts(to)
  const changed = before.findIndex((v, i) => after[i] !== v)
  return changed >= 0 && after[changed] > before[changed]
}

export function checkManifest(text: string, key: string, current: string): Release | null {
  if (Buffer.byteLength(text) > 32 * 1024) throw Error('更新清单过大')
  let envelope
  try { envelope = JSON.parse(text) } catch { throw Error('无法读取更新清单') }
  const { payload, signature } = envelope ?? {}
  if (typeof payload !== 'string' || typeof signature !== 'string' ||
      !verify(null, Buffer.from(payload), key, Buffer.from(signature, 'base64'))) throw Error('更新签名无效，已停止更新')
  const r = JSON.parse(payload)
  if (r?.schema !== 1 || r.product !== 'KotoBun' || r.platform !== 'win-x64' ||
      r.file !== 'KotoBun-' + r.version + '-win-x64.zip' ||
      typeof r.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(r.sha256) ||
      !Number.isSafeInteger(r.bytes) || r.bytes <= 0 || r.bytes > 2 ** 31 ||
      typeof r.notes !== 'string' || r.notes.length > 2000) throw Error('更新清单与当前应用不匹配')
  if (r.deltas !== undefined) {
    if (!Array.isArray(r.deltas) || r.deltas.length > 3) throw Error('增量更新清单无效')
    const origins = new Set<string>()
    for (const item of r.deltas) {
      const delta = item as Partial<DeltaRelease> | null
      if (!delta || typeof delta.from !== 'string' || !isUpgrade(delta.from, r.version) ||
          delta.file !== 'KotoBun-' + r.version + '-from-' + delta.from + '-win-x64.delta.zip' ||
          origins.has(delta.from) || typeof delta.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(delta.sha256) ||
          typeof delta.bytes !== 'number' || !Number.isSafeInteger(delta.bytes) ||
          delta.bytes <= 0 || delta.bytes >= r.bytes) throw Error('增量更新清单无效')
      origins.add(delta.from)
    }
  }
  return isUpgrade(current, r.version) ? r : null
}

// Only offer a signed patch for the installed version. Offline updates use the complete ZIP.
export function selectUpdate(release: Release, current: string, local: boolean): UpdateOffer {
  const { deltas, ...full } = release
  const delta = local ? undefined : deltas?.find(item => item.from === current && item.bytes < full.bytes)
  return { ...full, delta }
}

type FetchUpdate = (url: string, init: RequestInit) => Promise<Response>

async function remote(url: URL, signal: AbortSignal, request: FetchUpdate) {
  return request(url.href, { signal, redirect: 'error', credentials: 'omit', cache: 'no-store' })
}
function body(response: Response) {
  if (response.status !== 200 || !response.body) throw Error('更新服务器返回 ' + response.status)
  return Readable.fromWeb(response.body as import('node:stream/web').ReadableStream<Uint8Array>)
}
export async function getManifest(url: string, request: FetchUpdate = fetch) {
  const response = await remote(new URL(updateFeed(url)), AbortSignal.timeout(15000), request)
  // A working channel may have no published Windows release yet.
  if (response.status === 204) return null
  const stream = body(response)
  let size = 0
  const parts: Uint8Array[] = []
  for await (const chunk of stream) {
    size += chunk.length
    if (size > 32768) throw Error('更新清单过大')
    parts.push(chunk)
  }
  return Buffer.concat(parts).toString('utf8')
}
export async function transfer(source: URL | string, release: Pick<Release, 'bytes' | 'sha256'>, dest: string,
  signal: AbortSignal, progress: (n: number) => void, request: FetchUpdate = fetch) {
  const src = typeof source === 'string' ? createReadStream(source) : body(await remote(source, signal, request))
  const hash = createHash('sha256')
  let n = 0, last = 0
  const meter = new Transform({
    transform(chunk, _, done) {
      n += chunk.length
      if (n > release.bytes) return done(Error('更新包大小超出预期'))
      hash.update(chunk)
      if (Date.now() - last >= 100 || n === release.bytes) {
        progress(n)
        last = Date.now()
      }
      done(null, chunk)
    },
  })
  await pipeline(src, meter, createWriteStream(dest, { flags: 'wx' }), { signal })
  if (n !== release.bytes || hash.digest('hex') !== release.sha256) throw Error('更新包校验失败，请重新下载')
}
