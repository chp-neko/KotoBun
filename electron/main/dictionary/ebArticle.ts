import { escapeHtml } from './structured'

const grammarHeading = /^【(会話|解説|例文|例題|練習|参考|注意|類似文型)】[ \t]*(.*)$/
const senseNumber = /(?:^|\n)[ \t　]*(?=[０-９0-9]+[〔［])/u

function renderGrammar(text: string): string {
  const [title, ...lines] = text.trim().split(/\r?\n/)
  const blocks = [{ heading: title, lines: [] as string[] }]
  for (const line of lines) {
    const heading = line.match(grammarHeading)
    if (heading) {
      blocks.push({ heading: heading[1], lines: heading[2] ? [heading[2]] : [] })
    } else {
      blocks[blocks.length - 1].lines.push(line)
    }
  }
  return blocks.map(({ heading, lines }) =>
    '<div class="eb-section"><div class="eb-heading">' + escapeHtml(heading) + '</div>' +
    '<div class="eb-lines">' + escapeHtml(lines.join('\n').trim()) + '</div></div>',
  ).join('')
}

function renderWord(text: string) {
  const [title, ...lines] = text.trim().split(/\r?\n/)
  const blocks = lines.join('\n').split(senseNumber).filter(block => block?.trim())
  const summary: string[] = []
  const body = blocks.map(block => {
    const [definition, ...examples] = block.split('¶')
    const clean = definition.trim()
    if (clean) summary.push(clean)
    return '<div class="eb-section"><div class="eb-lines">' + escapeHtml(clean) + '</div>' +
      examples.filter(example => example.trim()).map(example =>
        '<div class="eb-example eb-lines">' + escapeHtml(example.trim()) + '</div>',
      ).join('') + '</div>'
  }).join('')
  return { html: '<div class="eb-heading">' + escapeHtml(title) + '</div>' + body, summary }
}

export function renderEbArticle(glossary: unknown[], grammar: boolean) {
  const texts = glossary.filter((item): item is string => typeof item === 'string' && !!item.trim())
  if (grammar) return { html: texts.map(renderGrammar).join(''), summary: [] }
  const rendered = texts.map(renderWord)
  return { html: rendered.map(item => item.html).join(''), summary: rendered.flatMap(item => item.summary) }
}
