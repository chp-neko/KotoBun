import type { LookupEntry } from '../../electron/shared/ipc'
import { toHiragana } from './japanese'

export function splitReadingMatches(entries: LookupEntry[], reading?: string) {
  if (!reading) return { entries, otherReadings: [] }
  const wanted = toHiragana(reading)
  const matched = new Set(entries.filter(entry => toHiragana(entry.reading) === wanted)
    .map(entry => toHiragana(entry.expression)))
  const primary: LookupEntry[] = []
  const otherReadings: LookupEntry[] = []
  for (const entry of entries) {
    const expression = toHiragana(entry.expression)
    const entryReading = toHiragana(entry.reading)
    const differs = matched.has(expression) && entryReading && entryReading !== wanted && entryReading !== expression
    if (differs) otherReadings.push(entry)
    else primary.push(entry)
  }
  return { entries: primary, otherReadings }
}

export function wordSenses(word: string, surface: string, reading: string, entries: LookupEntry[]) {
  const spellings = new Set([toHiragana(word), toHiragana(surface)])
  const hits = entries.filter(e => spellings.has(toHiragana(e.expression)))
  const wanted = toHiragana(reading.trim())
  const related = hits.length || !wanted ? [] : entries.filter(e =>
    e.match === 'reading' && toHiragana(e.reading || e.expression) === wanted)
  // 多个候选的释义不能直接合并进生词。先取假名词头，或唯一的异写。
  const kana = related.filter(e => toHiragana(e.expression) === wanted)
  const fallback = kana.length ? kana : new Set(related.map(e => e.expression)).size === 1 ? related : []
  const definitions = splitReadingMatches(hits.length ? hits : fallback, reading).entries
    .flatMap(e => e.summary)
  return [...new Set(definitions.map(s => s.trim()).filter(Boolean))]
}

// 保留原词典的义项边界。旧版摘要有时把多条带编号的义项写在同一行。
export function reviewSenses(items: string[]) {
  const rows = items.flatMap(item => item.split(/(?:[、\n]|(?<=[。．])\s*)\s*(?=[０-９0-9]+\s*[〔［])/u))
    .map(s => s.trim().replace(/^[０-９0-9]+\s*(?=[〔［])/u, ''))
    .filter(Boolean)
  return [...new Set(rows)].map(text => {
    const heading = text.match(/^〔([^〕]+)〕\s*(?=.)/u)
    const body = text.slice(heading?.[0].length ?? 0)
    const lines = body.split(/[；;]\s*(?=［)/u).map(line => {
      const usage = line.match(/^［([^］]+)］\s*(?=.)/u)
      return { usage: usage?.[1], meaning: line.slice(usage?.[0].length ?? 0) }
    })
    return { heading: heading?.[1], lines }
  })
}

