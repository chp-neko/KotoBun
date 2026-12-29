import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { buildTokens } from '../src/lib/japanese'
import { clips, isPendingWord, removeClip, saveAiNote, saveClip, setWordLearned, type StudyClip } from '../src/lib/studyBook'

const example: StudyClip = {
  path: '01.mp4', start: 0, end: 1, cueStart: 0, ja: 'もう食べた', zh: '',
  kind: '单词', word: '食べる', surface: '食べ', reading: 'たべる', learned: false, meaning: '吃',
}
const token = buildTokens([{ surface_form: '食べ', basic_form: '食べる', reading: 'タベ' }])[0]
const tokenize = () => buildTokens([{ surface_form: '食べる', reading: 'タベル' }])
beforeEach(() => {
  clips.value = []
  vi.stubGlobal('localStorage', { setItem: vi.fn() })
})
afterEach(() => vi.unstubAllGlobals())

it('shares mastery across examples and preserves it for later bookmarks and AI notes', async () => {
  await saveClip(example)
  await saveClip({ ...example, path: '02.mp4', reading: 'タベル' })
  expect(isPendingWord(token, tokenize)).toBe(true)
  await setWordLearned(example, true)
  await saveClip({ ...example, path: '03.mp4' })
  await saveAiNote({ ...example, path: '04.mp4' }, { question: 'q', answer: 'a', model: 'test' })
  expect(clips.value.map(c => c.learned)).toEqual([true, true, true, true])
  expect(isPendingWord(token, tokenize)).toBe(false)
  await setWordLearned(example, false)
  await removeClip(example)
  expect(isPendingWord(token, tokenize)).toBe(true)
  for (const clip of clips.value) await removeClip(clip)
  expect(isPendingWord(token, tokenize)).toBe(false)
})

it('separates homographs and skips grammar, expressions, and non-clickable tokens', async () => {
  await saveClip({ ...example, kind: '语法' })
  await saveClip({ ...example, kind: '表达' })
  expect(isPendingWord(token, tokenize)).toBe(false)
  const today = { ...example, word: '今日', reading: 'きょう', surface: '今日' }
  await saveClip(today)
  await saveClip({ ...today, reading: 'こんにち' })
  await setWordLearned(today, true)
  const [kyou, konnichi] = buildTokens([{ surface_form: '今日', reading: 'キョウ' }, { surface_form: '今日', reading: 'コンニチ' }])
  expect(isPendingWord(kyou, tokenize)).toBe(false)
  expect(isPendingWord(konnichi, tokenize)).toBe(true)
  expect(isPendingWord({ ...konnichi, clickable: false }, tokenize)).toBe(false)
})
