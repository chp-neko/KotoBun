import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { archiveAssets, readAssets } from './beta-assets.mjs'

function execute(cwd, exe, args, env, timeout = 1800000) {
  const run = spawnSync(exe, args, { cwd, env, stdio: 'inherit', windowsHide: true, timeout })
  if (run.error || run.status !== 0) {
    throw Error('命令失败 ' + [exe, ...args].join(' ') + '（' + (run.error?.code || run.status) + '）')
  }
}

export async function buildCandidate({ root, version, notes, dryRun, destination, log = console.log }) {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('请在 Windows x64 构建便携版')
  const local = join(root, '.local')
  mkdirSync(local, { recursive: true })
  if (realpathSync(local) !== local) throw Error('构建目录不能是链接')
  const pyDir = 'tools/ocr_subs/.venv'
  const python = join(root, pyDir, 'Scripts/python.exe')
  const node = process.execPath
  const key = resolve(root, process.env.KOTOBUN_SIGNING_KEY || '.local/update-signing.pem')
  if (!dryRun && !existsSync(key)) throw Error('缺少签名私钥，请检查 KOTOBUN_SIGNING_KEY 或 .local/update-signing.pem')
  const work = mkdtempSync(join(local, 'kb-'))
  const env = { ...process.env, PYTHONUTF8: '1' }
  for (const name of Object.keys(env)) {
    if (/^(KOTOBUN_|SUBTRAINER_|GH_|GITHUB_|ELECTRON_|NODE_OPTIONS$|PYTHONOPTIMIZE$)/i.test(name)) delete env[name]
  }
  const links = []
  try {
    log('在隔离目录准备 v' + version + '，仅复制审核过的项目文件')
    execute(root, python, ['-B', 'scripts/stage_beta.py', work, version, dryRun ? 'rehearsal' : 'production'], env)
    for (const dir of ['node_modules', pyDir]) {
      const link = join(work, dir)
      symlinkSync(join(root, dir), link, 'junction')
      links.push(link)
    }
    const py = join(work, pyDir, 'Scripts/python.exe')
    const run = (exe, ...args) => execute(work, exe, args, env)
    if (dryRun) run(node, 'scripts/update-release.mjs', 'init')
    const { publicKey } = JSON.parse(readFileSync(join(work, 'build/update-config.json'), 'utf8'))
    const options = { version, publicKey, notes, dir: join(work, 'dist') }
    log('运行应用、更新、OCR 和发布流程测试')
    run(node, 'scripts/copy-dict.mjs')
    run(py, '-B', 'scripts/export_source.py', '--check')
    run(node, '--test', 'feedback/worker.test.mjs', 'updates/worker.test.mjs',
      ...readdirSync(join(work, 'tests')).filter(name => /^beta-.*\.test\.mjs$/.test(name)).map(name => 'tests/' + name))
    run(py, '-B', 'tests/test_update.py')
    run(py, '-B', 'tests/test_update_release.py')
    run(py, '-B', '-m', 'unittest', 'discover', '-s', 'tools/ocr_subs')
    const vitestEnv = { ...env, KOTOBUN_TEST_LARGE_BACKUP: '1' }
    if (process.env.SUBTRAINER_TEST_DICT) vitestEnv.SUBTRAINER_TEST_DICT = resolve(root,process.env.SUBTRAINER_TEST_DICT)
    execute(work, node, ['node_modules/vitest/vitest.mjs', 'run'], vitestEnv)
    log('类型检查、编译和 Windows x64 打包')
    run(node, 'node_modules/vue-tsc/bin/vue-tsc.js', '--noEmit')
    run(node, 'node_modules/electron-vite/bin/electron-vite.js', 'build')
    run(py, '-I', '-B', 'scripts/package_windows.py')
    const history = join(root, 'dist/releases')
    const signEnv = dryRun ? env : { ...env, KOTOBUN_SIGNING_KEY: key, KOTOBUN_RELEASE_HISTORY: history,
      KOTOBUN_DELTA_FROM: process.env.KOTOBUN_DELTA_FROM || '' }
    execute(work, node, ['scripts/update-release.mjs', 'sign'], signEnv)
    const checked = await readAssets(options)
    log('签名与本地附件通过校验，启动真实便携程序并验证升级')
    run(py, '-B', 'tests/smoke-portable.py')
    const upgrades = checked.release.deltas?.map(d => d.from) ?? []
    const previous = existsSync(history) && readdirSync(history)
      .filter(v => /^\d+\.\d+\.\d+$/.test(v) && v.localeCompare(version, 'en', { numeric: true }) < 0)
      .sort((a,b) => b.localeCompare(a, 'en', { numeric: true }))[0]
    const bases = new Set(upgrades)
    if (previous) bases.add(previous)
    if (!bases.size) bases.add(null)
    for (const from of bases) {
      const smoke = { ...env, KOTOBUN_TEST_ONLINE: '1' }
      if (from) {
        const dir = join(history,from)
        const publisher = JSON.parse(readFileSync(join(root,'build/update-config.json'),'utf8')).publicKey
        const origin = await readAssets({ dir, version: from, publicKey: publisher })
        smoke.KOTOBUN_TEST_PREVIOUS_ZIP = join(dir, origin.release.file)
        smoke.KOTOBUN_TEST_BASE_VERSION = from
        if (dryRun) smoke.KOTOBUN_TEST_REHEARSAL = '1'
        if (upgrades.includes(from)) smoke.KOTOBUN_TEST_DELTA = '1'
      }
      execute(work, py, ['-B', 'tests/smoke-update.py'], smoke)
    }
    if (dryRun) return checked
    log('保存已验收的候选包，供上传和中断恢复使用')
    return await archiveAssets({ ...options, destination, expected: checked })
  } finally {
    // Detach the two read-only dependency junctions before removing this job's scratch directory.
    for (const link of links.reverse()) unlinkSync(link)
    if (dirname(work) === local) rmSync(work, { recursive: true, force: true, maxRetries: 5 })
  }
}
