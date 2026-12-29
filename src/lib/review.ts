import { createEmptyCard, fsrs, Rating as Grade, State, type Card } from 'ts-fsrs'
import { toHiragana } from './japanese'
import type { StudyClip } from './studyBook'

export type Rating = 'again' | 'hard' | 'good'
export interface Review {
  stage: number
  due: number
  ratedAt: number
  rating: Rating
  fsrs?: Omit<Card, 'due' | 'last_review' | 'state'> & { state: State.Learning | State.Review | State.Relearning }
}
export interface ReviewCard {
  key: string
  examples: StudyClip[]
  review?: Review
}
export const readingKey = (value: string) => toHiragana(value.normalize('NFKC').trim())
// 保留短时重试。关闭间隔随机扰动，按钮预览与实际评分使用同一组参数。
const scheduler = fsrs({
  request_retention: 0.9,
  enable_fuzz: false,
  enable_short_term: true,
  learning_steps: ['10m'],
  relearning_steps: ['10m'],
})
const grades = { again: Grade.Again, hard: Grade.Hard, good: Grade.Good } as const

function asCard(previous: Review | undefined, now: Date): Card {
  if (!previous) return createEmptyCard(now)
  const due = new Date(previous.due)
  const last_review = new Date(previous.ratedAt)
  if (previous.fsrs) return { ...previous.fsrs, due, last_review }

  // 旧卡只有最后一次评分和到期日。到期前不改库，评分时用已知间隔估算初始稳定性。
  const seed = scheduler.next(createEmptyCard(last_review), last_review, grades[previous.rating]).card
  if (previous.rating === 'again') return { ...seed, due }
  const day = (date: Date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000
  const interval = Math.max(1, Math.min(60, day(due) - day(last_review)))
  return { ...seed, state: State.Review, stability: interval, scheduled_days: interval, due }
}

export function schedule(previous: Review | undefined, rating: Rating, ratedAt: number): Review {
  const now = new Date(ratedAt)
  const { card } = scheduler.next(asCard(previous, now), now, grades[rating])
  const { stability, difficulty, elapsed_days, scheduled_days, learning_steps, reps, lapses, state } = card
  if (state === State.New) throw Error('复习排期失败')
  // stage 仅用来兼容旧版，实际排期由 FSRS 记忆状态决定。
  const prior = previous?.stage ?? 0
  const stage = rating === 'again' ? 0 : rating === 'hard' ? Math.max(0, prior - 1) : Math.min(6, prior + 1)
  return {
    rating, ratedAt, due: card.due.getTime(), stage,
    fsrs: { stability, difficulty, elapsed_days, scheduled_days, learning_steps, reps, lapses, state },
  }
}

export function reviewChoices(previous: Review | undefined, at: number) {
  const now = new Date(at)
  const preview = scheduler.repeat(asCard(previous, now), now)
  function option(id: Rating, label: string) {
    const { card } = preview[grades[id]]
    const days = card.scheduled_days
    const minutes = Math.max(1, Math.round((card.due.getTime() - at) / 60_000))
    const time = days > 0 ? (days === 1 ? '明天' : days + ' 天后') : minutes + ' 分钟后'
    return { id, label, time }
  }
  return [option('again', '忘记了'), option('hard', '有点模糊'), option('good', '记住了')]
}

export function latestReview(a?: Review, b?: Review) {
  return !a || (b && b.ratedAt > a.ratedAt) ? b : a
}

export type ReviewMode = 'words' | 'grammar' | 'mixed'
export function grammarLabel(term: string) {
  return '～' + term.trim().replace(/^[～〜~]\s*/, '')
}
export function reviewKey(c: StudyClip) {
  return c.kind === '语法' ? JSON.stringify([c.kind, grammarLabel(c.word)])
    : JSON.stringify([c.kind, c.word, readingKey(c.reading)])
}

export function reviewCards(clips: StudyClip[], mode: ReviewMode = 'words') {
  const cards = new Map<string, ReviewCard>()
  for (const c of clips) {
    if (c.kind === '表达' || c.learned) continue
    if (mode !== 'mixed' && c.kind !== (mode === 'grammar' ? '语法' : '单词')) continue
    const key = reviewKey(c)
    const card = cards.get(key)
    if (!card) cards.set(key, { key, examples: [c], review: c.review })
    else {
      card.examples.push(c)
      card.review = latestReview(card.review, c.review)
    }
  }
  return [...cards.values()]
}

export function reviewQueue(cards: ReviewCard[], now: number) {
  const due: ReviewCard[] = []
  const fresh: ReviewCard[] = []
  let next = Infinity
  for (const c of cards) {
    if (!c.review) fresh.push(c)
    else if (c.review.due <= now) due.push(c)
    else next = Math.min(next, c.review.due)
  }
  due.sort((a, b) => a.review!.due - b.review!.due)
  return { pending: [...due, ...fresh], fresh: fresh.length, due: due.length, next }
}
