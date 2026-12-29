import { existsSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { randomUUID } from 'node:crypto'
import { atomicWrite, decodeBackup, encodeBackup, readBackup, type Snapshot } from './learningBackup'
import { LearningStore } from './learningStore'
import type { BrowserData, LearningSession } from '../shared/learning'

/** Recovery runs before Vue loads. A journal survives a crash between separate storage engines. */
export class LearningData {
  private store?: LearningStore
  private selected?: Snapshot
  private readonly journal: string
  readonly directory: string

  constructor(private profile: string, private origin: string) {
    this.directory = join(profile, 'learning-backups')
    this.journal = join(profile, 'learning-restore.json')
  }

  private db() {
    return this.store ??= new LearningStore(join(this.profile, 'learning.db'))
  }
  close() { this.store?.close() }

  private current() { return this.db().read() ?? '[]' }

  open(legacy: string | null, browser?: BrowserData): LearningSession {
    if (this.pending()) throw Error('请先完成学习数据恢复')
    let current = this.db().read()
    if (legacy === null || legacy === '[]') return { clips: current ?? '[]' }
    if (!browser) throw Error('迁移缺少原有学习记录')
    // Copy the exact original before parsing or converting it.
    const archive = this.saveCopy('migration', { browser, clips: legacy })
    readBackup(join(this.directory, archive))
    if (current === null) {
      this.db().replace(legacy)
      current = this.current()
      return { clips: current, message: '旧版收藏已迁入本地学习库，原始数据已备份。' }
    }
    if (isDeepStrictEqual(JSON.parse(current), JSON.parse(legacy))) return { clips: current }
    return { clips: current, message: '发现另一份旧版收藏，已另存到备份目录。当前显示既有学习库，未合并两份记录。' }
  }

  save(previous: string, next: string) {
    if (this.pending()) throw Error('正在恢复，请稍后重试')
    if (!isDeepStrictEqual(JSON.parse(previous), JSON.parse(this.current()))) throw Error('收藏已变更，请重新打开应用')
    this.db().replace(next)
  }

  export(path: string, browser: BrowserData) {
    const text = encodeBackup({ browser, clips: this.current() })
    decodeBackup(text)
    atomicWrite(path, text)
  }

  private saveCopy(reason: string, snapshot: Snapshot) {
    mkdirSync(this.directory, { recursive: true })
    const name = reason + '-' + new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID() + '.kotobun'
    atomicWrite(join(this.directory, name), encodeBackup(snapshot))
    return name
  }

  backupForUpdate(browser: BrowserData) {
    if (this.pending()) throw Error('请先完成学习记录恢复')
    const name = this.saveCopy('update', { browser, clips: this.current() })
    readBackup(join(this.directory, name))
  }

  select(snapshot: Snapshot) {
    if (this.pending()) throw Error('已有恢复任务，请重新打开应用')
    this.selected = snapshot
  }

  pending() { return existsSync(this.journal) ? 'rollback' : this.selected ? 'restore' : false }

  private previous() {
    const { name, origin } = JSON.parse(readFileSync(this.journal, 'utf8'))
    if (origin !== this.origin) throw Error('请先在上次执行恢复的应用版本中完成回退')
    if (typeof name !== 'string' || !/^restore-[a-z0-9-]+\.kotobun$/i.test(name)) throw Error('恢复记录无效')
    return readBackup(join(this.directory, name))
  }

  begin(browser: BrowserData | null) {
    if (existsSync(this.journal)) return { data: this.previous().browser, rollback: true }
    if (!this.selected || !browser) {
      this.selected = undefined
      throw Error('未能建立恢复前备份，已取消恢复')
    }
    const name = this.saveCopy('restore', { browser, clips: this.current() })
    readBackup(join(this.directory, name))
    atomicWrite(this.journal, JSON.stringify({ name, origin: this.origin }))
    return { data: this.selected.browser, rollback: false }
  }

  finish(rollback: boolean) {
    if (!existsSync(this.journal)) throw Error('缺少恢复记录')
    const target = rollback ? this.previous() : this.selected
    if (!target) throw Error('恢复中断，请重启以回退')
    this.db().replace(target.clips)
    if (!isDeepStrictEqual(JSON.parse(this.current()), JSON.parse(target.clips))) throw Error('恢复后收藏核对失败')
    unlinkSync(this.journal)
    this.selected = undefined
  }
}
