import { ref } from 'vue'
import { api, ipcMessage } from './desktop'
import { managedKey, studyKey, type BrowserData, type ManualCopy } from '../../electron/shared/learning'

const manualDB = ['subtrainer-subtitles', 'files'] as const
const corpusDB = ['subtrainer-learning-library', 'episodes'] as const
export const dataNotice = ref('')
export const dataError = ref('')
export let initialClips = '[]'

export async function transaction([name, table]: readonly [string, string], mode: IDBTransactionMode, action: (s: IDBObjectStore) => void) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(name, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(table)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(table, mode)
      tx.oncomplete = () => resolve()
      tx.onabort = () => reject(tx.error ?? Error('本机存储操作失败'))
      try { action(tx.objectStore(table)) }
      catch (e) { tx.abort(); reject(e) }
    })
  } finally { db.close() }
}

function asBase64(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',').at(-1)!)
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

export async function captureBrowser(): Promise<BrowserData> {
  const storage: Record<string, string> = {}
  for (const key of Object.keys(localStorage)) {
    if (managedKey(key)) storage[key] = localStorage.getItem(key)!
  }
  const originals: { episode: string; file: File }[] = []
  await transaction(manualDB, 'readonly', store => {
    const request = store.openCursor()
    request.onsuccess = () => {
      const cursor = request.result
      if (!cursor) return
      originals.push({ episode: (cursor.key as string[])[0], file: cursor.value })
      cursor.continue()
    }
  })
  const manual: ManualCopy[] = []
  for (const { episode, file } of originals) {
    manual.push({ episode, name: file.name, modified: file.lastModified, content: await asBase64(file) })
  }
  let corpus: BrowserData['corpus'] = []
  await transaction(corpusDB, 'readonly', store => {
    const request = store.getAll()
    request.onsuccess = () => { corpus = request.result }
  })
  return { storage, manual, corpus }
}

async function applyBrowser(data: BrowserData) {
  for (const key of Object.keys(localStorage)) if (managedKey(key)) localStorage.removeItem(key)
  for (const [key, raw] of Object.entries(data.storage)) localStorage.setItem(key, raw)
  await transaction(manualDB, 'readwrite', store => {
    store.clear()
    for (const item of data.manual) {
      const bytes = Uint8Array.from(atob(item.content), c => c.charCodeAt(0))
      const file = new File([bytes], item.name, { lastModified: item.modified })
      store.add(file, [item.episode, item.name.toLowerCase()])
    }
  })
  await transaction(corpusDB, 'readwrite', store => {
    store.clear()
    for (const ep of data.corpus) store.add(ep, ep.path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase())
  })
}

// Import App.vue only after this finishes. No old Vue watchers may write during restore.
export async function startLearning() {
  const service = api?.learning
  if (!service) {
    initialClips = localStorage.getItem(studyKey) || '[]'
    return
  }
  const phase = await service.pending()
  if (phase) {
    let rollback = false
    try {
      const pending = await service.begin(phase === 'rollback' ? null : await captureBrowser())
      rollback = pending.rollback
      await applyBrowser(pending.data)
      await service.finish(rollback)
      dataNotice.value = rollback ? '上次恢复中断，已回退到恢复前的数据。' : '学习数据恢复完成，恢复前的数据已自动备份。'
    } catch (e) {
      if (rollback) throw e
      const previous = await service.begin(null)
      if (!previous.rollback) throw e
      await applyBrowser(previous.data)
      await service.finish(true)
      dataNotice.value = '恢复失败，已回退到原有数据。' + ipcMessage(e)
    }
  }
  try {
    const legacy = localStorage.getItem(studyKey)
    const result = await service.open(legacy, legacy && legacy !== '[]' ? await captureBrowser() : undefined)
    initialClips = result.clips
    if (result.message) dataNotice.value = result.message
    // The main process keeps an independent copy before accepting any legacy records.
    if (legacy !== null && result.clips) localStorage.removeItem(studyKey)
  } catch (e) {
    dataError.value = '学习库无法打开，已暂停收藏写入，原数据保留。' + ipcMessage(e)
  }
}
