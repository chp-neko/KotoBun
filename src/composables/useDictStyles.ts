/**
 * 词典自带的样式。主进程已经把它限定在 [data-dict="编号"] 之内并清洗过，
 * 这里只负责放进页面。所有词典的样式合并在同一个 <style> 里，重复放入不会累积。
 */
const injected = new Map<number, string>()
let el: HTMLStyleElement | null = null

export function applyDictStyles(styles: Record<number, string>): void {
  let changed = false
  for (const [k, css] of Object.entries(styles)) {
    const id = Number(k)
    if (injected.get(id) !== css) {
      injected.set(id, css)
      changed = true
    }
  }
  if (!changed) return
  if (!el) {
    el = document.createElement('style')
    el.id = 'dict-styles'
    document.head.appendChild(el)
  }
  el.textContent = [...injected.values()].join('\n')
}
