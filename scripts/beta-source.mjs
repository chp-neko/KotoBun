import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { number } from './git-workflow.mjs'

const script = fileURLToPath(import.meta.url)
const oid = /^[a-f0-9]{40}$/
const hash = items => createHash('sha256').update(JSON.stringify(items)).digest('hex')
const entry = ({path, sha}) => [path, sha]
const byPath = (a,b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0
const subject = (version, digest) => 'KotoBun v' + version + '\n\nPublic source SHA-256: ' + digest

export function snapshot(root, version, log = console.log) {
  if (typeof version !== 'string' || !number.test(version)) throw Error('请指定目标版本号，例如 0.2.11')
  const raw = execFileSync(process.platform === 'win32' ? 'python' : 'python3',
    ['-X','utf8','-B','scripts/export_source.py','--snapshot',version],
    { cwd: root, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 })
  const files = Object.entries(JSON.parse(raw)).map(([path, encoded]) => {
    const bytes = Buffer.from(encoded, 'base64')
    // Use Git blob IDs to compare against the recursive GitHub tree.
    const sha = createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex')
    return { path, sha, bytes }
  }).sort(byPath)
  const digest = hash(files.map(entry))
  log('公开源码 v' + version + ' · ' + files.length + ' 个审核文件 · 清单 SHA-256 ' + digest)
  return { files, digest }
}

function checkOid(sha) {
  if (!oid.test(sha)) throw Error('GitHub 源码提交或目录标识无效')
  return sha
}

async function inventory(api, tree) {
  const data = await api('/git/trees/' + checkOid(tree) + '?recursive=1')
  if (data.sha !== tree || data.truncated !== false || !Array.isArray(data.tree)) throw Error('GitHub 源码目录不完整')
  const files = data.tree.filter(item => item.type !== 'tree')
  if (files.some(item => item.type !== 'blob' || item.mode !== '100644' || !oid.test(item.sha))) {
    throw Error('GitHub 存在非普通文件，请人工核对公开分支')
  }
  return files.sort(byPath)
}

async function mainHead(api) {
  const ref = await api('/git/ref/heads/main')
  if (ref.ref !== 'refs/heads/main' || ref.object?.type !== 'commit') throw Error('无法确认 GitHub main')
  return checkOid(ref.object.sha)
}

async function revision(api, sha) {
  const commit = await api('/git/commits/' + checkOid(sha))
  if (commit?.sha !== sha) throw Error('GitHub 源码提交不一致')
  const files = await inventory(api, commit.tree.sha)
  return { commit, files, digest: hash(files.map(entry)) }
}

function matches(state, version, source) {
  return state.commit.message.trim() === subject(version, source.digest) &&
    state.commit.parents?.length === 1 && state.commit.parents[0].sha === source.base &&
    state.digest === source.digest
}

export async function reviewBase(api, version, source, log) {
  const head = await mainHead(api)
  const state = await revision(api, head)
  if (source.base && head !== source.base) {
    if (matches(state, version, source)) return source.base
    throw Error('GitHub main 在准备草稿后发生变化，已停止同步，请核对远端改动')
  }
  const old = new Map(state.files.map(entry))
  const added = [], changed = []
  for (const file of source.files) {
    if (!old.has(file.path)) added.push(file.path)
    else if (old.get(file.path) !== file.sha) changed.push(file.path)
    old.delete(file.path)
  }
  log('GitHub main ' + head + ' · 新增 ' + added.length + ' · 修改 ' + changed.length + ' · 删除 ' + old.size)
  if (changed.length) log('修改 ' + changed.join('、'))
  if (old.size) log('删除 ' + [...old.keys()].join('、'))
  // A clean snapshot must not silently drop contributions made outside this flow.
  const home = state.files.map(f => f.path).join('|') === 'README.md|docs/assets/download-windows.svg'
  const previous = /^KotoBun v(\d+\.\d+\.\d+)\n\nPublic source SHA-256: ([0-9a-f]{64})$/.exec(state.commit.message.trim())
  if (!home && (!previous || previous[2] !== state.digest || previous[1].localeCompare(version,'en',{numeric:true}) >= 0)) {
    throw Error('GitHub main 存在独立改动或更新版本，请先核对并整合公开仓库')
  }
  return head
}

export async function syncSource(api, version, source, log) {
  const { base, digest, files } = source
  if (!oid.test(base) || hash(files.map(entry)) !== digest) throw Error('本次源码与草稿记录不符')
  const head = await mainHead(api)
  const state = await revision(api, head)
  if (head !== base) {
    if (!matches(state, version, source)) throw Error('GitHub main 已发生变化，停止同步')
    log('已核对并复用公开源码提交 ' + head)
    return head
  }
  const old = new Map(state.files.map(entry))
  const tree = []
  for (const {path, sha, bytes} of files) {
    const item = {path, mode:'100644', type:'blob'}
    if (old.get(path) === sha) item.sha = sha
    else if (/\.(png|ico|jpg|mp4)$/.test(path)) {
      const blob = await api('/git/blobs','POST',{content:bytes.toString('base64'), encoding:'base64'})
      if (blob.sha !== sha) throw Error('GitHub 素材校验失败 ' + path)
      item.sha = sha
    } else item.content = bytes.toString('utf8')
    tree.push(item)
  }
  // A complete reviewed tree reuses unchanged objects and excludes deleted files.
  const created = await api('/git/trees','POST',{tree})
  if (hash((await inventory(api, created.sha)).map(entry)) !== digest) throw Error('上传的源码与本地审核清单不一致')
  const commit = await api('/git/commits','POST',{message:subject(version,digest),tree:created.sha,parents:[base]})
  const target = checkOid(commit.sha)
  if (!matches(await revision(api,target), version, source) || await mainHead(api) !== base) {
    throw Error('源码提交或 GitHub main 发生变化，停止同步')
  }
  await api('/git/refs/heads/main','PATCH',{sha:target,force:false})
  if (await mainHead(api) !== target) throw Error('GitHub main 与刚同步的源码不一致')
  log('已公开源码提交 ' + target)
  return target
}

export async function verifySource(api, version, target, expected) {
  const ref = await api('/git/ref/tags/v' + version)
  if (ref.ref !== 'refs/tags/v' + version || ref.object?.type !== 'commit' || ref.object.sha !== target) {
    throw Error('GitHub 版本标签没有指向本次源码提交')
  }
  const state = await revision(api, target)
  if (state.commit.message.trim() !== subject(version,state.digest) ||
      (expected && !matches(state, version, expected))) throw Error('GitHub 版本源码与审核清单不符')
  return state.digest
}

if (process.argv[1] && resolve(process.argv[1]) === script) {
  try {
    if (process.argv.length !== 3) throw Error('用法 npm run source:preview -- 0.2.11')
    snapshot(dirname(dirname(script)), process.argv[2])
  } catch (error) { console.error(error.message); process.exitCode = 1 }
}
