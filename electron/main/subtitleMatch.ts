import { guessLangFromFileName } from '../../src/lib/subtitle/lang'

type Matches = { automatic: string[]; candidates: string[] }

function parse(name: string) {
  const stem = name.split(/[\\/]/).pop()!.replace(/\.[^.]+$/, '').toLowerCase()
  const normalized = stem.normalize('NFKC').replace(/\d{3,4}x\d{3,4}/g, ' ')
  const year = normalized.match(/(?<!\d)(?:19|20)\d{2}(?!\d)/)?.[0]

  // 保留 [片名][01] 中的片名，只丢掉字幕组和常见的发布信息。
  let text = normalized
    .replace(/[【(]/g, '[').replace(/[】)]/g, ']')
    .replace(/\[[^\]]*字幕[组組]\]|\[[a-f\d]{8}\]/g, ' ')
    .replace(/^\s*\[[^\]]+\]\s*(?=(?!第|s\d|ep?\d)\p{L})/u, '')
    .replace(/(?<!\d)(?:19|20)\d{2}(?!\d)/g, ' ')
    .replace(/(?<![a-z\d])(?:(?:2160|1080|720|480)[pi]?|[248]k|web[- .]?dl|blu[- ]?ray|bdrip|hevc|[hx]\.?26[45]|aac|flac|\d+bit|track\d+)(?![a-z\d])/g, ' ')
    .replace(/zh[-_](cn|tw|hans|hant)/g, 'zh')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
    .replace(/(\d)(?=日[文语語]|日本語|中文|[简繁][体中])/g, '$1 ')
    .replace(/字幕$/, '').trim()
  const suffix = guessLangFromFileName(text + '.srt')
  if (suffix !== 'auto') text = text.slice(0, text.lastIndexOf(' ')).trim()
  const lang = suffix === 'auto' ? guessLangFromFileName(name) : suffix

  // 动画「第2期 第03話」中期数指季，单独的「第2期」仍按节目集号处理。
  const seasonTag = text.match(/(?:s(?=\d{1,2}\s*e\d)|(?<![a-z])s(?:eason)?\s*)(\d{1,2})(?=e|\s|$)|第\s*(\d{1,2})\s*(?:季|期(?=\s*(?:第|ep(?:isode)?|e)?\s*\d{1,3}(?!\d)))/)
  const season = seasonTag && Number(seasonTag[1] ?? seasonTag[2])
  if (seasonTag) text = text.replace(seasonTag[0], ' ').trim()

  // 明确的集号可跟分集标题。没有标记的数字只在末尾识别，避免切出年份的后几位。
  const episodeTag = text.match(/(?:第\s*|ep(?:isode)?\s*|(?<![a-z])e\s*)(\d{1,3})(?!\d)|(?<!\d)(\d{1,3})\s*(?:[集话話回]|$)/)
  const episode = episodeTag && Number(episodeTag[1] ?? episodeTag[2])
  const title = text.slice(0, episodeTag?.index).replace(/\s/g, '')
  return { name, stem, title, year, season, episode, lang }
}

type FileInfo = ReturnType<typeof parse>
type Track = { file: FileInfo; rank: number; shared: boolean }

function indexFiles(files: FileInfo[], key: (file: FileInfo) => string) {
  const groups = new Map<string, FileInfo[]>()
  for (const file of files) {
    const id = key(file)
    const group = groups.get(id) ?? []
    group.push(file)
    groups.set(id, group)
  }
  return groups
}

function rankMatch(video: FileInfo, sub: FileInfo) {
  if (video.season !== null && sub.season !== null && video.season !== sub.season) return 0
  if (video.year && sub.year && video.year !== sub.year) return 0
  if (video.title && sub.title && video.title !== sub.title) return 0
  if (sub.episode === null && !sub.title) return 0
  return (video.title && sub.title ? 3 : 1) + Number(sub.season !== null && sub.season === video.season)
}

function strongest(tracks: Track[]) {
  const best = tracks.reduce((rank, track) => Math.max(rank, track.rank), 0)
  return tracks.filter(track => track.rank === best)
}

// 同一语言优先同名字幕。只有两条明确互补的日中轨才一起加载。
function choose(tracks: Track[]): Matches {
  const top = strongest(tracks)
  const languages = new Set(top.map(({ file }) => file.lang))
  if (top.length === 1 && !top[0].shared && !languages.has('auto')) {
    const other = languages.has('ja') ? 'zh' : 'ja'
    // 另一种语言的候选若也可能属于其他剧集，不应干扰已确定的同名轨。
    const extra = strongest(tracks.filter(({ file, shared }) => !shared && file.lang === other))
    top.push(...extra)
  }
  const files = top.map(track => track.file.name)
  const pair = top.length === 2 && top[0].file.lang !== top[1].file.lang && !languages.has('auto')
  if (top.some(track => track.shared) || (top.length > 1 && !pair)) {
    return { automatic: [], candidates: files }
  }
  return { automatic: files, candidates: [] }
}

export function matchSubtitles(videos: string[], subtitles: string[]): Map<string, Matches> {
  const files = [...new Set(videos)].map(parse)
  const byStem = indexFiles(files, file => file.stem)
  const byEpisode = (file: FileInfo) => file.episode === null ? 'title:' + file.title : 'ep:' + file.episode
  const groups = indexFiles(files, byEpisode)
  const tracks = new Map(files.map(file => [file, [] as Track[]]))

  for (const name of new Set(subtitles)) {
    if (!/\.(srt|vtt|ass|ssa)$/i.test(name)) continue
    const sub = parse(name)
    // 逐段回退，S01.01.track2.ja 优先归 S01.01，不能抢给 S01。
    let stem = sub.stem
    while (!byStem.has(stem) && stem.includes('.')) stem = stem.slice(0, stem.lastIndexOf('.'))
    let owners = byStem.get(stem) ?? []
    // 点号后也可能是集号，例如「剧名.02.ja」不能自动归给「剧名.mp4」。
    const exact = owners[0]
    if (exact && ((sub.episode !== null && sub.episode !== exact.episode) ||
        (sub.season !== null && sub.season !== exact.season) || (sub.year && sub.year !== exact.year))) {
      owners = []
    }
    let rank = 5
    if (!owners.length) {
      rank = 0
      for (const video of groups.get(byEpisode(sub)) ?? []) {
        const score = rankMatch(video, sub)
        if (score > rank) { owners = []; rank = score }
        if (score && score === rank) owners.push(video)
      }
    }
    for (const owner of owners) tracks.get(owner)!.push({ file: sub, rank, shared: owners.length > 1 })
  }
  return new Map(files.map(file => [file.name, choose(tracks.get(file)!)]))
}
