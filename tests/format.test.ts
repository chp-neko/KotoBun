import { describe, expect, it } from 'vitest'
import { formatAgo, formatClock, formatDuration, formatVideoTitle, greeting } from '../src/lib/format'

describe('format', () => {
  it('时长', () => {
    expect(formatDuration(0)).toBe('0 分钟')
    expect(formatDuration(30)).toBe('不到 1 分钟')
    expect(formatDuration(35 * 60)).toBe('35 分钟')
    expect(formatDuration(80 * 60)).toBe('1 小时 20 分钟')
  })
  it('时钟', () => {
    expect(formatClock(65)).toBe('01:05')
    expect(formatClock(3725)).toBe('1:02:05')
    expect(formatClock(-3)).toBe('00:00')
  })
  it('问候', () => {
    expect(greeting(3)).toBe('夜深了')
    expect(greeting(9)).toBe('早上好')
    expect(greeting(20)).toBe('晚上好')
  })
  it('可辨认的剧集显示剧名和集数，侧栏只显示集数', () => {
    const name = '[Kamigami] ReLIFE - 01 [BD 720p x264 AAC CHS].mp4'
    expect(formatVideoTitle(name)).toBe('ReLIFE · 第 01 集')
    expect(formatVideoTitle(name, true)).toBe('第 01 集')
    expect(formatVideoTitle('[CASO&Kamigami] Gakkou Gurashi! - 12v2 [1280x720 x264 AAC Sub(Chs,Jap)].mkv')).toBe('Gakkou Gurashi! · 第 12 集（v2）')
  })
  it('本地普通文件保留原名主体，非视频标题保留原样', () => {
    expect(formatVideoTitle('qqrs.mp4')).toBe('qqrs')
    expect(formatVideoTitle('01-重新命名.MP4', true)).toBe('01-重新命名')
    expect(formatVideoTitle('作品.特别篇')).toBe('作品.特别篇')
    expect(formatVideoTitle('BV1tF41197pa-P1')).toBe('BV1tF41197pa-P1')
    expect(formatVideoTitle('视频标题 - 01')).toBe('视频标题 - 01')
  })
  it('多久以前', () => {
    const now = 1_000_000_000_000
    expect(formatAgo(now - 5_000, now)).toBe('刚刚')
    expect(formatAgo(now - 5 * 60_000, now)).toBe('5 分钟前')
    expect(formatAgo(now - 86_400_000 * 1.2, now)).toBe('昨天')
    expect(formatAgo(now - 86_400_000 * 3, now)).toBe('3 天前')
  })
})
