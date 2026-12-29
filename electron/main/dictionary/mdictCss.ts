import { parse } from 'postcss'
import { safeCssValue } from './structured'

const allowed = new Set([
  'color', 'background-color', 'background', 'content', 'display', 'font-family', 'font-size',
  'font-style', 'font-weight', 'line-height', 'margin', 'margin-top', 'margin-bottom',
  'margin-left', 'margin-right', 'padding', 'padding-top', 'padding-bottom', 'padding-left',
  'padding-right', 'text-align', 'text-decoration', 'vertical-align', 'border-color',
  'border-width', 'border-style', 'border', 'border-top', 'border-bottom', 'border-radius',
  'border-top-left-radius', 'border-top-right-radius', '-webkit-border-top-left-radius',
  '-webkit-border-top-right-radius', 'word-break', 'height',
])
const selector = /^(?:[a-z][\w-]*)?(?:[.][\p{L}\p{N}\p{M}_-]+|\[(?:data-orgtag|type)="[\p{L}\p{N}_-]+"\])*(?:::(?:before|after))?$/iu

function validSelector(value: string) {
  // Each side of a combinator must be a full selector inside this dictionary.
  return value.split(/\s*[+>]\s*|\s+/).every(part => part.length > 0 && part.length <= 200 && selector.test(part))
}

export function cleanMdictCss(css: string): string {
  try {
    return parse(css).nodes.flatMap(node => {
      if (node.type !== 'rule') return []
      const selectors = node.selectors.map(value => value.trim()).filter(validSelector)
      if (!selectors.length) return []
      const properties = node.nodes.flatMap(decl => {
        if (decl.type !== 'decl' || !allowed.has(decl.prop)) return []
        const value = safeCssValue(decl.value)
        if (value === null || (decl.prop === 'height' && !/^(?:auto|(?:0|1|2)(?:\.\d+)?em)$/.test(value))) return []
        return [decl.prop + ':' + value + (decl.important ? ' !important' : '')]
      })
      return properties.length ? [selectors.map(value => value.replace(/^body(?=\s|$)/i, '.mdict-content')).join(', ') + '{' + properties.join(';') + '}'] : []
    }).join('\n')
  } catch {
    return ''
  }
}
