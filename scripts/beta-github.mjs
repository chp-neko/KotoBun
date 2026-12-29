import { reviewBase, syncSource, verifySource } from './beta-source.mjs'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync } from 'node:fs'
import { basename, join } from 'node:path'

const numeric = /^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/
const title = v => 'KotoBun ' + v + ' · Windows x64 内测版'
const normalize = body => body.replace(/\r\n/g, '\n').trim()

function compare(a, b) {
  const x = a.split('.').map(Number), y = b.split('.').map(Number)
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]
}

function findCli(root) {
  const folder = join(root, '.local', 'release-tools')
  if (existsSync(folder)) {
    const local = readdirSync(folder).filter(name => /^gh-\d[\w.-]*$/.test(name))
      .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
      .map(name => join(folder, name, 'bin', 'gh.exe')).find(file => existsSync(file))
    if (local) return local
  }
  return 'gh'
}

function runCli(root, args, input) {
  const result = spawnSync(findCli(root), args, {
    cwd: root, input, encoding: 'utf8', windowsHide: true, maxBuffer: 32 * 1024 * 1024,
    timeout: args[1].startsWith('https://uploads.github.com/') ? 3600000 : 90000,
    env: { ...process.env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', GH_DEBUG: '' },
  })
  if (result.error?.code === 'ENOENT') throw Error('未找到 GitHub CLI，请安装 gh 并运行 gh auth login')
  if (result.error || result.status !== 0) {
    const reason = result.error?.code || result.stderr?.match(/HTTP \d{3}/)?.[0] || '退出码 ' + result.status
    if (reason === 'HTTP 401') throw Error('GitHub CLI 登录已失效，请重新执行 gh auth login --hostname github.com --web --scopes workflow')
    throw Error('GitHub 请求失败（' + reason + '）' + args[1] + '，请检查网络、gh 登录状态和仓库权限')
  }
  try { return JSON.parse(result.stdout) }
  catch { throw Error('GitHub CLI 未返回有效的 JSON，已停止发布') }
}

// This marker binds an interrupted draft to its original notes and exact artifact set.
// Local paths are deliberately excluded. A different build cannot resume this draft.
function releaseBody(version, notes, assets, target) {
  if (!/^[0-9a-f]{40}$/.test(target)) throw Error('GitHub 草稿的目标提交无效')
  const content = normalize(notes)
  if (!content) throw Error('发布说明为空')
  const files = assets.map(a => [a.name, a.bytes, a.sha256]).sort()
  const digest = createHash('sha256').update(JSON.stringify([version, target, content, files])).digest('hex')
  return content + '\n\n<!-- kotobun-beta-v1 ' + digest + ' -->'
}

function expectedFiles(version, assets) {
  const zip = 'KotoBun-' + version + '-win-x64.zip'
  const files = new Map()
  for (const file of assets) {
    const delta = /^KotoBun-([\d.]+)-from-([\d.]+)-win-x64\.delta\.zip$/.exec(file.name)
    const validDelta = delta && delta[1] === version && numeric.test(delta[2]) && compare(delta[2], version) < 0
    if (![zip, zip + '.sha256', 'latest.json'].includes(file.name) && !validDelta ||
        files.has(file.name) || !Number.isSafeInteger(file.bytes) || file.bytes < 1 || !/^[a-f0-9]{64}$/.test(file.sha256)) {
      throw Error('发布附件无效或重复：' + file.name)
    }
    files.set(file.name, file)
  }
  if (!files.has(zip) || !files.has(zip + '.sha256') || !files.has('latest.json') || files.size > 6) {
    throw Error('请提供完整 ZIP、校验文件、latest.json 和最多三个增量包')
  }
  return files
}

function checkAsset(remote, local) {
  if (!local || remote.name !== local.name) throw Error('GitHub 存在未预期的附件：' + remote.name)
  if (remote.state !== 'uploaded' || remote.size !== local.bytes || remote.digest !== 'sha256:' + local.sha256) {
    throw Error('GitHub 附件未完成或大小、SHA-256 不一致，拒绝覆盖：' + remote.name)
  }
}

function checkFiles(release, files, partial = false) {
  const missing = new Map(files)
  for (const remote of release.assets) {
    checkAsset(remote, missing.get(remote.name))
    missing.delete(remote.name)
  }
  if (!partial && missing.size) throw Error('GitHub 缺少附件：' + [...missing.keys()].join('、'))
  return missing
}

function checkRelease(release, version, draft, id) {
  if (!Number.isSafeInteger(release?.id) || release.id <= 0 || (id !== undefined && release.id !== id) ||
      release.tag_name !== 'v' + version || release.name !== title(version) || release.draft !== draft ||
      release.prerelease !== true || !Array.isArray(release.assets)) {
    throw Error('GitHub 发布 ID、标签、标题或内测状态不符，请核对 v' + version)
  }
  return { id: release.id, url: release.html_url }
}

function checkDraft(release, version, assets, id, notes) {
  const info = checkRelease(release, version, true, id)
  const body = normalize(release.body || '')
  const source = notes ?? body.replace(/\n\n<!-- kotobun-beta-v1 [a-f0-9]{64} -->$/, '')
  if (body !== releaseBody(version, source, assets, release.target_commitish)) {
    throw Error('已有草稿不属于本次发布，或说明、附件发生变化，拒绝修改 v' + version)
  }
  return info
}

export function createGitHub({ root, repo, log = console.log, run = (args, input) => runCli(root, args, input) }) {
  if (!/^[\w-]+\/[\w-]+$/.test(repo)) throw Error('GitHub 仓库名称无效')
  const base = 'repos/' + repo
  const api = (path, method = 'GET', data) => run([
    'api', base + path, '--hostname', 'github.com', '--method', method,
    ...(data ? ['--header', 'Content-Type: application/json', '--input', '-'] : []),
  ], data && JSON.stringify(data))

  async function lookup(version) {
    if (typeof version !== 'string' || !numeric.test(version)) throw Error('版本号必须是三段数字')
    const target = await api('')
    if (target?.full_name !== repo || target.private !== false || target.archived || target.disabled ||
        target.permissions?.push !== true) throw Error('请检查 GitHub 公开仓库地址和推送权限：' + repo)

    // Listing includes drafts for users with push access. Only a successful empty
    // match means the tag is available. An HTTP error is never treated as absence.
    const pages = await run(['api', base + '/releases?per_page=100', '--hostname', 'github.com', '--paginate', '--slurp'])
    if (!Array.isArray(pages) || !pages.length || !pages.every(Array.isArray)) throw Error('GitHub 版本列表异常')
    const releases = pages.flat(), tag = 'v' + version
    const matches = releases.filter(release => release.tag_name === tag)
    if (matches.length > 1) throw Error('GitHub 有多个同名发布，请核对 ' + tag)
    const release = matches[0]
    if (release?.draft === false) return release
    const newer = releases.find(r => !r.draft && r.tag_name?.startsWith('v') &&
      numeric.test(r.tag_name.slice(1)) && compare(r.tag_name.slice(1), version) > 0)
    if (newer) throw Error('目标版本必须高于已发布的 ' + newer.tag_name)
    const refs = await api('/git/matching-refs/tags/' + tag)
    if (!Array.isArray(refs)) throw Error('GitHub 标签列表异常')
    if (refs.some(ref => ref.ref === 'refs/tags/' + tag)) throw Error('GitHub 标签已被占用：' + tag)
    return release
  }

  async function inspect(version) {
    const release = await lookup(version)
    if (!release) return { state: 'absent' }
    const draft = release.draft === true
    const info = checkRelease(release, version, draft)
    if (draft && !/<!-- kotobun-beta-v1 [a-f0-9]{64} -->$/.test(normalize(release.body || ''))) {
      throw Error('已有非本工具创建的同名草稿，请先核对 v' + version)
    }
    return { state: draft ? 'draft' : 'published', ...info }
  }

  function review(version, publication) {
    return reviewBase(api, version, publication, log)
  }

  function sourceNotes(notes, source) {
    return source ? normalize(notes) + '\n\n<!-- kotobun-source ' + source.digest + ' -->' : notes
  }

  async function draft({ version, notes, assets, publication }) {
    notes = sourceNotes(notes, publication)
    const files = expectedFiles(version, assets)
    for (const file of files.values()) {
      if (basename(file.path) !== file.name) throw Error('上传文件名不符：' + file.name)
    }
    const existing = await lookup(version)
    if (existing?.draft === false) throw Error('已发布的版本不能覆盖：v' + version)
    // Pin the public parent until confirmation. Only then create the source commit.
    const target = publication?.base ?? existing?.target_commitish ?? (await api('/commits?per_page=1'))[0]?.sha
    if (existing && existing.target_commitish !== target) throw Error('草稿绑定的 GitHub 源码基线有变化')
    const release = existing ?? await api('/releases', 'POST', {
      target_commitish: target, tag_name: 'v' + version, name: title(version),
      body: releaseBody(version, notes, assets, target),
      draft: true, prerelease: true, make_latest: 'false',
    })
    const { id } = checkDraft(release, version, assets, undefined, notes)
    const upload = 'https://uploads.github.com/' + base + '/releases/' + id + '/assets'
    if (release.upload_url?.split('{')[0] !== upload) throw Error('GitHub 草稿上传地址异常')
    const missing = checkFiles(release, files, true)
    // Upload by release ID, never by a mutable tag. Send the signed manifest last.
    for (const file of [...files.values()].sort((a, b) => Number(a.name === 'latest.json') - Number(b.name === 'latest.json'))) {
      if (!missing.has(file.name)) {
        log('已核对，跳过 ' + file.name)
        continue
      }
      log('上传 ' + file.name)
      const type = file.name.endsWith('.zip') ? 'application/zip' : file.name === 'latest.json' ? 'application/json' : 'text/plain'
      const response = await run(['api', upload + '?name=' + encodeURIComponent(file.name), '--hostname', 'github.com',
        '--method', 'POST', '--header', 'Content-Type: ' + type, '--input', file.path])
      checkAsset(response, file)
    }
    const ready = await api('/releases/' + id)
    const info = checkDraft(ready, version, assets, id, notes)
    checkFiles(ready, files)
    if (ready.target_commitish !== target) throw Error('草稿绑定的 GitHub 源码基线有变化')
    log('草稿对应的公开仓库基线 ' + ready.target_commitish)
    return info
  }

  async function publish({ version, assets, id, notes, publication, check }) {
    notes = sourceNotes(notes, publication)
    if (!Number.isSafeInteger(id) || id < 1) throw Error('缺少已确认的草稿 ID')
    const files = expectedFiles(version, assets)
    const release = await lookup(version)
    checkDraft(release, version, assets, id, notes)
    checkFiles(release, files)
    let target = release.target_commitish
    const patch = { draft:false, prerelease:true, make_latest:'false' }
    if (publication) {
      if (target !== publication.base) throw Error('草稿的源码基线有变化')
      check()
      target = await syncSource(api, version, publication, log)
      const ready = await lookup(version)
      checkDraft(ready, version, assets, id, notes)
      if (ready.target_commitish !== publication.base) throw Error('发布前草稿的源码基线有变化')
      checkFiles(ready, files)
      check()
      patch.target_commitish = target
      patch.body = releaseBody(version, notes, assets, target)
    } else if (release.body.includes('<!-- kotobun-source ')) {
      throw Error('缺少草稿对应的公开源码')
    }
    const published = await api('/releases/' + id, 'PATCH', patch)
    const info = checkRelease(published, version, false, id)
    checkFiles(published, files)
    if (published.target_commitish !== target) throw Error('已发布版本的目标提交与预期不一致')
    return info
  }

  async function verify({ version, assets, id, publication }) {
    if (typeof version !== 'string' || !numeric.test(version)) throw Error('版本号必须是三段数字')
    const release = await api('/releases/tags/v' + version)
    const info = checkRelease(release, version, false, id)
    checkFiles(release, expectedFiles(version, assets))
    const marker = /<!-- kotobun-source ([a-f0-9]{64}) -->\n\n<!-- kotobun-beta-v1 [a-f0-9]{64} -->$/.exec(normalize(release.body || ''))
    if (publication || marker || release.body?.includes('<!-- kotobun-source ') || (repo === 'chp-neko/KotoBun' && compare(version,'0.2.10') > 0)) {
      if (!marker || (publication && marker[1] !== publication.digest)) throw Error('发布说明中的源码清单不符')
      const digest = await verifySource(api,version,release.target_commitish,publication)
      if (marker[1] !== digest) throw Error('标签源码与发布说明不符')
      log('已核对 GitHub 标签 v' + version + ' 和源码提交 ' + release.target_commitish)
    }
    return info
  }

  return { inspect, review, draft, publish, verify }
}
