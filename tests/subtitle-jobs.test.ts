import { afterEach, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SubtitleJobs } from '../electron/main/subtitleJobs'
import type { SubtitlePartial, SubtitleRegions } from '../electron/shared/ipc'

vi.mock('node:child_process', async importOriginal => {
  const cp = await importOriginal<typeof import('node:child_process')>()
  return { ...cp, spawn: (cmd: string, args: string[], opts: import('node:child_process').SpawnOptions) =>
    cp.spawn(cmd, args.slice(1), opts) } // Drop Python's -u for the equivalent Node fixture.
})

let root: string
let jobs: SubtitleJobs
afterEach(async () => {
  jobs?.close()
  vi.unstubAllEnvs()
  if (root) await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

it('pauses and drains workers, runs other episodes and deletes only the selected cache', async () => {
  root = await mkdtemp(join(tmpdir(), 'subtrainer-job-test-'))
  const cache = join(root, 'cache')
  vi.stubEnv('SUBTRAINER_PYTHON', process.execPath)
  const first = join(root, 'first.mp4')
  const second = join(root, 'second.mp4')
  const third = join(root, 'third.mp4')
  for (const video of [first, second, third]) await writeFile(video, 'sample')
  // This fixture uses the same stdin EOF / checkpoint / result protocol as the OCR worker.
  await writeFile(join(root, 'prepare_video.py'), `
    const fs = require('node:fs')
    const { join } = require('node:path')
    const [, , video, dir] = process.argv
    const checkpoint = join(dir, 'progress')
    if (video.endsWith('first.mp4') && !fs.existsSync(checkpoint)) {
      console.log('进度 1/3 秒')
      process.stdin.resume().on('end', () => fs.writeFileSync(checkpoint, '1'))
    } else {
      fs.writeFileSync(join(dir, 'result.json'), JSON.stringify({files: [], message: 'done'}))
    }
  `)
  jobs = new SubtitleJobs(root, cache)
  expect(await jobs.cached(first)).toBeNull()
  await expect(readdir(cache)).rejects.toMatchObject({ code: 'ENOENT' })
  const messages: string[] = []
  const a = jobs.prepare(first, message => messages.push(message), false)
  const b = jobs.prepare(second, () => {}, false)
  const c = jobs.prepare(third, () => {}, false)
  const cancelled = expect(c).rejects.toThrow('已删除')
  await jobs.control(third, 'pause')
  await vi.waitFor(() => expect(messages).toContain('进度 1/3 秒'), { timeout: 15000 })
  await jobs.control(first, 'pause')
  const duplicate = jobs.prepare(first, message => messages.push('duplicate: ' + message), false)
  expect(messages).toContain('duplicate: 已暂停')
  expect((await b).message).toBe('done')
  expect(await jobs.hasCachedJapanese(second)).toBe(false)
  expect((await new SubtitleJobs(root, cache).cached(second))?.message).toBe('done')
  await jobs.control(first, 'resume')
  expect(await a).toEqual(await duplicate)
  expect((await readdir(cache)).length).toBe(2)
  await jobs.control(third, 'delete')
  await cancelled
  await jobs.control(first, 'delete')
  expect(await jobs.cached(first)).toBeNull()
  expect((await readdir(cache)).length).toBe(1)
  const secondDir = join(cache, (await readdir(cache))[0])
  await writeFile(join(secondDir, 'second.ja.srt'), '1\n00:00:00,000 --> 00:00:01,000\nそうでしょ。')
  await writeFile(join(secondDir, 'result.json'), JSON.stringify({ files: ['second.ja.srt'], message: 'done' }))
  expect(await jobs.hasCachedJapanese(second)).toBe(true)
  expect(await jobs.hasCachedJapanese(first)).toBe(false)
  expect(await readFile(first, 'utf8')).toBe('sample')
  expect((await jobs.prepare(second, () => {}, false)).message).toBe('done')

  const restarted: string[] = []
  const retry = jobs.prepare(first, m => restarted.push(m), false)
  const deletedRunning = expect(retry).rejects.toThrow('已删除')
  await vi.waitFor(() => expect(restarted).toContain('进度 1/3 秒'), { timeout: 15000 })
  await jobs.control(first, 'delete')
  await deletedRunning
  expect((await readdir(cache)).length).toBe(1)
}, 60000)

it('replays only the last valid partial while paused and never publishes it as a completed cache', async () => {
  root = await mkdtemp(join(tmpdir(), 'kotobun-partial-test-'))
  const video = join(root, 'first.mp4')
  await writeFile(video, 'sample')
  vi.stubEnv('SUBTRAINER_PYTHON', process.execPath)
  const first = { ja: '1\n00:00:00,000 --> 00:00:02,000\n天気', zh: '', through: 2 }
  await writeFile(join(root, 'prepare_video.py'), `
    const first = ${JSON.stringify(first)}
    const emit = patch => console.log('KOTOBUN_PARTIAL ' + JSON.stringify({ ...first, ...patch }))
    console.log('进度 2/5 秒')
    emit({})
    console.log('KOTOBUN_PARTIAL {')
    emit({ through: 1 })
    emit({ through: '3' })
    emit({ zh: null, through: 4 })
    console.log('进度 3/5 秒')
    process.stdin.resume().on('end', () => emit({ through: 5 }))
  `)
  jobs = new SubtitleJobs(root, join(root, 'subtitles'))
  const partials: SubtitlePartial[] = []
  const messages: string[] = []
  const run = jobs.prepare(video, (m, p) => p ? partials.push(p) : messages.push(m), false)
  const stopped = expect(run).rejects.toThrow('已删除')
  await vi.waitFor(() => expect(messages).toContain('进度 3/5 秒'), { timeout: 15000 })
  await jobs.control(video, 'pause')
  expect(partials).toEqual([first])
  const replay = vi.fn()
  const again = expect(jobs.prepare(video, replay, false)).rejects.toThrow('已删除')
  expect(replay).toHaveBeenCalledWith('已暂停', first)
  expect(await jobs.cached(video)).toBeNull()
  expect(await jobs.hasCachedJapanese(video)).toBe(false)
  expect(await readFile(join(root, 'subtitle-queue.json'), 'utf8')).not.toContain('天気')
  await jobs.control(video, 'delete')
  await Promise.all([stopped, again])
  expect(await readdir(join(root, 'subtitles'))).toEqual([])
}, 30000)

it('keeps priority bound to the latest handle and preserves silent or disjoint ranges across pause', async () => {
  root = await mkdtemp(join(tmpdir(), 'kotobun-priority-'))
  vi.stubEnv('SUBTRAINER_PYTHON', process.execPath)
  const video = join(root, 'priority.mp4')
  await writeFile(video, 'sample')
  await writeFile(join(root, 'prepare_video.py'), `
    const input = require('node:readline').createInterface({ input: process.stdin })
    input.on('line', line => {
      const seconds = Number(line.split(' ')[1])
      const emit = ranges => console.log('KOTOBUN_PARTIAL ' + JSON.stringify({ ja: '', zh: '', through: 0, ranges }))
      emit([[0, 2], [1, 4]])
      emit([[seconds, -1]])
      emit([[0, 2], [seconds, seconds + 2]])
    })
  `)
  jobs = new SubtitleJobs(root, join(root, 'cache'))
  const events: SubtitlePartial[] = []
  const listen = (_msg: string, partial?: SubtitlePartial) => { if (partial) events.push(partial) }
  function subscribe(url: string, priority?: number) {
    return expect(jobs.prepare(video, listen, false, video, undefined, undefined, { url, priority })).rejects.toThrow('已删除')
  }
  const first = subscribe('first', 10)
  await vi.waitFor(() => expect(events).toHaveLength(1), { timeout: 15000 })
  expect(events[0].ranges).toEqual([[0, 2], [10, 12]])
  await jobs.control(video, 'pause')
  const second = subscribe('next')
  expect(events[1]).toEqual(events[0])
  jobs.prioritize(video, 'next', 35)
  jobs.prioritize(video, 'first', 60)
  expect(() => jobs.prioritize(video, 'next', NaN)).toThrow('定位时间')
  expect(jobs.counts().paused).toBe(1)
  await jobs.control(video, 'resume')
  await vi.waitFor(() => expect(events[2]?.ranges).toEqual([[0, 2], [35, 37]]), { timeout: 15000 })
  jobs.prioritize(video, 'next', 80)
  await vi.waitFor(() => expect(events[3]?.ranges).toEqual([[0, 2], [80, 82]]))
  await jobs.control(video, 'delete')
  await Promise.all([first, second])
}, 35000)

it('recovers a checkpoint and original queue order, preserving pause and dropping deleted or stale tasks', async () => {
  root = await mkdtemp(join(tmpdir(), 'kotobun-queue-test-'))
  const cache = join(root, 'subtitles')
  const queue = join(root, 'subtitle-queue.json')
  vi.stubEnv('SUBTRAINER_PYTHON', process.execPath)
  const files = ['A', 'B', 'C', 'D', 'deleted', 'changed', 'outside'].map(v => join(root, v + '.mp4'))
  for (const path of files) await writeFile(path, 'sample')
  const [first, second, third, fourth, deleted, changed] = files
  const register = (path: string) => ({ path, name: path, url: 'new:' + path })
  await writeFile(join(root, 'prepare_video.py'), `
    const fs = require('node:fs')
    const { join, basename } = require('node:path')
    const [, , video, dir] = process.argv
    if (video.endsWith('A.mp4') && !fs.existsSync(join(dir, 'checkpoint'))) {
      console.log('进度 1/4 秒')
      process.stdin.resume().on('end', () => fs.writeFileSync(join(dir, 'checkpoint'), 'saved'))
    } else {
      fs.appendFileSync('order', basename(video).slice(0,1))
      fs.writeFileSync(join(dir, 'result.json'), JSON.stringify({files: [], message: 'done'}))
    }
  `)
  jobs = new SubtitleJobs(root, cache)
  const messages: string[] = []
  const prior = files.map(path => jobs.prepare(path, message => messages.push(message), false)
    .catch((e: Error) => e.message))
  await jobs.control(second, 'pause')
  await jobs.control(third, 'pause')
  await jobs.control(third, 'resume')
  await jobs.control(deleted, 'delete')
  await vi.waitFor(() => expect(messages).toContain('进度 1/4 秒'), { timeout: 15000 })
  jobs.close()
  await Promise.all(prior)
  await vi.waitFor(async () => expect(await readFile(join(cache, (await readdir(cache))[0], 'checkpoint'), 'utf8'))
    .toBe('saved'), { timeout: 15000 })
  expect(await readFile(queue, 'utf8')).not.toContain('A.mp4')
  await writeFile(changed, 'replaced-file')
  jobs = new SubtitleJobs(root, cache)
  expect(await jobs.recover(async () => files.slice(0, -1).reverse(), path => path)).toContain('跳过 2')
  const { tasks } = jobs.restored(register)
  expect(tasks.map(t => t.path)).toEqual([first, second, fourth, third])
  expect(tasks[0].percent).toBe(25)
  expect(tasks[1].paused).toBe(true)
  const [a, b, d, c] = tasks.map(t => jobs.prepare(t.path, () => {}, false))
  await Promise.all([a, d, c])
  expect(await readFile(join(root, 'order'), 'utf8')).toBe('ADC')
  expect(jobs.restored(register).tasks.map(t => t.path)).toEqual([second])
  await jobs.control(second, 'resume')
  await b
  expect(await readFile(join(root, 'order'), 'utf8')).toBe('ADCB')
  await vi.waitFor(() => expect(jobs.hasWork).toBe(false))
  jobs.close()
  jobs = new SubtitleJobs(root, cache)
  expect(await jobs.recover(async () => files, path => path)).toBe('')
  expect(jobs.restored(register).tasks).toEqual([])
}, 30000)

it('ignores invalid queue data without registering arbitrary video paths', async () => {
  root = await mkdtemp(join(tmpdir(), 'kotobun-queue-test-'))
  const queue = join(root, 'subtitle-queue.json')
  jobs = new SubtitleJobs(root, join(root, 'subtitles'))
  await writeFile(queue, '{invalid')
  expect(await jobs.recover(async () => [], path => path)).toContain('无法恢复')
  await writeFile(queue, JSON.stringify({ schema: 1, tasks: [{ path: join(root, 'outside.mp4') }, null] }))
  expect(await jobs.recover(async () => [], path => path)).toContain('跳过 2')
  const register = vi.fn()
  expect(jobs.restored(register).tasks).toEqual([])
  expect(register).not.toHaveBeenCalled()
})

it('resumes a region retry with the same bounds and preserves the OCR source on cache hits', async () => {
  root = await mkdtemp(join(tmpdir(), 'kotobun-region-test-'))
  vi.stubEnv('SUBTRAINER_PYTHON', process.execPath)
  const video = join(root, 'episode.track2.mp4')
  const cache = join(root, 'subtitles')
  const queue = join(root, 'subtitle-queue.json')
  const regions: SubtitleRegions = { ja: [0, 0.7, 1, 0.8], zh: [0.1, 0.8, 0.9, 1] }
  await writeFile(video, 'sample')
  await writeFile(join(root, 'prepare_video.py'), `
    const fs = require('node:fs')
    const { join } = require('node:path')
    const [, , , dir, ...args] = process.argv
    const files = ['episode.track2.ja.srt', 'episode.track2.layout.json']
    fs.writeFileSync('args.json', JSON.stringify(args))
    fs.writeFileSync(join(dir, files[0]), '1\\n00:00:00,000 --> 00:00:01,000\\nあした')
    fs.writeFileSync(join(dir, files[1]), '{}')
    fs.writeFileSync(join(dir, 'result.json'), JSON.stringify({files, message:'done'}))
  `)
  jobs = new SubtitleJobs(root, cache)
  const rejectRegion = (value: unknown, retry = true) =>
    expect(jobs.prepare(video, () => {}, retry, video, undefined, value as SubtitleRegions)).rejects.toThrow('识别区域无效')
  await rejectRegion(regions, false)
  await rejectRegion(null)
  await rejectRegion({ ja: regions.ja })
  for (const ja of [[0, 0, '1', 1], [0, 0, 1], [-1, 0, 1, 1], [0, 0, 1, 1.1], [0, 0, 0, 1], [0, 1, 1, 0], [NaN, 0, 1, 1]]) {
    await rejectRegion({ ja, zh: regions.zh })
  }
  expect(jobs.hasWork).toBe(false)
  const pending = jobs.prepare(video, () => {}, true, video, undefined, regions).catch((e: Error) => e.message)
  await jobs.control(video, 'pause')
  jobs.close()
  expect(await pending).toContain('正在关闭')
  const original = JSON.parse(await readFile(queue, 'utf8'))
  expect(original.tasks[0].regions).toEqual(regions)
  const tampered = { ...original.tasks[0], regions: { ...regions, zh: [0, 1, 2, 3] } }
  await writeFile(queue, JSON.stringify({schema: 1, tasks: [tampered, ...original.tasks]}))
  jobs = new SubtitleJobs(root, cache)
  expect(await jobs.recover(async () => [video], path => path)).toContain('跳过 1')
  const messages: string[] = []
  const resumed = jobs.prepare(video, msg => messages.push(msg), false)
  await jobs.control(video, 'resume')
  expect(await resumed).toMatchObject({source: 'ocr', cached: false})
  expect(messages).toEqual(['已暂停', '等待处理', '正在识别画面字幕'])
  expect(JSON.parse(await readFile(join(root, 'args.json'), 'utf8'))).toEqual([
    '--controlled', '--ja-region', '0,0.7,1,0.8', '--zh-region', '0.1,0.8,0.9,1',
  ])
  expect(await jobs.cached(video)).toMatchObject({source: 'ocr', cached: true})
  expect(await jobs.prepare(video, () => {}, false)).toMatchObject({source: 'ocr', cached: true})
}, 15000)

it('distinguishes text tracks, empty output, bitmap subtitles and actionable tool failures', async () => {
  root = await mkdtemp(join(tmpdir(), 'kotobun-outcome-test-'))
  vi.stubEnv('SUBTRAINER_PYTHON', process.execPath)
  const video = join(root, 'episode.mp4')
  const cache = join(root, 'subtitles')
  await writeFile(video, 'sample')
  await writeFile(join(root, 'prepare_video.py'), `
    const fs = require('node:fs')
    const { join } = require('node:path')
    const [, , , dir] = process.argv
    const outcome = JSON.parse(fs.readFileSync('outcome.json', 'utf8'))
    if (typeof outcome === 'string') {
      console.error(outcome)
      process.exitCode = 1
    } else {
      for (const name of outcome.files) fs.writeFileSync(join(dir, name), outcome.text ?? '{}')
      fs.writeFileSync(join(dir, 'result.json'), JSON.stringify(outcome))
    }
  `)
  jobs = new SubtitleJobs(root, cache)
  async function run(outcome: string | {files: string[]; message: string; text?: string}) {
    await writeFile(join(root, 'outcome.json'), JSON.stringify(outcome))
    return jobs.prepare(video, () => {}, true)
  }
  const srt = '1\n00:00:00,000 --> 00:00:01,000\nあした'
  expect(await run({ files: ['episode.track4.ja.srt'], message: 'done', text: srt }))
    .toMatchObject({ source: 'embedded', cached: false })
  expect(await jobs.cached(video)).toMatchObject({ source: 'embedded', cached: true })
  expect(await run({ files: ['episode.layout.json'], message: 'done' })).toMatchObject({files: [], emptyReason: 'no-text'})
  expect(await run({ files: ['episode.ja.srt'], text: '\uFEFF \n', message: 'done' })).toMatchObject({files: [], emptyReason: 'no-text'})
  expect(await run({ files: [], message: '检测到内封位图字幕，暂不支持提取' })).toMatchObject({files: [], emptyReason: 'bitmap'})
  expect(await jobs.cached(video)).toMatchObject({ cached: true, emptyReason: 'bitmap' })
  expect(await run('内封轨未提取到文字，画面中也未识别到字幕')).toMatchObject({files: [], emptyReason: 'no-text', cached: false})
  await expect(run('缺少日文识别模型：C:/personal/model\n请先运行：python download_models.py')).rejects.toThrow('检查模型')
  await expect(run('ffmpeg 打不开这个文件：sample')).rejects.toThrow('手动导入字幕')
  await expect(run('[Errno 28] No space left on device')).rejects.toThrow('磁盘空间不足')
  await expect(run('unexpected exception: C:/personal/file')).rejects.toThrow(/^字幕处理已中断[^:]+$/)
}, 20000)
