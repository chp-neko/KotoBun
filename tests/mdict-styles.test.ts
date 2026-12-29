import { describe, expect, it } from 'vitest'
import { cleanMdictCss } from '../electron/main/dictionary/mdictCss'
import { MdictSheets, cssLimit } from '../electron/main/dictionary/mdictSheets'

const link = (value: string) => [{ name: 'href', value }, { name: 'rel', value: 'StyleSheet' }]
const file = (name: string, css: string) => ({ name, read: async () => Buffer.from(css) })

describe('MDict companion styles', () => {
  it('uses referenced CSS with Japanese names, order and adjacent senses', async () => {
    const sheets = new MdictSheets('小学館', [
      file('小学館.css', '.unrelated{color:blue}'),
      file('JCD3.css', '@color image-background = #FFF; body{line-height:1.5em}.entry-index{display:none}.headword.重要語{color:#CC0000}.用例{color:darkblue}'),
      file('補足.css', '.MeaningG.L1+.MeaningG.L1{margin-top:1em}.用例訳{display:block}'),
    ])
    sheets.reference(link('./jcd3.CSS?v=1'))
    sheets.reference(link('JCD3.css'))
    sheets.reference(link(encodeURIComponent('補足.css')))
    const css = await sheets.read()
    expect(css).toContain('.mdict-content{line-height:1.5em}')
    expect(css).toContain('.entry-index{display:none}')
    expect(css).toContain('.headword.重要語{color:#CC0000}')
    expect(css.match(/\.用例\{/g)).toHaveLength(1)
    expect(css).toContain('.MeaningG.L1+.MeaningG.L1{margin-top:1em}')
    expect(css).toContain('.用例訳{display:block}')
    expect(css).not.toContain('unrelated')
  })

  it('rejects paths, remote URLs and malformed links while preserving the same-name fallback', async () => {
    const sheets = new MdictSheets('book', [file('BOOK.css', '.ok{color:red}'),
      { name: 'bad.css', read: async () => { throw Error('unexpected read') } }])
    for (const ref of ['../bad.css', '/bad.css', './x/bad.css', '..%2fbad.css', 'https://example.org/bad.css', '%zz.css', 'file:///bad.css']) {
      sheets.reference(link(ref))
    }
    expect(await sheets.read()).toBe('.ok{color:red}')
    expect(await new MdictSheets('bad', [file('bad.css', ' '.repeat(cssLimit) + '.ok{color:red}')]).read()).toBe('')
  })

  it('keeps selectors scoped and rejects network and overlay styles', () => {
    const css = cleanMdictCss('+ body{color:red}.用例{background:url(https://example.org/img);position:fixed;color:darkblue} .注 > .訳{display:block}')
    expect(css).toContain('.用例{color:darkblue}')
    expect(css).toContain('.注 > .訳{display:block}')
    expect(css).not.toMatch(/body|url|https|fixed/)
  })
})
