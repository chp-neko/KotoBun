import { expect, it } from 'vitest'
import { matchSubtitles } from '../electron/main/subtitleMatch'

const empty = { automatic: [], candidates: [] }

it('日中语言子目录中同名的字幕可以组成双语轨，含多个译本时需要确认', () => {
  const video = '晴空01.mp4'
  const pair = ['Subs/ja/01.srt', 'Subs/zh/01.srt']
  expect(matchSubtitles([video], pair).get(video)).toEqual({ automatic: pair, candidates: [] })
  const options = ['晴空01.ja.srt', '字幕/简中/EP01.srt', '字幕/繁中/EP01.srt']
  expect(matchSubtitles([video], options).get(video)).toEqual({ automatic: [], candidates: options })
})

it.each([
  '[字幕组]重启人生[01].ass', '重启人生01_日文.srt', '重启人生 第01集.srt',
  'Subs/EP01.ja.srt', '字幕\\01.SSA', '【翻译组】重启人生_第０１話【简体】.vtt',
  '重启人生 S01E01 [1080p][x265].ja.ass',
])('识别同一集的命名变体并原样返回路径 %s', sub => {
  const found = matchSubtitles(['重启人生01.mp4', '重启人生10.mp4'], [sub])
  expect(found.get('重启人生01.mp4')).toEqual({ automatic: [sub], candidates: [] })
  expect(found.get('重启人生10.mp4')).toEqual(empty)
})

it('优先最长的点分段名称，保留同名的提取轨，排除布局和无关文件', () => {
  const files = ['s01.01.track2.ja.srt', 'Subs/S01.01.ZH-TW.ASS']
  const found = matchSubtitles(['S01.mp4', 'S01.01.mkv'], [...files, 'S01.layout.json', 'S01.txt'])
  expect(found.get('S01.01.mkv')).toEqual({ automatic: files, candidates: [] })
  expect(found.get('S01.mp4')).toEqual(empty)
})

it('剧名、季数与集数都有冲突时不会误选，同名多季只归到对应季', () => {
  const videos = ['A S01E03.mkv', 'A S02E03.mkv', 'B S02E03.mp4']
  const good = 'Subs/[Group] A 第2季 第03集.ass'
  const found = matchSubtitles(videos, [good, 'A S03E03.srt', 'B EP13.zh.ass', 'C [03].srt'])
  expect(found.get(videos[0])).toEqual(empty)
  expect(found.get(videos[1])).toEqual({ automatic: [good], candidates: [] })
  expect(found.get(videos[2])).toEqual(empty)
})

it('有唯一可归属的日文和中文轨时可一起加载，优先同名文件', () => {
  const files = ['重启人生01.ja.srt', 'Subs/重启人生_第1集_简体.ass']
  const found = matchSubtitles(['重启人生01.mp4'], ['EP1.jpn.srt', ...files, files[0], '重启人生01x.srt'])
  expect(found.get('重启人生01.mp4')).toEqual({ automatic: files, candidates: [] })
})

it.each([
  ['重启人生01.srt', 'Subs/重启人生01.ass'],
  ['重启人生_01_日文.srt', '重启人生 EP01.jp.ass'],
  ['重启人生 第1集.srt', '[字幕组]重启人生[01].ass'],
])('同一集有多个等价版本时交给用户选 %s 和 %s', (a, b) => {
  const found = matchSubtitles(['重启人生01.mp4'], [a, 'EP02.zh.srt', b])
  expect(found.get('重启人生01.mp4')).toEqual({ automatic: [], candidates: [a, b] })
})

it('只给同集视频提示无剧名的候选，其他集忽略', () => {
  const found = matchSubtitles(['甲01.mp4', '乙01.mkv', '乙02.mkv'], ['Subs/EP1.ja.srt'])
  const ambiguous = { automatic: [], candidates: ['Subs/EP1.ja.srt'] }
  expect(found.get('甲01.mp4')).toEqual(ambiguous)
  expect(found.get('乙01.mkv')).toEqual(ambiguous)
  expect(found.get('乙02.mkv')).toEqual(empty)
})

it('同名不同扩展名的视频不互相覆盖', () => {
  const found = matchSubtitles(['01.mp4', '01.mkv'], ['01.srt'])
  expect(found.size).toBe(2)
  for (const match of found.values()) expect(match).toEqual({ automatic: [], candidates: ['01.srt'] })
})

it('年份、分辨率和编码不是集号，保留同名电影的年份差异', () => {
  const videos = ['月 (2021) [1080p].mkv', '月 (2024) [720p].mkv', '21.mp4', '264.mp4']
  const sub = '月 2024_日文.srt'
  const found = matchSubtitles(videos, [sub, '2021.srt', 'x264.srt', '1080p.srt'])
  expect(found.get(videos[1])).toEqual({ automatic: [sub], candidates: [] })
  for (const name of [videos[0], videos[2], videos[3]]) expect(found.get(name)).toEqual(empty)
})

it('点号后另有集号时不将其他集的字幕分给短名称', () => {
  const found = matchSubtitles(['重启人生.mp4', '重启人生01.mp4'], ['重启人生.02.ja.srt', '重启人生.01.zh.srt'])
  expect(found.get('重启人生.mp4')).toEqual(empty)
  expect(found.get('重启人生01.mp4')).toEqual({ automatic: ['重启人生.01.zh.srt'], candidates: [] })
})

it('含数字的发布标签和剧名末尾的字母不影响分集匹配', () => {
  const video = 'Friends01 [1920x1080][HEVC].mkv'
  const good = 'Subs/Friends S01E01 (1994).ja.srt'
  const found = matchSubtitles([video], [good, 'Friends EP2.zh.srt'])
  expect(found.get(video)).toEqual({ automatic: [good], candidates: [] })
})

it('同名轨不会因另有跨剧候选而失去优先级', () => {
  const found = matchSubtitles(['甲01.mp4', '乙01.mkv'], ['EP1.ja.srt', '乙01.zh.srt'])
  expect(found.get('甲01.mp4')).toEqual({ automatic: [], candidates: ['EP1.ja.srt'] })
  expect(found.get('乙01.mkv')).toEqual({ automatic: ['乙01.zh.srt'], candidates: [] })
})

it('日语动画的期数和话数分别匹配，避免按期数加载另一集', () => {
  const videos = ['晴空 第2期 第03話.mkv', '晴空 第1期 第03話.mkv']
  const tracks = ['晴空.S02E03.ja.srt', '晴空.第２期.第３話.zh.srt']
  const found = matchSubtitles(videos, ['晴空 第02話.srt', ...tracks])
  expect(found.get(videos[0])).toEqual({ automatic: tracks, candidates: [] })
  expect(found.get(videos[1])).toEqual(empty)
})

it('没有分集标识的「第2期」仍可匹配节目第2集', () => {
  const name = '访谈 第2期.mp4'
  expect(matchSubtitles([name], ['访谈 EP02.ja.srt']).get(name))
    .toEqual({ automatic: ['访谈 EP02.ja.srt'], candidates: [] })
})
