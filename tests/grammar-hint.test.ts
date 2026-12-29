import { expect, it } from 'vitest'
import { grammarHint } from '../src/lib/grammarHint'
import type { StudyClip } from '../src/lib/studyBook'

function clip(word: string, ja: string, surface: string): StudyClip {
  return { word, ja, surface, path: 'test.mp4', kind: '语法', zh: '', start: 0, end: 2, cueStart: 0, meaning: '', reading: '', learned: false }
}

it.each([
  ['～てしまう', '食べちゃった。', 'ちゃった'],
  ['～ている', '走っている。', 'ている'],
  ['～でしょう', 'そうでしょう。', 'でしょう'],
  ['～ておく', '開けておいて。', 'ておいて'],
  ['～ことにする', '帰ることにした。', 'ことにした'],
  ['～てくる', 'やってきた。', 'てきた'],
  ['～ようになる', '話せるようになる。', 'ようになる'],
])('语境不足的 %s 仍显示学习要点，不要求用户填写', (label, ja, surface) => {
  const result = grammarHint(clip(label, ja, surface), surface)
  expect(result?.meaning).toBeTruthy()
  expect(result?.title).not.toBe('本句用法')
  expect(result?.reason).toBeTruthy()
})
it('てきた 前面的动词决定是移动还是变化', () => {
  expect(grammarHint(clip('～てくる', '戻ってきた。', 'てきた'), 'てきた')?.meaning).toBe('回来了')
  expect(grammarHint(clip('～てくる', '寒くなってきた。', 'てきた'), 'てきた')?.meaning).toContain('逐渐')
})
it('本句线索优先，个人笔记只覆盖对应例句', () => {
  const c = clip('～ている', '毎朝ここを走っている。', 'ている')
  expect(grammarHint(c, c.surface)?.meaning).toContain('习惯')
  expect(grammarHint({ ...c, meaning: '每天跑步' }, c.surface)?.meaning).toBe('每天跑步')
  expect(grammarHint(clip('～ている', '窓が開いている。', 'ている'), 'ている')?.meaning).toContain('状态')
})
it('未知条目保留已存摘要，未命中时交给词典', () => {
  const c = clip('～独自', '独自', '独自')
  expect(grammarHint(c, c.surface)).toBeUndefined()
  expect(grammarHint({ ...c, senses: ['已有释义'] }, c.surface)?.meaning).toBe('已有释义')
})
