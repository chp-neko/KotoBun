import { execFileSync } from 'node:child_process'
import { createInterface } from 'node:readline/promises'
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { snapshot } from './beta-source.mjs'
import { createGitHub } from './beta-github.mjs'
import { archiveAssets, readAssets } from './beta-assets.mjs'
import { verifyOnline } from './beta-online.mjs'
import { buildCandidate } from './beta-build.mjs'
import { compare, number, readNotes, readVersion, releaseSource } from './git-workflow.mjs'

const script = fileURLToPath(import.meta.url)
const usage = 'npm run release:beta -- <版本号> [--dry-run | --draft-only | --resume | --verify-only]'
const text = path => readFileSync(path, 'utf8').replace(/^\uFEFF/, '')
const json = path => JSON.parse(text(path))

export function parseArgs(args) {
  const modes = ['--dry-run', '--draft-only', '--resume', '--verify-only']
  const version = args.find(arg => number.test(arg))
  const flag = args.find(arg => modes.includes(arg))
  if (!version || args.length !== (flag ? 2 : 1)) throw Error('请使用三段数字版本号和一个可选模式。用法 ' + usage)
  return { version, mode: flag ? flag.slice(2) : 'release' }
}

// The announcement and its manifest entry are already part of the reviewed commit.
function recordVersion(root, version, commit) {
  const { pkg, lock } = readVersion(root)
  pkg.version = lock.version = lock.packages[''].version = version
  const files = new Map([[join(root,'package.json'), JSON.stringify(pkg, null, 2) + '\n'],
    [join(root,'package-lock.json'), JSON.stringify(lock, null, 2) + '\n']])
  const changed = new Map()
  try {
    for (const [path, contents] of files) {
      const before = readFileSync(path, 'utf8')
      const after = before.includes('\r\n') ? contents.replace(/\n/g, '\r\n') : contents
      if (before === after) continue
      const tmp = path + '.beta-' + process.pid
      writeFileSync(tmp, after, {flag:'wx'})
      try { renameSync(tmp, path) } finally { if (existsSync(tmp)) unlinkSync(tmp) }
      changed.set(path,before)
    }
    commit()
  } catch (e) {
    for (const [path, before] of changed) writeFileSync(path, before)
    throw e
  }
}

function makeNotes(repo, release) {
  const {file, bytes, sha256, notes, version} = release
  const url = 'https://github.com/' + repo + '/releases/download/v' + version + '/' + file
  return [
    '**[下载 Windows x64 便携版（' + (bytes / 2 ** 20).toFixed(1) + ' MiB）](' + url + ')**',
    notes, '### 安装与更新',
    '首次使用请完整解压 ZIP，然后运行 KotoBun.exe。已有用户请打开「设置 → 软件更新 → 检查更新」，下载后按提示备份并重启。',
    '更新清单和增量包供应用使用，无需手动下载。Windows 程序暂未进行发布者代码签名。FFmpeg 配套源码与许可见程序的 licenses 目录。',
    '### 完整包 SHA-256', '    ' + sha256 + '  ' + file,
  ].join('\n\n')
}

async function ask(version) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return false
  const terminal = createInterface({ input: process.stdin, output: process.stdout })
  try {
    const answer = await terminal.question('输入 ' + version + ' 同时公开源码和内测版，按 Enter 保留草稿 > ')
    return answer.trim() === version
  } finally { terminal.close() }
}

export async function runRelease({ root, version, mode = 'release', github, build = buildCandidate,
  verify = verifyOnline, prepare = snapshot, confirm = ask, log = console.log }) {
  if (!number.test(version) || !['release','dry-run','verify-only','resume','draft-only'].includes(mode)) throw Error(usage)
  const { feed, publicKey } = json(join(root,'build/update-config.json'))
  const repo = json(join(root,'updates/wrangler.jsonc')).vars.RELEASE_REPO
  const dryRun = mode === 'dry-run'
  const checkOnly = mode === 'verify-only'
  const { pkg } = readVersion(root)
  const destination = join(root, 'dist/candidates', version)
  const archive = join(root, 'dist/releases', version)
  if (!checkOnly && compare(version, pkg.version) < 0) throw Error('不能发布比项目版本更旧的版本')
  const notes = checkOnly ? undefined : readNotes(root, version)
  log('KotoBun v' + version + ' · ' + (dryRun ? '本地演练，不上传' : repo + ' · ' + mode))
  if (dryRun) {
    prepare(root, version, log)
    const { release } = await build({ root, version, notes, dryRun: true, log })
    log('演练通过，临时签名和测试包已清理。完整包 ' + release.bytes + ' 字节，未访问 GitHub 发布接口。')
    return { state: 'rehearsed', version, bytes: release.bytes }
  }
  if (!/^[\w-]+\/[\w-]+$/.test(repo) || repo === 'your-account/your-public-repo' ||
      !/^https:\/\/[\w.-]+(?::\d+)?\/windows\/latest\.json$/.test(feed) || !publicKey) {
    throw Error('请核对发布仓库、签名公钥和 HTTPS 更新清单地址')
  }
  const sourceGit = checkOnly ? null : releaseSource(root, version, mode === 'resume')
  if (sourceGit) log('本地源码 main · ' + sourceGit.head.slice(0, 10))
  const gh = github ?? createGitHub({root,repo,log})
  const remote = await gh.inspect(version)
  const published = remote.state === 'published'
  if (checkOnly && !published) throw Error('该版本尚未公开发布，不能执行线上核验')
  if (published && !checkOnly && mode !== 'resume') throw Error('该版本已经发布，拒绝覆盖。核验请使用 --verify-only')
  const existing = existsSync(archive)
  if (sourceGit?.saved && !published) throw Error('本地已记录版本，远端状态不符')
  if (existing && !published) throw Error('已有同版本历史归档，拒绝覆盖')
  let publication
  if (!checkOnly) {
    publication = prepare(root, version, log)
    const saved = sourceGit.publication
    if (mode === 'resume' && (!saved || saved.digest !== publication.digest)) {
      throw Error('公开源码与原始候选包不符，请恢复原提交和素材后重试')
    }
    if (saved) publication.base = saved.base
    if (!published) publication.base = await gh.review(version, publication)
  }
  const dir = existing ? archive : destination
  const source = { dir, publicKey, version, notes }
  if (checkOnly || mode === 'resume') {
    if (!existsSync(dir)) throw Error('本地缺少已验收的候选包或归档 ' + dir)
    log('复核已有文件，跳过重新打包和签名')
  } else {
    if (remote.state !== 'absent' || existsSync(destination)) {
      throw Error('已有同版本草稿或候选包。请核对后使用 --resume 继续，避免重新打包')
    }
    mkdirSync(dirname(destination), {recursive:true})
    await build({ root, version, notes, dryRun: false, destination, log })
  }
  const bundle = await readAssets(source)
  const { manifest, release, assets } = bundle
  if (publication) sourceGit.bind(manifest, {base:publication.base, digest:publication.digest})
  const request = { version, assets, notes: makeNotes(repo,release), publication }
  const resume = 'npm run release:beta -- ' + version + ' --resume'
  let id = remote.id
  if (!published) {
    log('准备上传 GitHub 内测草稿，附件仅限以下文件')
    for (const item of assets) log('  ' + item.name + '  (' + item.bytes + ' 字节)')
    let draft
    try { draft = await gh.draft(request) }
    catch (e) { throw Error('草稿未就绪，保留候选文件。处理以下问题后可执行 ' + resume + '\n' + e.message) }
    id = draft.id
    log('已核对 GitHub 草稿及全部附件 ' + draft.url)
    log(request.notes)
    log('确认后会将上述审核源码提交到 ' + repo + ' 的 main，再发布 v' + version + '。')
    log('若源码已经同步，续传会复用该提交。')
    if (mode === 'draft-only' || !await confirm(version)) {
      log('保留草稿，未公开发布。继续请执行 npm run release:beta -- ' + version + ' --resume')
      return { state: 'draft', version, url: draft.url }
    }
    sourceGit.check()
    try { await gh.publish({ ...request, id, check: sourceGit.check }) }
    catch (e) { throw Error('发布未完成，源码可能已经公开。可执行 ' + resume + ' 核对状态并继续。\n' + e.message) }
    log('GitHub 已公开内测版，开始核对线上文件')
  }
  let info
  try {
    info = await gh.verify({version, assets, id, publication})
    if (!existing && !checkOnly) {
      await archiveAssets({ ...source, destination: archive, expected: bundle, promote: true })
    }
    sourceGit?.finish(recordVersion)
  } catch (e) {
    if (checkOnly) throw e
    throw Error('版本已公开，附件核对、归档或本地版本记录还未完成。请执行 ' + resume + ' 恢复。\n' + e.message)
  }
  log('已核对 GitHub 附件和本地文件 ' + (checkOnly ? dir : archive))
  try {
    await verify({ feed, repo, manifest, log })
  } catch (error) {
    throw Error('版本已经公开，但线上验证未通过。请勿重复发布。可执行 npm run release:beta -- ' +
      version + ' --verify-only\n' + error.message)
  }
  log('验证通过 · v' + version + ' · ' + assets.length + ' 个附件 · ' + (release.deltas?.length ?? 0) + ' 个增量包')
  log(info.url)
  log(new URL('download', feed).href)
  return { state: 'verified', version, url: info.url, archive: checkOnly ? dir : archive }
}

if (process.argv[1] && resolve(process.argv[1]) === script) {
  const args = process.argv.slice(2)
  if (args.includes('--help')) console.log(usage)
  else {
    try {
      const root = dirname(dirname(script))
      const options = parseArgs(args)
      if (!['dry-run','verify-only'].includes(options.mode)) {
        execFileSync('python', ['-X', 'utf8', '-B', 'scripts/check_public_files.py', '--index'],
          { cwd: root, stdio: 'inherit', windowsHide: true })
      }
      await runRelease({root, ...options})
    } catch (e) { console.error('发版流程已停止\n' + e.message); process.exitCode = 1 }
  }
}
