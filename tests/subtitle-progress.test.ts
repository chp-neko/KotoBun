import { expect, it } from 'vitest'
import { SubtitleProgress } from '../src/lib/subtitle/progress'
import { finishSubtitleTask, startSubtitleTask, updateSubtitleTask } from '../src/composables/useSubtitleTasks'

it('estimates from progress since resume, excludes prior work and waits for enough samples', () => {
  const meter = new SubtitleProgress()
  const tick = (seconds: number, position: number) => meter.read('进度 ' + position + '/240.0 秒，识别调用 2 次', seconds * 1000)
  expect(meter.read('从上次的进度继续：120.0 秒（加 --fresh 可从头开始）', 0).message).toBe('从 02:00 继续识别')
  for (let i = 0; i < 5; i++) expect(tick(i, 120 + 2 * i).eta).toBeUndefined()
  expect(tick(5, 130)).toEqual({ message: '画面识别 · 02:10 / 04:00', percent: 54, eta: '预计还需 55 秒' })
  expect(meter.read('已暂停', 6000).eta).toBeUndefined()
  expect(tick(105, 130).eta).toBeUndefined()
  for (let i = 1; i <= 4; i++) tick(105 + i, 130 + i)
  expect(tick(110, 135).eta).toBe('预计还需 2 分钟')
  expect(tick(111, 105).eta).toBeUndefined()
  expect(tick(112, 240).percent).toBe(99)
  expect(meter.read('进度 900.5 秒，识别调用 4 次', 113000)).toEqual({
    message: '画面识别 · 15:00', percent: undefined, eta: undefined,
  })
})

it('ignores stale events after switching back to an episode or reaching an empty result', () => {
  const task = startSubtitleTask('a.mp4', 'a', 'first')
  updateSubtitleTask('first', '进度 10/100 秒')
  startSubtitleTask('a.mp4', 'a', 'second')
  updateSubtitleTask('second', '已暂停')
  updateSubtitleTask('first', '进度 80/100 秒')
  expect(task).toMatchObject({ state: 'paused', percent: 10 })
  updateSubtitleTask('second', '等待处理')
  expect(task.state).toBe('queued')
  finishSubtitleTask(task, 'empty', '无字幕')
  updateSubtitleTask('second', '进度 99/100 秒')
  expect(task).toMatchObject({ state: 'empty', active: false, percent: undefined, eta: undefined })
  const retry = startSubtitleTask('a.mp4', 'a', 'second')
  finishSubtitleTask(task, 'failed', '迟到错误')
  expect(retry.state).toBe('queued')
  finishSubtitleTask(retry, 'done', '手动导入')
  expect(retry.active).toBe(false)
})
