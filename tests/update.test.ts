import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkManifest, getManifest, selectUpdate, transfer, updateFeed } from '../electron/main/updateManifest'
import { syncExplorerIcon } from '../electron/main/profile'

const pair = generateKeyPairSync('ed25519')
const key = pair.publicKey.export({type:'spki', format:'pem'}).toString()
const file = Buffer.from('KotoBun 学习版')
const release = {
  version:'0.10.0', file:'KotoBun-0.10.0-win-x64.zip', product:'KotoBun', schema:1, platform:'win-x64',
  bytes:file.length, sha256:createHash('sha256').update(file).digest('hex'), notes:'保留学习记录',
}
const patchBytes = Buffer.from('patch')
function patchFor(from: string) {
  return { from, file: 'KotoBun-0.10.0-from-' + from + '-win-x64.delta.zip',
    bytes: patchBytes.length, sha256: createHash('sha256').update(patchBytes).digest('hex') }
}
function manifest(patch = {}) {
  const payload = JSON.stringify({...release,...patch})
  return JSON.stringify({payload,signature:sign(null,Buffer.from(payload),pair.privateKey).toString('base64')})
}
const temps:string[] = []
function temp() {
  const dir = mkdtempSync(join(tmpdir(), 'kotobun-release-'))
  temps.push(dir)
  return dir
}
afterEach(() => {
  vi.unstubAllGlobals()
  for (const dir of temps.splice(0)) rmSync(dir, {recursive:true,force:true,maxRetries:3})
})

describe('Explorer icon refresh', () => {
  it('skips clean installs and only notifies when the image changes', async () => {
    const profile = temp()
    const notify = vi.fn(async () => {})
    await syncExplorerIcon(profile, 'icon-a.png', false, notify)
    await syncExplorerIcon(profile, 'icon-a.png', true, notify)
    expect(notify).not.toHaveBeenCalled()
    await syncExplorerIcon(profile, 'icon-b.png', true, notify)
    await syncExplorerIcon(profile, 'icon-b.png', true, notify)
    expect(notify).toHaveBeenCalledTimes(1)
  })
  it('refreshes existing profiles once and retries a failed notification without blocking startup', async () => {
    const profile = temp()
    const notify = vi.fn(async () => {}).mockRejectedValueOnce(new Error('timeout'))
    await syncExplorerIcon(profile, 'icon-a.png', true, notify)
    await syncExplorerIcon(profile, 'icon-a.png', true, notify)
    await syncExplorerIcon(profile, 'icon-a.png', true, notify)
    expect(notify).toHaveBeenCalledTimes(2)
  })
})

describe('portable update', () => {
  it('selects only the exact signed origin, including skipped releases, and preserves offline ZIP updates', () => {
    const delta = patchFor('0.9.8')
    const entry = checkManifest(manifest({deltas:[patchFor('0.9.9'),delta]}),key,'0.9.8')!
    expect(selectUpdate(entry,'0.9.8',false).delta).toEqual(delta)
    expect(selectUpdate(entry,'0.9.9',false).delta).toEqual(patchFor('0.9.9'))
    for (const selected of [selectUpdate(entry,'0.9.8',true),selectUpdate(entry,'0.9.7',false),
      selectUpdate(checkManifest(manifest(),key,'0.9.8')!,'0.9.8',false),
      selectUpdate(checkManifest(manifest({delta}),key,'0.9.8')!,'0.9.8',false)]) {
      expect(selected.delta).toBeUndefined()
      expect(selected.file).toBe(release.file)
    }
  })
  it('rejects invalid, ambiguous, oversized and tampered delta entries', () => {
    const d = patchFor('0.9.8')
    for (const deltas of [null,{},[null],[d,d],['0.9.5','0.9.6','0.9.7','0.9.8'].map(patchFor),
      [patchFor('0.10.0')],[patchFor('0.10.1')],[patchFor('0.09.9')],[patchFor('foo')],[{...d,from:1}],
      [{...d,file:'../'+d.file}],[{...d,file:patchFor('0.9.7').file}],[{...d,sha256:'123'}],
      ...[-1,0,0.5,'5',release.bytes,release.bytes+1].map(bytes=>[{...d,bytes}])]) {
      expect(() => checkManifest(manifest({deltas}),key,'0.9.8')).toThrow()
    }
    expect(() => checkManifest(manifest({deltas:[d]}).replace(d.sha256,release.sha256),key,'0.9.8')).toThrow(/签名/)
  })
  it('meters the patch separately and rejects a mismatched hash without requesting the full package', async () => {
    const feed = 'https://updates.example.org/windows/latest.json'
    const d = patchFor('0.9.8')
    const request = vi.fn().mockResolvedValueOnce(new Response(manifest({deltas:[d]})))
      .mockResolvedValueOnce(new Response(patchBytes)).mockResolvedValueOnce(new Response(Buffer.alloc(d.bytes)))
    const entry = checkManifest((await getManifest(feed,request))!,key,d.from)!
    const delta = selectUpdate(entry,d.from,false).delta!
    const url = new URL(delta.file,feed)
    const progress = vi.fn()
    const dest = join(temp(),'patch')
    await transfer(url,delta,dest,new AbortController().signal,progress,request)
    expect(readFileSync(dest)).toEqual(patchBytes)
    expect(progress).toHaveBeenLastCalledWith(d.bytes)
    await expect(transfer(url,delta,dest+'-bad',new AbortController().signal,progress,request)).rejects.toThrow(/校验/)
    expect(request.mock.calls.map(([path]) => path)).toEqual([feed,url.href,url.href])
  })
  it('compares version numbers numerically and declines replay', () => {
    expect(checkManifest(manifest(),key,'0.9.99')?.version).toBe('0.10.0')
    expect(checkManifest(manifest(),key,'0.10.0')).toBeNull()
    expect(checkManifest(manifest(),key,'1.0.0')).toBeNull()
  })
  it('rejects mismatched publisher, changed details and unsafe archive names', () => {
    const foreign = generateKeyPairSync('ed25519').publicKey.export({format:'pem',type:'spki'}).toString()
    expect(() => checkManifest(manifest(),foreign,'0.2.0')).toThrow(/签名/)
    expect(() => checkManifest(manifest().replace('保留','覆写'),key,'0.2.0')).toThrow(/签名/)
    for (const patch of [{file:'../bad.zip'}, {bytes:-1}, {platform:'arm64'}, {schema:2}, {sha256:'123'}]) {
      expect(() => checkManifest(manifest(patch),key,'0.2.0')).toThrow()
    }
  })
  it('limits update feeds to HTTPS without embedded credentials or redirects',async () => {
    for (const url of ['http://example.org/x','file:///d:/update.json','https://user:pw@example.org/latest.json']) {
      expect(() => updateFeed(url)).toThrow()
    }
    const fetch = vi.fn().mockResolvedValueOnce(new Response(manifest())).mockResolvedValueOnce(new Response(file))
    vi.stubGlobal('fetch', fetch)
    const url = 'https://updates.example.org/latest.json'
    const entry = checkManifest((await getManifest(url))!,key,'0.2.1')!
    expect(fetch.mock.calls[0][1]).toMatchObject({ redirect:'error', credentials:'omit' })
    const dest = join(temp(), 'package.zip')
    const progress = vi.fn()
    await transfer(new URL(entry.file,url),entry,dest,new AbortController().signal,progress)
    expect(readFileSync(dest)).toEqual(file)
    expect(progress).toHaveBeenLastCalledWith(file.length)
  })
  it('accepts an explicitly empty channel only for manifests and surfaces network errors', async () => {
    const feed = 'https://updates.example.org/windows/latest.json'
    const empty = async () => new Response(null,{status:204})
    expect(await getManifest(feed,empty)).toBeNull()
    await expect(getManifest(feed,async () => new Response('Unavailable',{status:502}))).rejects.toThrow(/502/)
    await expect(transfer(new URL(release.file,feed),release,join(temp(),'zip'),
      new AbortController().signal,vi.fn(),empty)).rejects.toThrow(/204/)
    await expect(getManifest(feed, async () => new Response('a'.repeat(32769)))).rejects.toThrow(/过大/)
  })
  it('rejects truncated or corrupted archives and handles cancellation',async () => {
    const dir = temp()
    const src = join(dir,'src')
    for (const [i,bytes] of [Buffer.from('bad'),Buffer.alloc(file.length),Buffer.alloc(file.length+1)].entries()) {
      writeFileSync(src,bytes)
      await expect(transfer(src,release,join(dir,'dest'+i),new AbortController().signal,vi.fn())).rejects.toThrow()
    }
    writeFileSync(src,file)
    await expect(transfer(src,release,join(dir,'cancelled'),AbortSignal.abort(),vi.fn())).rejects.toThrow()
  })
})

describe('incremental update controls', () => {
  it('does not use a full package after cancellation or failure without a separate user action', async () => {
    const delta = patchFor('0.9.8')
    const check = vi.fn().mockResolvedValue({...release,delta})
    const download = vi.fn().mockResolvedValueOnce('cancelled').mockRejectedValueOnce(Error('合并失败'))
      .mockRejectedValueOnce(Error('校验失败')).mockResolvedValueOnce(undefined)
    vi.doMock('../src/lib/desktop', () => ({api:{updates:{check, download}}, ipcMessage:(e: Error)=>e.message}))
    vi.doMock('../src/lib/learningData', () => ({}))
    vi.doMock('../src/lib/studyBook', () => ({}))
    vi.doMock('../src/composables/useActivity', () => ({}))
    vi.doMock('../src/composables/useSubtitleTasks', () => ({subtitleTasks:[]}))
    const ui = await import('../src/composables/useUpdates')
    await ui.checkUpdate()
    await ui.downloadUpdate(true)
    expect(download).not.toHaveBeenCalled()
    await ui.downloadUpdate()
    expect(ui.step.value).toBe('idle')
    expect(ui.canFallback.value).toBe(false)
    expect(ui.updateText.value).toMatch(/取消/)
    await ui.downloadUpdate()
    expect(ui.canFallback.value).toBe(true)
    expect(ui.activeDelta.value).toEqual(delta)
    await ui.checkUpdate()
    expect(ui.canFallback.value).toBe(false)
    await ui.downloadUpdate()
    expect(download.mock.calls).toEqual([[false],[false],[false]])
    await ui.downloadUpdate(true)
    expect(download).toHaveBeenLastCalledWith(true)
    expect(ui.step.value).toBe('ready')
    expect(ui.canFallback.value).toBe(false)
    expect(ui.activeDelta.value).toBeUndefined()
  })
})
