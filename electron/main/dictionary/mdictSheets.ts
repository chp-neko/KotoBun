import { cleanMdictCss } from './mdictCss'

export const cssLimit = 256 * 1024
export interface SheetFile {
  name: string
  read(): Promise<Buffer>
}

// Only match names enumerated alongside the book. Never use a link as a path or URL.
export class MdictSheets {
  private readonly files = new Map<string, SheetFile>()
  private readonly linked = new Set<SheetFile>()
  private readonly fallback?: SheetFile

  constructor(stem: string, files: SheetFile[]) {
    for (const file of files) this.files.set(file.name.toLowerCase(), file)
    this.fallback = this.files.get(stem.toLowerCase() + '.css')
  }

  reference(attrs: { name: string; value: string }[]) {
    if (!this.files.size || this.linked.size >= this.files.size || this.linked.size >= 16) return
    const rel = attrs.find(a => a.name === 'rel')?.value
    if (!rel || !rel.toLowerCase().split(/\s+/).includes('stylesheet')) return
    const href = attrs.find(a => a.name === 'href')?.value.trim()
    if (!href || href.length > 512) return
    let name: string
    try {
      name = decodeURIComponent(href.split(/[?#]/, 1)[0]).replace(/^(?:\.\/)+/, '')
    } catch {
      return
    }
    if (!/^[^./\\:\x00-\x1f][^/\\:\x00-\x1f]*\.css$/i.test(name)) return
    const file = this.files.get(name.toLowerCase())
    if (file) this.linked.add(file)
  }

  async read(): Promise<string> {
    const files = this.linked.size ? this.linked : this.fallback ? [this.fallback] : []
    const parts: string[] = []
    let remaining = cssLimit
    for (const file of files) {
      const data = await file.read()
      if (data.length > remaining) continue
      remaining -= data.length
      const css = cleanMdictCss(data.toString('utf8'))
      if (css) parts.push(css)
      if (!remaining) break
    }
    return parts.join('\n')
  }
}
