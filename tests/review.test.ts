import { afterEach, expect, it, vi } from 'vitest'
import { reviewCards, reviewChoices, reviewQueue, schedule, type Review } from '../src/lib/review'
import { clips, rateCard, saveAiNote, saveClip, setWordLearned, type StudyClip } from '../src/lib/studyBook'

const sample: StudyClip = {
  path: '01.mp4', start: 2, end: 4, cueStart: 2, ja: '今日は', zh: '',
  word: '今日', reading: 'きょう', surface: '今日', meaning: '今天', learned: false, kind: '单词',
}
afterEach(() => {
  clips.value = []
  vi.unstubAllGlobals()
})

it('previews all three new-card intervals and preserves the time of day across New Year', () => {
  const time = new Date(2026, 11, 31, 23, 56).getTime()
  const options = reviewChoices(undefined, time)
  expect(options.map(o => o.time)).toEqual(['10 分钟后', '15 分钟后', '2 天后'])
  const results = options.map(o => schedule(undefined, o.id, time))
  expect(results.map(r => r.due)).toEqual([time + 600000, time + 900000, new Date(2027, 0, 2, 23, 56).getTime()])
  for (const result of results) expect(result.fsrs).toMatchObject({ reps: 1, lapses: 0 })
})

it('grows beyond the old 60-day limit and retains memory after a lapse and relearning', () => {
  let state = schedule(undefined, 'good', new Date(2026, 4, 1, 8).getTime())
  for (let i = 0; i < 4; i++) {
    const next = schedule(state, 'good', state.due)
    expect(next.fsrs!.scheduled_days).toBeGreaterThan(state.fsrs!.scheduled_days)
    state = next
  }
  expect(state.fsrs!.scheduled_days).toBeGreaterThan(60)
  const lapse = schedule(state, 'again', state.due)
  expect(lapse.due - lapse.ratedAt).toBe(600000)
  expect(lapse.fsrs).toMatchObject({ reps: 6, lapses: 1, state: 3 })
  expect(lapse.fsrs!.stability).toBeLessThan(state.fsrs!.stability)
  const relearned = schedule(lapse, 'good', lapse.due)
  expect(relearned.fsrs).toMatchObject({ reps: 7, lapses: 1, state: 2 })
  expect(relearned.fsrs!.scheduled_days).toBeGreaterThan(0)
})

it('uses actual elapsed time and stored memory for both preview and rating after a reload', () => {
  const first = schedule(undefined, 'good', new Date(2026, 4, 1, 8).getTime())
  const delayed = first.due + 7 * 86400000
  const restored = JSON.parse(JSON.stringify(first))
  const good = schedule(restored, 'good', delayed)
  const hard = schedule(restored, 'hard', delayed)
  expect(good).toEqual(schedule(first, 'good', delayed))
  expect(good.fsrs!.stability).toBeGreaterThan(schedule(first, 'good', first.due).fsrs!.stability)
  expect(good.due).toBeGreaterThan(hard.due)
  expect(reviewChoices(restored, delayed).map(c => c.time)).toEqual([
    '10 分钟后', hard.fsrs!.scheduled_days + ' 天后', good.fsrs!.scheduled_days + ' 天后',
  ])
  expect(restored).toEqual(first)
})

it('keeps old due dates until the next rating and carries the previous interval into FSRS', () => {
  const ratedAt = new Date(2026, 4, 1, 16).getTime()
  const due = new Date(2026, 4, 31).getTime()
  const legacy: Review = { ratedAt, due, stage: 5, rating: 'good' }
  const cards = reviewCards([{ ...sample, review: legacy }])
  expect(reviewQueue(cards, due - 1)).toMatchObject({ pending: [], next: due })
  expect(reviewQueue(cards, due).due).toBe(1)
  const converted = schedule(legacy, 'good', due)
  expect(converted.fsrs!.scheduled_days).toBeGreaterThan(30)
  expect(legacy.fsrs).toBeUndefined()
  const retry: Review = { ratedAt, due: ratedAt + 600000, stage: 0, rating: 'again' }
  expect(schedule(retry, 'again', retry.due).due).toBe(retry.due + 600000)
  const hard: Review = { ...legacy, stage: 4, rating: 'hard', due: new Date(2026, 4, 2).getTime() }
  expect(schedule(hard, 'good', hard.due).fsrs!.scheduled_days).toBeLessThan(converted.fsrs!.scheduled_days)
})

it('groups normalized readings, preserves homographs and serves overdue words before new words', () => {
  const retry = schedule(undefined, 'again', 1)
  const cards = reviewCards([
    sample, { ...sample, path: '02.mp4', reading: ' キョウ ' },
    { ...sample, reading: 'こんにち', review: retry },
    { ...sample, word: '駅', review: schedule(undefined, 'again', 0) },
    { ...sample, kind: '语法' }, { ...sample, kind: '表达' }, { ...sample, word: '朝', learned: true },
  ])
  const before = reviewQueue(cards, retry.due - 1)
  expect(before).toMatchObject({ next: retry.due, due: 1, fresh: 1 })
  const after = reviewQueue(cards, retry.due)
  expect(after.pending.map(c => c.examples[0].word)).toEqual(['駅', '今日', '今日'])
  expect(after.pending[2].examples).toHaveLength(2)
})

it('shares ratings across episodes, keeps later notes in sync and respects explicit mastery changes', async () => {
  vi.stubGlobal('localStorage', { setItem: vi.fn() })
  await saveClip(sample)
  await saveClip({ ...sample, path: '02.mp4', reading: 'キョウ' })
  await rateCard(sample, 'good')
  const saved = clips.value[0].review
  await rateCard(sample, 'again')
  await saveClip({ ...sample, path: '03.mp4' })
  await saveAiNote({ ...sample, path: '04.mp4' }, { question: 'Q', answer: 'A', model: 'test' })
  expect(saved?.rating).toBe('good')
  expect(clips.value.map(c => c.review)).toEqual([saved, saved, saved, saved])
  await setWordLearned(sample, true)
  expect(reviewCards(clips.value)).toHaveLength(0)
  await setWordLearned(sample, false)
  expect(reviewQueue(reviewCards(clips.value), Date.now()).fresh).toBe(1)
})

it('shares a grammar schedule across forms and episodes without rating homonymous words or distinct uses', async () => {
  vi.stubGlobal('localStorage', { setItem: vi.fn() })
  const pattern: StudyClip = { ...sample, kind: '语法', word: '～てしまう', reading: '', surface: 'てしまおう' }
  await saveClip(pattern)
  await saveClip({ ...pattern, word: '〜てしまう', path: '02.mp4', surface: 'ちゃった' })
  await saveClip({ ...pattern, kind: '单词' })
  await saveClip({ ...pattern, word: '～のに（用途・所要）' })
  await saveClip({ ...pattern, word: '～のに（逆接）' })
  await saveClip({ ...pattern, kind: '表达' })
  expect(reviewCards(clips.value, 'grammar')).toHaveLength(3)
  expect(reviewCards(clips.value, 'mixed')).toHaveLength(4)
  await rateCard(pattern, 'again')
  await saveClip({ ...pattern, path: '03.mp4', surface: 'てしまった' })
  const grammar = reviewCards(clips.value, 'grammar')
  const retry = grammar[0].review!
  expect(retry.rating).toBe('again')
  expect(grammar[0].examples.map(c => c.review)).toEqual([retry, retry, retry])
  expect(reviewCards(clips.value)[0].review).toBeUndefined()
  expect(reviewQueue(grammar, retry.due - 1)).toMatchObject({due: 0, fresh: 2, next: retry.due})
  expect(reviewQueue(grammar, retry.due).pending[0].examples).toHaveLength(3)
})

it('keeps the current word due if the write fails', async () => {
  clips.value = [sample]
  vi.stubGlobal('localStorage', { setItem() { throw Error('storage unavailable') } })
  await expect(rateCard(sample, 'good')).rejects.toThrow('storage unavailable')
  expect(clips.value[0].review).toBeUndefined()
})

it('rates a pending word even if a mastered example from an older library has a future due date', async () => {
  vi.stubGlobal('localStorage', { setItem: vi.fn() })
  const future = schedule(undefined, 'good', Date.now())
  clips.value = [{ ...sample, path: 'old.mp4', learned: true, review: future }, sample]
  expect(reviewQueue(reviewCards(clips.value), Date.now()).fresh).toBe(1)

  await rateCard(sample, 'again')
  expect(reviewQueue(reviewCards(clips.value), Date.now()).pending).toHaveLength(0)
  expect(clips.value[0].review).toEqual(future)
  expect(clips.value[1].review).toMatchObject({ rating: 'again', fsrs: { reps: 1 } })
  await saveClip({ ...sample, path: '03.mp4' })
  expect(clips.value[2].review).toEqual(clips.value[1].review)
})

it('keeps new examples due when only a mastered example has an old schedule', async () => {
  vi.stubGlobal('localStorage', { setItem: vi.fn() })
  clips.value = [{ ...sample, path: 'old.mp4', learned: true, review: schedule(undefined, 'good', Date.now()) }, sample]
  await saveClip({ ...sample, path: '03.mp4' })
  expect(reviewQueue(reviewCards(clips.value), Date.now()).fresh).toBe(1)
  expect(clips.value[2].review).toBeUndefined()
})
