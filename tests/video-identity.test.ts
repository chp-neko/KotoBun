import { afterEach, beforeEach, expect, it } from 'vitest'
import { copyFileSync, linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { VideoIdentityIndex } from '../electron/main/videoIdentity'
import { VideoLibrary } from '../electron/main/library'

let directory: string
let indexPath: string
let original: string

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'subtrainer-identity-'))
  indexPath = join(directory, 'index.json')
  original = join(directory, 'old.mp4')
  writeFileSync(original, 'video')
})

afterEach(() => rmSync(directory, { recursive: true, force: true }))

it('finds the same file after restart and reuses the recorded spelling', async () => {
  new VideoIdentityIndex(indexPath).remember(original)
  const renamed = join(directory, '第 12 集.mp4')
  renameSync(original, renamed)

  const index = new VideoIdentityIndex(indexPath)
  const result = [{ from: original, to: renamed }]
  await expect(index.resolve([original, original])).resolves.toEqual(result)
  await expect(index.resolve([original])).resolves.toEqual(result)

  index.remember(renamed)
  const next = join(directory, '第 12 集 修订版.mp4')
  renameSync(renamed, next)
  await expect(index.resolve([renamed])).resolves.toEqual([{ from: renamed, to: next }])
})

it('resolves a case-only change using the directory entry spelling', async () => {
  const index = new VideoIdentityIndex(indexPath)
  index.remember(original)
  const renamed = join(directory, 'Old.mp4')
  renameSync(original, renamed)
  await expect(index.resolve([original])).resolves.toEqual([{ from: original, to: renamed }])
})

it('repairs a standalone library entry after restart and retains its cache location', async () => {
  const config = join(directory, 'library.json')
  new VideoLibrary(config, new VideoIdentityIndex(indexPath)).setFolder(original, true, true)
  const renamed = join(directory, '第 1 集.mp4')
  renameSync(original, renamed)
  const index = new VideoIdentityIndex(indexPath)
  const listing = await new VideoLibrary(config, index).list()
  expect(listing.videos.map(video => video.path)).toEqual([renamed])
  expect(listing.unavailable).toEqual([])
  expect(new VideoIdentityIndex(indexPath).cachePath(renamed)).toBe(original)
  expect((await new VideoLibrary(config).list()).videos[0].path).toBe(renamed)
})

it('learns legacy history paths on first sync while the original file still exists', async () => {
  await expect(new VideoIdentityIndex(indexPath).resolve([original])).resolves.toEqual([])
  const renamed = join(directory, 'latest.mp4')
  renameSync(original, renamed)
  await expect(new VideoIdentityIndex(indexPath).resolve([original])).resolves.toEqual([{ from: original, to: renamed }])
})

it('leaves unrecorded files, replacements, and copies unassociated', async () => {
  const index = new VideoIdentityIndex(indexPath)
  index.remember(original)
  const copied = join(directory, 'copy.mp4')
  copyFileSync(original, copied)
  const renamed = join(directory, 'new.mp4')
  renameSync(original, renamed)
  writeFileSync(original, 'replacement')
  await expect(index.resolve([original, copied])).resolves.toEqual([])

  rmSync(original)
  rmSync(renamed)
  await expect(index.resolve([original])).resolves.toEqual([])
})

it('avoids matching videos with multiple hard-link names', async () => {
  const index = new VideoIdentityIndex(indexPath)
  index.remember(original)
  const renamed = join(directory, 'new.mp4')
  renameSync(original, renamed)
  linkSync(renamed, join(directory, 'other.mp4'))
  await expect(index.resolve([original])).resolves.toEqual([])
})

it('persists a move, a later cross-volume copy and the original cache owner', async () => {
  const index = new VideoIdentityIndex(indexPath)
  const { size, mtimeMs } = statSync(original)
  index.remember(original)
  const folder = join(directory, '新目录')
  mkdirSync(folder)
  const moved = join(folder, '第 01 集.mp4')
  renameSync(original, moved)
  expect(await index.checkRelink(original, moved)).toBe('match')
  await index.relink([{ from: original, to: moved }], false)
  const copied = join(directory, '复制.mp4')
  copyFileSync(moved, copied)
  expect(await index.checkRelink(moved, copied)).toBe('conflict')
  rmSync(moved)

  const fresh = new VideoIdentityIndex(indexPath)
  expect(await fresh.checkRelink(moved, copied)).toBe('match')
  await fresh.relink([{ from: moved, to: copied }], false)
  const restarted = new VideoIdentityIndex(indexPath)
  expect(restarted.lastStamp(original)).toEqual({ size, mtimeMs })
  expect(restarted.knownPaths()).toEqual([copied])
  expect(restarted.cachePath(copied)).toBe(original)
  expect(await restarted.resolve([original, moved])).toEqual([{ from: original, to: copied }, { from: moved, to: copied }])
})

it('requires confirmation for a legacy index without samples and never guesses a new identity', async () => {
  new VideoIdentityIndex(indexPath).remember(original)
  const [[path, id]] = JSON.parse(readFileSync(indexPath, 'utf8'))
  writeFileSync(indexPath, JSON.stringify([[path, id]]))
  const index = new VideoIdentityIndex(indexPath)
  expect(index.lastStamp(original)).toBeUndefined()
  const copy = join(directory, '复制.mp4')
  copyFileSync(original, copy)
  rmSync(original)
  const changes = [{ from: original, to: copy }]
  expect(await index.checkRelink(original, copy)).toBe('confirm')
  await expect(index.relink(changes, false)).rejects.toThrow()
  expect(await index.resolve([original])).toEqual([])
  await index.relink(changes, true)
  expect(await new VideoIdentityIndex(indexPath).resolve([original])).toEqual(changes)
})

it('rejects changed samples and an independently registered target even with confirmation', async () => {
  const index = new VideoIdentityIndex(indexPath)
  const target = join(directory, 'target.mp4')
  const data = Buffer.alloc(200000, 9)
  writeFileSync(original, data)
  index.remember(original)
  renameSync(original, target)
  data[100000] = 2
  writeFileSync(target, data)
  expect(await index.checkRelink(original, target)).toBe('conflict')
  await expect(index.relink([{ from: original, to: target }], true)).rejects.toThrow()
  const other = join(directory, 'other.mp4')
  data[100000] = 9
  writeFileSync(other, data)
  index.remember(other)
  expect(await index.checkRelink(original, other)).toBe('conflict')
})

it('rechecks all targets and keeps the entire index unchanged if any match is invalid', async () => {
  const index = new VideoIdentityIndex(indexPath)
  const second = join(directory, 'second.mp4')
  writeFileSync(second, 'second')
  const changes = [original, second].map((from, i) => {
    index.remember(from)
    const to = join(directory, 'to-' + i + '.mp4')
    copyFileSync(from, to)
    rmSync(from)
    return { from, to }
  })
  const before = readFileSync(indexPath, 'utf8')
  expect(await index.checkRelink(second, changes[1].to)).toBe('match')
  writeFileSync(changes[1].to, 'edited')
  await expect(index.relink(changes, true)).rejects.toThrow()
  await expect(index.relink([changes[0], changes[0]], false)).rejects.toThrow()
  expect(readFileSync(indexPath, 'utf8')).toEqual(before)
  expect(index.knownPaths()).toEqual([original, second])
})
