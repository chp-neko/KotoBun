// 辞典常在句型前标注词性和接续符号，或在末尾加上用法说明。
function pattern(value: string) {
  return value.normalize('NFKC').replace(/\s+/g, '')
    .replace(/^\d+[.)、]?/, '')
    .replace(/^(?:(?:[VARN]|Adj)[‐−－+-]?|[~〜]|\.{2,})+/, '')
    .replace(/〈[^〉]+〉$/, '')
    .replace(/[ァ-ヶ]/g, c => String.fromCharCode(c.charCodeAt(0) - 96))
}

export function matchesGrammarHeading(title: string, expression: string): boolean {
  const target = pattern(expression)
  return !!target && pattern(title).split('/').includes(target)
}

// 只在标题中寻找唯一的句型。一个词条有多种同名用法时，保留整篇从头阅读。
export function grammarHeading(article: HTMLElement, expression: string): HTMLElement | undefined {
  const selector = '.mdict-content .title, .mdict-content .subtitle, [data-orgtag="subheadword"], h2, h3, h4'
  let match: HTMLElement | undefined
  for (const heading of article.querySelectorAll<HTMLElement>(selector)) {
    if (heading.closest('.examples, .sentence, .explains, .patternTranslation, .translationBlock, [data-orgtag="example"]')) continue
    const copy = heading.cloneNode(true) as HTMLElement
    copy.querySelectorAll('rt, rp, .number, .letter').forEach(node => node.remove())
    if (!matchesGrammarHeading(copy.textContent ?? '', expression)) continue
    if (match && !match.contains(heading)) return
    match = heading
  }
  return match
}
