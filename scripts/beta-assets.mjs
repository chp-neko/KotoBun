import { createHash, createPublicKey, verify } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'

const validVersion = value => typeof value === 'string' && /^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/.test(value)
function compare(a, b) {
  const x = a.split('.').map(Number), y = b.split('.').map(Number)
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]
}

function fields(value, required, optional = []) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    required.every(key => Object.hasOwn(value, key)) &&
    Object.keys(value).every(key => required.includes(key) || optional.includes(key))
}

function validPackage(item, file, maxBytes) {
  return item.file === file && Number.isSafeInteger(item.bytes) && item.bytes > 0 && item.bytes <= maxBytes &&
    typeof item.sha256 === 'string' && /^[a-f0-9]{64}$/.test(item.sha256)
}

function checkManifest(manifest, { version, publicKey, notes }) {
  const envelope = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(manifest))
  const key = publicKey?.type === 'public' ? publicKey : createPublicKey(publicKey)
  if (!fields(envelope, ['payload', 'signature']) || typeof envelope.payload !== 'string' ||
      typeof envelope.signature !== 'string' || key.asymmetricKeyType !== 'ed25519') {
    throw Error('更新清单或签名格式无效')
  }
  const { payload, signature } = envelope
  const raw = Buffer.from(signature, 'base64')
  if (raw.length !== 64 || raw.toString('base64') !== signature || !verify(null, Buffer.from(payload), key, raw)) {
    throw Error('更新清单签名无效')
  }
  const release = JSON.parse(payload)
  if (!fields(release, ['schema', 'product', 'platform', 'version', 'file', 'bytes', 'sha256', 'notes'], ['deltas']) ||
      release.schema !== 1 || release.product !== 'KotoBun' || release.platform !== 'win-x64' ||
      !validVersion(version) || release.version !== version ||
      !validPackage(release, 'KotoBun-' + version + '-win-x64.zip', 2 ** 31) ||
      typeof release.notes !== 'string' || release.notes.length > 2000 ||
      (notes !== undefined && release.notes !== notes)) {
    throw Error('更新清单与目标产品、版本、完整包或更新说明不符')
  }

  const { deltas = [] } = release
  if (!Array.isArray(deltas) || deltas.length > 3) throw Error('增量更新清单无效')
  const origins = new Set()
  for (const item of deltas) {
    if (!fields(item, ['from', 'file', 'bytes', 'sha256']) || !validVersion(item.from) ||
        compare(item.from, '0.2.11') < 0 || compare(item.from, version) >= 0 || origins.has(item.from) ||
        !validPackage(item, 'KotoBun-' + version + '-from-' + item.from + '-win-x64.delta.zip', release.bytes - 1)) {
      throw Error('增量包版本、文件名、大小或摘要无效')
    }
    origins.add(item.from)
  }
  return release
}

async function checkDirectory(path) {
  if (!(await lstat(path)).isDirectory() || relative(path, await realpath(path))) {
    throw Error('请使用真实目录，不能使用链接或目录联接：' + path)
  }
}

async function fileInfo(path) {
  const info = await lstat(path)
  if (!info.isFile() || info.nlink !== 1) throw Error('发布文件必须为独立普通文件：' + path)
  return info
}

async function readSmallFile(path, limit) {
  if ((await fileInfo(path)).size > limit) throw Error('发布文件过大：' + path)
  const data = await readFile(path)
  if (data.length > limit) throw Error('发布文件过大：' + path)
  return data
}

function smallAsset(path, data) {
  return { name: basename(path), path, bytes: data.length, sha256: createHash('sha256').update(data).digest('hex') }
}

async function packageAsset(dir, { file: name, bytes, sha256 }) {
  const path = join(dir, name)
  if ((await fileInfo(path)).size !== bytes) throw Error('发布包大小不符：' + name)
  const hash = createHash('sha256')
  let size = 0
  for await (const chunk of createReadStream(path)) {
    size += chunk.length
    if (size > bytes) throw Error('发布包大小不符：' + name)
    hash.update(chunk)
  }
  if (size !== bytes || hash.digest('hex') !== sha256) throw Error('发布包 SHA-256 校验失败：' + name)
  return { name, path, bytes, sha256 }
}

// dist can also contain older packages and private files. Only open explicitly approved names.
export async function readAssets(options) {
  const dir = resolve(options.dir)
  await checkDirectory(dir)
  const manifestPath = join(dir, 'latest.json')
  const manifest = await readSmallFile(manifestPath, 32768)
  const release = checkManifest(manifest, options)
  const sidecarPath = join(dir, release.file + '.sha256')
  const sidecar = await readSmallFile(sidecarPath, 256)
  const expected = release.sha256 + '  ' + release.file
  if (!sidecar.equals(Buffer.from(expected + '\n')) && !sidecar.equals(Buffer.from(expected + '\r\n'))) {
    throw Error('SHA-256 校验文件的摘要或文件名不符：' + basename(sidecarPath))
  }

  const assets = [await packageAsset(dir, release), smallAsset(sidecarPath, sidecar)]
  for (const delta of release.deltas ?? []) assets.push(await packageAsset(dir, delta))
  assets.push(smallAsset(manifestPath, manifest))
  return { manifest, release, assets }
}

function sameAssets(actual, expected) {
  return actual.manifest.equals(expected.manifest) && actual.assets.length === expected.assets.length &&
    actual.assets.every(({ name, sha256 }, i) => {
      const other = expected.assets[i]
      return name === other.name && sha256 === other.sha256
    })
}

async function checkArchive(dir, options, source) {
  const archive = await readAssets({ ...options, dir })
  const names = await readdir(dir)
  if (!sameAssets(archive, source) || names.length !== source.assets.length ||
      source.assets.some(item => !names.includes(item.name))) {
    throw Error('同版本归档内容不一致：' + dir)
  }
  return archive
}

async function exists(path) {
  try {
    await lstat(path)
    return true
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return false
  }
}

export async function archiveAssets({ destination, expected, promote = false, ...options }) {
  if (!isAbsolute(destination) || basename(destination) !== options.version) throw Error('请提供目标版本的绝对归档路径')
  const source = await readAssets(options)
  if (expected && !sameAssets(source, expected)) throw Error('发布文件已变化，无法归档，请重新核对线上版本')
  const parent = dirname(destination)
  if (!await exists(parent)) {
    await checkDirectory(dirname(parent))
    await mkdir(parent)
  }
  await checkDirectory(parent)
  if (await exists(destination)) return checkArchive(destination, options, source)

  if (promote) {
    // Once GitHub has the exact assets, move the verified candidate on the same
    // volume. Never move an unrelated directory or a candidate with extra files.
    const dir = resolve(options.dir)
    if (dir !== join(dirname(parent),'candidates',options.version) || basename(parent) !== 'releases') {
      throw Error('候选包路径不匹配')
    }
    await checkArchive(dir,options,source)
    await rename(dir,destination)
    return checkArchive(destination,options,source)
  }
  const staging = await mkdtemp(join(parent, '.beta-' + options.version + '-'))
  let moved = false
  try {
    for (const asset of source.assets) {
      await copyFile(asset.path, join(staging, asset.name), constants.COPYFILE_EXCL)
    }
    await checkArchive(staging, options, source)
    if (await exists(destination)) return await checkArchive(destination, options, source)
    await rename(staging, destination)
    moved = true
    return { ...source, assets: source.assets.map(asset => ({ ...asset, path: join(destination, asset.name) })) }
  } finally {
    if (!moved) await rm(staging, { recursive: true, force: true })
  }
}
