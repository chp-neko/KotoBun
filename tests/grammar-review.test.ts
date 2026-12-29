import { expect, it } from 'vitest'
import { grammarReview } from '../src/lib/grammarReview'
import { detectGrammar } from '../src/lib/grammar'

it('保留原句的意志形说明，兼容 OCR 换行和不同的波浪号', () => {
  const result = grammarReview('〜てしまう', 'てしまおう', '帰ってビール飲んで寝てし\nまおう。')
  expect(result).toMatchObject({ level: 'N4', connection: '动词て形＋しまう' })
  expect(result.form).toContain('意志形')
  expect(result.form).toContain('干脆')
})

it.each([
  ['食べちゃった。', 'てしまった'],
  ['読んじゃった。', 'でしまった'],
  ['行っちゃおう。', 'てしまおう'],
  ['読んどいてね。', 'でおいて'],
  ['まだ見てなかった。', 'ていなかった'],
])('从原句 %s 恢复口语省略', (sentence, original) => {
  const hit = detectGrammar(sentence)[0]
  const result = grammarReview(hit.label, hit.surface, sentence)
  expect(result.form).toContain(original)
})

it('同形句型按收藏的用法区分', () => {
  const purpose = grammarReview('～のに（用途・所要）', 'のに', '買うのに一か月かかった。')
  const contrast = grammarReview('～のに（逆接）', 'のに', '急いだのに、間に合わなかった。')
  expect(purpose.explanation).toContain('用途')
  expect(contrast.explanation).toContain('却')
  expect(purpose.connection).not.toEqual(contrast.connection)
})

it('区分原句的实际活用与词条，避免将同句其他形式的讲解带入', () => {
  const line = '食べちゃった。帰って寝てしまおう。'
  expect(grammarReview('てしまう', 'ちゃった', line).form).not.toContain('意志形')
  expect(grammarReview('てしまう', 'てしまおう', line).form).toContain('意志形')
  expect(grammarReview('てしまう', 'てしまった', line).form).toBeUndefined()
})

it('优先复用已有多义用法，不猜测未知的 JLPT 等级或自定义词条', () => {
  const ongoing = grammarReview('～ている', 'ている', '毎朝ここを走っている。')
  expect(ongoing.explanation).toContain('习惯')
  expect(grammarReview('～べきだ', 'べきだ', '行くべきだ。').level).toBeUndefined()
  expect(grammarReview('自定义条目', 'てしまった', '食べてしまった。')).toEqual({})
})
