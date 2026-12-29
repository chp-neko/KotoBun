import { computed, reactive, shallowRef, watch } from 'vue'

/** 学习记录：观看时长、读过的字数、查过的单词、最近看过的视频。只存在本机的 localStorage 里。 */

export interface DayStat {
  /** 观看秒数 */
  watchSec: number
  /** 当天读过的字数（经过的每句字幕的字数） */
  chars: number
}

export interface RecentVideo {
  path: string
  name: string
  lastOpened: number
  /** 上次看到的位置（秒）和总长度，用来继续观看和显示进度 */
  position: number
  duration: number
  /** 截图（JPEG 的 data URL），首页卡片用 */
  thumb?: string
}

interface Persisted {
  days: Record<string, DayStat>
  words: Record<string, number>
  recents: RecentVideo[]
}

const KEY = 'subtrainer.activity.v1'
const COVER_KEY = 'subtrainer.cover.v1'
const MAX_RECENTS = 50
const MAX_WORDS = 20000

export const dayKey = (d = new Date()): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

function load(): Persisted {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Persisted> | null
    if (raw && typeof raw === 'object') {
      return {
        days: raw.days && typeof raw.days === 'object' ? raw.days : {},
        words: raw.words && typeof raw.words === 'object' ? raw.words : {},
        recents: Array.isArray(raw.recents) ? raw.recents.filter((r) => r && typeof r.path === 'string').slice(0, MAX_RECENTS) : [],
      }
    }
  } catch {
    // 数据损坏就当没有
  }
  return { days: {}, words: {}, recents: [] }
}

const data = reactive<Persisted>(load())

// 只保留最新一集的大图，避免每次更新观看时长都序列化封面。
interface Cover { path: string; image: string }
function loadCover(): Cover | undefined {
  try {
    const saved = JSON.parse(localStorage.getItem(COVER_KEY) ?? 'null')
    if (typeof saved?.path === 'string' && typeof saved.image === 'string') return saved
  } catch { /* 已有的小图也可以用作封面 */ }
}
const cover = shallowRef(loadCover())
function setCover(value?: Cover) {
  cover.value = value
  try {
    if (value) localStorage.setItem(COVER_KEY, JSON.stringify(value))
    else localStorage.removeItem(COVER_KEY)
  } catch { /* 空间不足时只在本次运行中使用大图 */ }
}

/** 当前这个视频里“读过”的句子，首页中间的面板显示它们。只在本次运行里保留 */
export const nowReading = reactive({ path: '', name: '', lines: [] as { ja: string; zh: string }[] })
const MAX_LINES = 40

let timer: ReturnType<typeof setTimeout> | undefined
export function flushActivity() {
  clearTimeout(timer)
  localStorage.setItem(KEY, JSON.stringify(data))
}
function persist() {
  const record = JSON.stringify(data)
  try {
    localStorage.setItem(KEY, record)
  } catch {
    try {
      localStorage.removeItem(COVER_KEY)
      localStorage.setItem(KEY, record)
    } catch { /* 保留内存中的记录 */ }
  }
}
watch(data, () => {
  clearTimeout(timer)
  timer = setTimeout(persist, 500)
}, { deep: true })
if (typeof window !== 'undefined') window.addEventListener('beforeunload', persist)

function today(): DayStat {
  const k = dayKey()
  return (data.days[k] ??= { watchSec: 0, chars: 0 })
}

export function useActivity() {
  const totals = computed(() => {
    let watchSec = 0
    let chars = 0
    for (const d of Object.values(data.days)) {
      watchSec += d.watchSec
      chars += d.chars
    }
    return { watchSec, chars, words: Object.keys(data.words).length }
  })

  return {
    days: computed(() => data.days),
    recents: computed(() => data.recents),
    latestImage: computed(() => cover.value?.path === data.recents[0]?.path ? cover.value?.image : undefined),
    updateCover(path: string, image: string) {
      if (path === data.recents[0]?.path && image !== cover.value?.image) setCover({ path, image })
    },
    totals,
    addWatch(sec: number) {
      today().watchSec += sec
    },
    addChars(n: number) {
      today().chars += n
    },
    addWord(w: string) {
      const k = w.trim()
      if (!k || k.length > 40) return
      if (!(k in data.words) && Object.keys(data.words).length >= MAX_WORDS) return
      data.words[k] = (data.words[k] ?? 0) + 1
    },
    /** 打开或更新一个视频的记录，并把它排到最前面 */
    touchRecent(v: Pick<RecentVideo, 'path' | 'name'> & Partial<RecentVideo>) {
      const i = data.recents.findIndex((r) => r.path === v.path)
      const old = i >= 0 ? data.recents.splice(i, 1)[0] : undefined
      data.recents.unshift({ position: 0, duration: 0, ...old, ...v, lastOpened: Date.now() })
      if (data.recents.length > MAX_RECENTS) data.recents.length = MAX_RECENTS
    },
    /** 只更新进度和截图，不改变排序 */
    updateRecent(path: string, patch: Partial<Pick<RecentVideo, 'position' | 'duration' | 'thumb'>>) {
      const r = data.recents.find((x) => x.path === path)
      if (r) Object.assign(r, patch)
    },
    renameVideo(from: string, to: string, name: string) {
      // 保留最近一次观看的进度、截图和排序，即使新旧路径都已有记录。
      const matches = data.recents.filter(r => r.path === from || r.path === to)
      const [latest, duplicate] = matches
      if (latest) {
        if (duplicate) {
          latest.thumb ??= duplicate.thumb
          data.recents.splice(data.recents.indexOf(duplicate), 1)
        }
        Object.assign(latest, { path: to, name })
      }
      if (cover.value?.path === from) setCover({ ...cover.value, path: to })
      if (nowReading.path === from) Object.assign(nowReading, { path: to, name })
    },
    removeRecent(path: string) {
      if (cover.value?.path === path) setCover()
      const i = data.recents.findIndex((r) => r.path === path)
      if (i >= 0) data.recents.splice(i, 1)
    },
    pushLine(ja: string, zh: string) {
      const last = nowReading.lines[nowReading.lines.length - 1]
      if (last && last.ja === ja && last.zh === zh) return
      nowReading.lines.push({ ja, zh })
      if (nowReading.lines.length > MAX_LINES) nowReading.lines.shift()
    },
    startReading(path: string, name: string) {
      nowReading.path = path
      nowReading.name = name
      nowReading.lines = []
    },
  }
}
