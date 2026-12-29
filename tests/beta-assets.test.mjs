import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { link, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { archiveAssets, readAssets } from '../scripts/beta-assets.mjs'

const hash = data => createHash('sha256').update(data).digest('hex')
const zip = Buffer.alloc(1024, 1)
const patch = Buffer.from('test delta')
const notes = '修复问题\n内容已更新'

async function fixture(t, version = '0.10.12', origins = ['0.10.11', '0.9.99', '0.2.11']) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'kotobun-assets-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dir = join(root, 'dist')
  await mkdir(dir)
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const file = 'KotoBun-' + version + '-win-x64.zip'
  const release = { schema: 1, product: 'KotoBun', platform: 'win-x64', version, file,
    bytes: zip.length, sha256: hash(zip), notes }
  await writeFile(join(dir, file), zip)
  const checksum = hash(zip) + '  ' + file
  const sidecar = join(dir, file + '.sha256')
  await writeFile(sidecar, checksum + '\r\n')
  if (origins.length) {
    release.deltas = origins.map(from => ({
      from, file: 'KotoBun-' + version + '-from-' + from + '-win-x64.delta.zip',
      bytes: patch.length, sha256: hash(patch),
    }))
    for (const delta of release.deltas) await writeFile(join(dir, delta.file), patch)
  }

  const manifestPath = join(dir, 'latest.json')
  async function save(data = release) {
    // Non-canonical whitespace inside the signed string must be preserved.
    const payload = JSON.stringify(data, null, 2)
    const signature = sign(null, Buffer.from(payload), privateKey).toString('base64')
    const manifest = Buffer.from(JSON.stringify({ payload, signature }) + '\n')
    await writeFile(manifestPath, manifest)
    return manifest
  }
  const manifest = await save()
  const options = { dir, version, notes, publicKey: publicKey.export({ type: 'spki', format: 'pem' }) }
  const destination = join(dir, 'releases', version)
  return { root, options, destination, release, manifest, manifestPath, sidecar, checksum, save }
}

test('only explicitly signed packages, the exact checksum and latest.json are selected in upload order', async t => {
  const { options, release, manifest } = await fixture(t)
  const { dir } = options
  for (const name of ['private.pptx', 'KotoBun-0.2.10-win-x64.zip', 'stale.delta.zip', 'ffmpeg-sources.zip']) {
    await writeFile(join(dir, name), 'unrelated')
  }
  const result = await readAssets(options)
  assert.deepEqual(result.manifest, manifest)
  assert.deepEqual(result.release, release)
  assert.deepEqual(result.assets.map(item => item.name), [
    release.file, release.file + '.sha256', ...release.deltas.map(item => item.file), 'latest.json',
  ])
  for (const asset of result.assets) {
    const path = join(dir, asset.name)
    const data = await readFile(path)
    assert.deepEqual(asset, { name: asset.name, path, bytes: data.length, sha256: hash(data) })
  }
})

test('first supported version has no patch and accepts LF checksums', async t => {
  const { options, checksum, sidecar } = await fixture(t, '0.2.11', [])
  await writeFile(sidecar, checksum + '\n')
  const result = await readAssets({ ...options, notes: undefined })
  assert.equal(result.assets.length, 3)
  assert.equal(result.assets.at(-1).name, 'latest.json')
})

test('reject malformed or modified envelopes, foreign keys and stale release details', async t => {
  const { options, manifest, manifestPath } = await fixture(t)
  await assert.rejects(readAssets({ ...options, publicKey: generateKeyPairSync('ed25519').publicKey }), /签名/)
  await assert.rejects(readAssets({ ...options, notes: 'stale' }), /更新说明/)
  await assert.rejects(readAssets({ ...options, version: '0.11.0' }), /版本/)
  const { payload, signature } = JSON.parse(manifest)
  for (const data of ['{', 'null', '{}', ' '.repeat(32769), JSON.stringify({ payload: payload + ' ', signature }),
    JSON.stringify({ payload, signature: signature + '?' }), JSON.stringify({ payload, signature, extra: true })]) {
    await writeFile(manifestPath, data)
    await assert.rejects(readAssets(options))
  }
})

test('a valid signature cannot authorize foreign, invalid, oversized or unsafe package metadata', async t => {
  const { options, save, release } = await fixture(t)
  for (const changes of [
    { schema: 2 }, { product: 'Other' }, { platform: 'mac' }, { file: '../' + release.file },
    { extra: 'unexpected' }, { bytes: 0 }, { bytes: 1.5 }, { bytes: 2 ** 31 + 1 },
    { sha256: 'A'.repeat(64) }, { notes: ' '.repeat(2001) }, { notes: 7 },
  ]) {
    await save({ ...release, ...changes })
    await assert.rejects(readAssets({ ...options, notes: undefined }), /清单与目标/)
  }
  for (const version of ['1.02.3', '0.1', '1.2.3-beta', '1.2.1000000000', '../0.10.12']) {
    await save({ ...release, version, file: 'KotoBun-' + version + '-win-x64.zip' })
    await assert.rejects(readAssets({ ...options, version }), /清单与目标/)
  }
  const [delta] = release.deltas
  for (const deltas of [
    null, {}, [null], [delta, delta], [...release.deltas, delta],
    [{ ...delta, bytes: release.bytes }], [{ ...delta, bytes: 0 }],
    [{ ...delta, file: '../' + delta.file }], [{ ...delta, sha256: 'x'.repeat(64) }],
    ...['0.2.10', '0.10.12', '0.10.13', '0.012.9'].map(from => [{ ...delta, from, file: delta.file.replace(delta.from, from) }]),
  ]) {
    await save({ ...release, deltas })
    await assert.rejects(readAssets(options), /增量/)
  }
})

test('reject tampered ZIPs, truncated deltas and replaced checksum contents', async t => {
  const { options, release, sidecar, checksum } = await fixture(t)
  for (const text of [checksum + '\nother', checksum + '.bak\n', checksum.replace('  ', ' ') + '\n',
    '0'.repeat(64) + checksum.slice(64) + '\n', 'a'.repeat(257)]) {
    await writeFile(sidecar, text)
    await assert.rejects(readAssets(options), /校验文件|过大/)
  }
  await writeFile(sidecar, checksum + '\n')
  const path = join(options.dir, release.deltas[0].file)
  await writeFile(path, Buffer.alloc(patch.length))
  await assert.rejects(readAssets(options), /SHA-256/)
  await writeFile(path, '')
  await assert.rejects(readAssets(options), /大小/)
  await writeFile(path, patch)
  await writeFile(join(options.dir, release.file), Buffer.alloc(zip.length))
  await assert.rejects(readAssets(options), /SHA-256/)
})

test('ordinary files only, no hard links or redirected directories', async t => {
  const { root, options, manifestPath, sidecar } = await fixture(t)
  const junction = join(root, 'redirect')
  await symlink(options.dir, junction, 'junction')
  await assert.rejects(readAssets({ ...options, dir: junction }), /真实目录/)
  await link(sidecar, join(root, 'linked'))
  await assert.rejects(readAssets(options), /普通文件/)
  await rm(manifestPath)
  await mkdir(manifestPath)
  await assert.rejects(readAssets(options), /普通文件/)
})

test('archive only approved assets, reuse an identical archive, keep conflicts untouched', async t => {
  const { options, destination, release } = await fixture(t)
  const config = { ...options, destination }
  await writeFile(join(options.dir, 'private.docx'), 'skip')
  const archived = await archiveAssets(config)
  assert.deepEqual(archived, await readAssets({ ...options, dir: destination }))
  assert.deepEqual((await readdir(destination)).sort(), archived.assets.map(item => item.name).sort())
  assert.deepEqual(await archiveAssets(config), archived)
  const extra = join(destination, 'unexpected.txt')
  await writeFile(extra, 'keep')
  await assert.rejects(archiveAssets(config), /不一致/)
  assert.equal(await readFile(extra, 'utf8'), 'keep')
  await rm(extra)
  const path = join(destination, release.file)
  await writeFile(path, 'conflict')
  await assert.rejects(archiveAssets(config))
  assert.equal(await readFile(path, 'utf8'), 'conflict')
  assert.deepEqual(await readdir(join(options.dir, 'releases')), [options.version])
})

test('reject unsafe archive destinations and recheck input on retry', async t => {
  const { options, destination, root, manifestPath } = await fixture(t)
  for (const path of [options.version, join(root, 'old')]) {
    await assert.rejects(archiveAssets({ ...options, destination: path }), /归档路径/)
  }
  await symlink(root, join(options.dir, 'releases'), 'junction')
  await assert.rejects(archiveAssets({ ...options, destination }), /真实目录/)
  await writeFile(manifestPath, '{}')
  await assert.rejects(archiveAssets({ ...options, destination }), /清单/)
  assert.deepEqual(await readdir(root), ['dist'])
})

test('archive must match the exact assets published even if another valid build uses the same version', async t => {
  const { options, destination, sidecar, checksum, release, save } = await fixture(t)
  const expected = await readAssets(options)
  const config = { ...options, destination, expected }
  await writeFile(sidecar, checksum + '\n')
  await assert.rejects(archiveAssets(config), /发布文件已变化/)
  await writeFile(sidecar, checksum + '\r\n')
  await save({ ...release, deltas: [] })
  await assert.rejects(archiveAssets(config), /发布文件已变化/)
  await save()
  const archived = await archiveAssets(config)
  assert.deepEqual(archived.manifest, expected.manifest)
})
