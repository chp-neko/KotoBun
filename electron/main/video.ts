/**
 * 视频登记表。
 *
 * 界面不能直接用本地路径播放视频（页面不是 file:// 来源），也不能让界面随便指定一个路径让主进程去读，
 * 否则任何一段脚本都能读走电脑上的任意文件。所以：只有用户在文件选择框里选中的、或者拖进窗口的
 * 视频才会被登记，登记后得到一个随机编号，播放地址是 subtrainer-video://v/<编号>，
 * 协议处理器只认登记过的编号。
 */
import { randomUUID } from 'node:crypto'
import { existsSync, statSync } from 'node:fs'
import { basename } from 'node:path'
import { isVideoPath } from './security'

export const VIDEO_SCHEME = 'subtrainer-video'
export const VIDEO_HOST = 'v'
const MAX_ENTRIES = 200

export interface Registered {
  id: string
  url: string
  name: string
  path: string
}

export class VideoRegistry {
  private readonly byId = new Map<string, string>()

  /** 登记一个视频。路径不合法、文件不存在、不是普通文件时抛错 */
  register(path: unknown): Registered {
    if (!isVideoPath(path)) throw new Error('不是受支持的视频文件')
    if (!existsSync(path) || !statSync(path).isFile()) throw new Error('找不到这个视频文件')
    const id = randomUUID()
    this.byId.set(id, path)
    // 登记太多时丢掉最早的，防止无限增长
    while (this.byId.size > MAX_ENTRIES) {
      const oldest = this.byId.keys().next().value as string
      this.byId.delete(oldest)
    }
    return { id, url: `${VIDEO_SCHEME}://${VIDEO_HOST}/${id}`, name: basename(path), path }
  }

  /** 按编号取回路径。没登记过的编号返回 null */
  resolve(id: string): string | null {
    return this.byId.get(id) ?? null
  }

  get size(): number {
    return this.byId.size
  }

  rename(from: string, to: string): void {
    for (const [id, path] of this.byId) {
      if (path === from) this.byId.set(id, to)
    }
  }
}
