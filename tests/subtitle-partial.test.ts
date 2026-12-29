import { expect, it } from 'vitest'
import { useSubtitles } from '../src/composables/useSubtitles'
import { findActiveCueIndex } from '../src/lib/subtitle/merge'
import { playbackRanges, rangeAt } from '../src/lib/subtitle/ranges'

const first = {
  ja: '1\n00:00:01,000 --> 00:00:03,000\n天気',
  zh: '1\n00:00:01,000 --> 00:00:03,000\n天气',
  through: 3,
}
const more = { ...first, ja: first.ja + '\n\n2\n00:00:05,000 --> 00:00:06,000\nまた明日', through: 6 }

it('distinguishes unscanned gaps from silent passages and clips shifted coverage to the video', () => {
  const subs = useSubtitles()
  subs.showPartial({ ja: '', zh: '', through: 0, ranges: [[0, 2], [5, 10]] })
  expect(subs.cues.value).toHaveLength(0)
  const visible = playbackRanges(subs.partial.value!.ranges, -1, 8)
  expect(visible).toEqual([[0, 1], [4, 8]])
  expect(rangeAt(visible, 1)).toBeUndefined()
  expect(rangeAt(visible, 4)).toEqual([4, 8])
  expect(playbackRanges(visible, 5, 8)).toEqual([[5, 6]])
  subs.showPartial({ ...more, ranges: [[0, 10]] })
  expect(subs.cues.value).toHaveLength(2)
})

it('keeps edits attached to the same sentence when earlier dialogue is filled in', () => {
  const subs = useSubtitles()
  subs.showPartial({ ja: more.ja.split('\n\n')[1], zh: '', through: 6, ranges: [[4, 7]] })
  subs.editCue(subs.cues.value[0], 'また明日ね', '明天见')
  subs.showPartial({ ...more, ranges: [[0, 7]] })
  expect(subs.cues.value.map(c => c.ja)).toEqual(['天気', 'また明日ね'])
})

it('uses partial Japanese for lookup, keeping edits across updates and the completed files', () => {
  const subs = useSubtitles()
  subs.showPartial(first)
  expect(subs.infos.value).toEqual([])
  const current = subs.cues.value[findActiveCueIndex(subs.cues.value, 2)]
  expect(current).toMatchObject({ ja: '天気', zh: '天气' })
  expect(findActiveCueIndex(subs.cues.value, 5)).toBe(-1)
  subs.editCue(current, 'いい天気', '好天气')
  subs.showPartial(more)
  subs.showPartial(first)
  const preview = subs.cues.value
  expect(preview.map(c => c.ja)).toEqual(['いい天気', 'また明日'])
  expect(findActiveCueIndex(preview, 5)).toBe(1)
  subs.clearPartial()
  expect(subs.cues.value).toEqual([])
  subs.addText('episode.ja.srt', more.ja, '画面识别 OCR')
  subs.addText('episode.zh.srt', more.zh, '画面识别 OCR')
  expect(subs.cues.value).toEqual(preview)
  expect(subs.infos.value.length).toBe(2)
})

it('retains the last usable preview until a valid manual track takes precedence', () => {
  const subs = useSubtitles()
  subs.showPartial(first)
  subs.showPartial({ through: 5, ja: 'bad data', zh: '' })
  expect(subs.addText('empty.srt', '', '手动导入')).toBe(false)
  expect(subs.partial.value?.through).toBe(3)
  subs.addText('manual.ja.srt', first.ja.replace('天気', '手動'), '手动导入')
  subs.showPartial(more)
  expect(subs.partial.value).toBeUndefined()
  expect(subs.cues.value.map(c => c.ja)).toEqual(['手動'])
})
