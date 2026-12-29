import { expect, it } from 'vitest'
import { matchesGrammarHeading } from '../src/lib/grammarHeading'

it.each([
  ['３ Ｖ－たばかりだ', 'たばかりだ'],
  ['Ｖ－てばかりいる', '～てばかりいる'],
  ['Ｖ－たことが　ある／ない', 'たことがある'],
  ['…かもしれない', 'かもしれない'],
  ['Ｖ－るばかりだ〈一方的な変化〉', 'るばかりだ'],
  ['Ｖ－テイル', 'ている'],
])('matches the pattern in %s', (title, expression) => {
  expect(matchesGrammarHeading(title, expression)).toBe(true)
})

it.each([
  ['さっき着いたばかりです。', 'たばかりだ'],
  ['Ｖ－たばかりだ', 'ばかり'],
  ['Ｖ－るばかりだ', 'たばかりだ'],
  ['…ばかりで', 'ばかり'],
  ['…', '～'],
])('does not select a different use in %s', (title, expression) => {
  expect(matchesGrammarHeading(title, expression)).toBe(false)
})
