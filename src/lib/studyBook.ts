import { computed, shallowRef } from 'vue'
import type { Token } from './japanese'
import { studyKey } from '../../electron/shared/learning'
import { api } from './desktop'
import { dataError, initialClips } from './learningData'
import { latestReview, readingKey, reviewKey, schedule, type Review, type Rating } from './review'

export const kinds = ['单词', '表达', '语法'] as const
export interface StudyClip {
  path: string
  start: number
  end: number
  cueStart: number
  ja: string
  zh: string
  word: string
  surface: string
  reading: string
  kind: typeof kinds[number]
  meaning: string
  aiNotes?: { question: string; answer: string; model: string }[]
  senses?: string[]
  learned: boolean
  review?: Review
}

export const clips = shallowRef<StudyClip[]>(JSON.parse(initialClips))

export function pathKey(path: string) {
  return path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}
export function parentFolder(path: string) {
  return path.replace(/[^\\/]+$/, '')
}
export function termKey(clip: StudyClip) {
  return JSON.stringify([clip.kind, clip.word, clip.reading])
}

// 每次收藏变化只重建一次索引。相同词头按读音区分，旧收藏中缺少读音时按词头匹配。
function sameWord(a: StudyClip, b: StudyClip) {
  return a.kind === '单词' && b.kind === '单词' && a.word === b.word && readingKey(a.reading) === readingKey(b.reading)
}
export const pendingWords = computed(() => {
  const map = new Map<string, Set<string>>()
  for (const c of clips.value) {
    if (c.kind !== '单词' || c.learned) continue
    let readings = map.get(c.word)
    if (!readings) map.set(c.word, readings = new Set())
    readings.add(readingKey(c.reading))
  }
  return map
})

export function isPendingWord(t: Token, tokenize: (text: string) => Token[] | null) {
  if (!t.clickable) return false
  const readings = pendingWords.value.get(t.base)
  if (!readings) return false
  if (readings.has('')) return true
  // 活用形的读音可能少了词尾，例如「食べ」和「食べる」。
  const reading = t.surface === t.base ? t.reading : tokenize(t.base)?.find(x => x.surface === t.base)?.reading
  return !!reading && readings.has(readingKey(reading))
}
export function sameClip(a: StudyClip, b: StudyClip) {
  return termKey(a) === termKey(b) && pathKey(a.path) === pathKey(b.path) && a.cueStart === b.cueStart
}
let writes = Promise.resolve()
export function settleClips() { return writes }
function change(edit: (rows: StudyClip[]) => StudyClip[]) {
  const run = async () => {
    if (dataError.value) throw Error(dataError.value)
    const rows = clips.value
    const next = edit(rows)
    if (next === rows) return
    const json = JSON.stringify(next)
    if (api?.learning) await api.learning.save(JSON.stringify(rows), json)
    else localStorage.setItem(studyKey, json)
    clips.value = next
  }
  if (!api?.learning) return run()
  const result = writes.then(run)
  writes = result.catch(() => undefined)
  return result
}
export function removeClip(item: StudyClip) {
  return change(rows => rows.filter(row => !sameClip(row, item)))
}
export function setWordLearned(item: StudyClip, learned: boolean) {
  return change(rows => rows.map(row => {
    if (!sameWord(row, item) || row.learned === learned) return row
    const updated = { ...row, learned }
    if (!learned) delete updated.review
    return updated
  }))
}
function sharedReview(rows: StudyClip[]) {
  // 旧收藏中，同一词可能既有已掌握的例句，也有待复习的例句。与 reviewCards 使用相同范围。
  return rows.reduce<Review | undefined>((a, b) => b.learned ? a : latestReview(a, b.review), undefined)
}
function reviewMatches(rows: StudyClip[], item: StudyClip) {
  if (item.kind === '表达') return []
  const key = reviewKey(item)
  return rows.filter(row => row.kind === item.kind && reviewKey(row) === key)
}
export function rateCard(item: StudyClip, rating: Rating) {
  return change(rows => {
    const matches = reviewMatches(rows, item)
    const previous = sharedReview(matches)
    const now = Date.now()
    if (matches.every(row => row.learned) || (previous && previous.due > now)) return rows
    const review = schedule(previous, rating, now)
    const selected = new Set(matches)
    return rows.map(row => !row.learned && selected.has(row) ? { ...row, review } : row)
  })
}
function withMastery(rows: StudyClip[], item: StudyClip) {
  const existing = reviewMatches(rows, item)
  if (!existing.length) return item
  const review = sharedReview(existing)
  return { ...item, learned: existing.every(row => row.learned), ...(review ? { review } : {}) }
}
export function saveClip(clip: StudyClip) {
  return change(rows => rows.some(row => sameClip(row, clip)) ? rows : [...rows, withMastery(rows, clip)])
}
export function updateClipMeaning(existing: StudyClip, meaning: string) {
  return change(rows => rows.map(row => sameClip(row, existing) ? { ...row, meaning } : row))
}
export function saveAiNote(item: StudyClip, note: NonNullable<StudyClip['aiNotes']>[number]) {
  return change(rows => {
    const existing = rows.find(row => sameClip(row, item))
    if (!existing) return [...rows, { ...withMastery(rows, item), aiNotes: [note] }]
    const notes = existing.aiNotes ?? []
    if (notes.some(n => n.question === note.question && n.answer === note.answer)) return rows
    return rows.map(row => row === existing ? { ...row, aiNotes: [...notes, note] } : row)
  })
}
export function renameClips(from: string, to: string) {
  const matches = (clip: StudyClip) => pathKey(clip.path) === pathKey(from)
  return change(rows => rows.some(matches) ? rows.map(c => matches(c) ? { ...c, path: to } : c) : rows)
}
