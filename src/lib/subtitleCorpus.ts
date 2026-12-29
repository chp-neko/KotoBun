import { ref, toRaw } from 'vue'
import type { Cue } from '../types'
import { pathKey } from './studyBook'
import { api } from './desktop'
import { readEpisode } from './episode'
import { useSubtitles } from '../composables/useSubtitles'

export interface EpisodeText {
  path: string
  offset: number
  cues: Cue[]
}
export const corpusRevision = ref(0)
let database: Promise<IDBDatabase> | undefined
function open() {
  return database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('subtrainer-learning-library', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('episodes')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => { database = undefined; reject(request.error) }
  })
}
async function change(edit: (store: IDBObjectStore) => void) {
  const db = await open()
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('episodes', 'readwrite')
    edit(tx.objectStore('episodes'))
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error)
  })
  corpusRevision.value++
}
export function archiveEpisode(path: string, lines: Cue[], offset: number) {
  const cues = lines.filter(c => c.ja.trim()).map(c => ({ ...toRaw(c) }))
  return change(store => store.put({ path, cues, offset }, pathKey(path)))
}
export function forgetCorpus(path: string) {
  return change(store => store.delete(pathKey(path)))
}
export function renameCorpus(from: string, to: string) {
  return change(store => {
    const request = store.get(pathKey(from))
    request.onsuccess = () => {
      if (!request.result) return
      if (pathKey(from) !== pathKey(to)) store.delete(pathKey(from))
      store.put({ ...request.result, path: to }, pathKey(to))
    }
  })
}
export async function corpusPaths(): Promise<string[]> {
  const db = await open()
  return new Promise((resolve, reject) => {
    const request = db.transaction('episodes').objectStore('episodes').getAllKeys()
    request.onsuccess = () => resolve(request.result.map(String))
    request.onerror = () => reject(request.error)
  })
}
export async function readCorpus(path: string): Promise<EpisodeText | undefined> {
  const db = await open()
  return new Promise((resolve, reject) => {
    const request = db.transaction('episodes').objectStore('episodes').get(pathKey(path))
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

export async function readCachedCorpus(path: string): Promise<EpisodeText | undefined> {
  if (!api) return
  const handle = await api.video.register(path)
  const state = readEpisode(handle.path)
  if (state.subtitleChoice === 'mask') return
  const result = await api.video.cached(handle.url)
  if (!result) return
  const subtitles = useSubtitles()
  subtitles.edits.value = state.cueEdits ?? {}
  subtitles.ocrFixes.value = state.ocrFixes ?? {}
  for (const file of result.files) {
    const name = file.name.toLowerCase()
    if (!name.endsWith('.srt') || state.removed?.includes(name)) continue
    if (subtitles.addText(file.name, file.text) && state.languages?.[name]) {
      const track = subtitles.files.value.find(f => f.name === file.name)
      if (track) track.lang = state.languages[name]
    }
  }
  return { path: handle.path, offset: state.offset ?? 0, cues: subtitles.cues.value.filter(c => c.ja.trim()) }
}
