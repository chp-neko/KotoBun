import { describe, expect, it } from 'vitest'
import { containRect, fitSubtitleLayout, formatTime, maskRect, pointInRect } from '../src/lib/layout'
import { BOTTOM_GEOMETRY, DEFAULT_GEOMETRY } from '../src/lib/hardsub'

describe('containRect', () => {
  it('4:3 视频放进 16:9 容器：左右留黑边', () => {
    const r = containRect(1600, 900, 960, 720)
    expect(r.height).toBeCloseTo(900)
    expect(r.width).toBeCloseTo(1200)
    expect(r.left).toBeCloseTo(200)
    expect(r.top).toBeCloseTo(0)
  })

  it('16:9 视频放进 4:3 容器：上下留黑边', () => {
    const r = containRect(800, 600, 1920, 1080)
    expect(r.width).toBeCloseTo(800)
    expect(r.height).toBeCloseTo(450)
    expect(r.top).toBeCloseTo(75)
  })

  it('视频尺寸未知时退回整个容器', () => {
    expect(containRect(500, 300, 0, 0)).toEqual({ left: 0, top: 0, width: 500, height: 300 })
  })
})

describe('fitSubtitleLayout', () => {
  const frame = containRect(896, 680, 1920, 1080)
  const empty = { width: 0, height: 0 }

  it('侧栏打开时保留略超宽的日文尾字，注音和中文不碰撞，不改原始位置', () => {
    const g = { ...DEFAULT_GEOMETRY, x: .15, w: .7 }
    const before = { ...g }
    const sizes = { ja: { width: 643, height: 38 }, zh: { width: 441, height: 40 } }
    const fit = fitSubtitleLayout(frame, g, sizes)
    expect(fit.ja.scale).toBeCloseTo(frame.width * g.w / 643)
    expect(fit.ja.height).toBeCloseTo(sizes.ja.height * fit.ja.scale)
    expect(fit.zh.scale).toBe(1)
    expect(fit.zh.top + fit.zh.height).toBeLessThan(fit.ja.top)
    expect(fit.ja.top + fit.ja.height).toBeLessThan(frame.top + frame.height)
    expect(fit.left + fit.width / 2).toBeCloseTo(frame.left + frame.width / 2)
    expect(g).toEqual(before)
  })

  it('空间充足时，原有字号与中心不动，缺失的中文不挤占位置', () => {
    const ja = { width: 500, height: 30 }
    const g = { ...BOTTOM_GEOMETRY, zhY: .8 }
    const fit = fitSubtitleLayout(frame, g, { ja, zh: empty })
    expect(fit.ja.top + fit.ja.height / 2).toBeCloseTo(frame.top + frame.height * (g.jaY + g.jaH / 2))
    expect(fit.ja.scale).toBe(1)
    expect(fit.zh.height).toBe(0)
  })

  it('上方是日文时保持顺序，贴顶双语多行可以向下避让', () => {
    const sizes = { ja: { width: 620, height: 90 }, zh: { width: 600, height: 84 } }
    const g = { ...BOTTOM_GEOMETRY, jaY: 0, zhY: .045 }
    const fit = fitSubtitleLayout(frame, g, sizes)
    expect(fit.ja.top).toBeGreaterThan(frame.top)
    expect(fit.ja.top + fit.ja.height).toBeLessThan(fit.zh.top)
    expect(fit.zh.top + fit.zh.height).toBeLessThan(frame.top + frame.height)
    expect(fit.ja.scale).toBe(1)
    expect(fit.zh.scale).toBe(1)
  })

  it('窄画面、左右留边或手动拖到边缘时仍全部落在视频内', () => {
    const g = { ...DEFAULT_GEOMETRY, x: .55, w: .92, jaY: 1, zhY: .96 }
    for (const box of [containRect(1000, 400, 960, 720), containRect(800, 600, 9, 16), frame]) {
      const sizes = { ja: { width: 721, height: 2900 }, zh: { width: 400, height: 1200 } }
      const fit = fitSubtitleLayout(box, g, sizes)
      expect(fit.left).toBeGreaterThanOrEqual(box.left)
      expect(fit.left + fit.width).toBeLessThanOrEqual(box.left + box.width)
      expect(fit.zh.top).toBeGreaterThanOrEqual(box.top)
      expect(fit.zh.top + fit.zh.height).toBeLessThan(fit.ja.top)
      expect(fit.ja.top + fit.ja.height).toBeLessThanOrEqual(box.top + box.height)
      for (const key of ['ja', 'zh'] as const) {
        expect(fit[key].scale).toBeGreaterThan(0)
        expect(sizes[key].width * fit[key].scale).toBeLessThanOrEqual(fit.width)
        expect(sizes[key].height * fit[key].scale).toBeCloseTo(fit[key].height)
      }
    }
  })

  it('播放器尚未显示时不产生非法坐标', () => {
    const fit = fitSubtitleLayout(containRect(0, 0, 0, 0), DEFAULT_GEOMETRY, { ja: empty, zh: empty })
    for (const v of [...Object.values(fit.ja), ...Object.values(fit.zh)]) expect(Number.isFinite(v)).toBe(true)
    expect(fit.width).toBe(0)
  })
})

describe('maskRect', () => {
  const content = { left: 200, top: 0, width: 1200, height: 900 }

  it('按比例换算成像素，并带上画面偏移', () => {
    const r = maskRect(content, { x: 0.1, w: 0.8, y: 0.9, h: 0.05 })
    expect(r.left).toBeCloseTo(320)
    expect(r.width).toBeCloseTo(960)
    expect(r.top).toBeCloseTo(810)
    expect(r.height).toBeCloseTo(45)
  })

  it('超出画面的部分被裁掉', () => {
    const r = maskRect(content, { x: 0.5, w: 0.9, y: 0.95, h: 0.2 })
    expect(r.left + r.width).toBeCloseTo(1400) // 不超过画面右边界
    expect(r.top + r.height).toBeCloseTo(900) // 不超过画面下边界
  })
})

describe('pointInRect / formatTime', () => {
  it('判断点是否在矩形内', () => {
    const r = { left: 10, top: 10, width: 20, height: 20 }
    expect(pointInRect(15, 15, r)).toBe(true)
    expect(pointInRect(31, 15, r)).toBe(false)
  })

  it('格式化时间', () => {
    expect(formatTime(65)).toBe('01:05')
    expect(formatTime(3725)).toBe('1:02:05')
    expect(formatTime(NaN)).toBe('00:00')
  })
})
