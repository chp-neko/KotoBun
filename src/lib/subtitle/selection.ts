/** 按实际排版定位日文字符，保留换行并跳过注音。 */
export function measureSubtitle(root: HTMLElement) {
  const glyphs: { range: Range; box: DOMRect; start: number; end: number }[] = []
  const segmenter = new Intl.Segmenter('ja', { granularity: 'grapheme' })
  // 每个字形对应原句的 UTF-16 区间，空行也要计入换行。
  let source = ''
  for (const [i, row] of root.querySelectorAll('.row').entries()) {
    if (i) source += '\n'
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.parentElement?.closest('rt')) continue
      const text = node.textContent ?? ''
      for (const { segment, index } of segmenter.segment(text)) {
        const range = document.createRange()
        range.setStart(node, index)
        range.setEnd(node, index + segment.length)
        const start = source.length + index
        glyphs.push({ range, box: range.getBoundingClientRect(), start, end: start + segment.length })
      }
      source += text
    }
  }
  if (!glyphs.length) return

  function nearest(x: number, y: number) {
    let best = 0, closest = Infinity
    for (const [i, { box }] of glyphs.entries()) {
      const dx = Math.max(box.left - x, x - box.right, 0)
      const dy = Math.max(box.top - y, y - box.bottom, 0)
      // 先确定行，再将超出行宽的落点吸附到行首或行尾。
      const distance = dy * 100000 + dx
      if (distance < closest) { closest = distance; best = i }
    }
    return best
  }

  function select(a: number, b: number) {
    const first = Math.min(a, b), last = Math.max(a, b)
    const range = glyphs[first].range.cloneRange()
    const end = glyphs[last].range
    range.setEnd(end.endContainer, end.endOffset)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
    const start = glyphs[first].start
    const raw = source.slice(start, glyphs[last].end)
    const selectionStart = start + raw.length - raw.trimStart().length
    return { text: raw.trim(), selectionStart, range }
  }
  return { nearest, select }
}
