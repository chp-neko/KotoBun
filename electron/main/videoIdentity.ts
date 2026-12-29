import { createHash } from 'node:crypto'
import { closeSync, fstatSync, openSync, readFileSync, readSync, renameSync, statSync, writeFileSync, type BigIntStats } from 'node:fs'
import { lstat, readdir, stat } from 'node:fs/promises'
import { basename, dirname, join, normalize } from 'node:path'
import { isVideoPath } from './security'

function fileIdentity(info: BigIntStats): string | undefined {
  if (!info.isFile() || !info.ino || !info.birthtimeNs || info.nlink !== 1n) return
  return [info.dev, info.ino, info.birthtimeNs].join(':')
}

type Stamp = { size: number; mtimeMs: number }
type Entry = { id: string; owner: string; stamp?: Stamp; sample?: string }
type Change = { from: string; to: string }
type Verdict = 'match' | 'confirm' | 'conflict'
const key = (path: string) => normalize(path).toLowerCase()
const block = 16 * 1024

// 只为登记或手动选中的视频读取最多 48 KiB。同目录改名扫描仅比较文件身份。
function snapshot(path: string, id: string) {
  const fd = openSync(path, 'r')
  try {
    if (fileIdentity(fstatSync(fd, { bigint: true })) !== id) throw Error('视频已变更')
    const { size, mtimeMs } = fstatSync(fd)
    const digest = createHash('sha256').update(String(size) + ':')
    const offsets = size <= block * 3 ? [0] : [0, Math.floor((size - block) / 2), size - block]
    const chunk = Buffer.allocUnsafe(offsets.length === 1 ? size : block)
    for (const offset of offsets) {
      if (readSync(fd, chunk, 0, chunk.length, offset) !== chunk.length) throw Error('视频读取不完整')
      digest.update(chunk)
    }
    const after = fstatSync(fd)
    if (after.size !== size || after.mtimeMs !== mtimeMs) throw Error('视频已变更')
    return { stamp: { size, mtimeMs }, sample: digest.digest('hex') }
  } finally {
    closeSync(fd)
  }
}

/**
 * Keep a record of files observed at known paths so that a directory scan can
 * associate a different name with a file without guessing from its title.
 */
export class VideoIdentityIndex {
  private identities = new Map<string, Entry>()

  constructor(private readonly configFile: string) {
    try {
      const entries: unknown = JSON.parse(readFileSync(configFile, 'utf8'))
      if (Array.isArray(entries)) {
        const owners = new Map<string, string>()
        for (const record of entries) {
          if (Array.isArray(record) && isVideoPath(record[0]) && typeof record[1] === 'string') {
            const [path, id, meta] = record
            const owner = isVideoPath(meta?.owner) ? meta.owner : owners.get(id) ?? path
            owners.set(id, owner)
            const entry: Entry = { id, owner }
            if (Number.isSafeInteger(meta?.stamp?.size) && Number.isFinite(meta?.stamp?.mtimeMs)) {
              entry.stamp = { size: meta.stamp.size, mtimeMs: meta.stamp.mtimeMs }
            }
            if (typeof meta?.sample === 'string' && /^[0-9a-f]{64}$/.test(meta.sample)) entry.sample = meta.sample
            this.identities.set(path, entry)
          }
        }
      }
    } catch {
      // A missing or unreadable index is rebuilt as videos are opened.
    }
  }

  private save(entries: Map<string, Entry>) {
    const temp = this.configFile + '.tmp'
    const data = [...entries].map(([path, { id, ...meta }]) => [path, id, meta])
    writeFileSync(temp, JSON.stringify(data), { flush: true })
    renameSync(temp, this.configFile)
  }

  remember(path: string, sample = true): void {
    if (!isVideoPath(path)) return
    let identity: string | undefined
    try {
      identity = fileIdentity(statSync(path, { bigint: true }))
    } catch {
      return
    }
    if (!identity) return
    const existing = this.identities.get(path)
    if (existing?.id === identity && (!sample || existing.sample)) {
      if (!sample) return
      let info
      try { info = statSync(path) } catch { return }
      if (!info || (existing.stamp?.size === info.size && existing.stamp.mtimeMs === info.mtimeMs)) return
    }
    const owner = [...this.identities.values()].find(record => record.id === identity)?.owner ?? path
    const entry: Entry = { id: identity, owner }
    if (sample) {
      try { Object.assign(entry, snapshot(path, identity)) } catch { return }
    }
    this.identities.delete(path)
    this.identities.set(path, entry)
    try {
      this.save(this.identities)
    } catch {
      // Continue matching in this session even when local storage is unavailable.
    }
  }

  private currentPaths() {
    const current = new Map<string, string>()
    for (const [path, entry] of this.identities) current.set(entry.owner, path)
    return current
  }

  knownPaths(): string[] {
    return [...this.currentPaths().values()]
  }

  lastStamp(path: string): Stamp | undefined {
    const stamp = this.identities.get(path)?.stamp
    return stamp && { ...stamp }
  }

  private async inspect(from: string, to: string): Promise<{ verdict: Verdict; target: Entry } | undefined> {
    if (!isVideoPath(from) || !isVideoPath(to) || key(from) === key(to)) return
    try {
      await lstat(from)
      return
    } catch (e) {
      if (!['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '')) return
    }
    try {
      const id = fileIdentity(await lstat(to, { bigint: true }))
      if (!id) return
      const source = this.identities.get(from)
      const owner = source?.owner ?? from
      let latest: string | undefined
      for (const [path, entry] of this.identities) {
        if (entry.owner === owner) latest = path
        if (entry.owner !== owner && (key(path) === key(to) || entry.id === id)) return
      }
      if (latest && latest !== from && latest !== to) return
      const target = { id, owner, ...snapshot(to, id) }
      if (source?.sample && source.sample !== target.sample) return
      if (source?.stamp && source.stamp.size !== target.stamp.size) return
      const verified = source?.id === id || (target.stamp.size > 0 && !!source?.sample)
      return { target, verdict: verified ? 'match' : 'confirm' }
    } catch {
      return
    }
  }

  async checkRelink(from: string, to: string): Promise<Verdict> {
    return (await this.inspect(from, to))?.verdict ?? 'conflict'
  }

  async relink(changes: Change[], allowUnverified: boolean): Promise<void> {
    if (!changes.length) return
    const seen = new Set<string>()
    const staged: { from: string; to: string; target: Entry }[] = []
    for (const { from, to } of changes) {
      const result = await this.inspect(from, to)
      if (!result || (!allowUnverified && result.verdict !== 'match')) throw Error('无法确认是原视频，请重新选择文件')
      const { target } = result
      for (const token of [key(from), key(to), 'id:' + target.id, 'owner:' + key(target.owner)]) {
        if (seen.has(token)) throw Error('视频关联重复，请重新选择文件')
        seen.add(token)
      }
      staged.push({ from, to, target })
    }
    const entries = new Map(this.identities)
    for (const { from, to, target } of staged) {
      if (!entries.has(from)) entries.set(from, { id: target.id, owner: from })
      entries.delete(to)
      entries.set(to, target)
    }
    this.save(entries)
    this.identities = entries
  }

  async resolve(paths: string[]): Promise<{ from: string; to: string }[]> {
    const matches: Change[] = []
    const current = this.currentPaths()
    const byDirectory = new Map<string, string[]>()
    for (const path of new Set(paths)) {
      if (!this.identities.has(path)) this.remember(path, false)
      const entry = this.identities.get(path)
      if (!entry) continue
      const target = current.get(entry.owner)
      if (target && target !== path) {
        const info = await stat(target, { bigint: true }).catch(() => undefined)
        if (info && fileIdentity(info) === this.identities.get(target)?.id) {
          if (key(path) === key(target) || !await stat(path).catch(() => undefined)) matches.push({ from: path, to: target })
          continue
        }
      }
      const directory = dirname(path)
      const group = byDirectory.get(directory) ?? []
      group.push(path)
      byDirectory.set(directory, group)
    }

    for (const [directory, group] of byDirectory) {
      const files = await readdir(directory, { withFileTypes: true }).catch(() => [])
      const names = new Set(files.map(file => file.name))
      // Compare directory entry spelling directly, even on case-insensitive volumes.
      const missing = group.filter(path => !names.has(basename(path)))
      if (!missing.length) continue

      const candidates = new Map<string, string[]>()
      for (const file of files) {
        const path = join(directory, file.name)
        if (!file.isFile() || !isVideoPath(path)) continue
        const info = await stat(path, { bigint: true }).catch(() => undefined)
        const identity = info && fileIdentity(info)
        if (!identity) continue
        const group = candidates.get(identity) ?? []
        group.push(path)
        candidates.set(identity, group)
      }
      for (const from of missing) {
        const targets = candidates.get(this.identities.get(from)!.id)
        if (targets?.length === 1) {
          this.remember(targets[0])
          matches.push({ from, to: targets[0] })
        }
      }
    }
    return matches
  }

  // Use the earliest observed name to keep the existing on-disk subtitle cache.
  cachePath(path: string): string {
    return this.identities.get(path)?.owner ?? path
  }
}
