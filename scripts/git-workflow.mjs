import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(import.meta.url)
export const number = /^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/
export const compare = (a, b) => a.localeCompare(b, 'en', { numeric: true })
const topic = /^(?:feature|fix)\/[a-z0-9]+(?:-[a-z0-9]+)*$/
const configs = ['build/feedback.json', 'build/update-config.json', 'feedback/wrangler.jsonc', 'updates/wrangler.jsonc']
const read = path => readFileSync(path, 'utf8').replace(/^\uFEFF/, '')
const json = path => JSON.parse(read(path))
const sha = data => createHash('sha256').update(data).digest('hex')

function git(root, ...args) {
  try {
    return execFileSync('git', args, { cwd: root, windowsHide: true, encoding: 'utf8', stdio: 'pipe' }).trimEnd()
  } catch (e) {
    throw Error('Git ' + args[0] + ' 失败，' + (e.stderr?.trim() || e.message))
  }
}

export function readVersion(root) {
  const pkg = json(join(root, 'package.json'))
  const lock = json(join(root, 'package-lock.json'))
  if (typeof pkg.version !== 'string' || !number.test(pkg.version) ||
      pkg.version !== lock.version || pkg.version !== lock.packages?.['']?.version) {
    throw Error('package.json 与 package-lock.json 版本不一致')
  }
  return { pkg, lock }
}

export function readNotes(root, version) {
  if (typeof version !== 'string' || !number.test(version)) throw Error('版本号须使用三段数字，例如 0.2.11')
  const path = join(root, 'docs/releases', version + '.txt')
  if (!existsSync(path)) throw Error('请先写入更新公告 ' + path)
  const notes = read(path).trim()
  if (!notes || notes.length > 2000 || notes.includes('\0')) throw Error('更新公告须为 1 至 2000 个字符')
  const title = /^KotoBun (\d+\.\d+\.\d+)\b/.exec(notes)?.[1]
  if (title && title !== version) throw Error('更新公告开头版本号不匹配')
  return notes
}

// A release may be interrupted after committing the bump but before tagging it.
// Only accept the exact version-only change on top of the original candidate.
function isVersionCommit(root, base, version) {
  if (!/^[a-f0-9]{40,64}$/.test(base) ||
      git(root, 'log', '-1', '--format=%P%n%s') !== base + '\n' + message(version)) return false
  const paths = ['package-lock.json', 'package.json']
  if (git(root, 'diff', '--name-only', base, 'HEAD') !== paths.join('\n')) return false
  return paths.every(name => {
    const original = JSON.parse(git(root, 'show', base + ':' + name).replace(/^\uFEFF/, ''))
    original.version = version
    if (name === 'package-lock.json') original.packages[''].version = version
    return JSON.stringify(original) === JSON.stringify(json(join(root, name)))
  })
}

function workspace(root, clean = true) {
  if (!existsSync(join(root, '.git')) || git(root, 'rev-parse', '--show-prefix')) {
    throw Error('请在项目自己的 Git 仓库中操作')
  }
  const branch = git(root, 'branch', '--show-current')
  const head = git(root, 'rev-parse', '--verify', 'HEAD')
  const changes = git(root, 'status', '--porcelain=v1', '-z', '--untracked-files=all')
  if (clean && changes) throw Error('工作区有未提交的更改，请用 git status 核对后逐项提交')
  const dir = resolve(root, git(root, 'rev-parse', '--git-dir'))
  if (clean && ['MERGE_HEAD','REVERT_HEAD','CHERRY_PICK_HEAD','rebase-apply','rebase-merge','sequencer']
    .some(name => existsSync(join(dir, name)))) throw Error('请先完成当前 Git 合并或变基操作')
  return { branch, head, dir, dirty: Boolean(changes) }
}

function versions(root, group) {
  const dir = join(root, 'dist', group)
  return existsSync(dir) ? readdirSync(dir).filter(v => number.test(v)).sort(compare) : []
}

function tags(root) {
  return git(root, 'tag', '--list', 'v*', 'source/v*').split('\n').filter(Boolean)
}

function settings(root) {
  // Production endpoints are deliberately absent from the local source history.
  return sha(JSON.stringify(configs.map(name => {
    const path = join(root, name)
    return existsSync(path) ? sha(readFileSync(path)) : null
  })))
}

const message = version => 'chore(release): KotoBun ' + version
const label = version => 'source/v' + version

// Keep the source receipt in Git's local metadata, outside the upload directory.
export function releaseSource(root, version, resume = false) {
  const { branch, head, dir } = workspace(root)
  if (branch !== 'main') throw Error('正式发版须从 main 执行，请先完成当前分支')
  const current = readVersion(root).pkg.version
  readNotes(root, version)
  const note = 'docs/releases/' + version + '.txt'
  const list = read(join(root, 'scripts/public-files.txt')).split(/\r?\n/)
  if (!list.includes(note)) throw Error('请将更新公告加入 scripts/public-files.txt 并提交')
  git(root, 'ls-files', '--error-unmatch', '--', note, 'scripts/public-files.txt', 'package.json', 'package-lock.json')
  const path = join(dir, 'kotobun-releases', version + '.json')
  if (resume && !existsSync(path)) throw Error('缺少原始候选包的本地提交记录，无法确认续传来源')
  const receipt = resume ? json(path) : null
  const saved = Boolean(receipt && current === version && head !== receipt.head &&
    isVersionCommit(root, receipt.head, version))
  if (!saved && compare(version, current) <= 0) throw Error('该版本已经发布或未递增，请使用高于 ' + current + ' 的版本')
  const history = versions(root, 'releases')
  const candidates = versions(root, 'candidates')
  const refs = tags(root)
  const tagged = refs.includes(label(version))
  const sameTag = saved && tagged && git(root, 'rev-parse', 'refs/tags/' + label(version) + '^{commit}') === head
  if (refs.includes('v' + version) || (tagged && !sameTag)) {
    throw Error('本地已有同版本标签，拒绝覆盖 ' + version)
  }
  const known = [...history, ...refs.map(t => t.replace(/^(source\/)?v/, ''))]
  if (known.some(v => number.test(v) && compare(v, version) > 0)) throw Error('归档或标签中已有更新版本')
  if (!resume && (history.includes(version) || candidates.includes(version) || existsSync(path))) {
    throw Error('已有同版本归档、候选包或提交记录，请核对后使用 --resume')
  }
  const config = settings(root)
  if (receipt && ((!saved && receipt.head !== head) || receipt.config !== config)) {
    throw Error('当前提交或部署配置与候选包不符，请恢复原始版本后再续传')
  }

  function check() {
    const now = workspace(root)
    if (now.head !== head || now.branch !== branch || settings(root) !== config) {
      throw Error('发版期间分支、提交或部署配置发生变化')
    }
  }
  return {
    head, saved, check, publication: receipt?.publication,
    bind(manifest, publication) {
      check()
      const digest = sha(manifest)
      if (receipt) {
        if (receipt.publication?.base !== publication.base || receipt.publication?.digest !== publication.digest) {
          throw Error('公开源码或 GitHub 基线与原始候选包不符')
        }
        if (receipt.digest !== digest) throw Error('候选包清单与原始提交记录不符')
      } else {
        mkdirSync(dirname(path), { recursive: true })
        writeFileSync(path, JSON.stringify({ head, config, digest, publication }) + '\n', { flag: 'wx' })
      }
    },
    finish(recordVersion) {
      check()
      if (!saved) {
        recordVersion(root, version, () => {
          git(root, 'commit', '--only', '-m', message(version), '--', 'package.json', 'package-lock.json')
        })
      }
      const final = workspace(root)
      if (final.branch !== 'main' || !isVersionCommit(root, receipt?.head ?? head, version)) {
        throw Error('版本提交内容不符，请核对 main 和版本文件')
      }
      if (!tagged) git(root, 'tag', '-a', label(version), '-m', message(version), final.head)
    },
  }
}

export function workflow(root, args, log = console.log) {
  const [action, value] = args
  if (args.length !== (['start','check'].includes(action) ? 2 : 1)) throw Error('请检查 Git 命令参数')
  if (action === 'check') {
    const source = releaseSource(root, value)
    log('本地发版预检通过 · main · ' + source.head.slice(0, 10) + ' → ' + value)
    return
  }
  const { branch, head, dirty } = workspace(root, action !== 'status')
  switch (action) {
    case 'status': {
      const current = readVersion(root).pkg.version
      const next = read(join(root, 'scripts/public-files.txt')).split(/\r?\n/)
        .map(line => /^docs\/releases\/([\d.]+)\.txt$/.exec(line)?.[1])
        .filter(v => v && number.test(v) && compare(v, current) > 0).sort(compare)
      log((branch || '分离 HEAD') + ' · ' + head.slice(0, 10) + ' · ' + (dirty ? '有未提交更改' : '工作区干净'))
      log('项目版本 ' + current + ' · 待发布公告 ' + (next.join(', ') || '无'))
      log('最近归档 ' + (versions(root, 'releases').at(-1) || '无') +
        ' · 候选包 ' + (versions(root, 'candidates').join(', ') || '无'))
      log('源码标签 ' + (tags(root).filter(t => t.startsWith('source/')).join(', ') || '无'))
      break
    }
    case 'start':
      if (branch !== 'main') throw Error('请从 main 创建分支')
      if (!topic.test(value)) throw Error('请使用 feature/名称 或 fix/名称，名称由小写英文、数字及短横线组成')
      git(root, 'switch', '-c', value)
      log('已创建并切换到 ' + value)
      break
    case 'finish':
      if (!topic.test(branch)) throw Error('请在 feature/* 或 fix/* 分支上执行')
      if (git(root, 'merge-base', 'main', head) !== git(root, 'rev-parse', 'refs/heads/main')) {
        throw Error('main 与当前分支已分叉，请先在当前分支处理 git rebase main')
      }
      git(root, 'switch', 'main')
      git(root, 'merge', '--ff-only', head)
      log('已回到 main，保留分支 ' + branch)
      break
    default: throw Error('可用操作为 status、start、finish、check')
  }
}

if (process.argv[1] && resolve(process.argv[1]) === script) {
  try { workflow(dirname(dirname(script)), process.argv.slice(2)) }
  catch (e) { console.error(e.message); process.exitCode = 1 }
}
