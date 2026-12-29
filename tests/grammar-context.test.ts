import { expect, it } from 'vitest'
import { grammarContext } from '../src/lib/grammarContext'

it('只解释高亮处的原句，兼容 OCR 换行、口语缩略和波浪号', () => {
  const ja = '宿題を忘れちゃった。帰ってビール飲んで寝てし\nまおう。'
  const decision = grammarContext('〜てしまう', 'てしまおう', ja, '')
  expect(decision?.meaning).toBe('干脆睡一觉吧')
  expect(decision?.reason).toContain('意志形')
  const mistake = grammarContext('てしまう', 'ちゃった', ja, '')
  expect(mistake?.meaning).toBe('不小心忘了')
  expect(mistake?.reason).toContain('口语缩略')
})

it('区分完成、意外和只有过去形的语境', () => {
  expect(grammarContext('てしまう', 'てしまった', '宿題を全部やってしまった。', '')?.meaning).toContain('做完')
  expect(grammarContext('てしまう', 'じゃった', '本を読んじゃった。', '书读完了。')?.meaning).toContain('做完')
  expect(grammarContext('てしまう', 'ちゃった', 'うっかり食べちゃった。', '')?.meaning).toContain('意料')
  expect(grammarContext('てしまう', 'ちゃった', '食べちゃった。', '吃了。')).toBeUndefined()
  expect(grammarContext('てしまう', 'てしまった', '化粧を落としてしまった。', '已经卸了妆。')).toBeUndefined()
  expect(grammarContext('てしまう', 'ちゃった', '食べちゃった。もう読み終えた。', '吃了。书也读完了。')).toBeUndefined()
})

it.each([
  ['毎朝ここを走っている。', 'ている', '习惯'],
  ['今、本を読んでいる。', 'でいる', '正在'],
  ['もう結婚している。', 'ている', '状态'],
  ['今は窓が開いている。', 'ている', '状态'],
])('按局部线索区分进行、状态和习惯 %s', (sentence, form, expected) => {
  expect(grammarContext('～ている', form, sentence, '')?.meaning).toContain(expected)
})

it('征求许可与允许、用途与逆接分别判断', () => {
  expect(grammarContext('てもいい', 'てもいいですか', '入ってもいいですか。', '')?.reason).toContain('征求许可')
  expect(grammarContext('てもいい', 'てもいい', '食べてもいいよ。', '')?.reason).toContain('允许')
  expect(grammarContext('のに（用途・所要）', 'のに', '本を読むのに三日かかった。', '')?.meaning).toContain('要花')
  expect(grammarContext('のに（逆接）', 'のに', '急いだのに、間に合わなかった。', '')?.meaning).toContain('却')
})

it('拒绝相同选区冲突、时间词误匹配、未知句型、选区不对应', () => {
  expect(grammarContext('ている', 'ている', '毎朝走っている。結婚している。', '')).toBeUndefined()
  expect(grammarContext('ている', 'ている', '今年ここで働いている。', '')).toBeUndefined()
  expect(grammarContext('ている', 'ている', '走っている。', '')).toBeUndefined()
  expect(grammarContext('てしまう', 'ちゃった', '寝てしまおう。', '')).toBeUndefined()
  expect(grammarContext('自定义', 'ちゃった', '忘れちゃった。', '')).toBeUndefined()
})