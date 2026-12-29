import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { verifyOnline } from '../scripts/beta-online.mjs'

const feed = 'https://updates.test/windows/latest.json'
const download = new URL('download', feed).href
const repo = 'owner/test'
const version = '0.2.12'
const archive = Buffer.from('PK\x03\x04full ZIP archive')
const patch = Buffer.from('PK\x03\x04patch')
const file = (name, bytes) => ({
  file: name, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
})
const delta = { ...file('KotoBun-0.2.12-from-0.2.11-win-x64.delta.zip', patch), from: '0.2.11' }
const payload = { version, ...file('KotoBun-0.2.12-win-x64.zip', archive), deltas: [delta] }
const envelope = (data = payload, signature = 'sample') => JSON.stringify({ payload: JSON.stringify(data), signature })
const manifest = Buffer.from(envelope())
const github = 'https://github.com/owner/test/releases/download/v0.2.12/' + payload.file
const media = 'https://release-assets.githubusercontent.com/sample?query=temporary'
const full = new URL(payload.file, feed).href
const diff = new URL(delta.file, feed).href
const redirect = location => new Response(null, { status: 302, headers: { location } })
const routes = {
  [feed]: () => new Response(manifest),
  [download]: () => redirect(github),
  [github]: () => redirect(media),
  [media]: () => new Response(archive),
  [full]: () => new Response(archive),
  [diff]: () => new Response(patch),
}
function run(changes = {}, opts = {}) {
  const calls = [], logs = []
  const request = async (url, init) => {
    assert.equal(init.redirect, 'manual')
    assert.equal(init.credentials, 'omit')
    assert.ok(init.signal instanceof AbortSignal)
    calls.push(url)
    return (changes[url] ?? routes[url])()
  }
  const result = verifyOnline({ feed, repo, manifest, request, log: line => logs.push(line),
    waitMs: 1000, pollMs: 1, ...opts })
  return { calls, result, logs }
}

test('read both channels, follow GitHub CDN, stream the archive and every advertised patch', async () => {
  let cancelled = false
  const { calls, result, logs } = run({
    [media]: () => new Response(new ReadableStream({
      start(c) { c.enqueue(archive.subarray(0, 4)); c.enqueue(archive.subarray(4)); c.close() },
    })),
    [full]: () => new Response(new ReadableStream({
      start(c) { c.enqueue(archive.subarray(0, 1)); c.enqueue(archive.subarray(1, 5)) },
      cancel() { cancelled = true },
    })),
  })
  assert.deepEqual(await result, { version, github, download, bytes: archive.length, deltas: 1 })
  assert.deepEqual(calls, [feed, download, github, media, full, diff])
  assert.equal(cancelled, true)
  assert.doesNotMatch(logs.join(''), /temporary/)
})

test('retry a cached manifest or stale permanent download before verifying the package once', async () => {
  let a = 0, b = 0
  const { calls, result, logs } = run({
    [feed]: () => ++a === 1 ? new Response(null, { status: 204 }) : a === 2
      ? new Response(envelope({ version: '0.2.9' })) : routes[feed](),
    [download]: () => ++b === 1 ? redirect(github.replaceAll('0.2.12', '0.2.9')) : routes[download](),
  })
  await result
  assert.equal(calls.filter(x => x === github).length, 1)
  assert.equal(logs.filter(x => /重试/.test(x)).length, 3)
})

test('support full-only versions even if the envelope whitespace is different', async () => {
  const data = { ...payload, deltas: undefined }
  const { result, calls } = run({ [feed]: () => new Response(envelope(data)) },
    { manifest: Buffer.from(JSON.stringify(JSON.parse(envelope(data)), null, 2)) })
  assert.equal((await result).deltas, 0)
  assert.ok(!calls.includes(diff))
})

test('fail immediately on newer version, tampering, wrong destinations or oversized feed', async () => {
  for (const [url, response, pattern] of [
    [feed, new Response(envelope({ version: '0.10.0' })), /更新版本 0\.10\.0/],
    [feed, new Response(envelope(payload, 'other')), /签名/],
    [feed, new Response(envelope({ ...payload, notes: 'changed' })), /payload/],
    [feed, new Response(Buffer.alloc(32769)), /32 KiB/],
    [feed, redirect(media), /HTTP 302/],
    [download, redirect(github.replace('owner', 'wrong')), /目标版本/],
    [github, redirect('https://other.test/sample?query=temporary'), /非预期地址/],
    [github, redirect(media.replace('https', 'http')), /非预期地址/],
    [media, redirect(media), /次数过多/],
  ]) {
    const { result, calls, logs } = run({ [url]: () => response })
    await assert.rejects(result, pattern)
    assert.equal(calls.at(-1), url)
    assert.doesNotMatch(logs.join(''), /temporary|重试/)
  }
})

test('reject corrupt, incomplete or oversized packages and unreadable application channel', async () => {
  for (const [url, response, pattern] of [
    [media, new Response(Buffer.alloc(archive.length)), /SHA-256/],
    [media, new Response(archive.subarray(1)), /不完整/],
    [media, new Response(Buffer.alloc(archive.length + 1)), /过大/],
    [full, new Response(archive, { headers: { 'Content-Length': '123' } }), /Content-Length/],
    [full, new Response('<html>'), /文件头/],
    [full, redirect(media), /HTTP 302/],
    [diff, new Response(Buffer.alloc(patch.length)), /SHA-256/],
    [diff, new Response(patch.subarray(1)), /不完整/],
  ]) {
    await assert.rejects(run({ [url]: () => response }).result, pattern)
  }
})

test('timeout reports the stale version and hides network error query strings', async () => {
  await assert.rejects(run({ [feed]: () => new Response(envelope({ version: '0.2.11' })) },
    { waitMs: 0 }).result, /超时.*0\.2\.11/)
  const { result, logs } = run({ [download]: () => { throw Error(media) } }, { waitMs: 0 })
  await assert.rejects(result, error => /超时/.test(error.message) && !error.message.includes('temporary'))
  assert.doesNotMatch(logs.join(''), /temporary/)
})
