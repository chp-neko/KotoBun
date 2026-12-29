import type { Settings } from '../composables/useSettings'
import type { CueEdits, LangSetting } from '../types'

export type EpisodeLayout = Pick<Settings, 'maskGeometry' | 'studyGeometry' | 'coverEnabled'> &
  Partial<Pick<Settings, 'jaSize' | 'zhSize'>>
export interface EpisodeState {
  subtitleChoice?: 'ask' | 'mask' | 'load'
  companionChoice?: import('../../electron/shared/ipc').CompanionChoice
  layout?: EpisodeLayout
  hasLayout: boolean
  offset: number
  position: number
  languages: Record<string, LangSetting>
  removed: string[]
  cueEdits?: CueEdits
  ocrFixes?: Record<string, string>
}

const key = (path: string) => 'subtrainer.episode.v1:' + path.toLowerCase()

export function readEpisode(path: string): Partial<EpisodeState> {
  try {
    return JSON.parse(localStorage.getItem(key(path)) ?? '{}') ?? {}
  } catch {
    return {}
  }
}

export function writeEpisode(path: string, state: EpisodeState) {
  localStorage.setItem(key(path), JSON.stringify(state))
}

export async function renameEpisode(from: string, to: string) {
  const oldKey = key(from)
  const newKey = key(to)
  if (oldKey === newKey) return

  // 同一事务内迁移手动字幕，避免重试时覆盖新路径已经保存的文件。
  const db = await openDatabase()
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('files', 'readwrite')
    const store = tx.objectStore('files')
    const request = store.openCursor(fileRange(oldKey))
    request.onsuccess = () => {
      const cursor = request.result
      if (!cursor) return
      const file = cursor.value as File
      const target = [newKey, file.name.toLowerCase()]
      const lookup = store.getKey(target)
      lookup.onsuccess = () => {
        if (lookup.result === undefined) store.add(file, target)
        cursor.delete()
        cursor.continue()
      }
    }
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error)
  })

  const previous = localStorage.getItem(oldKey)
  if (previous === null) return
  if (localStorage.getItem(newKey) === null) localStorage.setItem(newKey, previous)
  localStorage.removeItem(oldKey)
}

// 手动选择的字幕可以在视频目录之外。保存原文件，恢复时沿用同一个编码检测器。
let database: Promise<IDBDatabase> | undefined
const fileRange = (episodeKey: string) => IDBKeyRange.bound([episodeKey], [episodeKey, []])
function openDatabase() {
  return database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('subtrainer-subtitles', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('files')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => { database = undefined; reject(request.error) }
  })
}

export async function manualFiles(path: string): Promise<File[]> {
  const db = await openDatabase()
  return new Promise((resolve, reject) => {
    const store = db.transaction('files').objectStore('files')
    const request = store.getAll(fileRange(key(path)))
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

export async function clearEpisodeSubtitles(path: string) {
  const episodeKey = key(path)
  const db = await openDatabase()
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('files', 'readwrite')
    tx.objectStore('files').delete(fileRange(episodeKey))
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error)
  })
  if (localStorage.getItem(episodeKey) !== null) {
    const state = readEpisode(path)
    state.subtitleChoice = 'ask'
    delete state.companionChoice
    delete state.languages
    delete state.removed
    delete state.offset
    delete state.cueEdits
    delete state.ocrFixes
    localStorage.setItem(episodeKey, JSON.stringify(state))
  }
}

export async function storeManualFile(path: string, file: File) {
  const db = await openDatabase()
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('files', 'readwrite')
    tx.objectStore('files').put(file, [key(path), file.name.toLowerCase()])
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error)
  })
}
