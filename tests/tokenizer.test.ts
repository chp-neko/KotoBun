import { beforeAll, describe, expect, it } from 'vitest'
import { fileURLToPath } from 'node:url'
import kuromoji from '@sglkc/kuromoji'
import { buildTokens, type Token } from '../src/lib/japanese'

// 集成测试：用真实词典在 Node 里分词（浏览器里走的是 fetch 加载，其余逻辑相同）
const dicPath = fileURLToPath(new URL('../node_modules/@sglkc/kuromoji/dict/', import.meta.url))

let tokenize: (s: string) => Token[]

beforeAll(async () => {
  tokenize = await new Promise((resolve, reject) => {
    kuromoji.builder({ dicPath }).build((err, tk) => {
      if (err) return reject(err)
      resolve((s: string) => buildTokens(tk.tokenize(s)))
    })
  })
}, 60000)

describe('真实分词', () => {
  it('动词给出辞书形和只标汉字的注音', () => {
    const tokens = tokenize('お願いします、これを食べてみてください。')
    const eat = tokens.find((t) => t.surface === '食べ')
    expect(eat).toBeDefined()
    expect(eat!.base).toBe('食べる')
    expect(eat!.ruby).toEqual([{ text: '食', ruby: 'た' }, { text: 'べ' }])
  })

  it('汉字词有读音，标点不可点击', () => {
    const tokens = tokenize('今日はいい天気ですね。')
    expect(tokens.find((t) => t.surface === '今日')?.reading).toMatch(/^(きょう|こんにち)$/)
    expect(tokens.at(-1)).toMatchObject({ surface: '。', clickable: false })
    expect(tokens.map((t) => t.surface).join('')).toBe('今日はいい天気ですね。')
  })
})
