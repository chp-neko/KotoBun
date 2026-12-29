import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { pythonExecutable } from './python'
import type { BlockedVideoLink } from '../shared/ipc'
import { videoLink } from '../shared/bilibili'

export { videoLink } from '../shared/bilibili'

const run = promisify(execFile)

export function importError(stderr: string) {
  if (/login|members.only|premium|HTTP Error 403/i.test(stderr)) return '该视频需要登录、会员权限或当前不可访问'
  if (/HTTP Error 404|not available|not found/i.test(stderr)) return '该视频或分 P 暂不可用，请检查链接'
  if (/No module named .yt_dlp/.test(stderr)) return '缺少视频下载组件 yt-dlp，请安装项目的 Python 依赖'
  return stderr.trim().split(/\r?\n/).at(-1)?.slice(0, 320) || '请检查网络和项目的 Python 环境'
}

export class BilibiliImports {
  private pending = new Map<string, Promise<string | BlockedVideoLink>>()
  constructor(private readonly root: string, private readonly tools: string) {}

  import(value: unknown): Promise<string | BlockedVideoLink> {
    const { key, url } = videoLink(value)
    const existing = this.pending.get(key)
    if (existing) return existing
    const job = this.download(key, url).finally(() => this.pending.delete(key))
    this.pending.set(key, job)
    return job
  }

  private async download(key: string, url: string): Promise<string | BlockedVideoLink> {
    const folder = join(this.root, key)
    const findVideo = async (dir: string) => (await readdir(dir, { withFileTypes: true }))
      .find(entry => entry.isFile() && entry.name.endsWith('.mp4'))?.name
    if (existsSync(folder)) {
      const name = await findVideo(folder)
      if (name) return join(folder, name)
      throw new Error('该分 P 的本地缓存目录缺少视频文件：' + folder)
    }
    await mkdir(this.root, { recursive: true })
    const work = await mkdtemp(join(this.root, '.import-'))
    try {
      try {
        await run(pythonExecutable(this.tools), [join(this.tools, 'import_bilibili.py'), url, work], {
          windowsHide: true, timeout: 30 * 60_000, maxBuffer: 256 * 1024,
          env: { ...process.env, PYTHONUTF8: '1' },
        })
      } catch (error) {
        const detail = (error as { stderr?: string }).stderr || ''
        if (/\b(?:HTTP Error|status code)\s+412\b/i.test(detail)) {
          return { status: 'blocked', url, message: 'B 站拒绝了本次下载（HTTP 412）。' }
        }
        throw new Error('B 站导入失败：' + importError(detail))
      }
      const media = join(work, 'media')
      const name = await findVideo(media)
      if (!name) throw new Error('下载完成，但没有找到可播放的视频')
      await rename(media, folder)
      return join(folder, name)
    } finally {
      await rm(work, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
    }
  }
}
