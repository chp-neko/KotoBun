import { execFile } from 'node:child_process'
import { availableParallelism, release, totalmem } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { pythonExecutable } from './python'

const run = promisify(execFile)
const groups = new Map([
  ['video', '视频与字幕'], ['library', '视频库'], ['dict', '词典'], ['learning', '学习记录'],
  ['ai', '问答'], ['update', '更新'], ['app', '应用'],
])
const causes = new Map([
  ['ENOENT', '找不到文件'], ['EACCES', '无法访问'], ['EPERM', '权限不足'],
  ['ENOSPC', '磁盘空间不足'], ['EBUSY', '文件被占用'], ['ETIMEDOUT', '等待超时'],
  ['SQLITE_BUSY', '数据库忙'], ['ERR_SQLITE_ERROR', '数据库错误'],
])

/** Only fixed labels and counters leave this class. Never retain arguments or exception text. */
export class SessionIssues {
  private readonly counts = new Map<string, number>()

  record(channel: string, error?: unknown) {
    const group = groups.get(channel.split(':')[0]) ?? '其他'
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
    const cause = typeof code === 'string' ? causes.get(code) : undefined
    const label = group + ' · ' + (cause ?? '操作未完成')
    this.counts.set(label, (this.counts.get(label) ?? 0) + 1)
  }

  lines() {
    if (!this.counts.size) return ['暂无记录']
    return Array.from(this.counts, ([name, count]) => name + ' × ' + count)
  }
}

function version(value: unknown) {
  return typeof value === 'string' && /^\d{1,5}(?:\.\d{1,6}){1,3}$/.test(value) ? value : '未知'
}

export function describeProbe(raw: string): string[] {
  let probe
  try { probe = JSON.parse(raw) } catch { return ['检测未返回有效结果，请检查字幕工具是否完整。'] }
  if (!probe || version(probe.python) === '未知' ||
    ![probe.ffmpeg, probe.ja, probe.zh].every(value => typeof value === 'boolean')) {
    return ['字幕工具返回的状态不完整，请检查安装文件。']
  }
  const status = (ok: boolean) => ok ? '正常' : '未通过'
  const lines = [
    'Python ' + version(probe.python),
    'FFmpeg ' + status(probe.ffmpeg),
    '日文识别模型 ' + status(probe.ja),
    '中文识别模型 ' + status(probe.zh),
  ]
  if (!probe.ffmpeg) lines.push('请检查 FFmpeg，便携版请完整解压后重试。')
  if (!probe.ja || !probe.zh) lines.push('请检查模型文件和 Microsoft Visual C++ x64 运行库。')
  return lines
}

export async function checkTools(tools: string) {
  try {
    const { stdout } = await run(pythonExecutable(tools), ['-B', join(tools, 'diagnose.py')], {
      cwd: tools, timeout: 30000, windowsHide: true, maxBuffer: 16384, encoding: 'utf8',
    })
    return describeProbe(stdout.trim())
  } catch (e) {
    if ((e as { killed?: boolean }).killed) return ['字幕工具检测超时，请在空闲时重试。']
    return ['字幕工具启动或运行失败，请检查 Python 环境或重新解压便携包。']
  }
}

type Queue = { running: number; queued: number; paused: number }

export async function buildReport(options: {
  appVersion: string; packaged: boolean; tools: string; issues: SessionIssues
  queue: () => Queue; dictionaries: () => number
}) {
  const probe = await checkTools(options.tools)
  const queue = options.queue()
  let dictionaries = '读取失败'
  try { dictionaries = String(options.dictionaries()) } catch { /* Do not expose database errors. */ }
  const system = process.platform === 'win32' ? 'Windows' : process.platform
  return [
    'KotoBun ' + version(options.appVersion) + (options.packaged ? ' · 便携版' : ' · 开发版'),
    '生成时间（UTC） ' + new Date().toISOString().slice(0, 16).replace('T', ' '),
    system + ' ' + version(release()) + ' · ' + process.arch,
    '可用逻辑处理器 ' + availableParallelism() + ' · 系统内存约 ' + Math.round(totalmem() / 2 ** 30) + ' GiB',
    'Electron ' + version(process.versions.electron) + ' · Chromium ' + version(process.versions.chrome)
      + ' · Node.js ' + version(process.versions.node),
    '', '本地字幕工具', ...probe,
    '', '学习功能', '已启用的词典数量 ' + dictionaries,
    '字幕任务 · 运行 ' + queue.running + ' · 等待 ' + queue.queued + ' · 暂停 ' + queue.paused,
    '', '本次运行的操作异常', ...options.issues.lines(),
  ].join('\n')
}
