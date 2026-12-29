import { formatClock } from '../format'

type Sample = { at: number; position: number; total: number }

function remaining(seconds: number) {
  if (seconds < 10) return '预计不足 10 秒'
  if (seconds < 60) return '预计还需 ' + Math.ceil(seconds / 5) * 5 + ' 秒'
  const minutes = Math.ceil(seconds / 60)
  if (minutes < 60) return '预计还需 ' + minutes + ' 分钟'
  return '预计还需 ' + Math.floor(minutes / 60) + ' 小时' + (minutes % 60 ? ' ' + minutes % 60 + ' 分钟' : '')
}

/** 只计算本次连续识别的速度，排队、暂停及恢复前的进度不参与估算。 */
export class SubtitleProgress {
  private samples: Sample[] = []

  read(line: string, at = performance.now()) {
    const times = /^进度 (\d+(?:\.\d+)?)(?:\/(\d+(?:\.\d+)?))? 秒/.exec(line)
    const position = Number(times?.[1])
    const total = Number(times?.[2])
    let message = line
    let percent: number | undefined
    let eta: string | undefined
    if (!times || !Number.isFinite(position) || !Number.isFinite(total) || total <= 0) {
      this.samples = []
      const resume = /^从上次的进度继续：([0-9.]+) 秒/.exec(line)
      if (resume) message = '从 ' + formatClock(Number(resume[1])) + ' 继续识别'
      else if (times && Number.isFinite(position)) message = '画面识别 · ' + formatClock(position)
      return { message, percent, eta }
    }
    percent = Math.min(99, Math.floor(100 * position / total))
    message = '画面识别 · ' + formatClock(position) + ' / ' + formatClock(total)
    const last = this.samples.at(-1)
    if (last && (total !== last.total || position < last.position || at - last.at > 10000)) this.samples = []
    if (this.samples.length === 0 || position !== last?.position) this.samples.push({ at, position, total })
    while (this.samples.length && at - this.samples[0].at > 30000) this.samples.shift()
    const first = this.samples[0]
    if (this.samples.length >= 4 && at - first.at >= 5000 && position < total && position > first.position) {
      eta = remaining((total - position) * (at - first.at) / (position - first.position) / 1000)
    }
    return { message, percent, eta }
  }
}
