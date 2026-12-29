// Only published Windows releases from the configured public repository are eligible.
const base = '/windows/'
const version = '(?:0|[1-9]\\d{0,8})'
const number = [version, version, version].join('\\.')
const tagPattern = new RegExp('^v(' + number + ')$')
const archivePattern = new RegExp('^KotoBun-(' + number + ')-win-x64\\.zip$')
const deltaPattern = new RegExp('^KotoBun-(' + number + ')-from-(' + number + ')-win-x64\\.delta\\.zip$')
const noStore = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }
const maxBytes = 2 ** 31
const fail = (status, text) => new Response(text, { status, headers: noStore })

function compare(a, b) {
  const x = a.split('.').map(Number), y = b.split('.').map(Number)
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]
}

export function newest(releases) {
  if (!Array.isArray(releases)) throw Error('Invalid release list')
  let selected
  for (const release of releases) {
    const v = tagPattern.exec(release.tag_name)?.[1]
    if (!v || release.draft || !Array.isArray(release.assets)) continue
    const file = 'KotoBun-' + v + '-win-x64.zip'
    const asset = name => release.assets.find(x => x.name === name && x.state === 'uploaded')
    const manifest = asset('latest.json'), zip = asset(file)
    // Both files must finish uploading before this release can supersede the previous one.
    if (!manifest || !Number.isSafeInteger(manifest.size) || manifest.size < 1 || manifest.size > 32768 ||
        !zip || !Number.isSafeInteger(zip.size) || zip.size < 1 || zip.size > maxBytes) continue
    if (!selected || compare(v, selected.version) > 0) {
      const deltas = release.assets.filter(x => x.state === 'uploaded' && deltaPattern.test(x.name))
      selected = { version: v, file, bytes: zip.size, digest: zip.digest, deltas }
    }
  }
  return selected
}

function releaseUrl(repo, version, filename) {
  return 'https://github.com/' + repo + '/releases/download/v' + version + '/' + filename
}

// Public downloads only. No incoming cookies, auth, query or redirect destinations are forwarded.
async function asset(repo, v, filename, request, signal) {
  let url = new URL(releaseUrl(repo, v, filename))
  for (let hop = 0; hop <= 3; hop++) {
    const res = await request(url.href, { redirect: 'manual', signal,
      headers: { 'User-Agent': 'KotoBun-Updater', 'Accept-Encoding': 'identity' } })
    if (res.status === 200 && res.body) return res
    await res.body?.cancel()
    const location = res.headers.get('location')
    if (res.status === 404) return null
    if (![301,302,303,307,308].includes(res.status) || !location) throw Error('Asset unavailable')
    url = new URL(location, url)
    if (url.protocol !== 'https:' || url.username || url.password || url.port ||
        !['release-assets.githubusercontent.com', 'objects.githubusercontent.com'].includes(url.hostname)) {
      throw Error('Unexpected release host')
    }
  }
  throw Error('Too many redirects')
}

function checkDeltas(entry, deltas = []) {
  if (!Array.isArray(deltas) || deltas.length > 3) throw Error('Invalid delta list')
  const seen = new Set()
  for (const delta of deltas) {
    const match = typeof delta?.file === 'string' && deltaPattern.exec(delta.file)
    if (!match || match[1] !== entry.version || match[2] !== delta.from ||
        compare(delta.from, entry.version) >= 0 || seen.has(delta.from)) throw Error('Invalid delta version')
    const uploaded = entry.deltas.find(item => item.name === delta.file)
    if (!uploaded || !Number.isSafeInteger(delta.bytes) || delta.bytes < 1 || delta.bytes >= entry.bytes ||
        uploaded.size !== delta.bytes || typeof delta.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(delta.sha256) ||
        (uploaded.digest && uploaded.digest !== 'sha256:' + delta.sha256)) throw Error('Delta mismatch')
    seen.add(delta.from)
  }
}

async function latest(repo, request, download) {
  const signal = AbortSignal.timeout(12000)
  const res = await request('https://api.github.com/repos/' + repo + '/releases?per_page=30', {
    redirect: 'manual', signal,
    headers: { 'User-Agent': 'KotoBun-Updater', Accept: 'application/vnd.github+json' },
    cf: { cacheEverything: true, cacheTtlByStatus: { '200': 120, '400-599': -1 } },
  })
  if (res.status !== 200) return fail(502, 'Release list unavailable: ' + res.status + (res.headers.get('x-ratelimit-remaining') === '0' ? ' (rate limit)' : ''))
  const entry = newest(await res.json())
  if (!entry) return download ? fail(404, 'No Windows release available') : new Response(null, {status: 204, headers: noStore})
  const source = await asset(repo, entry.version, 'latest.json', request, signal)
  if (!source) throw Error('Missing manifest')
  const bytes = await source.arrayBuffer()
  if (bytes.byteLength > 32768) throw Error('Oversized manifest')
  const { payload, signature } = JSON.parse(new TextDecoder().decode(bytes))
  const data = JSON.parse(payload)
  // Pass through the original signed bytes. The desktop app verifies the publisher signature.
  if (typeof signature !== 'string' || !signature || data.schema !== 1 || data.product !== 'KotoBun' ||
      data.platform !== 'win-x64' || data.version !== entry.version || entry.file !== data.file ||
      entry.bytes !== data.bytes || !/^[a-f0-9]{64}$/.test(data.sha256) ||
      (entry.digest && entry.digest !== 'sha256:' + data.sha256)) throw Error('Release mismatch')
  checkDeltas(entry, data.deltas)
  if (download) {
    // Keep the bookmark stable, but let GitHub serve the named full ZIP and support range requests.
    return new Response(null, {status: 302, headers: {
      ...noStore, Location: releaseUrl(repo, entry.version, entry.file),
    }})
  }
  return new Response(bytes, {headers: {...noStore, 'Content-Type': 'application/json; charset=utf-8'}})
}

export async function handle(request, env, upstream = fetch) {
  const { pathname, search } = new URL(request.url)
  const download = pathname === base + 'download'
  if (request.method !== 'GET' && !(download && request.method === 'HEAD')) return fail(405, 'Method not allowed')
  if (!pathname.startsWith(base) || search) return fail(404, 'Not found')
  const repo = env.RELEASE_REPO
  if (!/^[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+$/.test(repo)) return fail(503, 'Not configured')
  const file = pathname.slice(base.length)
  try {
    if (download || file === 'latest.json') return await latest(repo, upstream, download)
    const delta = deltaPattern.exec(file)
    const v = delta?.[1] ?? archivePattern.exec(file)?.[1]
    if (!v || (delta && compare(delta[2], v) >= 0)) return fail(404, 'Not found')
    // Resolve by immutable tag so a new publication cannot change an in-progress update.
    const source = await asset(repo, v, file, upstream, request.signal)
    if (!source) return fail(404, 'Release not found')
    const size = source.headers.get('content-length')
    if (size && (!/^\d+$/.test(size) || +size > maxBytes || +size < 1)) {
      await source.body.cancel()
      return fail(502, 'Unexpected package size')
    }
    const headers = { ...noStore, 'Content-Type': 'application/zip',
      'Content-Disposition': 'attachment; filename="' + file + '"' }
    if (size) headers['Content-Length'] = size
    // Stream the response. A release is larger than the Worker memory limit.
    return new Response(source.body, { headers })
  } catch (err) {
    return fail(502, 'Update source unavailable: ' + err.name)
  }
}

export default { fetch(request, env) { return handle(request, env) } }
