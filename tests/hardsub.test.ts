import { describe, expect, it } from 'vitest'
import { geometryFromLayout, groupBounds, moveGeometry, parseLayoutJson, rectStyle, suggestSizes } from '../src/lib/hardsub'
import { customValue, fontStack, JA_FONTS, sanitizeFontName, ZH_FONTS } from '../src/lib/fonts'

// 识别工具对《Kamigami no Asobi》生成的位置文件（真实输出，去掉了 region 以外的格式化）
const KAMI = JSON.stringify({
  version: 1,
  order: 'zh-ja',
  exact: true,
  zh: { text: [0.2398, 0.8903, 0.8445, 0.9472], region: [0.1998, 0.8632, 0.8845, 0.9486] },
  ja: { text: [0.2594, 0.95, 0.7422, 0.9958], region: [0.1998, 0.9486, 0.8845, 1.0] },
})

describe('parseLayoutJson', () => {
  it('解析识别工具生成的位置文件', () => {
    const l = parseLayoutJson(KAMI)!
    expect(l.exact).toBe(true)
    expect(l.zh).toEqual([0.2398, 0.8903, 0.8445, 0.9472])
    expect(l.ja[1]).toBe(0.95)
  })

  it('不是位置文件的 json（比如识别缓存）返回 null，不会抛错', () => {
    expect(parseLayoutJson(JSON.stringify({ key: 'abc', records: [] }))).toBeNull()
    expect(parseLayoutJson('不是 json')).toBeNull()
    expect(parseLayoutJson('null')).toBeNull()
    expect(parseLayoutJson('[]')).toBeNull()
  })

  it('坐标不合法时拒绝：越界、顺序反了、不是数字', () => {
    const bad = (zh: unknown) =>
      JSON.stringify({ version: 1, zh: { text: zh }, ja: { text: [0.1, 0.9, 0.9, 1] } })
    expect(parseLayoutJson(bad([0.1, 0.8, 0.9, 1.2]))).toBeNull() // 超出 1
    expect(parseLayoutJson(bad([0.9, 0.8, 0.1, 0.9]))).toBeNull() // x0 > x1
    expect(parseLayoutJson(bad(['a', 0.8, 0.9, 0.9]))).toBeNull()
    expect(parseLayoutJson(bad([0.1, 0.8, 0.9]))).toBeNull() // 少一项
  })

  it('版本不对时拒绝', () => {
    expect(parseLayoutJson(JSON.stringify({ version: 2, zh: { text: [0, 0, 1, 1] }, ja: { text: [0, 0, 1, 1] } }))).toBeNull()
  })

  it('没有 exact 字段时当作粗略位置', () => {
    const l = parseLayoutJson(JSON.stringify({ version: 1, zh: { text: [0.1, 0.8, 0.9, 0.9] }, ja: { text: [0.1, 0.9, 0.9, 1] } }))!
    expect(l.exact).toBe(false)
  })
})

describe('geometryFromLayout', () => {
  it('紧贴文字的位置会留余量，盖得住描边', () => {
    const g = geometryFromLayout(parseLayoutJson(KAMI)!)
    expect(g.x).toBeCloseTo(0.2398 - 0.02)
    expect(g.x + g.w).toBeCloseTo(0.8445 + 0.02)
    expect(g.zhY).toBeCloseTo(0.8903 - 0.006)
    expect(g.zhY + g.zhH).toBeCloseTo(0.9472 + 0.006)
    expect(g.jaY + g.jaH).toBeCloseTo(0.9958 + 0.006)
  })

  it('不超出画面', () => {
    const g = geometryFromLayout({ zh: [0.0, 0.85, 1.0, 0.95], ja: [0.0, 0.95, 1.0, 1.0], exact: true })
    expect(g.x).toBe(0)
    expect(g.x + g.w).toBeLessThanOrEqual(1)
    expect(g.jaY + g.jaH).toBeLessThanOrEqual(1)
  })

  it('粗略区域不再加余量', () => {
    const g = geometryFromLayout({ zh: [0.1, 0.8, 0.9, 0.9], ja: [0.1, 0.9, 0.9, 1], exact: false })
    expect(g.zhY).toBeCloseTo(0.8)
    expect(g.x).toBeCloseTo(0.1)
  })
})

describe('suggestSizes / rectStyle', () => {
  it('按原字幕大小推荐字号，且限制在合理范围', () => {
    const s = suggestSizes(parseLayoutJson(KAMI)!)
    expect(s.zh).toBeGreaterThan(s.ja) // 中文行比日文行大
    expect(s.zh).toBeGreaterThanOrEqual(2)
    expect(s.zh).toBeLessThanOrEqual(8)
    expect(suggestSizes({ zh: [0, 0.1, 1, 0.9], ja: [0, 0.5, 1, 0.5001], exact: true })).toEqual({ zh: 8, ja: 2 })
  })

  it('比例变成百分比样式', () => {
    expect(rectStyle(0.1, 0.5, 0.8, 0.25)).toEqual({ left: '10%', top: '50%', width: '80%', height: '25%' })
  })
})

describe('moveGeometry（拖动识别字幕）', () => {
  const g = { x: 0.2, w: 0.6, zhY: 0.86, zhH: 0.06, jaY: 0.93, jaH: 0.05 }

  it('整组平移，两行的行距保持不变', () => {
    const m = moveGeometry(g, 0.05, -0.1)
    expect(m.x).toBeCloseTo(0.25)
    expect(m.zhY).toBeCloseTo(0.76)
    expect(m.jaY).toBeCloseTo(0.83)
    expect(m.jaY - m.zhY).toBeCloseTo(g.jaY - g.zhY)
    expect(m.w).toBe(g.w)
    expect(m.zhH).toBe(g.zhH)
  })

  it('不会拖出画面：下边、右边、左边、上边都会停住', () => {
    const down = moveGeometry(g, 0, 0.5)
    expect(groupBounds(down).bottom).toBeCloseTo(1)
    const right = moveGeometry(g, 0.9, 0)
    expect(right.x + right.w).toBeCloseTo(1)
    const left = moveGeometry(g, -0.9, 0)
    expect(left.x).toBeCloseTo(0)
    const up = moveGeometry(g, 0, -0.99)
    expect(groupBounds(up).top).toBeCloseTo(0)
  })

  it('已经贴边时继续往外拖，位置不变', () => {
    const atBottom = moveGeometry(g, 0, 0.5)
    expect(moveGeometry(atBottom, 0, 0.1)).toEqual(atBottom)
  })

  it('不修改传入的对象（识别字幕和原字幕的位置互不影响）', () => {
    const before = { ...g }
    moveGeometry(g, 0.1, -0.1)
    expect(g).toEqual(before)
  })

  it('宽度超过画面时不会出错', () => {
    const wide = { ...g, x: 0, w: 1.2 }
    const m = moveGeometry(wide, 0.3, 0)
    expect(Number.isFinite(m.x)).toBe(true)
  })
})

describe('fontStack', () => {
  it('预设 id 变成字体栈，未知 id 退回默认', () => {
    expect(fontStack('ja', 'mincho')).toContain('Yu Mincho')
    expect(fontStack('zh', 'simsun')).toContain('SimSun')
    expect(fontStack('ja', 'nope')).toBe(JA_FONTS[0].stack)
    expect(fontStack('zh', '')).toBe(ZH_FONTS[0].stack)
  })

  it('自定义字体放在最前面，并保留默认栈作为后备', () => {
    const s = fontStack('ja', customValue('HGS教科書体'))
    expect(s.startsWith('"HGS教科書体", ')).toBe(true)
    expect(s).toContain(JA_FONTS[0].stack)
  })

  it('自定义字体名里的危险字符被去掉，不能破坏样式', () => {
    expect(sanitizeFontName('Evil"; } body { color: red')).not.toMatch(/["';{}<>()\\]/)
    expect(sanitizeFontName('  微软雅黑  ')).toBe('微软雅黑')
    // 字体栈里只允许出现我们自己写的引号和逗号，用户输入的部分不能带来分号和花括号
    const s = fontStack('zh', 'custom:a";}</style>')
    expect(s).not.toMatch(/[;}<>]/)
  })

  it('自定义字体名为空时用默认', () => {
    expect(fontStack('ja', 'custom:   ')).toBe(JA_FONTS[0].stack)
  })
})
