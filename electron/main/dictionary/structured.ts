/**
 * Yomitan「结构化内容」（structured-content）的处理：
 *   - toHtml：转成可以直接放进页面的 HTML。第三方词典的内容不可信，所以用白名单生成，
 *     不认识的标签、属性一律丢掉，文字一律转义，永远不会产生脚本。
 *   - toPlainText / glossaryTexts：提取纯文字，用来做生词本里的释义摘要。
 *   - scopeCss：把词典自带的样式限定在这一本词典的范围内，并去掉危险的部分。
 *   - safeMediaPath：词典里的图片路径，防止通过 ../ 读取到词典目录之外的文件。
 *
 * 纯函数，不依赖 Electron，有单元测试。
 */

const ALLOWED_TAGS = new Set([
  'div', 'span', 'ul', 'ol', 'li', 'ruby', 'rt', 'rp', 'a', 'br',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'img', 'details', 'summary',
  'b', 'strong', 'i', 'em', 'p', 'h1', 'h2', 'h3', 'h4', 'section', 'jae', 'ja_cn',
])
const VOID_TAGS = new Set(['br', 'img'])

/** 允许的内联样式（Yomitan 的驼峰写法 → CSS 属性名）。值还要再过一遍 safeCssValue */
const ALLOWED_STYLES: Record<string, string> = {
  fontStyle: 'font-style',
  fontWeight: 'font-weight',
  fontSize: 'font-size',
  textDecorationLine: 'text-decoration-line',
  verticalAlign: 'vertical-align',
  textAlign: 'text-align',
  marginTop: 'margin-top',
  marginLeft: 'margin-left',
  marginRight: 'margin-right',
  marginBottom: 'margin-bottom',
  paddingLeft: 'padding-left',
  listStyleType: 'list-style-type',
  wordBreak: 'word-break',
  whiteSpace: 'white-space',
}

export interface RenderContext {
  /** 这本词典在数据库里的编号，用来拼图片地址 */
  dictId: number
}

export const MEDIA_SCHEME = 'subtrainer-media'

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

/** CSS 值：不允许能跳出声明、引入外部资源或执行东西的写法 */
export function safeCssValue(v: unknown): string | null {
  if (typeof v !== 'string' && typeof v !== 'number') return null
  const s = String(v).trim()
  if (s === '' || s.length > 80) return null
  if (/[;{}()<>\\]/.test(s)) return null
  if (/url|expression|javascript|@import|behavior/i.test(s)) return null
  return s
}

/**
 * 把词典里的相对路径变成安全的路径片段列表。
 * 拒绝绝对路径、盘符、`..`、空段、控制字符。返回 null 表示不安全。
 */
export function safeMediaPath(p: unknown): string | null {
  if (typeof p !== 'string' || p === '' || p.length > 300) return null
  if (/[\x00-\x1f]/.test(p) || p.includes('\\') || /^[a-zA-Z]:/.test(p) || p.startsWith('/')) return null
  const parts = p.split('/')
  if (parts.some((x) => x === '' || x === '.' || x === '..')) return null
  return parts.join('/')
}

function mediaUrl(ctx: RenderContext, path: string): string {
  return `${MEDIA_SCHEME}://${ctx.dictId}/${path.split('/').map(encodeURIComponent).join('/')}`
}

function intAttr(v: unknown, lo: number, hi: number): number | null {
  const n = typeof v === 'number' ? v : Number.NaN
  return Number.isInteger(n) && n >= lo && n <= hi ? n : null
}

type Node = string | number | { [k: string]: unknown } | Node[] | null | undefined

function renderLink(obj: { [k: string]: unknown }): string {
  const href = typeof obj.href === 'string' ? obj.href : ''
  if (href.startsWith('?query=')) {
    // 词典内部的交叉引用：点击后在软件里查这个词
    let query = ''
    let reading = ''
    try {
      const params = new URLSearchParams(href.slice(1))
      query = params.get('query') ?? ''
      reading = params.get('primary_reading') ?? ''
    } catch {
      /* 地址格式坏了就当没有 */
    }
    if (query) return ` href="#" data-lookup="${escapeHtml(query)}"${reading ? ` data-lookup-reading="${escapeHtml(reading)}"` : ''}`
    return ' href="#"'
  }
  if (/^https?:\/\//i.test(href) && href.length <= 500) {
    // 外部链接：交给软件用系统浏览器打开（渲染进程里拦截点击，主进程再校验一次）
    return ` href="#" data-external="${escapeHtml(href)}"`
  }
  return ' href="#"'
}

function renderAttrs(obj: { [k: string]: unknown }, tag: string, ctx: RenderContext): string {
  let out = ''
  if (obj.mdict && typeof obj.mdict === 'object') {
    const attrs = obj.mdict as Record<string, unknown>
    for (const name of ['class', 'data-orgtag', 'type']) {
      const value = attrs[name]
      if (typeof value === 'string' && value.length <= 200) out += ' ' + name + '="' + escapeHtml(value) + '"'
    }
  }
  const data = obj.data
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    for (const [k, v] of Object.entries(data as Record<string, unknown>)) {
      if (!/^[a-zA-Z][\w-]{0,40}$/.test(k) || (typeof v !== 'string' && typeof v !== 'number')) continue
      out += ` data-sc-${k}="${escapeHtml(String(v))}"`
    }
  }
  if (typeof obj.title === 'string') out += ` title="${escapeHtml(obj.title.slice(0, 200))}"`
  if (typeof obj.lang === 'string' && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(obj.lang)) out += ` lang="${obj.lang}"`

  if (tag === 'td' || tag === 'th') {
    const c = intAttr(obj.colSpan, 1, 100)
    const r = intAttr(obj.rowSpan, 1, 100)
    if (c) out += ` colspan="${c}"`
    if (r) out += ` rowspan="${r}"`
  }
  if (tag === 'a') out += renderLink(obj)

  const style = obj.style
  if (style && typeof style === 'object' && !Array.isArray(style)) {
    const decls: string[] = []
    for (const [k, v] of Object.entries(style as Record<string, unknown>)) {
      const prop = ALLOWED_STYLES[k]
      const val = prop ? safeCssValue(v) : null
      if (prop && val !== null) decls.push(`${prop}:${val}`)
    }
    if (decls.length) out += ` style="${escapeHtml(decls.join(';'))}"`
  }
  void ctx
  return out
}

function renderImage(obj: { [k: string]: unknown }, ctx: RenderContext): string {
  const path = safeMediaPath(obj.path)
  if (!path) return ''
  const units = obj.sizeUnits === 'px' ? 'px' : 'em'
  const dim = (v: unknown): string | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 2000 ? `${v}${units}` : null)
  const w = dim(obj.width)
  const h = dim(obj.height)
  const style = [w ? `width:${w}` : '', h ? `height:${h}` : '', 'vertical-align:middle'].filter(Boolean).join(';')
  const alt = typeof obj.alt === 'string' ? obj.alt.slice(0, 200) : ''
  const title = typeof obj.title === 'string' ? ` title="${escapeHtml(obj.title.slice(0, 200))}"` : ''
  return `<img src="${escapeHtml(mediaUrl(ctx, path))}" alt="${escapeHtml(alt)}"${title} loading="lazy" style="${escapeHtml(style)}">`
}

export function toHtml(node: Node, ctx: RenderContext, depth = 0): string {
  if (depth > 40) return '' // 防止恶意的超深嵌套
  if (node === null || node === undefined) return ''
  if (typeof node === 'string') return escapeHtml(node)
  if (typeof node === 'number') return escapeHtml(String(node))
  if (Array.isArray(node)) return node.map((n) => toHtml(n, ctx, depth + 1)).join('')

  const obj = node as { [k: string]: unknown }
  const tag = typeof obj.tag === 'string' ? obj.tag : ''
  if (tag === 'img') return renderImage(obj, ctx)
  if (!ALLOWED_TAGS.has(tag)) {
    // 不认识的标签：丢掉标签本身，但保留里面的文字，避免内容凭空消失
    return toHtml(obj.content as Node, ctx, depth + 1)
  }
  const attrs = renderAttrs(obj, tag, ctx)
  if (VOID_TAGS.has(tag)) return `<${tag}${attrs}>`
  return `<${tag}${attrs}>${toHtml(obj.content as Node, ctx, depth + 1)}</${tag}>`
}

/** 词典释义条目（字符串、{type:'text'}、{type:'image'}、{type:'structured-content'}）→ HTML */
export function glossaryItemToHtml(item: unknown, ctx: RenderContext): string {
  if (typeof item === 'string') return `<div data-sc-content="text">${escapeHtml(item)}</div>`
  if (!item || typeof item !== 'object') return ''
  const o = item as { [k: string]: unknown }
  switch (o.type) {
    case 'text':
      return typeof o.text === 'string' ? `<div data-sc-content="text">${escapeHtml(o.text)}</div>` : ''
    case 'image':
      return renderImage(o, ctx)
    case 'structured-content':
      return toHtml(o.content as Node, ctx)
    default:
      return ''
  }
}

// ----------------------------------------------------------------- 纯文字

export function toPlainText(node: Node, depth = 0): string {
  if (depth > 40 || node === null || node === undefined) return ''
  if (typeof node === 'string') return node
  if (typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map((n) => toPlainText(n, depth + 1)).join('')
  const obj = node as { [k: string]: unknown }
  if (obj.tag === 'rt' || obj.tag === 'rp') return '' // 注音不算正文
  return toPlainText(obj.content as Node, depth + 1)
}

function collectByContent(node: Node, name: string, out: Node[], depth = 0): void {
  if (depth > 40 || !node || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const n of node) collectByContent(n, name, out, depth + 1)
    return
  }
  const obj = node as { [k: string]: unknown }
  const data = obj.data as { [k: string]: unknown } | undefined
  if (data && data.content === name) {
    out.push(obj)
    return
  }
  collectByContent(obj.content as Node, name, out, depth + 1)
}

/**
 * 提取各个义项的释义文字，用来做摘要。
 * 对 Jitendex 这类带 glossary 标记的词典，只取释义本身（不含词性标签、交叉引用、例句）；
 * 其他词典没有这个标记，就退回整段纯文字。
 */
export function glossaryTexts(glossary: unknown[], limit = 8): string[] {
  const out: string[] = []
  for (const item of glossary) {
    if (typeof item === 'string') {
      out.push(item.trim())
      continue
    }
    if (!item || typeof item !== 'object') continue
    const o = item as { [k: string]: unknown }
    if (o.type === 'text' && typeof o.text === 'string') {
      out.push(o.text.trim())
    } else if (o.type === 'structured-content') {
      const boxes: Node[] = []
      collectByContent(o.content as Node, 'glossary', boxes)
      if (boxes.length > 0) {
        for (const b of boxes) {
          const items: Node[] = []
          collectLi(b, items)
          if (!items.length) out.push(toPlainText(b).trim())
          for (const li of items) out.push(toPlainText(li).trim())
        }
      } else {
        out.push(toPlainText(o.content as Node).trim())
      }
    }
    if (out.length >= limit) break
  }
  return out.filter((s) => s !== '').slice(0, limit)
}

function collectLi(node: Node, out: Node[], depth = 0): void {
  if (depth > 40 || !node || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const n of node) collectLi(n, out, depth + 1)
    return
  }
  const obj = node as { [k: string]: unknown }
  if (obj.tag === 'li') {
    out.push(obj)
    return
  }
  collectLi(obj.content as Node, out, depth + 1)
}

// ------------------------------------------------------------------- 样式

/** 去掉 @规则（带花括号的块），按花括号配对，不会被里面的内容骗到 */
function stripAtBlocks(css: string, names: string[]): string {
  let out = ''
  let i = 0
  const re = new RegExp(`@(?:${names.join('|')})\\b`, 'iy')
  while (i < css.length) {
    re.lastIndex = i
    if (css[i] === '@' && re.test(css)) {
      const open = css.indexOf('{', i)
      if (open === -1) break
      let depth = 1
      let j = open + 1
      while (j < css.length && depth > 0) {
        if (css[j] === '{') depth++
        else if (css[j] === '}') depth--
        j++
      }
      i = j
    } else {
      out += css[i++]
    }
  }
  return out
}

/**
 * 把词典自带的样式限定在 `[data-dict="编号"]` 里，并清掉危险内容：
 *   - 去掉注释、@import、@charset、@font-face、@keyframes（外部资源、字体文件加载不在第一版支持范围）
 *   - 非 data: 的 url(...) 一律替换成 none
 *   - 去掉 expression()、behavior、-moz-binding
 * 限定范围用 CSS 嵌套，Chromium 120 以上支持。
 */
export function scopeCss(css: string, dictId: number): string {
  let s = css.replace(/\/\*[\s\S]*?\*\//g, '')
  s = s.replace(/@(?:import|charset|namespace)\b[^;]*;/gi, '')
  s = stripAtBlocks(s, ['font-face', 'keyframes', 'property', 'layer'])
  s = s.replace(/url\(\s*(['"]?)(?!data:image\/)[^)]*\1\s*\)/gi, 'none')
  s = s.replace(/[^;{}]*(?:expression\s*\(|behavior\s*:|-moz-binding)[^;{}]*;?/gi, '')
  return `[data-dict="${Number(dictId)}"] {\n${s.trim()}\n}`
}
