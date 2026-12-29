import { expect, it } from 'vitest'
import { buildLibraryTree } from '../src/lib/libraryTree'

it('nests scanned videos under their actual folders and preserves separately imported sources', () => {
  const tree = buildLibraryTree({
    folders: ['D:\\Shows\\Series', 'd:/shows'],
    videos: [
      { path: 'D:\\Shows\\Series\\Season 2\\10.mkv', name: '10.mkv', folder: 'd:/shows', hasSubtitles: false },
      { path: 'D:\\Shows\\Series\\Season 2\\2.mkv', name: '2.mkv', folder: 'D:\\Shows\\Series', hasSubtitles: true },
      { path: 'D:\\Shows-old\\Clip.mp4', name: 'Clip.mp4', folder: '', hasSubtitles: false },
    ],
    unavailable: [],
  })
  const series = tree.find(folder => folder.name.toLowerCase() === 'shows')?.folders[0]
  expect(series?.source).toBe('D:\\Shows\\Series')
  expect(series?.folders[0].videos.map(video => video.name)).toEqual(['2.mkv', '10.mkv'])
  expect(tree.find(folder => folder.name === 'Shows-old')?.videos[0].name).toBe('Clip.mp4')
})

it('groups a drive-root file with folders on that drive', () => {
  const tree = buildLibraryTree({
    folders: ['D:\\Movies'],
    videos: [{ path: 'D:\\Clip.mp4', name: 'Clip.mp4', folder: '', hasSubtitles: false }],
    unavailable: [],
  })
  expect(tree).toHaveLength(1)
  expect(tree[0].path).toBe('D:\\')
  expect(tree[0].folders[0].name).toBe('Movies')
  expect(tree[0].videos[0].name).toBe('Clip.mp4')
})
