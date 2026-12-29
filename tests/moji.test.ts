import { describe, expect, it, vi } from 'vitest'
import { MOJI_WINDOW_NAME, mojiSearchUrl, openMoji } from '../src/lib/moji'

describe('mojiSearchUrl', () => {
  it('编码日文并去掉首尾空格', () => {
    expect(mojiSearchUrl(' 食べる ')).toBe('https://www.mojidict.com/searchText/%E9%A3%9F%E3%81%B9%E3%82%8B')
  })
})

describe('openMoji', () => {
  // 注意：“同一个标签页被复用”靠的是浏览器行为，这里的假窗口测不出来。
  // 真正的验证是在真实 Chromium 里点 3 次，只会有 1 个标签页（见 moji.ts 的注释）。
  // 这里只锁定调用方式：必须是 window.open(网址, 固定窗口名)，且不能带 noopener。
  it('用固定的窗口名一次调用打开，不带 noopener（带了就无法复用）', () => {
    const w = { focus: vi.fn() } as unknown as Window
    const open = vi.fn(() => w)
    openMoji('猫', { open })

    expect(open).toHaveBeenCalledTimes(1)
    expect(open).toHaveBeenCalledWith(mojiSearchUrl('猫'), MOJI_WINDOW_NAME)
    expect(open.mock.calls[0]).toHaveLength(2) // 没有第三个参数（features）
    expect(w.focus).toHaveBeenCalled()
  })

  it('每次点击都用同一个窗口名', () => {
    const open = vi.fn((_url?: string, _target?: string) => ({ focus: vi.fn() }) as unknown as Window)
    openMoji('猫', { open })
    openMoji('犬', { open })
    expect(open.mock.calls.map((c) => c[1])).toEqual([MOJI_WINDOW_NAME, MOJI_WINDOW_NAME])
  })

  it('弹窗被拦截时退回普通新标签页', () => {
    const open = vi.fn().mockReturnValue(null)
    openMoji('鳥', { open })

    expect(open).toHaveBeenCalledTimes(2)
    expect(open).toHaveBeenLastCalledWith(mojiSearchUrl('鳥'), '_blank', 'noopener,noreferrer')
  })

  it('focus 抛错时不影响查词', () => {
    const w = { focus: () => { throw new Error('not allowed') } } as unknown as Window
    expect(() => openMoji('猫', { open: () => w })).not.toThrow()
  })
})
