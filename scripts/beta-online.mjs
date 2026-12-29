import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'

const maxManifest = 32768
const numeric = /^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/
const mediaHosts = ['release-assets.githubusercontent.com', 'objects.githubusercontent.com']
const redirect = [301, 302, 303, 307, 308]
class InvalidRelease extends Error {}
class Pending extends Error {}

// On Windows Node's fetch may bypass the system proxy. Use the built-in .NET
// client, with redirects and cookies disabled. Pass the URL on stdin, never in
// a command line or log. Only a small JSON header precedes the raw body stream.
const windowsGet = [
  '$ErrorActionPreference = "Stop"',
  'Add-Type -AssemblyName System.Net.Http',
  '$handler = New-Object System.Net.Http.HttpClientHandler',
  '$handler.AllowAutoRedirect = $false',
  '$handler.UseCookies = $false',
  '$client = [System.Net.Http.HttpClient]::new($handler)',
  '$client.DefaultRequestHeaders.UserAgent.ParseAdd("KotoBun-Release")',
  '$client.DefaultRequestHeaders.AcceptEncoding.ParseAdd("identity")',
  '$url = [Console]::ReadLine()',
  '$response = $client.GetAsync($url,[System.Net.Http.HttpCompletionOption]::ResponseHeadersRead).GetAwaiter().GetResult()',
  '$header = @{status=[int]$response.StatusCode; location=[string]$response.Headers.Location; size=$response.Content.Headers.ContentLength}',
  '$output = [Console]::OpenStandardOutput()',
  '$line = [Text.Encoding]::UTF8.GetBytes(($header | ConvertTo-Json -Compress) + [char]10)',
  '$output.Write($line, 0, $line.Length)',
  '$output.Flush()',
  'if ($response.StatusCode -eq 200) { $response.Content.ReadAsStreamAsync().GetAwaiter().GetResult().CopyTo($output) }',
  '$output.Flush()',
].join('\n')

async function windowsRequest(url, { signal }) {
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', windowsGet], {
    windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], signal,
  })
  const exited = new Promise(resolve => {
    child.once('error', () => resolve(false))
    child.once('close', code => resolve(code === 0))
  })
  child.stdin.on('error', () => {}) // A launch failure is handled via stdout/exit.
  child.stdin.end(url + '\n')
  const chunks = child.stdout[Symbol.asyncIterator]()
  const cancel = () => { child.stdout.destroy(); child.kill() }
  try {
    let prefix = Buffer.alloc(0)
    while (true) {
      const { value, done } = await chunks.next()
      if (done) throw Error('Missing response')
      const end = value.indexOf(10)
      prefix = Buffer.concat([prefix, end < 0 ? value : value.subarray(0, end)])
      if (prefix.length > 32768) throw Error('Invalid header')
      if (end < 0) continue
      const { status, location, size } = JSON.parse(prefix)
      const headers = new Headers()
      if (location) headers.set('location', location)
      if (size != null) headers.set('content-length', String(size))
      const body = {
        cancel,
        async *[Symbol.asyncIterator]() {
          try {
            if (end + 1 < value.length) yield value.subarray(end + 1)
            yield* chunks
            if (!await exited) throw Error('Incomplete download')
          } finally { cancel() }
        },
      }
      return { status, headers, body }
    }
  } catch (err) { cancel(); throw err }
}

function parseManifest(bytes) {
  try {
    if (bytes.length > maxManifest) throw Error()
    const { payload, signature } = JSON.parse(bytes)
    if (typeof signature !== 'string' || !signature || typeof payload !== 'string') throw Error()
    const data = JSON.parse(payload)
    if (typeof data.version !== 'string' || !numeric.test(data.version)) throw Error()
    return { payload, signature, data }
  } catch { throw new InvalidRelease('更新清单格式错误或超过 32 KiB') }
}

function compareVersion(found, expected) {
  const x = found.split('.').map(Number), y = expected.split('.').map(Number)
  const order = x[0] - y[0] || x[1] - y[1] || x[2] - y[2]
  if (order > 0) throw new InvalidRelease('线上已有更新版本 ' + found + '，目标版本为 ' + expected)
  if (order < 0) throw new Pending('线上仍为 ' + found + '，等待 ' + expected)
}

async function readResponse(request, url, signal, consume) {
  try {
    const res = await request(url, {
      signal, redirect: 'manual', credentials: 'omit',
      headers: { 'User-Agent': 'KotoBun-Release', 'Accept-Encoding': 'identity' },
    })
    try { return await consume(res) }
    finally { await res.body?.cancel() }
  } catch (err) {
    if (err instanceof InvalidRelease || err instanceof Pending) throw err
    // Network errors can include a temporary signed URL. Never propagate those.
    throw new Pending(signal.aborted ? '请求超时' : '网络连接失败或传输中断')
  }
}

function expectStatus(res, status) {
  if (res.status === status) return
  const message = 'HTTP ' + res.status
  if ([204, 404, 408, 429].includes(res.status) || res.status >= 500) throw new Pending(message)
  throw new InvalidRelease(message)
}

async function readManifest(res) {
  expectStatus(res, 200)
  const chunks = []
  let size = 0
  for await (const chunk of res.body) {
    size += chunk.length
    if (size > maxManifest) throw new InvalidRelease('线上清单超过 32 KiB')
    chunks.push(chunk)
  }
  return parseManifest(Buffer.concat(chunks))
}

async function checkFile(res, file, probe, log) {
  expectStatus(res, 200)
  const size = res.headers.get('content-length')
  if (size != null && size !== String(file.bytes)) throw new InvalidRelease('Content-Length 与签名清单不符')
  const hash = createHash('sha256')
  let bytes = 0
  let reportAt = 64 * 1024 * 1024
  let header = Buffer.alloc(0)
  for await (const chunk of res.body) {
    bytes += chunk.length
    if (bytes > file.bytes) throw new InvalidRelease('下载包过大')
    if (probe) {
      header = Buffer.concat([header, chunk.subarray(0, 4 - header.length)])
      if (header.length < 4) continue
      if (header.readUInt32LE() !== 0x04034b50) throw new InvalidRelease('应用更新通道没有返回 ZIP 文件头')
      return
    }
    hash.update(chunk)
    if (bytes >= reportAt) {
      log(file.file + ' 已下载 ' + Math.floor(bytes / 1048576) + ' MiB（' + Math.floor(bytes / file.bytes * 100) + '%）')
      reportAt = bytes + 64 * 1024 * 1024
    }
  }
  if (probe || bytes !== file.bytes) throw new InvalidRelease('下载包不完整')
  if (hash.digest('hex') !== file.sha256) throw new InvalidRelease('SHA-256 与签名清单不符')
}

async function downloadGithub(request, url, signal, file, log) {
  for (let hop = 0; hop <= 3; hop++) {
    const next = await readResponse(request, url, signal, async res => {
      if (!redirect.includes(res.status)) return checkFile(res, file, false, log)
      const location = res.headers.get('location')
      if (!location || !URL.canParse(location, url)) throw new InvalidRelease('GitHub 下载跳转无效')
      const dest = new URL(location, url)
      if (dest.protocol !== 'https:' || dest.username || dest.password || dest.port ||
          !mediaHosts.includes(dest.hostname)) throw new InvalidRelease('GitHub 下载跳转到了非预期地址')
      return dest.href
    })
    if (!next) return
    url = next
  }
  throw new InvalidRelease('GitHub 下载跳转次数过多')
}

// The caller has already authenticated the local envelope and package hashes.
export async function verifyOnline({
  feed, repo, manifest, log = console.log,
  request = process.platform === 'win32' ? windowsRequest : fetch,
  waitMs = 180000, pollMs = 10000, downloadMs = 900000,
}) {
  const local = parseManifest(manifest)
  const { data } = local
  const url = new URL(feed)
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
      url.pathname !== '/windows/latest.json' || !/^[\w-]+\/[\w-]+$/.test(repo)) {
    throw new InvalidRelease('请检查更新地址与 GitHub 仓库名')
  }
  const download = new URL('download', url).href
  const base = 'https://github.com/' + repo + '/releases/download/v'
  const github = base + data.version + '/' + data.file
  const deadline = Date.now() + waitMs

  async function retry(label, job, poll = false) {
    for (let n = 1; ; n++) {
      try {
        const ms = poll ? Math.min(30000, Math.max(1, deadline - Date.now())) : downloadMs
        return await job(AbortSignal.timeout(ms))
      } catch (err) {
        if (!(err instanceof Pending)) throw Error(label + '校验失败，' + err.message)
        const delay = poll ? Math.min(pollMs, deadline - Date.now()) : 3000
        if (delay <= 0 || (!poll && n >= 2)) {
          throw Error(label + (poll ? '等待更新服务超时，' : '重试失败，') + err.message)
        }
        log(label + '，' + err.message + '，' + Math.ceil(delay / 1000) + ' 秒后重试')
        await sleep(delay)
      }
    }
  }

  await retry('线上清单', async signal => {
    const remote = await readResponse(request, url.href, signal, readManifest)
    compareVersion(remote.data.version, data.version)
    if (remote.payload !== local.payload || remote.signature !== local.signature) {
      throw new InvalidRelease('同版本的 payload 或签名与本地不一致')
    }
  }, true)

  await retry('永久下载链接', signal => readResponse(request, download, signal, res => {
    expectStatus(res, 302)
    const location = res.headers.get('location')
    if (location === github) return
    if (location?.startsWith(base)) {
      const version = location.slice(base.length).split('/')[0]
      if (numeric.test(version)) compareVersion(version, data.version)
    }
    throw new InvalidRelease('没有指向目标版本的 GitHub 完整包')
  }), true)

  log('线上清单与永久下载链接正确，正在校验完整包 ' + data.file)
  await retry('GitHub 完整包', signal => downloadGithub(request, github, signal, data, log))
  log('GitHub 完整包大小和 SHA-256 正确')
  // The Worker streams the same full ZIP. Check the actual first bytes there
  // without transferring another full archive, then hash every delta in full.
  for (const file of [data, ...(data.deltas ?? [])]) {
    const source = new URL(file.file, url)
    if (source.origin !== url.origin || source.pathname !== '/windows/' + file.file) {
      throw new InvalidRelease('更新包路径错误')
    }
    await retry(file.file, signal => readResponse(request, source.href, signal,
      res => checkFile(res, file, file === data, log)))
    log(file === data ? '应用更新通道的完整包可读' : '增量包大小和 SHA-256 正确 ' + file.file)
  }
  return { version: data.version, download, github, bytes: data.bytes, deltas: data.deltas?.length ?? 0 }
}
