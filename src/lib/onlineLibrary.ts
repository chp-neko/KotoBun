import { videoLink } from '../../electron/shared/bilibili'

export type OnlineVideo = ReturnType<typeof videoLink>
const key = 'subtrainer.online-library.v1'

export function readOnlineVideos(storage: Pick<Storage, 'getItem'>): OnlineVideo[] {
  const videos = new Map<string, OnlineVideo>()
  try {
    const values: unknown = JSON.parse(storage.getItem(key) ?? '[]')
    if (!Array.isArray(values)) return []
    for (const value of values) {
      try {
        const video = videoLink(value)
        videos.set(video.key, video)
      } catch {
        // Ignore entries that cannot be played.
      }
    }
  } catch {
    // Unavailable or invalid storage leaves the library empty.
  }
  return [...videos.values()]
}

export function writeOnlineVideos(storage: Pick<Storage, 'setItem'>, videos: OnlineVideo[]) {
  storage.setItem(key, JSON.stringify(videos.map(video => video.url)))
}
