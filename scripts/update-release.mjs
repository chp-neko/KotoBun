// node scripts/update-release.mjs init [https://.../latest.json]
// node scripts/update-release.mjs sign [notes.txt]
import { createHash, generateKeyPairSync, sign, verify } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { rm } from 'node:fs/promises'

const root = fileURLToPath(new URL('../', import.meta.url))
const keyFile = process.env.KOTOBUN_SIGNING_KEY || join(root, '.local', 'update-signing.pem')
const config = join(root, 'build', 'update-config.json')
const [command, arg] = process.argv.slice(2)
const read = file => JSON.parse(readFileSync(file, 'utf8'))
const url = arg || ''
if (command === 'init' || command === 'feed') {
  if (url) {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.hash || parsed.search || parsed.pathname.endsWith('/')) {
      throw Error('请提供完整的 HTTPS 更新清单地址，不含凭据、查询参数或片段')
    }
  }
  let publicKey
  if (command === 'init') {
    if (existsSync(config) || existsSync(keyFile)) throw Error('已有更新签名配置，请保留原密钥，使用 feed 修改默认地址')
    mkdirSync(join(root, '.local'), { recursive: true })
    const pair = generateKeyPairSync('ed25519')
    publicKey = pair.publicKey.export({ type: 'spki', format: 'pem' })
    writeFileSync(keyFile, pair.privateKey.export({ type: 'pkcs8', format: 'pem' }), { flag: 'wx', mode: 0o600 })
  } else {
    publicKey = read(config).publicKey
  }
  writeFileSync(config, JSON.stringify({ publicKey, feed: url }, null, 2) + '\n')
  console.log('更新公钥已配置。请单独保管签名私钥，私钥不会随包分发。')
} else if (command === 'sign') {
  const { version } = read(join(root, 'package.json'))
  const numeric = /^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/
  const compare = (a, b) => {
    const x = a.split('.').map(Number), y = b.split('.').map(Number)
    return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]
  }
  if (typeof version !== 'string' || !numeric.test(version)) throw Error('版本号必须为三段数字')
  const file = 'KotoBun-' + version + '-win-x64.zip'
  const zip = join(root, 'dist', file)
  const changelog = join(root, 'docs', 'releases', version + '.txt')
  const notes = arg ? readFileSync(arg, 'utf8').trim() : existsSync(changelog) ? readFileSync(changelog, 'utf8').trim() : ''
  if (notes.length > 2000) throw Error('更新说明过长')
  const digest = async path => {
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(path)) hash.update(chunk)
    return hash.digest('hex')
  }
  const bytes = statSync(zip).size
  if (!Number.isSafeInteger(bytes) || bytes <= 0 || bytes > 2 ** 31) throw Error('完整包大小无效')
  const sha256 = await digest(zip)
  if (sha256 !== readFileSync(zip + '.sha256', 'utf8').trim().split(/\s/)[0]) throw Error('ZIP 校验失败')
  const expectedKey = read(config).publicKey
  // Earlier builds can only install the full package, even if we produce a delta.
  const eligible = value => numeric.test(value) && compare(value, '0.2.11') >= 0 && compare(value, version) < 0
  const history = process.env.KOTOBUN_RELEASE_HISTORY || join(root, 'dist', 'releases')
  const requested = process.env.KOTOBUN_DELTA_FROM?.trim()
  let origins = []
  if (requested && requested !== 'none') {
    origins = requested.split(',').map(value => value.trim())
    if (origins.length > 3 || new Set(origins).size !== origins.length || !origins.every(eligible)) {
      throw Error('请选择最多三个不重复的增量来源版本，版本应从 0.2.11 起且低于目标版本')
    }
  } else if (!requested && existsSync(history)) {
    origins = readdirSync(history, { withFileTypes: true })
      .filter(item => item.isDirectory() && eligible(item.name))
      .map(item => item.name).sort((a, b) => compare(b, a)).slice(0, 3)
  }
  if (!requested && !origins.length && compare(version, '0.2.11') > 0) {
    console.warn('未找到支持增量更新的旧版，请检查 dist/releases。此次清单仅提供完整包。')
  }
  const deltas = []
  const venv = join(root, 'tools', 'ocr_subs', '.venv', 'Scripts', 'python.exe')
  const python = existsSync(venv) ? venv : process.platform === 'win32' ? 'python' : 'python3'
  for (const from of origins) {
    const previous = join(history, from)
    const manifestFile = join(previous, 'latest.json')
    const oldFile = 'KotoBun-' + from + '-win-x64.zip'
    const oldZip = join(previous, oldFile)
    if (!existsSync(manifestFile) || !existsSync(oldZip) || statSync(manifestFile).size > 32768) {
      throw Error('请核对已归档的旧版本完整包和签名清单：' + from)
    }
    const { payload, signature } = read(manifestFile)
    if (typeof payload !== 'string' || typeof signature !== 'string' ||
        !verify(null, Buffer.from(payload), expectedKey, Buffer.from(signature, 'base64'))) {
      throw Error('旧版本清单签名无效：' + from)
    }
    const release = JSON.parse(payload)
    if (release.schema !== 1 || release.product !== 'KotoBun' || release.platform !== 'win-x64' ||
        release.version !== from || release.file !== oldFile || release.bytes !== statSync(oldZip).size ||
        release.bytes <= 0 || release.bytes > 2 ** 31 || release.sha256 !== await digest(oldZip) ||
        (existsSync(oldZip + '.sha256') && release.sha256 !== readFileSync(oldZip + '.sha256', 'utf8').trim().split(/\s/)[0])) {
      throw Error('旧版本清单、ZIP 和校验文件不一致：' + from)
    }
    const deltaFile = 'KotoBun-' + version + '-from-' + from + '-win-x64.delta.zip'
    const deltaPath = join(root, 'dist', deltaFile)
    const helper = spawnSync(python, ['-I', '-B', 'scripts/update_worker.py', 'build-delta',
      oldZip, zip, deltaPath, from, version], {
      cwd: root, encoding: 'utf8', windowsHide: true, timeout: 1800000, maxBuffer: 4 * 1024 * 1024,
    })
    if (helper.error || helper.status !== 0) {
      throw Error('生成 ' + from + ' → ' + version + ' 增量包失败：' +
        String(helper.error || helper.stderr || helper.stdout).slice(-1200))
    }
    const deltaBytes = statSync(deltaPath).size
    if (!Number.isSafeInteger(deltaBytes) || deltaBytes < 1) throw Error('增量更新包大小无效：' + deltaFile)
    if (deltaBytes >= bytes) {
      await rm(deltaPath, { force: true })
      console.log('增量包不小于完整包，保留完整包：' + deltaFile)
      continue
    }
    deltas.push({ from, file: deltaFile, bytes: deltaBytes, sha256: await digest(deltaPath) })
    console.log('已生成增量包 ' + from + ' → ' + version + '：' +
      (deltaBytes / 1024).toFixed(1) + ' KiB（完整包 ' + (bytes / 1048576).toFixed(1) + ' MiB）')
  }
  const payload = JSON.stringify({
    product: 'KotoBun', platform: 'win-x64', schema: 1, version, file, bytes, sha256, notes,
    ...(deltas.length ? { deltas } : {}),
  })
  const signature = sign(null, Buffer.from(payload), readFileSync(keyFile))
  if (!verify(null, Buffer.from(payload), expectedKey, signature)) throw Error('签名密钥与应用公钥不符')
  writeFileSync(join(root, 'dist', 'latest.json'), JSON.stringify({ payload, signature: signature.toString('base64') }, null, 2) + '\n')
  console.log('已生成 dist/latest.json 和签名。先上传 ' + [file, ...deltas.map(item => item.file)].join('、') + '，再上传 latest.json。')
} else throw Error('请指定 init、feed 或 sign')
