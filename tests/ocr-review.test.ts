import { expect, it, vi } from 'vitest'
import { useSubtitles } from '../src/composables/useSubtitles'

const layout = JSON.stringify({ version: 1, ja: { region: [0.1545, 0.9396, 0.8447, 1] } })
const bad = '9 4斗ス2 2C筆中11¥C ¥1ス二2C昆崇'
const good = '常習ってことはつまり中毒ってことだから'
const source = '1\n00:17:40,184 --> 00:17:43,187\n' + bad +
  '\n\n2\n00:17:43,437 --> 00:17:47,441\n10代は特に依存症になりやすいの' +
  '\n\n3\n00:17:48,000 --> 00:17:51,000\n被験者No.002 海崎新太' +
  '\n\n4\n00:17:53,000 --> 00:17:57,000\n24 卡53 42 7¥年37 5 年 9目 年-.5 674'

function load() {
  const subs = useSubtitles()
  subs.addText('example.ja.srt', source)
  subs.addText('example.zh.srt', '1\n00:17:40,184 --> 00:17:43,187\n原翻译')
  return subs
}

it('reviews only suspicious OCR cues and persists corrections separately from manual edits', async () => {
  const subs = load()
  const read = vi.fn().mockResolvedValueOnce(good).mockResolvedValueOnce('カレンダーも')
  const save = vi.fn()
  subs.editCue(subs.cues.value[0], bad, '手动翻译')
  await subs.reviewOcr(layout, read, () => true, save)
  expect(read).toHaveBeenCalledTimes(2)
  expect(read).toHaveBeenCalledWith(1060.184, [0.1545, 0.9396, 0.8447, 1], 1063.187)
  expect(save).toHaveBeenCalledTimes(2)
  expect(subs.cues.value[0]).toMatchObject({ ja: good, zh: '手动翻译', start: 1060.184, end: 1063.187 })
  expect(subs.files.value[0].cues[0].text).toBe(bad)
  expect(Object.values(subs.edits.value)).toEqual([{ zh: '手动翻译' }])
  const restored = load()
  restored.ocrFixes.value = subs.ocrFixes.value
  restored.edits.value = subs.edits.value
  await restored.reviewOcr(layout, read, () => true, save)
  expect(read).toHaveBeenCalledTimes(2)
  expect(restored.cues.value).toEqual(subs.cues.value)
  restored.editCue(restored.cues.value[0], '手動', '手动翻译')
  expect(restored.cues.value[0].ja).toBe('手動')
  restored.editCue(restored.cues.value[0], good, '原翻译')
  expect(restored.edits.value).toEqual({})
})

it('keeps Japanese edits made before or during a review', async () => {
  const subs = load()
  subs.editCue(subs.cues.value[3], '手動', '')
  const save = vi.fn()
  const read = vi.fn(async () => {
    subs.editCue(subs.cues.value[0], '校正', '原翻译')
    return good
  })
  await subs.reviewOcr(layout, read, () => true, save)
  expect(read).toHaveBeenCalledTimes(1)
  expect(save).not.toHaveBeenCalled()
  expect(subs.cues.value[0].ja).toBe('校正')
  expect(subs.cues.value[3].ja).toBe('手動')
})

it('ignores late results after switching episodes, replacing subtitles or deleting a task', async () => {
  for (const replace of [false, true]) {
    const subs = load()
    const save = vi.fn()
    let current = true
    await subs.reviewOcr(layout, async () => {
      if (replace) subs.addText('example.ja.srt', source.replace(bad, '別の字幕'))
      else current = false
      return good
    }, () => current, save)
    expect(save).not.toHaveBeenCalled()
    expect(subs.ocrFixes.value).toEqual({})
  }
})

it('keeps the cached source if the crop is invalid or recognition is inconclusive', async () => {
  const subs = load()
  const read = vi.fn().mockResolvedValue('')
  const save = vi.fn()
  await subs.reviewOcr('{}', read, () => true, save)
  expect(read).not.toHaveBeenCalled()
  await subs.reviewOcr(layout, read, () => true, save)
  expect(save).not.toHaveBeenCalled()
  expect(subs.cues.value[0].ja).toBe(bad)
})
