import { expect, it } from 'vitest'
import { videoLink, importError } from '../electron/main/bilibili'

const link = 'https://www.bilibili.com/video/BV11x411K7CN'
it('每个分 P 独立，分享追踪参数不影响本地缓存', () => {
  expect(videoLink(link)).toEqual(videoLink(link + '/?p=1&share_source=test'))
  expect(videoLink(link + '?p=2')).toEqual({ key: 'BV11x411K7CN-P2', url: link + '?p=2' })
})
it.each([link + '?p=0', link + '?p=1.5', 'https://example.com/video/BV11x411K7CN',
  'https://www.bilibili.com@example.com/video/BV11x411K7CN', 'file:///video/BV11x411K7CN'])(
  '拒绝无效的详情页 %s', url => expect(() => videoLink(url)).toThrow())
it('显示 B 站拒绝下载的原因', () => {
  expect(importError('HTTP Error 412: Precondition Failed')).toContain('412')
})
