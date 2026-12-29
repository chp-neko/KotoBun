import { createHash } from 'node:crypto'
import test from 'node:test'
import assert from 'node:assert/strict'
import { basename, join } from 'node:path'
import { createGitHub } from '../scripts/beta-github.mjs'

const repo = 'example/KotoBun', base = 'repos/' + repo
const version = '0.2.12', tag = 'v' + version, notes = '## 内测\r\n\r\n新功能\n'
const zip = 'KotoBun-' + version + '-win-x64.zip'
const assets = ['latest.json', zip, zip + '.sha256', 'KotoBun-0.2.12-from-0.2.11-win-x64.delta.zip'].map((name, i) => ({
  name, bytes: i + 1, sha256: String(i).repeat(64), path: join('测试 目录', name),
}))
const request = { version, notes, assets }

function setup() {
  const state = {
    repo: { full_name: repo, private: false, permissions: { push: true } },
    head: 'a'.repeat(40), refs: [{ ref: 'refs/tags/' + tag + '0' }], other: [], uploads: [], writes: [],
  }
  const endpoint = 'https://uploads.github.com/' + base + '/releases/41/assets'
  function run(args, input) {
    const path = args[1]
    const flag = name => args[args.indexOf(name) + 1]
    assert.equal(args[0], 'api')
    assert.equal(flag('--hostname'), 'github.com')
    const method = args.includes('--method') ? flag('--method') : 'GET'
    if (state.gitApi && path.startsWith(base + '/git/') && !path.includes('/matching-refs/')) {
      return state.gitApi(path.slice(base.length),method,input && JSON.parse(input))
    }
    if (method === 'GET') {
      if (path === base) return state.repo
      if (path === base + '/commits?per_page=1') return [{sha:state.head}]
      if (path === base + '/releases?per_page=100') {
        assert.ok(args.includes('--paginate') && args.includes('--slurp'))
        return [state.other, state.release ? [state.release] : []]
      }
      if (path === base + '/git/matching-refs/tags/' + tag) {
        if (state.error) throw state.error
        return state.refs
      }
      if (path === base + '/releases/41' || path === base + '/releases/tags/' + tag) return state.release
    } else if (method === 'POST' && path.startsWith(endpoint + '?name=')) {
      const name = basename(flag('--input'))
      const file = assets.find(item => item.name === name)
      assert.equal(path, endpoint + '?name=' + name)
      assert.equal(input, undefined)
      assert.equal(state.release.draft, true)
      assert.ok(!state.release.assets.some(asset => asset.name === name))
      const remote = { name, state: 'uploaded', size: file.bytes, digest: 'sha256:' + file.sha256 }
      state.uploads.push(name)
      state.release.assets.push(remote)
      if (state.interrupt === name) throw Error('模拟上传后断网')
      return remote
    } else {
      assert.equal(flag('--input'), '-')
      const data = JSON.parse(input)
      state.writes.push([method, path])
      assert.equal(data.prerelease, true)
      assert.equal(data.make_latest, 'false')
      if (method === 'POST' && path === base + '/releases') {
        assert.equal(data.draft, true)
        assert.equal(data.tag_name, tag)
        assert.equal(data.name, 'KotoBun ' + version + ' · Windows x64 内测版')
        assert.ok(data.body.startsWith('## 内测\n\n新功能\n\n<!-- kotobun-'))
        assert.equal(state.release, undefined)
        state.release = { ...data, id: 41, upload_url: endpoint + '{?name,label}', assets: [], html_url: 'draft' }
        return state.release
      }
      if (method === 'PATCH' && path === base + '/releases/41') {
        assert.equal(data.draft, false)
        state.tag=data.target_commitish
        return Object.assign(state.release, data, { html_url: 'published' })
      }
    }
    assert.fail('未预期的 GitHub 请求 ' + method + ' ' + path)
  }
  return { state, github: createGitHub({ repo, run, log: () => {} }) }
}

test('仅读取检查，上传按草稿 ID，清单最后，独立执行发布后才公开', async () => {
  const { github, state } = setup()
  state.other = [{ tag_name: 'v0.2.9', draft: false }]
  assert.deepEqual(await github.inspect(version), { state: 'absent' })
  assert.equal(state.writes.length, 0)
  const draft = await github.draft(request)
  assert.deepEqual(draft, { id: 41, url: 'draft' })
  assert.deepEqual(await github.inspect(version), { state: 'draft', ...draft })
  assert.equal(state.uploads.at(-1), 'latest.json')
  assert.equal(state.uploads.length, assets.length)
  assert.deepEqual(state.writes, [['POST', base + '/releases']])
  await assert.rejects(github.verify(request), /状态/)
  const published = await github.publish({ version, assets, id: draft.id })
  assert.deepEqual(published, { id: 41, url: 'published' })
  assert.deepEqual(await github.inspect(version), { state: 'published', ...published })
  assert.deepEqual(await github.verify({ ...request, id: published.id }), published)
  await assert.rejects(github.draft(request), /不能覆盖/)
  await assert.rejects(github.publish({ ...request, id: 41 }), /状态/)
  assert.equal(state.writes.length, 2)
})

test('上传响应丢失后重试跳过已上传且摘要匹配的文件，保留草稿', async () => {
  const { github, state } = setup()
  state.interrupt = zip
  await assert.rejects(github.draft(request), /断网/)
  assert.deepEqual(state.uploads, [zip])
  await github.draft(request)
  await github.draft(request)
  assert.equal(state.writes.length, 1)
  assert.equal(state.uploads.length, assets.length)
  assert.equal(state.release.draft, true)
})

test('已上传附件存在冲突、未完成或额外文件时既不覆盖也不继续上传', async () => {
  for (const invalid of [{ size: 0 }, { digest: null }, { digest: 'sha256:' + '9'.repeat(64) }, { state: 'starter' }, { name: 'private.pptx' }]) {
    const { github, state } = setup()
    state.interrupt = zip
    await assert.rejects(github.draft(request), /断网/)
    Object.assign(state.release.assets[0], invalid)
    await assert.rejects(github.draft(request), /附件/)
    await assert.rejects(github.publish({ ...request, id: 41 }), /附件/)
    assert.equal(state.writes.length, 1)
    assert.deepEqual(state.uploads, [zip])
  }
})

test('拒绝手工草稿、复用不同构建和确认后被修改的草稿', async () => {
  const { github, state } = setup()
  await github.draft(request)
  await assert.rejects(github.draft({ ...request, notes: '另一版' }), /草稿/)
  const changed = structuredClone(assets)
  changed[0].sha256 = 'a'.repeat(64)
  await assert.rejects(github.draft({ ...request, assets: changed }), /草稿/)
  await assert.rejects(github.publish(request), /ID/)
  await assert.rejects(github.publish({ ...request, id: 42 }), /ID/)
  state.release.body = '手工草稿'
  await assert.rejects(github.inspect(version), /草稿/)
  await assert.rejects(github.draft(request), /草稿/)
  await assert.rejects(github.publish({ ...request, id: 41 }), /草稿/)
  assert.equal(state.writes.length, 1)
})

test('确认前再次检查标签、版本顺序、权限和附件完整性', async () => {
  const { github, state } = setup()
  const { id } = await github.draft(request)
  const publish = () => github.publish({ ...request, id })
  state.refs.push({ ref: 'refs/tags/' + tag })
  await assert.rejects(publish(), /标签已被占用/)
  state.refs.pop()
  state.other = [{ tag_name: 'v0.2.100', draft: false }]
  await assert.rejects(publish(), /高于/)
  state.other = []
  state.repo.permissions.push = false
  await assert.rejects(publish(), /权限/)
  state.repo.permissions.push = true
  state.release.assets.pop()
  await assert.rejects(publish(), /缺少附件/)
  assert.equal(state.writes.length, 1)
})

test('公开后仍按发布 ID、预发布状态和附件摘要核对', async () => {
  const { github, state } = setup()
  const { id } = await github.draft(request)
  await github.publish({ ...request, id })
  state.release.body = '早期手工发布'
  await github.verify(request)
  await assert.rejects(github.verify({ ...request, id: id + 1 }), /ID/)
  state.release.prerelease = false
  await assert.rejects(github.verify(request), /状态/)
  state.release.prerelease = true
  state.release.assets[0].digest = null
  await assert.rejects(github.verify(request), /SHA-256/)
})

test('错误、非法版本和额外文件不能触发写操作', async () => {
  const { github, state } = setup()
  await assert.rejects(github.inspect('0.2.011'), /版本号/)
  await assert.rejects(github.draft({ ...request, assets: [...assets, { ...assets[0], name: 'private.docx' }] }), /附件/)
  state.error = Error('HTTP 404')
  await assert.rejects(github.inspect(version), /404/)
  state.error = Error('HTTP 403')
  await assert.rejects(github.draft(request), /403/)
  assert.equal(state.writes.length, 0)
})

test('草稿绑定创建时的提交，主分支更新后可以续传，草稿目标变化时停止公开', async () => {
  const {github,state}=setup()
  const {id}=await github.draft(request)
  const original=state.head
  assert.equal(state.release.target_commitish, original)
  state.head='c'.repeat(40)
  await github.draft(request)
  assert.equal(state.release.target_commitish,original)
  state.release.target_commitish=state.head
  await assert.rejects(github.publish({...request,id}), /草稿/)
  assert.equal(state.release.draft,true)
})

function sourceRemote(state) {
  const initial = state.head
  const treeId = '1'.repeat(40), newTree = '2'.repeat(40), target = 'b'.repeat(40)
  const commits = new Map([[initial,{sha:initial,tree:{sha:treeId},message:'downloads',parents:[]}]])
  const blob = bytes => createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex')
  const make = (path,body) => {
    const bytes = Buffer.from(body)
    return {path,bytes,sha:blob(bytes)}
  }
  const same = make('docs/assets/download-windows.svg','keep')
  const files = [make('README.md','说明'), make('build/icon.png',[255,0,1]), same]
  const digest = createHash('sha256').update(JSON.stringify(files.map(f=>[f.path,f.sha]))).digest('hex')
  const trees = new Map([[treeId,[{path:'README.md',sha:'0'.repeat(40)},same]]])
  const writes = []
  state.gitApi = (path,method,data)=>{
    if (method === 'GET') {
      if (path === '/git/ref/heads/main') return {ref:'refs/heads/main',object:{sha:state.head,type:'commit'}}
      if (path === '/git/ref/tags/'+tag) return {ref:'refs/tags/'+tag,object:{sha:state.tag,type:'commit'}}
      if (path.startsWith('/git/commits/')) return commits.get(path.split('/').at(-1))
      if (path.startsWith('/git/trees/')) {
        const sha=path.split('/').at(-1).split('?')[0]
        return {sha,truncated:Boolean(state.truncated),tree:trees.get(sha).map(({path,sha})=>({type:'blob',mode:'100644',path,sha}))}
      }
    }
    writes.push(path)
    if (path === '/git/blobs') return {sha:blob(Buffer.from(data.content,data.encoding))}
    if (path === '/git/trees') {
      assert.equal(data.tree.find(f=>f.path===same.path).sha,same.sha)
      assert.equal(data.tree.length,3)
      trees.set(newTree,data.tree.map(f=>({path:f.path,sha:f.sha || blob(Buffer.from(f.content))})))
      if (state.corrupt) trees.get(newTree)[0].sha='d'.repeat(40)
      return {sha:newTree}
    }
    if (path === '/git/commits') {
      assert.deepEqual(data.parents,[initial])
      commits.set(target,{sha:target,message:data.message,parents:[{sha:initial}],tree:{sha:data.tree}})
      return {sha:target}
    }
    if (path === '/git/refs/heads/main') {
      assert.equal(method,'PATCH')
      assert.equal(data.force,false)
      state.head=data.sha
      if (state.disconnect) throw Error('main 更新后断网')
      return {}
    }
    assert.fail(path)
  }
  return {initial,target,writes,publication:{files,digest}}
}

test('版本确认前无源码写入，main 更新后断网可复用原提交，标签指向对应源码',async()=>{
  const {state,github}=setup()
  const {publication,initial,target,writes}=sourceRemote(state)
  publication.base=await github.review(version,publication)
  assert.equal(publication.base,initial)
  const req={...request,publication,check:()=>{}}
  const {id}=await github.draft(req)
  assert.deepEqual(writes,[])
  const publish=()=>github.publish({...req,id})
  state.disconnect=true
  await assert.rejects(publish(),/断网/)
  assert.equal(state.release.draft,true)
  assert.equal(state.head,target)
  assert.equal(await github.review(version,publication),initial)
  await github.draft(req)
  await publish()
  assert.deepEqual(writes,['/git/blobs','/git/trees','/git/commits','/git/refs/heads/main'])
  assert.equal(state.release.target_commitish,target)
  const next={files:publication.files,digest:publication.digest}
  assert.equal(await github.review('0.2.13',next),target)
  await assert.rejects(github.review(version,next),/更新版本/)
  await github.verify({...req,id})
  await github.verify(request)
  state.tag=initial
  await assert.rejects(github.verify(request),/标签/)
})

test('远端变化或目录不完整时停止，源码不一致时保留旧分支及草稿',async()=>{
  const {state,github}=setup()
  const {publication,initial,writes}=sourceRemote(state)
  state.truncated=true
  await assert.rejects(github.review(version,publication),/不完整/)
  state.truncated=false
  publication.base=await github.review(version,publication)
  const req={...request,publication,check:()=>{}}
  const {id}=await github.draft(req)
  const publish=()=>github.publish({...req,id})
  await assert.rejects(github.draft({...req,publication:{...publication,digest:'c'.repeat(64)}}),/草稿/)
  state.head='f'.repeat(40)
  await assert.rejects(publish(),/源码提交不一致/)
  assert.deepEqual(writes,[])
  state.head=initial
  state.corrupt=true
  await assert.rejects(publish(),/审核清单/)
  assert.equal(state.release.draft,true)
  assert.equal(state.head,initial)
  assert.ok(!writes.includes('/git/refs/heads/main'))
})
