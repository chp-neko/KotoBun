import type { LibraryListing } from '../../electron/shared/ipc'
import type { EpisodeLayout } from './episode'
import { seriesPrefix } from '../../electron/shared/learning'

export type SeriesSettings = { autoNext: boolean; layout?: EpisodeLayout }

function folderOf(path: string) {
  return path.replace(/\\/g, '/').toLowerCase().replace(/[^/]+$/, '')
}

/** 视频库已经按自然顺序排列。只在当前文件夹中向后找，末集不循环。 */
export function nextInFolder(list: LibraryListing['videos'], current: string) {
  const folder = folderOf(current)
  const index = list.findIndex(v => v.path.toLowerCase() === current.toLowerCase())
  if (index < 0) return
  return list.slice(index + 1).find(v => folderOf(v.path) === folder)
}

export function readSeries(path: string): SeriesSettings {
  try {
    const raw = JSON.parse(localStorage.getItem(seriesPrefix + folderOf(path)) ?? 'null')
    if (raw && typeof raw.autoNext === 'boolean') {
      const layout = raw.layout
      if (!layout) return { autoNext: raw.autoNext }
      const { maskGeometry, studyGeometry, coverEnabled, jaSize, zhSize } = layout
      if (typeof coverEnabled === 'boolean' && maskGeometry && studyGeometry) {
        return { autoNext: raw.autoNext, layout: { maskGeometry, studyGeometry, coverEnabled, jaSize, zhSize } }
      }
    }
  } catch { /* 损坏的设置不启用连播 */ }
  return { autoNext: false }
}

export function writeSeries(path: string, value: SeriesSettings) {
  const key = seriesPrefix + folderOf(path)
  if (value.layout || value.autoNext) localStorage.setItem(key, JSON.stringify(value))
  else localStorage.removeItem(key)
}

export function moveSeriesFolder(from: string, to: string) {
  const prefix = (p: string) => seriesPrefix + p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() + '/'
  const old = prefix(from)
  const target = prefix(to)
  for (const key of Object.keys(localStorage).filter(k => k.startsWith(old))) {
    const next = target + key.slice(old.length)
    const content = localStorage.getItem(key)
    if (content && localStorage.getItem(next) === null) {
      localStorage.setItem(next, content)
      localStorage.removeItem(key)
    }
  }
}
