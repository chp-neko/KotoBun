import { test } from 'node:test'
import assert from 'node:assert/strict'
import { handle, newest } from './worker.mjs'

const env = { RELEASE_REPO: 'example/app' }
const req = (path = 'latest.json', init) => new Request('https://example.test/windows/' + path, init)
const zip = 'KotoBun-0.2.9-win-x64.zip'
const sha256 = 'a'.repeat(64)
function release(v) {
  return { tag_name: 'v' + v, draft:false, prerelease:true, assets: [
    { name:'latest.json', size:512, state:'uploaded' },
    { name:'KotoBun-' + v + '-win-x64.zip', size:3, state:'uploaded', digest: 'sha256:' + sha256 },
  ] }
}
const sign = (patch={}) => JSON.stringify({ payload:JSON.stringify({
  schema:1, version:'0.2.9', product:'KotoBun', platform:'win-x64', file:zip, bytes:3, sha256, ...patch,
}), signature:'sample' })

test('only complete releases, including published betas, are sorted numerically', () => {
  const partial = release('0.11.0')
  partial.assets[0].state = 'open'
  const selected = newest([partial, release('0.9.0'), release('0.10.0'), {...release('2.0.0'),draft:true}, release('0.8.1-alpha')])
  assert.equal(selected.version, '0.10.0')
})
test('empty channel is distinct from an unavailable origin', async () => {
  assert.equal((await handle(req(),env,async()=>Response.json([]))).status,204)
  assert.equal((await handle(req(),env,async()=>new Response('',{status:403}))).status,502)
})
test('retains manifest bytes exactly and rejects mismatched assets', async () => {
  for (const patch of [{}, {version:'0.2.8'}, {file:'other.zip'}, {sha256:'b'.repeat(64)}, {bytes:55}]) {
    const body = sign(patch)
    const response = await handle(req(),env,async url=>url.startsWith('https://api.github.com/')
      ? Response.json([release('0.2.9')]) : new Response(body))
    if (Object.keys(patch).length) assert.equal(response.status,502)
    else {
      assert.equal(response.status,200)
      assert.equal(await response.text(),body)
      assert.equal(response.headers.get('cache-control'),'no-store')
    }
  }
})
test('downloads a fixed tag, streams it and avoids forwarding credentials or cookies', async () => {
  const input = req(zip,{headers:{cookie:'test=1',authorization:'test'}})
  const urls = []
  const result = await handle(input,env,async (url,options)=>{
    urls.push(url)
    assert.equal(options.redirect,'manual')
    assert.equal(new Headers(options.headers).has('cookie'),false)
    assert.equal(new Headers(options.headers).has('authorization'),false)
    if (urls.length===1) return Response.redirect('https://release-assets.githubusercontent.com/asset?test=1')
    return new Response('abc',{headers:{'content-length':'3','set-cookie':'test=2'}})
  })
  assert.equal(urls[0],'https://github.com/example/app/releases/download/v0.2.9/'+zip)
  assert.equal(result.headers.has('set-cookie'),false)
  assert.equal(result.headers.get('content-length'),'3')
  assert.equal(await result.text(),'abc')
})
test('no arbitrary destination, unrelated files, or external redirects', async () => {
  let calls=0
  const fetcher=async()=>{calls++;return Response.redirect('https://example.org/private')}
  for(const bad of ['other.zip','latest.json?dest=other','other/'+zip,'KotoBun-1.2.3-win-x64.zip/abc']) {
    assert.equal((await handle(req(bad),env,fetcher)).status,404)
  }
  assert.equal((await handle(req(zip,{method:'POST'}),env,fetcher)).status,405)
  assert.equal(calls,0)
  assert.equal((await handle(req(zip),env,fetcher)).status,502)
  assert.equal(calls,1)
})

const delta = { from:'0.2.11', file:'KotoBun-0.2.12-from-0.2.11-win-x64.delta.zip', bytes:2, sha256:'b'.repeat(64) }
const uploaded = { name:delta.file, size:delta.bytes, state:'uploaded', digest:'sha256:' + delta.sha256 }

test('preserves the original signed manifest only when every advertised patch is uploaded and matches', async () => {
  async function check(deltas, asset = uploaded) {
    const entry = release('0.2.12')
    if (asset) entry.assets.push(asset)
    const body = sign({version:'0.2.12', file:entry.assets[1].name, deltas})
    const response = await handle(req(),env,async url=>url.startsWith('https://api.github.com/')
      ? Response.json([entry]) : new Response(body))
    if (response.status === 200) assert.equal(await response.text(), body)
    return response.status
  }
  assert.equal(await check([delta]),200)
  assert.equal(await check([]),200)
  for (const asset of [null, {...uploaded,state:'open'}, {...uploaded,size:3}, {...uploaded,digest:'sha256:' + sha256}]) {
    assert.equal(await check([delta],asset),502)
  }
  for (const deltas of [null, {}, [null], [delta, delta], [{...delta,from:'0.2.1'}], [{...delta,bytes:3}],
    [{...delta,file:'other.zip'}], [{...delta,sha256:'short'}]]) {
    assert.equal(await check(deltas),502)
  }
})

test('streams a patch from its target tag and rejects malformed or non-upgrade URLs before requesting assets', async () => {
  const calls = []
  const upstream = async url => {
    calls.push(url)
    return new Response('ab',{headers:{'content-length':'2'}})
  }
  for (const path of [delta.file + '?a=1', delta.file.replace('0.2.11','0.2.12'),
    delta.file.replace('0.2.11','0.3.9'), delta.file.replace('0.2.11','0.2.01'),
    delta.file.replace('.delta',''), 'nested/' + delta.file, delta.file + '/']) {
    assert.equal((await handle(req(path),env,upstream)).status,404)
  }
  assert.equal(calls.length,0)
  const response = await handle(req(delta.file),env,upstream)
  assert.equal(response.status,200)
  assert.deepEqual(calls,['https://github.com/example/app/releases/download/v0.2.12/' + delta.file])
  assert.equal(response.headers.get('content-length'),'2')
  assert.equal(await response.text(),'ab')
})

test('one bookmark redirects to the latest complete Windows ZIP, including beta releases and skipped versions', async () => {
  const published = [release('0.2.9')]
  const calls = []
  const upstream = async url => {
    calls.push(url)
    if (url.startsWith('https://api.github.com/')) return Response.json(published)
    if (url.endsWith('/v0.2.9/latest.json')) return new Response(sign())
    if (url.endsWith('/v0.2.12/latest.json')) return new Response(sign({
      version:'0.2.12', file:'KotoBun-0.2.12-win-x64.zip', deltas:[delta],
    }))
    throw Error('The redirect must not fetch the ZIP')
  }
  for (const version of ['0.2.9', '0.2.12']) {
    if (version === '0.2.12') {
      const next = release(version)
      next.assets.push(uploaded)
      published.push(next, {...release('1.0.0'),draft:true}, {...release('0.2.13'),assets:[uploaded]})
    }
    for (const method of ['GET', 'HEAD']) {
      const res = await handle(req('download',{method}),env,upstream)
      assert.equal(res.status,302)
      assert.equal(res.headers.get('location'),'https://github.com/example/app/releases/download/v' + version +
        '/KotoBun-' + version + '-win-x64.zip')
      assert.equal(res.headers.get('cache-control'),'no-store')
      assert.equal(res.body,null)
    }
  }
  assert.equal(calls.length,8)
})

test('the permanent download cannot select an arbitrary target or redirect on an invalid release', async () => {
  let calls = 0
  const empty = async () => { calls++; return Response.json([]) }
  assert.equal((await handle(req('download?url=https://example.com'),env,empty)).status,404)
  assert.equal((await handle(req('download',{method:'POST'}),env,empty)).status,405)
  assert.equal(calls,0)
  assert.equal((await handle(req('download'),env,empty)).status,404)
  for (const body of [sign({file:delta.file}),sign({sha256:'b'.repeat(64)}),sign({bytes:42}),'bad manifest']) {
    const res = await handle(req('download'),env,async url => url.startsWith('https://api.github.com/')
      ? Response.json([release('0.2.9')]) : new Response(body))
    assert.equal(res.status,502)
    assert.equal(res.headers.get('location'),null)
  }
})
