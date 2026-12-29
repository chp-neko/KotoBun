import { afterEach, beforeEach, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { VideoLibrary, readCompanions } from '../electron/main/library'
import { VideoIdentityIndex } from '../electron/main/videoIdentity'

let dir: string
let season: string
let config: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'subtrainer-library-'))
  season = join(dir, '剧集')
  config = join(dir, 'folders.json')
  mkdirSync(season)
  for (const name of ['E2.mkv', 'E2.1.mp4', 'E10.mp4', 'E2.1.track2.ja.srt', 'E2.zh.srt', 'E2.layout.json', 'E2.ocr-cache.json']) {
    writeFileSync(join(season, name), name)
  }
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

it('关联的分 P 在重启与同目录改名后仍找到原文件', async () => {
  const open = () => new VideoLibrary(config, new VideoIdentityIndex(join(dir, 'ids.json')))
  const library = open()
  library.setFolder(season, true)
  const original = join(season, 'E2.mkv')
  library.setFolder(original, true, true, 'BV11x411K7CN-P2')
  const renamed = join(season, 'renamed.mkv')
  renameSync(original, renamed)
  expect(await open().linkedFile('BV11x411K7CN-P2')).toBe(renamed)
  expect(await open().linkedFile('BV11x411K7CN-P1')).toBeUndefined()
  expect((await open().list()).videos).toHaveLength(3)
})

it('重开库能递归找到各集，嵌套的根目录只扫描一次', async () => {
  const library = new VideoLibrary(config)
  library.setFolder(dir, true)
  library.setFolder(season, true)
  library.setFolder(season, true)
  const listing = await new VideoLibrary(config).list()
  expect(listing.folders).toEqual([dir, season])
  expect(listing.videos).toHaveLength(3)
  expect(listing.videos.at(-1)).toMatchObject({ name: 'E10.mp4', hasSubtitles: false })
  library.setFolder(dir, false)
  expect((await library.list()).videos).toHaveLength(3)
})

it('字幕按完整集名匹配，支持提取工具的轨道后缀，只读取布局 JSON', async () => {
  const files = (await readCompanions(join(season, 'E2.mkv'))).files
  expect(files.map(f => f.name)).toEqual(['E2.layout.json', 'E2.zh.srt'])
  expect((await readCompanions(join(season, 'E2.1.mp4'))).files).toEqual([
    { name: 'E2.1.track2.ja.srt', text: 'E2.1.track2.ja.srt' },
  ])
})

it('一个视频单独入库和添加整季均能找到字幕子目录，布局仍须在原目录同名', async () => {
  const path = join(dir, '晴空01.mp4')
  writeFileSync(path, '')
  mkdirSync(join(dir, '字幕', 'ja'), { recursive: true })
  writeFileSync(join(dir, '字幕', 'ja', 'EP01.ja.srt'), '日本語')
  writeFileSync(join(dir, '晴空 第1集_中文.srt'), '中文')
  writeFileSync(join(dir, '字幕', '晴空01.layout.json'), '{}')
  writeFileSync(join(dir, '晴空01.layout.json'), 'layout')
  for (const single of [true, false]) {
    const library = new VideoLibrary(config)
    library.setFolder(single ? path : dir, true, single)
    const entry = (await library.list()).videos.find(v => v.path === path)
    expect(entry?.hasSubtitles).toBe(true)
    expect(entry?.subtitleCandidates).toBeUndefined()
  }
  expect((await readCompanions(path, true)).files.map(f => f.text)).toEqual(['layout'])
  expect((await readCompanions(path)).files.map(f => f.text).sort()).toEqual(['layout', '中文', '日本語'])
})

it('存在多个版本时只返回文件名，保留选择前核对当前集和目录中的候选项', async () => {
  const path = join(dir, '晴空02.mp4')
  writeFileSync(path, '')
  const options = ['晴空02.ja.srt', '晴空02.jpn.srt']
  for (const file of options) writeFileSync(join(dir, file), file)
  const found = await readCompanions(path)
  expect(found.files).toEqual([])
  expect(found.candidates).toEqual(options)
  const choice = { options, selected: [options[1]] }
  expect((await readCompanions(path, false, choice)).files.map(f => f.name)).toEqual(choice.selected)
  expect((await readCompanions(path, false, { options, selected: ['剧集/E2.zh.srt'] })).files).toEqual([])
  writeFileSync(join(dir, '晴空02.jp.srt'), '第三版')
  const changed = await readCompanions(path, false, choice)
  expect(changed.files).toEqual([])
  expect(changed.candidates).toHaveLength(3)
})

it('目录离线不影响其他目录，移除只更新索引', async () => {
  const library = new VideoLibrary(config)
  const missing = join(dir, '离线')
  library.setFolder(missing, true)
  library.setFolder(season, true)
  const listing = await library.list()
  expect(listing.unavailable).toEqual([missing])
  expect(listing.videos).toHaveLength(3)
  library.setFolder(season, false)
  library.setFolder(season, true)
  expect((await library.list()).videos).toHaveLength(3)
})

const reopen = () => new VideoLibrary(config, new VideoIdentityIndex(join(dir, 'ids.json')))

it('整季移到新目录时只迁移核验通过的剧集，保留子目录、链接和未匹配记录', async () => {
  const library = reopen()
  const moved = join(dir, '新剧集')
  const child = join(season, '第二季')
  mkdirSync(child)
  const standalone = join(child, 'E2.mkv')
  writeFileSync(standalone, 'episode in second season')
  library.setFolder(standalone, true, true)
  library.setFolder(season, true)
  library.setFolder(child, true)
  library.setFolder(join(season, 'E2.mkv'), true, true, '分集')
  library.setFolder(join(season, 'E10.mp4'), true, true, '暂缺')
  renameSync(season, moved)
  writeFileSync(join(moved, 'E10.mp4'), 'different content')
  const oldPaths = [standalone, join(season, 'E2.1.mp4'), join(season, 'E2.mkv'), join(dir, '其他剧集', 'E2.mkv')]
  const plan = await reopen().planRelink(season, moved, true, oldPaths)
  expect(plan.skipped).toBe(2)
  expect(plan.unverified).toBe(0)
  expect(plan.changes).toHaveLength(2)
  expect(plan.changes).toContainEqual({ from: standalone, to: join(moved, '第二季', 'E2.mkv') })
  await library.commitRelink(season, moved, true, plan.changes, false)
  const result = reopen()
  const listing = await result.list()
  expect(listing.folders).toEqual([moved, join(moved, '第二季')])
  expect(listing.videos).toHaveLength(4)
  expect(listing.unavailable).toEqual([])
  expect(await result.linkedFile('分集')).toBe(join(moved, 'E2.mkv'))
  expect(await result.linkedFile('暂缺')).toBeUndefined()
  expect(result.sources().links?.['暂缺']).toBe(join(season, 'E10.mp4'))
})

it('新目录仅有相同文件名时不能批量套用旧字幕，单集冲突也不能强制覆盖', async () => {
  const library = reopen()
  const path = join(season, 'E2.mkv')
  library.setFolder(path, true, true)
  library.setFolder(season, true)
  renameSync(season, join(dir, '离线'))
  const moved = join(dir, '另一部剧')
  mkdirSync(moved)
  const target = join(moved, 'E2.mkv')
  writeFileSync(target, 'not the same')
  expect(await library.planRelink(season, moved, true)).toEqual({ changes: [], unverified: 0, skipped: 1 })
  await expect(library.planRelink(path, target, false)).rejects.toThrow()
  await expect(library.commitRelink(path, target, false, [{ from: path, to: target }], true)).rejects.toThrow()
  expect(reopen().sources().files).toEqual([path])
})

it('旧版未保存身份的单集要求确认，确认后移入已登记目录且不重复添加', async () => {
  const library = reopen()
  const missing = join(dir, '旧位置.mp4')
  const target = join(season, 'E2.mkv')
  library.setFolder(season, true)
  const plan = await library.planRelink(missing, target, false)
  expect(plan.unverified).toBe(1)
  await expect(library.commitRelink(missing, target, false, plan.changes, false)).rejects.toThrow()
  await library.commitRelink(missing, target, false, plan.changes, true)
  expect(reopen().sources().files).toEqual([])
  expect((await reopen().list()).videos).toHaveLength(3)
})

it('单集移出原文件夹后作为独立来源展示，旧文件夹仍可管理', async () => {
  const library = reopen()
  const original = join(season, 'E2.mkv')
  const target = join(dir, '第二集.mkv')
  library.setFolder(season, true)
  library.setFolder(original, true, true, '剧集')
  renameSync(original, target)
  const plan = await library.planRelink(original, target, false)
  expect(plan.unverified).toBe(0)
  await library.commitRelink(original, target, false, plan.changes, false)
  const result = reopen()
  expect(result.sources().files).toEqual([target])
  expect(await result.linkedFile('剧集')).toBe(target)
  expect((await result.list()).videos).toHaveLength(3)
})

it('只添加过文件夹时也可找回根目录，提交前再次检查来源状态', async () => {
  const library = reopen()
  const missing = join(dir, '旧目录')
  library.setFolder(missing, true)
  const plan = await library.planRelink(missing, season, true)
  expect(plan).toEqual({ changes: [], unverified: 0, skipped: 0 })
  mkdirSync(missing)
  await expect(library.commitRelink(missing, season, true, plan.changes, false)).rejects.toThrow()
  expect(reopen().sources().folders).toEqual([missing])
  renameSync(missing, join(dir, '离线'))
  await library.commitRelink(missing, season, true, plan.changes, false)
  expect((await reopen().list()).folders).toEqual([season])
})
