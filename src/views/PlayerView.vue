<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ChevronDown, Film, ListVideo, PanelRightClose, Subtitles } from 'lucide-vue-next'
import { formatClock, formatVideoTitle } from '../lib/format'
import SettingsPanel, { type TabId } from '../components/SettingsPanel.vue'
import StudyOverlay from '../components/StudyOverlay.vue'
import CueList from '../components/CueList.vue'
import WordPopup from '../components/WordPopup.vue'
import type { StudyClip } from '../lib/studyBook'
import type { ChatContext } from '../lib/sentenceHistory'
import { archiveEpisode, forgetCorpus } from '../lib/subtitleCorpus'
import { dataNotice } from '../lib/learningData'
import HardSubMask from '../components/HardSubMask.vue'
import PlayerBar from '../components/PlayerBar.vue'
import PlayerLibrary from '../components/PlayerLibrary.vue'
import type { LookupInfo } from '../components/SubtitleLine.vue'
import { nextMode, usePlayerSettings, type Settings } from '../composables/useSettings'
import { useSubtitles } from '../composables/useSubtitles'
import { useTokenizer } from '../composables/useTokenizer'
import { usePlayer } from '../composables/usePlayer'
import { useSentencePractice } from '../composables/useSentencePractice'
import { useAbLoop } from '../composables/useAbLoop'
import { findActiveCueIndex, findLastStartedIndex } from '../lib/subtitle/merge'
import { playbackRanges, rangeAt } from '../lib/subtitle/ranges'
import { api, ipcMessage, isDesktop } from '../lib/desktop'
import { useDictionaries } from '../composables/useDictionaries'
import { useActivity } from '../composables/useActivity'
import { finishSubtitleTask, onSubtitleTaskDeleted, startSubtitleTask, subtitleTasks, updateSubtitleTask, type SubtitleTask } from '../composables/useSubtitleTasks'
import { clearEpisodeSubtitles, manualFiles, readEpisode, storeManualFile, writeEpisode, type EpisodeLayout } from '../lib/episode'
import { nextInFolder, readSeries, writeSeries, type SeriesSettings } from '../lib/series'
import { DEFAULT_GEOMETRY } from '../lib/hardsub'
import type { CompanionChoice, PreparedSubtitles, SubtitleRegions, VideoHandle } from '../../electron/shared/ipc'
import { geometryFromLayout, moveGeometry, parseLayoutJson, suggestSizes } from '../lib/hardsub'
import type { Cue, SubtitleSource } from '../types'

const VIDEO_EXT = /\.(mp4|m4v|webm|mkv|mov|ogv|avi)$/i
const SUB_EXT = /\.(srt|vtt|ass|ssa)$/i

/** 这个页面被导航切走时仍保持存活（视频不中断、字幕不丢），所以要知道自己现在是不是正在显示 */
const props = defineProps<{ defaults: Settings; active: boolean; resolvePath: (path: string) => Promise<string> }>()
const emit = defineEmits<{ library: [] }>()
const libraryOpen = ref(false)
const fullscreen = ref(false)

const { settings, sizes: episodeSizes, resetSizes } = usePlayerSettings(props.defaults, () => !!videoPath)
const activity = useActivity()
const subs = useSubtitles()
const tk = useTokenizer()

const videoEl = ref<HTMLVideoElement | null>(null)
const stageEl = ref<HTMLElement | null>(null)
const boxEl = ref<HTMLElement | null>(null)
const player = usePlayer(videoEl)

const videoUrl = ref('')
const videoName = ref('')
/** 字幕偏移（秒）：正数表示字幕比画面晚出现 */
const offset = ref(0)
const popup = ref<LookupInfo | null>(null)
const clip = ref<StudyClip | null>(null)
const questionContext = ref<Omit<ChatContext, 'selection'>>()
const lookupId = ref(0)
/** Shift 是否按住。原字幕和识别字幕各自决定要不要因此揭开 */
const shiftDown = ref(false)
const dragging = ref(false)
const notice = ref('')
const practice = useSentencePractice(videoEl, message => { notice.value = message })
const practiceSession = practice.session
const ab = useAbLoop(videoEl)
const { start: abStart, end: abEnd, hint: abHint } = ab
const canMark = computed(() => !!videoUrl.value && !player.error.value && Number.isFinite(player.duration.value) && player.duration.value > 0)
function pointTime(time: number) {
  const tenths = Math.round(time * 10)
  return formatClock(tenths / 10) + '.' + tenths % 10
}
function markLoop(point?: 'a' | 'b') {
  if (!canMark.value || videoEl.value?.currentSrc !== videoUrl.value) return
  if (!point && ab.active.value) return ab.clear()
  practice.stop()
  cancelNext()
  popup.value = null
  ab.mark(point ?? (abStart.value === undefined ? 'a' : 'b'))
}
onBeforeUnmount(practice.stop)
const hasLayoutFile = ref(false)
const processing = ref(false)
const subtitleChoice = ref<'ask' | 'mask' | 'load'>('ask')
const subtitleStatus = ref('')
const retryAvailable = ref(false)
const playerTask = ref<SubtitleTask>()
const shownStatus = computed(() => processing.value && playerTask.value ? playerTask.value.message : subtitleStatus.value)
const shownPercent = computed(() => playerTask.value?.percent)
const sources = computed(() => [...new Set(subs.files.value.map(file => file.source))].join('、'))
const stopProgress = api?.video.onProgress((url, message, partial) => {
  // 中间台词和进度采样分开，避免重复读取消息影响剩余时间估算。
  if (!partial) return updateSubtitleTask(url, message)
  const task = playerTask.value
  if (!processing.value || subtitleChoice.value !== 'load' || url !== videoUrl.value ||
    !task || task.url !== url || task.pending === 'delete' || !subtitleTasks.includes(task) ||
    (!task.active && task.state !== 'paused')) return
  subs.showPartial(partial)
})
onBeforeUnmount(() => stopProgress?.())

// 菜单：Tab 键呼出。功能（遮挡原字幕、加载字幕）都在里面，由用户自己选
const panelOpen = ref(false)
const tab = ref<TabId>('cover')
/** 句子列表侧边栏：导入字幕之后才有意义 */
const sideOpen = ref(false)

// 视频容器尺寸：字幕层要用它算出画面实际占据的区域
const box = ref({ w: 0, h: 0 })
let ro: ResizeObserver | null = null

const hasCues = computed(() => subs.cues.value.length > 0)
const showReader = computed(() => !!popup.value && isDesktop)
const showSentences = computed(() => hasCues.value && sideOpen.value && !showReader.value)

/** 原字幕、识别字幕各自的临时揭开：开关互不影响 */
const origRevealed = computed(() => shiftDown.value && settings.origReveal)
const studyRevealed = computed(() => shiftDown.value && settings.reveal)

/** 正在“遮挡原字幕”页调整遮罩的位置：此时识别字幕先收起，只看原字幕和虚线框 */
const adjustingMask = computed(() => panelOpen.value && tab.value === 'cover')
/** 正在“加载字幕”页调整识别字幕的位置：画出虚线框，没有当前字幕时显示示例 */
const adjustingStudy = computed(() => panelOpen.value && tab.value === 'subs')

// ------------------------------------------------------------ 当前字幕

/** 字幕时间轴上的“现在” */
const subTime = computed(() => player.time.value - offset.value)
const scanned = computed(() => playbackRanges(subs.partial.value?.ranges ?? [], offset.value, player.duration.value))
const currentRange = computed(() => rangeAt(scanned.value, player.time.value))
const rangeLabel = computed(() => {
  const range = currentRange.value
  if (!range) return '当前位置待识别'
  return '已扫描 ' + formatClock(range[0]) + ' – ' + formatClock(range[1])
})
const subtitleHint = computed(() => {
  if (!processing.value || !playerTask.value || subs.files.value.length) return ''
  const part = subs.partial.value
  if (playerTask.value.state === 'paused') return '字幕已暂停'
  if (playerTask.value.state === 'queued') return '字幕排队中'
  if (!part) return '字幕加载中…'
  const range = currentRange.value
  return range ? '已扫描至 ' + formatClock(range[1]) : '当前位置待识别'
})
const partialStatus = computed(() => {
  const part = subs.partial.value
  if (!part) return ''
  const available = !part.hasJapanese ? '等待日语字幕' : tk.status.value === 'ready' ? '日语可查词' : '已有日语字幕'
  return rangeLabel.value + ' · ' + available
})
const activeIndex = computed(() => findActiveCueIndex(subs.cues.value, subTime.value))
const activeCue = computed<Cue | null>(() => subs.cues.value[activeIndex.value] ?? null)
const frameBusy = ref(false)
const frameMessage = ref('')
const offerFrameLookup = computed(() => {
  if (processing.value && playerTask.value && !subs.files.value.length) {
    return !activeCue.value?.ja && (!currentRange.value || !subs.partial.value?.hasJapanese)
  }
  return !processing.value && !subs.cues.value.some(cue => cue.ja.trim())
})
const frameCue = ref<Cue | null>(null)
const overlay = ref<InstanceType<typeof StudyOverlay>>()
watch(popup, value => { if (!value) overlay.value?.clearSelection() })
let frameRevision = 0
function clearFrame() {
  frameRevision++
  frameCue.value = null
  frameMessage.value = ''
}
watch(videoUrl, clearFrame, { flush: 'sync' })
watch(offerFrameLookup, available => { if (!available) clearFrame() }, { flush: 'sync' })
async function lookupFrame() {
  const el = videoEl.value
  if (!api || !el || !offerFrameLookup.value || frameBusy.value || el.readyState < 2 || el.seeking) return
  el.pause()
  clearFrame()
  const revision = frameRevision
  const current = subtitleRequest()
  const time = el.currentTime
  const g = settings.maskGeometry
  frameBusy.value = true
  try {
    const ja = await api.video.frameText(videoUrl.value, time, [g.x, g.jaY, Math.min(1, g.x + g.w), Math.min(1, g.jaY + g.jaH)])
    if (!current() || revision !== frameRevision || !el.paused) return
    if (ja) {
      frameCue.value = { id: -1, start: time, end: time, ja, zh: activeCue.value?.zh || '', other: '' }
      panelOpen.value = false
    } else frameMessage.value = '这一帧没有识别到日文。可以暂停在有日文字幕的画面后重试。'
  } catch (e) {
    if (current() && revision === frameRevision) frameMessage.value = ipcMessage(e)
  } finally {
    frameBusy.value = false
  }
}

// ---------------------------------------------------------------- 文件

/** 网页版里 <video> 用的是临时对象地址，换视频、退出时要释放；桌面版用协议地址，不需要 */
let objectUrl = ''

/** 当前视频在磁盘上的路径（只有桌面版有），学习记录和“继续观看”用它认视频 */
let videoPath = ''
let pendingSeek = 0
let opening = 0
let loaded = false
let removed = new Set<string>()
let companionChoice: CompanionChoice | undefined
const companionNames = ref<string[]>([])
const checkedCompanions = ref<string[]>([])
const choosingCompanions = ref(false)

function resetCompanions(choice?: CompanionChoice) {
  companionChoice = choice
  companionNames.value = []
  checkedCompanions.value = []
  choosingCompanions.value = false
}

function confirmCompanions(skip = false) {
  if (!companionNames.value.length || processing.value) return
  void loadStudySubtitles(undefined, {
    options: [...companionNames.value],
    selected: skip ? [] : [...checkedCompanions.value],
  })
}

let position = 0
const series = ref<SeriesSettings>({ autoNext: false })
const individual = ref(false)
const layoutAdjusted = computed(() => individual.value || !!series.value.layout)
const seriesMessage = ref('')
let languages: Record<string, import('../types').LangSetting> = {}
let subtitleRevision = 0
watch([subs.cues, offset, processing], ([lines, shift, busy]) => {
  if (!api || !videoPath || !loaded || busy || subs.partial.value || !lines.length || subtitleChoice.value !== 'load') return
  void archiveEpisode(videoPath, lines, shift).catch(() => { notice.value = '本集字幕未能写入学习库' })
})

function subtitleRequest() {
  const url = videoUrl.value
  const revision = subtitleRevision
  return () => url === videoUrl.value && revision === subtitleRevision
}

// 取视频元素的实际播放时间，元数据未到时用已保存的断点。
function priorityTime() {
  const el = videoEl.value
  const time = el && el.currentSrc === videoUrl.value && el.readyState >= 1 ? el.currentTime : position
  return Math.max(0, time - offset.value)
}

let priorityTimer: ReturnType<typeof setTimeout> | undefined
let lastPriority = 0
function schedulePriority() {
  clearTimeout(priorityTimer)
  const task = playerTask.value
  const video = api?.video
  if (!video || !task || !processing.value || subs.files.value.length || subtitleChoice.value !== 'load') return
  const current = subtitleRequest()
  priorityTimer = setTimeout(() => {
    if (!current() || !processing.value || playerTask.value !== task || task.url !== videoUrl.value ||
      task.pending === 'delete' || subs.files.value.length || !props.active) return
    const time = priorityTime()
    lastPriority = time
    void video.prioritizeSubtitles(task.url, time).catch(() => {
      if (current() && processing.value && task.active) notice.value = '无法优先识别当前位置，后台将继续加载字幕'
    })
  }, 250)
}
watch(offset, schedulePriority)
watch(() => props.active, active => { if (active) schedulePriority() })
onBeforeUnmount(() => clearTimeout(priorityTimer))

function deletingSubtitles() {
  return subtitleTasks.some(task => task.path === videoPath && task.pending === 'delete')
}

function resultSource(result: PreparedSubtitles): SubtitleSource {
  if (result.source === 'embedded') return '内封字幕'
  if (result.source === 'ocr') return '画面识别 OCR'
  return '字幕缓存'
}

function emptyMessage(result: PreparedSubtitles) {
  if (result.emptyReason === 'bitmap') return '内封字幕是图片，暂时无法提取。可导入文字字幕。'
  if (result.emptyReason) return '画面中未识别到字幕。可调整识别区域或导入字幕。'
  return '本集没有可用的字幕，请重新提取或导入字幕。'
}

function markLoadedSubtitles() {
  retryAvailable.value = false
  if (!videoPath) return
  const pending = subtitleTasks.find(task => task.path === videoPath)
  if (pending?.pending || pending?.active || pending?.state === 'paused') return
  const task = pending ?? startSubtitleTask(videoPath, videoName.value, videoUrl.value)
  finishSubtitleTask(task, 'done', '字幕就绪 · ' + sources.value)
}

const stopDelete = onSubtitleTaskDeleted(async task => {
  const path = await props.resolvePath(task.path)
  if (task.url === videoUrl.value || videoPath.toLowerCase() === path.toLowerCase()) {
    subtitleRevision++
    clearFrame()
    playerTask.value = undefined
    processing.value = false
    subtitleChoice.value = 'ask'
    subtitleStatus.value = ''
    retryAvailable.value = false
    popup.value = null
    notice.value = ''
    resetCompanions()
    removed.clear()
    languages = {}
    subs.clearPartial()
    subs.edits.value = {}
    subs.ocrFixes.value = {}
    offset.value = 0
    subs.files.value = []
    subs.clearErrors()
    activity.startReading(videoPath, videoName.value)
  }
  await clearEpisodeSubtitles(path)
  await forgetCorpus(path)
})
onBeforeUnmount(stopDelete)

function episodeLayout() {
  const { maskGeometry, studyGeometry, coverEnabled } = settings
  return { maskGeometry, studyGeometry, coverEnabled, ...episodeSizes }
}

function restoreLayout(layout: EpisodeLayout | undefined, custom: boolean, fromFile = false) {
  const wasLoaded = loaded
  loaded = false
  resetSizes()
  settings.maskGeometry = { ...(layout?.maskGeometry ?? DEFAULT_GEOMETRY) }
  settings.studyGeometry = { ...(layout?.studyGeometry ?? DEFAULT_GEOMETRY) }
  settings.coverEnabled = layout?.coverEnabled ?? (subtitleChoice.value === 'mask' || props.defaults.coverEnabled)
  if (layout?.jaSize !== undefined) settings.jaSize = layout.jaSize
  if (layout?.zhSize !== undefined) settings.zhSize = layout.zhSize
  hasLayoutFile.value = fromFile
  individual.value = custom
  loaded = wasLoaded
}

function updateSeries(value: SeriesSettings, message: string) {
  if (!videoPath) return false
  try {
    writeSeries(videoPath, value)
    series.value = readSeries(videoPath)
    seriesMessage.value = message
    return true
  } catch {
    seriesMessage.value = '未能保存，请检查可用存储空间。'
    return false
  }
}

function useFolderLayout() {
  if (!series.value.layout) return
  restoreLayout(series.value.layout, false)
  saveEpisode()
  seriesMessage.value = '本集已跟随文件夹布局。'
}

function saveFolderLayout() {
  if (updateSeries({ ...series.value, layout: episodeLayout() }, '')) {
    useFolderLayout()
    seriesMessage.value = '已保存。其他单独调整过的剧集保留各自布局。'
  }
}

function clearFolderLayout() {
  if (updateSeries({ autoNext: series.value.autoNext }, '已取消共享，当前画面保留为本集布局。')) {
    individual.value = true
    saveEpisode()
  }
}

function toggleAutoNext(event: Event) {
  const box = event.target as HTMLInputElement
  if (!updateSeries({ ...series.value, autoNext: box.checked }, '')) box.checked = series.value.autoNext
  if (!series.value.autoNext) cancelNext()
}

function saveEpisode() {
  if (!videoPath || !loaded) return
  try {
    writeEpisode(videoPath, {
      subtitleChoice: subtitleChoice.value,
      offset: offset.value, position, hasLayout: hasLayoutFile.value,
      layout: individual.value ? episodeLayout() : undefined,
      removed: [...removed],
      companionChoice,
      cueEdits: subs.edits.value,
      ocrFixes: subs.ocrFixes.value,
      languages: { ...languages, ...Object.fromEntries(subs.files.value.map(f => [f.name.toLowerCase(), f.lang])) },
    })
  } catch {
    notice.value = '本集学习设置未能保存，请检查可用存储空间'
  }
}
watch(episodeLayout, () => {
  if (loaded) { individual.value = true; seriesMessage.value = ''; saveEpisode() }
}, { deep: true, flush: 'sync' })
watch([offset, () => subs.files.value.map(f => f.lang)], saveEpisode, { flush: 'sync' })

function applyVideo(url: string, name: string, isObjectUrl: boolean, path = '', seekTo = 0) {
  ab.clear()
  practice.stop()
  if (videoPath) saveProgress()
  saveEpisode()
  loaded = false
  pausedForCue = -1
  resetSizes()
  panelOpen.value = false
  subs.clearPartial()
  subs.edits.value = {}
  subs.ocrFixes.value = {}
  if (objectUrl) URL.revokeObjectURL(objectUrl)
  objectUrl = isObjectUrl ? url : ''
  videoUrl.value = url
  videoName.value = name
  videoPath = path
  pendingSeek = seekTo
  position = seekTo
  if (path) activity.touchRecent({ path, name })
  activity.startReading(path, name)
  player.error.value = ''
  popup.value = null
}

async function openDesktop(h: VideoHandle, request: number, autoplay = false) {
  await recoveredTasks
  if (!api || request !== opening || (autoplay && !props.active)) return
  const state = readEpisode(h.path)
  const recent = activity.recents.value.find(v => v.path === h.path)
  const saved = state.position ?? recent?.position ?? 0
  const finished = recent?.duration && saved >= recent.duration - 0.25
  applyVideo(h.url, h.name, false, h.path, autoplay && finished ? 0 : saved)
  subs.edits.value = state.cueEdits ?? {}
  subs.ocrFixes.value = state.ocrFixes ?? {}
  playerTask.value = undefined
  processing.value = false
  subtitleChoice.value = state.subtitleChoice === 'mask' ? 'mask' : 'ask'
  retryAvailable.value = false
  subtitleStatus.value = ''
  subs.files.value = []
  subs.clearErrors()
  notice.value = ''
  resetCompanions(state.companionChoice)
  removed = new Set(state.removed ?? [])
  languages = state.languages ?? {}
  offset.value = state.offset ?? 0
  series.value = readSeries(h.path)
  seriesMessage.value = ''
  restoreLayout(state.layout ?? series.value.layout, !!state.layout, !!state.layout && !!state.hasLayout)
  loaded = true
  if (autoplay) {
    // 字幕读取可能需要等待未完成的任务，播放只等待视频元素切换到新地址。
    void nextTick().then(async () => {
      const el = videoEl.value
      if (!el || !props.active || request !== opening || h.url !== videoUrl.value) return
      try { await el.play() }
      catch {
        if (props.active && request === opening && el.paused && !el.error) notice.value = '未能自动播放，请点击播放继续。'
      }
    })
  }
  if (state.subtitleChoice === 'mask' || deletingSubtitles()) return
  const current = subtitleRequest()
  try {
    const cached = await api.video.cached(h.url)
    if (!current() || request !== opening || subtitleChoice.value !== 'ask' || deletingSubtitles()) return
    const task = subtitleTasks.find(t => t.path === h.path)
    if (task && (task.active || task.state === 'paused')) {
      await loadStudySubtitles()
    } else if (cached?.files.length || task || state.subtitleChoice === 'load' || Object.keys(state.languages ?? {}).length) {
      await loadStudySubtitles({ cached })
    }
  } catch (error) {
    if (current() && request === opening && subtitleChoice.value === 'ask') {
      notice.value = '读取本集字幕缓存失败：' + ipcMessage(error)
      if (state.subtitleChoice === 'load') await loadStudySubtitles({ cached: null })
    }
  }
}

async function onlyMask() {
  if (!api || subtitleChoice.value !== 'ask') return
  subtitleChoice.value = 'mask'
  saveEpisode()
  const url = videoUrl.value
  const needLayout = !layoutAdjusted.value && !hasLayoutFile.value
  settings.coverEnabled = true
  if (!needLayout) return
  const geometry = JSON.stringify(settings.maskGeometry)
  try {
    const result = await api.video.companions(url, true)
    if (url !== videoUrl.value || subtitleChoice.value !== 'mask' || geometry !== JSON.stringify(settings.maskGeometry)) return
    for (const f of result.files) applyLayout(f.name, f.text)
    saveEpisode()
  } catch (e) {
    if (url === videoUrl.value) notice.value = '读取遮罩位置失败：' + ipcMessage(e)
  }
}

function reviewCachedOcr(result: PreparedSubtitles) {
  const video = api?.video
  const layout = result.files.find(f => /\.layout\.json$/i.test(f.name))
  if (!video || !layout) return
  const url = videoUrl.value
  const current = subtitleRequest()
  void subs.reviewOcr(layout.text, (start, region, end) => video.frameText(url, start, region, end),
    () => current() && !deletingSubtitles(), saveEpisode).catch(() => {
    // 复核失败时保留原字幕，不影响播放。
    if (current()) subtitleStatus.value = '字幕已加载，部分可疑台词未能复核'
  })
}

async function loadStudySubtitles(restore?: { cached: PreparedSubtitles | null }, pick?: CompanionChoice) {
  if (!api || !loaded || processing.value || (subtitleChoice.value === 'load' && !pick) || deletingSubtitles()) return
  subtitleChoice.value = 'load'
  saveEpisode()
  const url = videoUrl.value
  const current = subtitleRequest()
  processing.value = true
  subtitleStatus.value = '正在读取已有字幕'
  try {
    const choice = pick ?? companionChoice
    const companions = await api.video.companions(url, false, choice)
    if (!current()) return
    if (pick) {
      // 重选时先保留本集手动导入的文件，防止把两个不同版本叠在一起。
      subs.clearErrors()
      subs.files.value = subs.files.value.filter(file => file.source === '手动导入')
      if (companions.confirmed) {
        for (const name of pick.selected) removed.delete(name.toLowerCase())
      }
    }
    companionNames.value = companions.candidates ?? []
    companionChoice = companions.confirmed ? choice : undefined
    checkedCompanions.value = (companionChoice?.selected ?? []).filter(name => !removed.has(name.toLowerCase()))
    choosingCompanions.value = !!companionNames.value.length && !companions.confirmed
    saveEpisode()
    for (const f of companions.files) {
      if (/\.layout\.json$/i.test(f.name)) {
        if (!layoutAdjusted.value && !hasLayoutFile.value) applyLayout(f.name, f.text)
      }
      else if (!removed.has(f.name.toLowerCase())) subs.addText(f.name, f.text)
    }
    subs.errors.value.push(...companions.errors)
  } catch (e) {
    if (current()) {
      notice.value = '读取外挂字幕失败：' + ipcMessage(e)
      if (pick) {
        processing.value = false
        subtitleStatus.value = '读取失败，请重新选择字幕'
        return
      }
    }
  }
  try {
    if (!current()) return
    const files = await manualFiles(await props.resolvePath(videoPath))
    for (const file of files) {
      if (!current()) return
      if (!removed.has(file.name.toLowerCase())) await subs.addFile(file, current)
    }
  } catch {
    if (current()) notice.value = '无法读取已保存的手动字幕'
  }
  if (!current()) return
  if (choosingCompanions.value && !hasCues.value) {
    processing.value = false
    retryAvailable.value = false
    subtitleStatus.value = '请确认外挂字幕属于本集'
    if (props.active && (!restore || !panelOpen.value)) showSubtitlePanel()
    return
  }
  const cached = !hasCues.value && restore?.cached
  if (cached) {
    for (const file of cached.files) {
      if (file.name.toLowerCase().endsWith('.layout.json')) {
        if (!layoutAdjusted.value && !hasLayoutFile.value) applyLayout(file.name, file.text)
      } else if (!removed.has(file.name.toLowerCase())) subs.addText(file.name, file.text, resultSource(cached))
    }
  }
  for (const f of subs.files.value) f.lang = languages[f.name.toLowerCase()] ?? f.lang
  processing.value = false
  if (hasCues.value) {
    subtitleStatus.value = cached ? '已从缓存恢复字幕' : '字幕已加载'
    markLoadedSubtitles()
    if (cached) reviewCachedOcr(cached)
  } else if (restore) {
    const previous = subtitleTasks.find(t => t.path === videoPath)
    subtitleStatus.value = previous && (previous.state === 'failed' || previous.state === 'empty')
      ? previous.message : cached ? emptyMessage(cached) : '未找到可恢复的字幕'
    if (cached && !previous) {
      finishSubtitleTask(startSubtitleTask(videoPath, videoName.value, url), 'empty', subtitleStatus.value)
    }
    retryAvailable.value = true
  } else void prepareSubtitles(false)
}

async function archiveBackgroundSubtitles(task: SubtitleTask, result: PreparedSubtitles) {
  if (!subtitleTasks.includes(task) || task.pending === 'delete') return
  if (!result.files.length) {
    finishSubtitleTask(task, 'empty', emptyMessage(result))
    return
  }
  const background = useSubtitles()
  const state = readEpisode(task.path)
  background.edits.value = state.cueEdits ?? {}
  background.ocrFixes.value = state.ocrFixes ?? {}
  for (const f of result.files) {
    const name = f.name.toLowerCase()
    if (name.endsWith('.json') || state.removed?.includes(name)) continue
    background.addText(f.name, f.text, resultSource(result))
    const added = background.files.value.find(file => file.name === f.name)
    if (added && state.languages?.[name]) added.lang = state.languages[name]
  }
  if (!background.cues.value.length) {
    finishSubtitleTask(task, 'empty', emptyMessage(result))
    return
  }
  finishSubtitleTask(task, 'done', '字幕就绪 · ' + resultSource(result))
  try {
    await archiveEpisode(task.path, background.cues.value, state.offset ?? 0)
  } catch {
    task.error = '已保留字幕缓存，但未能写入学习库。请重新打开本集。'
  }
}

async function recoverSubtitleQueue() {
  const video = api?.video
  if (!video?.recoverSubtitles) return
  try {
    const { tasks, warning } = await video.recoverSubtitles()
    if (warning) dataNotice.value = [dataNotice.value, warning].filter(Boolean).join(' ')
    for (const item of tasks) {
      const task = startSubtitleTask(item.path, item.name, item.url, true)
      updateSubtitleTask(item.url, item.paused ? '已暂停' : '等待处理', item.percent)
      // Attach to each promise without waiting for paused jobs or opening a player.
      void video.prepare(item.url).then(async result => {
        if (task.url === item.url) await archiveBackgroundSubtitles(task, result)
      }).catch(error => {
        if (task.url === item.url) finishSubtitleTask(task, 'failed', '处理失败：' + ipcMessage(error))
      })
    }
  } catch {
    dataNotice.value = [dataNotice.value, '字幕队列恢复失败，请打开对应视频重试。'].filter(Boolean).join(' ')
  }
}
const recoveredTasks = recoverSubtitleQueue()

const retryRegions = computed<SubtitleRegions | null>(() => {
  const { x, w, jaY, jaH, zhY, zhH } = settings.maskGeometry
  if (jaY >= 1 || zhY >= 1 || x >= 1) return null
  const right = Math.min(1, x + w)
  return { ja: [x, jaY, right, Math.min(1, jaY + jaH)], zh: [x, zhY, right, Math.min(1, zhY + zhH)] }
})

function showSubtitlePanel() {
  libraryOpen.value = false
  popup.value = null
  tab.value = 'subs'
  panelOpen.value = true
}

function adjustRegions() {
  player.pause()
  tab.value = 'cover'
}

async function prepareSubtitles(retry: boolean, regions?: SubtitleRegions) {
  if (!api || !loaded || processing.value || subtitleChoice.value !== 'load') return
  if (regions) tab.value = 'subs'
  const url = videoUrl.value
  const current = subtitleRequest()
  const languages = readEpisode(videoPath).languages
  subs.clearPartial()
  processing.value = true
  retryAvailable.value = false
  subtitleStatus.value = '等待处理字幕'
  const task = startSubtitleTask(videoPath, videoName.value, url)
  playerTask.value = task
  const valid = () => task.url === url && subtitleTasks.includes(task) && task.pending !== 'delete'
  if (!valid()) { processing.value = false; return }
  try {
    lastPriority = priorityTime()
    const result = await api.video.prepare(url, retry, regions, lastPriority)
    if (!valid()) return
    if (!current()) {
      await archiveBackgroundSubtitles(task, result)
      return
    }
    // 临时台词由完整结果替换。用户中途导入了有效文件时保留手动选择。
    subs.clearPartial()
    if (subs.files.value.length) {
      finishSubtitleTask(task, 'done', '字幕就绪 · ' + sources.value)
      subtitleStatus.value = '已保留手动导入的字幕'
      return
    }
    for (const file of result.files) {
      const name = file.name.toLowerCase()
      if (name.endsWith('.layout.json')) {
        if (!layoutAdjusted.value && !hasLayoutFile.value) applyLayout(file.name, file.text)
      } else if (retry || !removed.has(name)) {
        if (retry) removed.delete(name)
        if (subs.addText(file.name, file.text, resultSource(result))) {
          const added = subs.files.value.find(f => f.name === file.name)
          if (added && languages?.[name]) added.lang = languages[name]
        }
      }
    }
    retryAvailable.value = !hasCues.value
    subtitleStatus.value = hasCues.value ? (result.cached ? '已从缓存恢复字幕' : result.message) : emptyMessage(result)
    if (hasCues.value) finishSubtitleTask(task, 'done', '字幕就绪 · ' + sources.value)
    else finishSubtitleTask(task, 'empty', subtitleStatus.value)
    saveEpisode()
    if (hasCues.value) reviewCachedOcr(result)
  } catch (e) {
    if (!valid()) return
    if (current()) subs.clearPartial()
    if (current() && subs.files.value.length) {
      finishSubtitleTask(task, 'done', '字幕就绪 · ' + sources.value)
      subtitleStatus.value = '已保留手动导入的字幕，后台提取失败：' + ipcMessage(e)
      return
    }
    finishSubtitleTask(task, 'failed', '处理失败：' + ipcMessage(e))
    if (!current()) return
    retryAvailable.value = true
    subtitleStatus.value = '字幕处理失败：' + ipcMessage(e)
  } finally {
    if (current()) processing.value = false
  }
}

async function setVideo(file: File) {
  if (api) return openPath(api.pathForFile(file))
  ++opening
  applyVideo(URL.createObjectURL(file), file.name, true)
  return true
}

async function addSubtitles(files: File[]) {
  if (deletingSubtitles()) return
  const current = subtitleRequest()
  subs.clearErrors()
  for (const f of files) {
    if (!current()) return
    if (!await subs.addFile(f, current) || !videoPath || !current()) continue
    subtitleChoice.value = 'load'
    subtitleStatus.value = '字幕已加载'
    removed.delete(f.name.toLowerCase())
    saveEpisode()
    markLoadedSubtitles()
    try {
      const path = await props.resolvePath(videoPath)
      if (current()) await storeManualFile(path, f)
    } catch {
      if (current()) notice.value = '字幕已载入，但未能保存供下次使用'
    }
  }
}

function removeSubtitle(id: number) {
  const file = subs.files.value.find(f => f.id === id)
  if (file) removed.add(file.name.toLowerCase())
  subs.removeFile(id)
  if (!processing.value) {
    if (hasCues.value) markLoadedSubtitles()
    else {
      subtitleStatus.value = '已移除本集字幕，可重新提取或导入字幕。'
      retryAvailable.value = true
      const task = subtitleTasks.find(t => t.path === videoPath)
      if (task?.state === 'done') finishSubtitleTask(task, 'empty', subtitleStatus.value)
    }
  }
  saveEpisode()
}

/**
 * 导入位置文件：遮罩和识别字幕都对准原字幕的位置，之后两边可以各自再调。
 * 不是位置文件的 json 会被忽略并提示，不会改动当前设置。
 */
async function importLayout(file: File) {
  const url = videoUrl.value
  const text = await file.text()
  if (url === videoUrl.value) {
    applyLayout(file.name, text)
    saveEpisode()
  }
}

function applyLayout(name: string, text: string) {
  const layout = parseLayoutJson(text)
  if (!layout) {
    notice.value = `${name} 不是识别工具生成的位置文件，已忽略。`
    return
  }
  const g = geometryFromLayout(layout)
  settings.maskGeometry = { ...g }
  settings.studyGeometry = { ...g }
  const sizes = suggestSizes(layout)
  settings.zhSize = Math.max(2, Math.min(sizes.zh, Math.round(sizes.ja * 8.5) / 10))
  settings.jaSize = sizes.ja
  hasLayoutFile.value = true
  notice.value = ''
}

async function handleFiles(files: File[]) {
  const video = files.find((f) => f.type.startsWith('video/') || VIDEO_EXT.test(f.name))
  const subFiles = files.filter((f) => SUB_EXT.test(f.name))
  const layoutFile = files.find((f) => /\.json$/i.test(f.name))
  if (video) {
    const request = opening + 1
    if (!await setVideo(video) || request !== opening) return
  }
  if (subFiles.length > 0) await addSubtitles(subFiles)
  if (layoutFile) await importLayout(layoutFile)
}

function onDrop(e: DragEvent) {
  e.preventDefault()
  dragging.value = false
  if (e.dataTransfer?.files) void handleFiles(Array.from(e.dataTransfer.files))
}

function onDragOver(e: DragEvent) {
  e.preventDefault()
  dragging.value = true
}

function onDragLeave(e: DragEvent) {
  // 只有离开窗口时才取消高亮
  if (e.relatedTarget === null) dragging.value = false
}

const videoInput = ref<HTMLInputElement | null>(null)
function onVideoInput(e: Event) {
  const el = e.target as HTMLInputElement
  const f = el.files?.[0]
  if (f) void setVideo(f)
  el.value = ''
}

// ------------------------------------------------------------ 交互

const dictionaries = useDictionaries()
onMounted(() => void dictionaries.refresh())

function openDictionaryPage() {
  popup.value = null
  tab.value = 'dict'
  panelOpen.value = true
}

function onLookup(info: LookupInfo) {
  practice.stop()
  const cue = frameCue.value || activeCue.value
  lookupId.value++
  const index = frameCue.value ? -1 : activeIndex.value
  const lines = (start: number, end: number) => subs.cues.value.slice(Math.max(0, start), end)
    .map(c => c.ja.trim().slice(0, 1000)).filter(Boolean)
  questionContext.value = cue?.ja.trim() ? {
    path: videoPath,
    cueStart: cue.start,
    current: cue.ja.trim().slice(0, 1000),
    before: index < 0 ? [] : lines(index - 2, index),
    after: index < 0 ? [] : lines(index + 1, index + 3),
  } : undefined
  const base = info.word === info.surface ? undefined : tk.tokenize(info.word)?.find(t => t.surface === info.word)
  clip.value = api && videoPath && cue && cue.end > cue.start ? {
    path: videoPath, cueStart: cue.start, start: Math.max(0, cue.start + offset.value),
    end: Math.max(0, cue.end + offset.value), ja: cue.ja, zh: cue.zh, surface: info.surface,
    word: info.word, reading: base?.reading ?? info.reading, kind: info.pos ? '单词' : '表达', meaning: '', learned: false,
  } : null
  activity.addWord(info.word)
  if (settings.pauseOnWordClick) player.pause()
  panelOpen.value = false
  popup.value = info
}

/** 拖动识别字幕：只改识别字幕的位置，不动遮罩 */
function moveStudy(dx: number, dy: number) {
  settings.studyGeometry = moveGeometry(settings.studyGeometry, dx, dy)
}

// 继续播放时自动收起词典弹窗
watch(player.paused, (p) => {
  if (!p) popup.value = null
})

function seekToCue(cue: Cue) {
  pausedForCue = -1
  seekPlayback(cue.start + offset.value)
}

function editCue(cue: Cue, ja: string, zh: string) {
  if (deletingSubtitles()) return
  subs.editCue(cue, ja, zh)
  popup.value = null
  saveEpisode()
}

function jumpRelative(dir: -1 | 1) {
  const cues = subs.cues.value
  if (cues.length === 0) return
  const t = subTime.value
  let idx: number
  if (dir === 1) {
    idx = cues.findIndex((c) => c.start > t + 0.05)
  } else {
    // 当前句已播放超过 0.5 秒时，“上一句”先回到当前句开头
    idx = findLastStartedIndex(cues, t - 0.5)
  }
  if (idx >= 0) seekToCue(cues[idx])
}

function replayCue() {
  const cues = subs.cues.value
  const idx = activeIndex.value >= 0 ? activeIndex.value : findLastStartedIndex(cues, subTime.value)
  if (idx >= 0) {
    seekToCue(cues[idx])
    player.play()
  }
}

function togglePractice(cue?: Cue) {
  const active = practiceSession.value
  if (active && (!cue || (cue.start === active.cueStart && cue.end === active.cueEnd))) return practice.stop()
  const cues = subs.cues.value
  const selected = cue ?? activeCue.value ?? cues[Math.max(0, findLastStartedIndex(cues, subTime.value))]
  if (!selected || !props.active || deletingSubtitles()) return
  ab.clear()
  cancelNext()
  popup.value = null
  panelOpen.value = false
  clearFrame()
  pausedForCue = selected.start
  practice.start(selected, offset.value, settings.practiceCount, settings.practiceGap)
}

function togglePlayback() {
  if (practiceSession.value?.phase === 'playing') return practice.stop()
  practice.stop()
  player.togglePlay()
}

function seekPlayback(time: number) {
  practice.stop()
  ab.seekedTo(time)
  player.seek(time)
}

function pauseForSelection() {
  practice.stop()
  player.pause()
}

// OCR 补扫会插入较早的句子，按时间判断原句是否仍存在。
watch(subs.cues, cues => {
  const current = practiceSession.value
  if (current && !cues.some(c => c.start === current.cueStart && c.end === current.cueEnd)) practice.stop()
})
watch(offset, practice.stop)
watch([libraryOpen, panelOpen, () => props.active], ([library, panel, active]) => {
  if (library || panel || !active) practice.stop()
}, { flush: 'sync' })

function syncFullscreen() {
  fullscreen.value = document.fullscreenElement === stageEl.value
}

function toggleFullscreen() {
  if (document.fullscreenElement) void document.exitFullscreen()
  else void stageEl.value?.requestFullscreen()
}

// 单句暂停：每一句结束前自动暂停一次
let pausedForCue = -1
watch(player.time, () => {
  if (ab.active.value) return ab.tick()
  if (practiceSession.value) return practice.tick()
  if (!hasCues.value || !settings.pauseAtCueEnd || player.paused.value) return
  const cue = activeCue.value
  if (!cue) return
  if (subTime.value >= cue.end - 0.08 && pausedForCue !== cue.start) {
    pausedForCue = cue.start
    player.pause()
  }
})

// ------------------------------------------------------------ 学习记录

function onMeta() {
  player.onLoadedMetadata()
  if (videoEl.value) videoEl.value.playbackRate = videoEl.value.defaultPlaybackRate
  if (pendingSeek > 0) player.seek(pendingSeek)
  pendingSeek = 0
  if (videoPath) activity.updateRecent(videoPath, { duration: player.duration.value })
}

/** 每秒钟：正在播放就记一秒观看时长 */
const watchTimer = setInterval(() => {
  if (!props.active || !videoUrl.value || player.paused.value) return
  activity.addWatch(1)
  // 连续播放时周期性向前移动优先窗口，避免每一帧都让识别器重新定位。
  if (processing.value && Math.abs(subTime.value - lastPriority) >= 30 && !videoEl.value?.seeking) schedulePriority()
}, 1000)

/** 经过一句字幕，就算“读过”这一句 */
watch(() => activeCue.value?.start, () => {
  const c = activeCue.value
  if (!c || player.paused.value) return
  activity.pushLine(c.ja, c.zh)
  activity.addChars((c.ja || c.zh).replace(/\s/g, '').length)
})

function saveProgress() {
  const v = videoEl.value
  if (!videoPath || !v || v.currentSrc !== videoUrl.value || v.readyState < 1) return
  position = v.currentTime
  activity.updateRecent(videoPath, { position, duration: player.duration.value })
  saveEpisode()
  captureThumb()
}

/** 截取当前画面作为封面。读不到画面（视频没加载、跨域限制）就保留旧封面 */
function captureThumb() {
  const v = videoEl.value
  if (!videoPath || !v || v.readyState < 2 || !v.videoWidth) return
  try {
    const c = document.createElement('canvas')
    function frame(width: number, quality: number) {
      c.width = width
      c.height = Math.max(1, Math.round(width * video.videoHeight / video.videoWidth))
      c.getContext('2d')!.drawImage(video, 0, 0, c.width, c.height)
      return c.toDataURL('image/jpeg', quality)
    }
    const video = v
    activity.updateRecent(videoPath, { thumb: frame(320, 0.7) })
    const scale = Math.min(1, 1440 / v.videoWidth, 900 / v.videoHeight)
    activity.updateCover(videoPath, frame(Math.max(1, Math.round(v.videoWidth * scale)), 0.82))
  } catch {
    // 画面被标记为跨域污染：不截图
  }
}

const progressTimer = setInterval(() => {
  if (props.active && !player.paused.value) saveProgress()
}, 15000)

watch(
  () => props.active,
  (on) => {
    if (on) return
    // 切到别的页面：记下进度、截图，并暂停，避免只听到声音
    saveProgress()
    libraryOpen.value = false
    player.pause()
    panelOpen.value = false
    popup.value = null
  },
)
watch(player.paused, (p) => {
  if (p) saveProgress()
})

const upcoming = ref<{ path: string; name: string }>()
const countdown = ref(5)
let nextTimer: ReturnType<typeof setInterval> | undefined
let nextRequest = 0
let autoOpening: number | undefined

function cancelNext() {
  nextRequest++
  clearInterval(nextTimer)
  upcoming.value = undefined
  if (autoOpening === opening) opening++
  autoOpening = undefined
}

function playNext() {
  const next = upcoming.value
  if (!next || !props.active || !series.value.autoNext || !videoEl.value?.ended) return cancelNext()
  cancelNext()
  const request = ++opening
  autoOpening = request
  void openPath(next.path, request, true).finally(() => {
    if (autoOpening === request) autoOpening = undefined
  })
}

async function onEnded() {
  // 等待标记 B 时保留片尾画面，方便将最后一段对话完整纳入循环。
  if (ab.ended()) return
  if (practiceSession.value) return practice.finishPass()
  const el = videoEl.value
  if (!api || !videoPath || !props.active || !series.value.autoNext || !el?.ended || el.currentSrc !== videoUrl.value) return
  if (panelOpen.value || libraryOpen.value || popup.value) return
  cancelNext()
  const ticket = nextRequest
  const source = videoUrl.value
  try {
    const { videos } = await api.library.list()
    if (ticket !== nextRequest || source !== videoUrl.value || !el.ended || !props.active) return
    const next = nextInFolder(videos, videoPath)
    if (!next) return
    upcoming.value = next
    countdown.value = 5
    nextTimer = setInterval(() => {
      if (--countdown.value <= 0) playNext()
    }, 1000)
  } catch (e) {
    if (ticket === nextRequest) notice.value = '未能读取下一集：' + ipcMessage(e)
  }
}

function onPlaybackChange() {
  clearFrame()
  cancelNext()
  schedulePriority()
}
watch(() => props.active, active => { if (!active) cancelNext() }, { flush: 'sync' })
watch([libraryOpen, panelOpen, popup], ([library, panel, word]) => { if (library || panel || word) cancelNext() })
onBeforeUnmount(cancelNext)

/** 从“继续观看”进入：同一个视频已经在播就直接回去，否则重新打开并跳到上次的位置 */
async function openPath(path: string, request = ++opening, autoplay = false): Promise<boolean> {
  if (!api) return false
  if (!autoplay) cancelNext()
  try {
    const resolved = await props.resolvePath(path)
    if (request !== opening) return false
    if (videoPath === resolved && videoUrl.value && !player.error.value) return true
    const h = await api.video.register(resolved)
    if (autoplay && (request !== opening || !props.active || !videoEl.value?.ended)) return false
    if (autoplay) autoOpening = undefined
    await openDesktop(h, request, autoplay)
    return request === opening
  } catch (e) {
    if (request === opening) notice.value = `无法打开这个视频：${ipcMessage(e)}。如果文件已移动，请到视频库重新定位。`
    return false
  }
}

async function selectEpisode(path: string) {
  if (await openPath(path)) libraryOpen.value = false
}

async function manageLibrary() {
  if (document.fullscreenElement) await document.exitFullscreen()
  emit('library')
}

function showCueList() {
  popup.value = null
  sideOpen.value = true
}

function renameVideo(from: string, to: string) {
  if (videoPath !== from) return
  cancelNext()
  if (clip.value?.path === from) clip.value.path = to
  if (questionContext.value?.path === from) questionContext.value.path = to
  videoPath = to
  series.value = readSeries(to)
  if (!individual.value) restoreLayout(series.value.layout, false)
  videoName.value = to.split(/[\\/]/).pop() ?? to
}
function pauseForHelp() {
  cancelNext()
  practice.stop()
  player.pause()
}

defineExpose({ openPath, renameVideo, showSubtitlePanel, pauseForHelp })

// ------------------------------------------------------------ 快捷键

/** 会把按键当文字输入的控件：文本框、下拉框（输入字母会跳到对应选项）。快捷键在这里让路 */
function isTextEntry(el: HTMLElement | null): boolean {
  if (!el) return false
  if (el.isContentEditable || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return true
  if (el.tagName !== 'INPUT') return false
  const type = (el as HTMLInputElement).type
  // 复选框、单选框、滑块、按钮不是打字的地方：点完它们之后，Tab / J / C 这些快捷键仍然要有效
  return !['checkbox', 'radio', 'range', 'button', 'submit', 'file', 'color'].includes(type)
}

/** 这些控件自己对空格、回车、方向键有含义（切换、调整数值），不能被播放器抢走 */
function isFormControl(el: HTMLElement | null): boolean {
  return !!el && ['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON'].includes(el.tagName)
}

function togglePanel() {
  panelOpen.value = !panelOpen.value
  if (panelOpen.value) popup.value = null
}

function onKeyDown(e: KeyboardEvent) {
  if (!props.active || (e.target instanceof Element && e.target.closest('dialog'))) return
  if (e.key === 'Escape' && practiceSession.value) {
    practice.stop()
    e.preventDefault()
    return
  }
  if (e.key === 'Escape' && upcoming.value) {
    cancelNext()
    e.preventDefault()
    return
  }
  if (e.key === 'Escape' && (popup.value || libraryOpen.value || panelOpen.value)) {
    if (libraryOpen.value) libraryOpen.value = false
    else if (popup.value) popup.value = null
    else panelOpen.value = false
    e.preventDefault()
    return
  }
  if (e.target instanceof Element && e.target.closest('.popup')) return
  if (e.target instanceof Element && e.target.closest('[data-cue-editor], .player-library')) return
  if (e.key === 'Escape' && (abStart.value !== undefined || abHint.value)) {
    ab.clear()
    e.preventDefault()
    return
  }
  if (e.key === 'Shift') {
    shiftDown.value = true
    return
  }
  if (e.ctrlKey || e.altKey || e.metaKey) return

  const target = e.target as HTMLElement | null
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key

  // Tab 是菜单的开关，焦点在复选框、滑块、按钮上时也要有效；只有在文本框里打字时才让路
  if (key === 'Tab') {
    if (isTextEntry(target)) return
    togglePanel()
    e.preventDefault()
    e.stopImmediatePropagation()
    return
  }
  if (isTextEntry(target)) return
  // 焦点在按钮、复选框、滑块上时，空格/回车/方向键属于它们自己
  if (isFormControl(target) && [' ', 'Enter', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(key)) return

  let handled = true
  switch (key) {
    case '[':
    case ']':
    case '【':
    case '】':
      if (!canMark.value) handled = false
      else if (!e.repeat) markLoop(key === '[' || key === '【' ? 'a' : 'b')
      break
    case ' ':
    case 'k':
      togglePlayback()
      break
    case 'ArrowLeft':
      seekPlayback(player.time.value - 5)
      break
    case 'ArrowRight':
      seekPlayback(player.time.value + 5)
      break
    case 'a':
      if (hasCues.value) jumpRelative(-1)
      else handled = false
      break
    case 'd':
      if (hasCues.value) jumpRelative(1)
      else handled = false
      break
    case 'r':
      if (hasCues.value) replayCue()
      else handled = false
      break
    case 'l':
      if (!hasCues.value) handled = false
      else if (!e.repeat) togglePractice()
      break
    case 'j':
      // 加载了字幕：切换识别字幕的日文行；没有字幕但开了遮挡：切换原字幕的日文行
      if (hasCues.value) settings.jaMode = nextMode(settings.jaMode)
      else if (settings.coverEnabled) settings.origJaMode = nextMode(settings.origJaMode)
      else handled = false
      break
    case 'c':
      if (hasCues.value) settings.zhMode = nextMode(settings.zhMode)
      else if (settings.coverEnabled) settings.origZhMode = nextMode(settings.origZhMode)
      else handled = false
      break
    case 'f':
      toggleFullscreen()
      break
    default:
      handled = false
  }
  // 阻止 <video> 自带的空格/方向键处理，避免重复触发；也阻止 Tab 把焦点移走
  if (handled) {
    e.preventDefault()
    e.stopImmediatePropagation()
  }
}

function onKeyUp(e: KeyboardEvent) {
  if (e.key === 'Shift') shiftDown.value = false
}

function onWindowBlur() {
  shiftDown.value = false
}

onMounted(() => {
  document.addEventListener('fullscreenchange', syncFullscreen)
  window.addEventListener('beforeunload', saveProgress, true)
  // capture 阶段：先于 <video> 控件处理
  window.addEventListener('keydown', onKeyDown, true)
  window.addEventListener('keyup', onKeyUp, true)
  window.addEventListener('blur', onWindowBlur)
})
onBeforeUnmount(() => {
  document.removeEventListener('fullscreenchange', syncFullscreen)
  window.removeEventListener('beforeunload', saveProgress, true)
  window.removeEventListener('keydown', onKeyDown, true)
  window.removeEventListener('keyup', onKeyUp, true)
  window.removeEventListener('blur', onWindowBlur)
  ro?.disconnect()
  clearInterval(watchTimer)
  clearInterval(progressTimer)
  saveProgress()
  if (objectUrl) URL.revokeObjectURL(objectUrl)
})

function measureVideoBox() {
  const el = boxEl.value
  if (!el) return
  const w = el.clientWidth, h = el.clientHeight
  // v-show 隐藏播放器时容器为 0×0，保留最后可见尺寸，避免返回时整行字号变成 0。
  if (!w || !h) return
  if (box.value.w !== w || box.value.h !== h) box.value = { w, h }
}

watch(boxEl, (el) => {
  ro?.disconnect()
  if (!el) return
  measureVideoBox()
  ro = new ResizeObserver(measureVideoBox)
  ro.observe(el)
}, { flush: 'post' })
// 查词、句子列表和切回学习页都会改变可用宽度，即使窗口本身没有缩放。
watch([showReader, showSentences], measureVideoBox, { flush: 'post' })
watch(() => props.active, active => {
  if (active) void nextTick(measureVideoBox)
})
</script>

<template>
  <div class="app" @dragover="onDragOver" @dragleave="onDragLeave" @drop="onDrop">
    <input v-if="!isDesktop" ref="videoInput" type="file" accept="video/*,.mkv" hidden @change="onVideoInput" />
    <div v-if="notice || subs.errors.value.length" class="errors" role="alert">
      <div v-if="notice">{{ notice }}</div>
      <div v-for="(m, i) in subs.errors.value" :key="i">⚠ {{ m }}</div>
    </div>

    <main ref="stageEl" class="main" :class="{ 'with-reader': showReader, 'with-side': showSentences }">
      <template v-if="isDesktop && active && libraryOpen">
        <button class="library-backdrop" aria-label="关闭选集" @click="libraryOpen = false"></button>
        <PlayerLibrary @open="selectEpisode" @collapse="libraryOpen = false" @manage="manageLibrary" />
      </template>
      <section class="stage">
        <div ref="boxEl" class="video-box">
          <header class="stage-tools" :class="{ quiet: !player.paused.value && !panelOpen }">
            <button v-if="isDesktop" class="library-open" type="button" :aria-expanded="libraryOpen" :title="videoName || '展开视频库'" @click="libraryOpen = true">
              <ListVideo :size="17" /><span>{{ videoName ? formatVideoTitle(videoName) : '选集' }}</span><ChevronDown :size="15" />
            </button>
            <button v-if="hasCues && !showSentences" type="button" class="side-open" title="展开句子列表" @click="showCueList">
              <Subtitles :size="17" />句子列表
            </button>
          </header>
          <video
            ref="videoEl"
            :aria-label="videoName || '视频'"
            :src="videoUrl || undefined"
            :crossorigin="isDesktop ? 'anonymous' : undefined"
            @click="togglePlayback"
            @dblclick="toggleFullscreen"
            @loadedmetadata="onMeta"
            @error="ab.clear(); practice.stop(); player.onError()"
            @seeking="ab.seekedTo(videoEl?.currentTime ?? 0); practice.onSeeking(); onPlaybackChange()"
            @seeked="practice.onSeeked(); schedulePriority()"
            @pause="practice.onPause"
            @timeupdate="ab.tick(); practice.tick()"
            @play="onPlaybackChange"
            @ended="onEnded"
          />
          <div v-if="abStart !== undefined || abHint" class="practice-status ab-status" role="status">
            <span v-if="abStart !== undefined">A {{ pointTime(abStart) }}</span>
            <span v-if="abEnd !== undefined">B {{ pointTime(abEnd) }}</span>
            <strong>{{ abHint || (abEnd === undefined ? '播放或拖动后设 B' : '循环中') }}</strong>
            <button type="button" aria-label="清除 AB 标记" title="清除标记 (Esc)" @click="ab.clear">清除</button>
          </div>
          <div v-if="practiceSession" class="practice-status" :data-phase="practiceSession.phase" role="status">
            <span>精听 {{ practiceSession.pass }} / {{ practiceSession.count }}</span>
            <strong v-if="practiceSession.phase === 'gap'">跟读 {{ practiceSession.remaining }} 秒</strong>
            <button type="button" aria-label="结束单句精听" title="结束精听 (Esc)" @click="practice.stop">结束</button>
          </div>
          <aside v-if="upcoming" class="next-episode" aria-label="下一集">
            <div>
              <small>{{ countdown }} 秒后播放下一集</small>
              <strong :title="upcoming.name">{{ formatVideoTitle(upcoming.name) }}</strong>
            </div>
            <button class="cancel-next" type="button" @click="cancelNext">取消</button>
            <button class="play-next" type="button" @click="playNext">立即播放</button>
          </aside>

          <!-- 原字幕遮罩：只受「遮挡原字幕」页的设置控制，和识别字幕无关 -->
          <HardSubMask
            :enabled="settings.coverEnabled"
            :geometry="settings.maskGeometry"
            :ja-mode="settings.origJaMode"
            :zh-mode="settings.origZhMode"
            :video-width="player.videoWidth.value"
            :video-height="player.videoHeight.value"
            :revealed="origRevealed"
            :reveal-on-hover="settings.origReveal"
            :adjusting="adjustingMask"
          />

          <!-- 识别字幕：导入字幕后出现，有自己的位置，可以拖动 -->
          <StudyOverlay
            ref="overlay"
            v-if="(frameCue || hasCues || adjustingStudy) && !adjustingMask"
            :cue="frameCue || activeCue"
            :settings="settings"
            :revealed="!!frameCue || studyRevealed"
            :tokenize="tk.tokenize"
            :box-width="box.w"
            :box-height="box.h"
            :video-width="player.videoWidth.value"
            :video-height="player.videoHeight.value"
            :adjusting="adjustingStudy"
            @lookup="onLookup"
            @selecting="pauseForSelection"
            @move="moveStudy"
          />

          <div v-if="!videoUrl" class="placeholder">
            <Film :size="36" :stroke-width="1.4" />
            <p class="big">拖入视频开始学习</p>
            <button v-if="isDesktop" type="button" @click="libraryOpen = true">从视频库选集</button>
            <button v-else type="button" @click="videoInput?.click()">选择视频</button>
          </div>
          <div v-if="player.error.value" class="video-error">{{ player.error.value }}</div>

          <!-- Tab 呼出的菜单。放在视频容器里，全屏时也能看到 -->
          <div v-if="panelOpen" class="float" @mousedown.stop>
            <SettingsPanel
              :episode="!!videoPath"
              :has-custom-sizes="episodeSizes.jaSize !== undefined || episodeSizes.zhSize !== undefined"
              @reset-sizes="resetSizes"
              v-model:tab="tab"
              v-model:offset="offset"
              v-model:side-open="sideOpen"
              :settings="settings"
              :has-layout-file="hasLayoutFile"
              :files="subs.infos.value"
              :cue-count="subs.cues.value.length"
              :tokenizer-status="tk.status.value"
              :tokenizer-error="tk.error.value"
              @close="panelOpen = false"
              @add-subtitles="addSubtitles"
              @remove-subtitle="removeSubtitle"
              @set-lang="subs.setLang"
              @import-layout="importLayout"
            >
              <template #series>
                <section v-if="videoUrl && videoPath" class="series-options">
                  <h3>当前文件夹</h3>
                  <label><input type="checkbox" class="auto-next" :checked="series.autoNext" @change="toggleAutoNext" />自动播放下一集</label>
                  <p>按视频库顺序播放同一文件夹中的视频。片尾倒计时 5 秒，可随时取消。</p>
                  <h3>遮罩与字幕布局 <small>{{ individual ? '本集单独设置' : series.layout ? '跟随文件夹' : '默认布局' }}</small></h3>
                  <p>共享遮罩开关、遮罩和字幕位置、单独调整的字号。每集的进度、字幕加载选择和时间偏移独立保存。</p>
                  <button type="button" class="save-folder-layout" @click="saveFolderLayout">{{ series.layout ? '用本集更新文件夹布局' : '设为文件夹默认布局' }}</button>
                  <button v-if="series.layout && individual" type="button" class="use-folder-layout" @click="useFolderLayout">恢复跟随文件夹</button>
                  <button v-if="series.layout" type="button" class="clear-folder-layout" @click="clearFolderLayout">取消共享</button>
                  <p v-if="seriesMessage" role="status">{{ seriesMessage }}</p>
                </section>
                <p v-else>打开本地视频后，可设置当前文件夹的连播和字幕布局。</p>
              </template>
              <template v-if="retryAvailable && !processing" #region-retry>
                <div class="region-retry">
                  <span>让两个黄框分别对准中、日文字幕，再识别整集。</span>
                  <button type="button" :disabled="!retryRegions" @click="retryRegions && prepareSubtitles(true, retryRegions)">按当前区域识别</button>
                  <span v-if="!retryRegions">请将两个框移到画面内。</span>
                </div>
              </template>
              <template #subtitle-actions="{ chooseFile }">
                <div v-if="isDesktop && videoUrl" class="subtitle-actions">
                  <button v-if="offerFrameLookup" type="button" :disabled="frameBusy || !player.videoWidth.value" @click="lookupFrame">{{ frameBusy ? '正在识别…' : '识别当前帧日文' }}</button>
                  <span v-if="offerFrameLookup && frameMessage" role="status">{{ frameMessage }}</span>
                  <button v-if="subtitleChoice !== 'load'" @click="loadStudySubtitles()">加载查词字幕</button>
                  <button v-if="subtitleChoice === 'ask'" @click="onlyMask">只用遮罩</button>
                  <span v-if="subtitleChoice === 'mask'" class="subtitle-status">已选择只用遮罩</span>
                  <section v-if="companionNames.length && choosingCompanions" class="companion-picker" aria-label="选择本集字幕">
                    <strong>选择本集字幕</strong>
                    <span class="companion-video">{{ videoName }}</span>
                    <p>可同时选中日文和中文。每种语言建议只选一份。</p>
                    <div class="companion-list">
                      <label v-for="name in companionNames" :key="name">
                        <input v-model="checkedCompanions" type="checkbox" :disabled="processing" :value="name" />
                        <span>{{ name }}</span>
                      </label>
                    </div>
                    <div class="companion-buttons">
                      <button type="button" class="apply-companions" :disabled="processing || !checkedCompanions.length" @click="confirmCompanions()">加载所选字幕</button>
                      <button type="button" :disabled="processing" @click="confirmCompanions(true)">{{ subs.files.value.some(f => f.source === '手动导入') ? '仅用手动字幕' : '跳过并自动提取' }}</button>
                    </div>
                  </section>
                  <button v-else-if="companionNames.length && !processing" class="reselect-companions" type="button" @click="choosingCompanions = true">重选外挂字幕</button>
                  <span v-if="shownStatus" class="subtitle-status" :class="{ attention: retryAvailable }" role="status">{{ shownStatus }}<template v-if="processing && shownPercent !== undefined"> · {{ shownPercent }}%</template></span>
                  <span v-if="sources && hasCues" class="subtitle-source">{{ sources }} · {{ subs.cues.value.length }} 句</span>
                  <span v-if="partialStatus" class="subtitle-partial">{{ partialStatus }}</span>
                  <span v-if="processing && playerTask?.eta" class="subtitle-eta">{{ playerTask.eta }}</span>
                  <progress v-if="processing && (playerTask?.state !== 'paused' || shownPercent !== undefined)" max="100" :value="shownPercent" aria-label="字幕加载进度" />
                  <template v-if="retryAvailable && !processing">
                    <button type="button" @click="prepareSubtitles(true)">重试提取字幕</button>
                    <button type="button" @click="adjustRegions">调整识别区域</button>
                    <button type="button" @click="chooseFile">导入字幕</button>
                  </template>
                </div>
                <button v-if="!isDesktop && videoUrl" type="button" @click="videoInput?.click()">选择视频文件</button>
              </template>
            </SettingsPanel>
          </div>

        </div>

        <PlayerBar
          :time="player.time.value"
          :duration="player.duration.value"
          :paused="player.paused.value"
          :panel-open="panelOpen"
          :has-cues="hasCues"
          :can-mark="canMark"
          :ab-start="abStart"
          :ab-end="abEnd"
          @ab="markLoop()"
          :practicing="!!practiceSession"
          :practice-label="practiceSession ? '停止精听 (L)' : '单句精听 (L) · ' + settings.practiceCount + ' 遍 · 间隔 ' + settings.practiceGap + ' 秒'"
          @practice="togglePractice()"
          :subtitle-hint="subtitleHint"
          :subtitle-ranges="scanned"
          @subtitles="showSubtitlePanel"
          :fullscreen="fullscreen"
          @jump="jumpRelative"
          @replay="replayCue"
          @fullscreen="toggleFullscreen"
          @settings="togglePanel"
          @toggle="togglePlayback"
          @seek="seekPlayback"
          @volume="player.setVolume"
          @rate="player.setRate"
        />
      </section>

      <WordPopup v-if="popup" :key="lookupId" :docked="isDesktop" :info="popup" :clip="clip" :context="questionContext"
        @pause="player.pause" @close="popup = null" @open-dictionaries="openDictionaryPage" />
      <aside v-if="hasCues && sideOpen" v-show="showSentences" class="side">
        <div class="side-head">
          <span>句子列表</span>
          <button title="收起侧边栏" aria-label="收起句子列表" @click="sideOpen = false"><PanelRightClose :size="17" /></button>
        </div>
        <CueList
          :practice-start="practiceSession?.cueStart"
          @practice="togglePractice"
          :video-path="api ? videoPath : undefined"
          :offset="offset"
          :key="videoUrl"
          :cues="subs.cues.value"
          :active-index="activeIndex"
          :settings="settings"
          :revealed="studyRevealed"
          @seek="seekToCue"
          @edit="editCue"
        />
      </aside>
    </main>

    <div v-if="dragging" class="drop-mask">松开鼠标导入文件</div>
  </div>
</template>

<style scoped>
.app {
  height: 100%;
  display: flex;
  flex-direction: column;
}
.next-episode {
  position:absolute; z-index:35; right:16px; bottom:16px; max-width:calc(100% - 32px);
  display:flex; gap:10px; align-items:center; padding:12px 14px;
  color:var(--text); background:var(--popup-bg); border:1px solid var(--border);
  border-radius:12px; box-shadow:0 6px 25px #0003;
}
.next-episode div { display:grid; gap:4px; min-width:0; margin-right:12px; }
.next-episode strong { max-width:32ch; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; font-size:14px; }
.next-episode small { color:var(--muted); font-variant-numeric:tabular-nums; }
.next-episode button { flex:none; cursor:pointer; padding:8px 12px; border:0; border-radius:7px; background:var(--btn-bg); color:var(--text); }
.next-episode .play-next { background:var(--accent); color:var(--on-accent); }
.next-episode button:hover { filter:brightness(1.12); }
.series-options h3 { display:flex; align-items:center; justify-content:space-between; margin:0 0 12px; font-size:14px; }
.series-options p + h3 { border-top:1px solid var(--border-soft); padding-top:14px; }
.series-options small,.series-options [role="status"] { color:var(--signal); }
.series-options label { display:flex; align-items:center; gap:8px; cursor:pointer; }
.series-options input { accent-color:var(--accent); margin:0; }
.series-options p { line-height:1.65; margin:6px 0 14px; font-size:12px; color:var(--muted); }
.series-options button { margin:0 6px 6px 0; padding:7px 10px; background:var(--btn-bg); color:var(--text); border:1px solid var(--border); border-radius:7px; font:inherit; cursor:pointer; }
.series-options button:hover { border-color:var(--signal); }
.series-options .save-folder-layout { color:var(--on-accent); background:var(--accent); }
.companion-picker {
  flex: 1 0 100%;
  min-width: 0;
  box-sizing: border-box;
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 12px;
  background: var(--bar-bg);
  font-size: 13px;
  overflow-wrap: anywhere;
}
.companion-video { display:block; margin:5px 0; font-weight:500; color:var(--accent); }
.companion-picker p { margin:0 0 8px; font-size:12px; color:var(--muted); line-height:1.5; }
.companion-list { overflow-y:auto; max-height:170px; scrollbar-width:thin; }
.companion-list label { display:flex; align-items:flex-start; gap:7px; padding:7px; border-radius:6px; cursor:pointer; }
.companion-list label:hover { background:var(--hover-bg); }
.companion-list label:has(:checked) { background:var(--active-bg); }
.companion-list input { accent-color:var(--accent); margin:3px 0 0; flex:none; }
.companion-list span { flex:1; min-width:0; line-height:1.45; }
.companion-buttons { display:flex; gap:6px; flex-wrap:wrap; margin-top:10px; }
.subtitle-actions .apply-companions:enabled { color:var(--on-accent); background:var(--accent); border-color:var(--accent); }
.companion-buttons button:disabled { opacity:.55; cursor:default; }
.subtitle-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding-bottom: 10px;
  margin-bottom: 12px;
  border-bottom: 1px solid var(--border);
}
.subtitle-actions button,.placeholder button {
  padding: 5px 12px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--btn-bg);
  color: var(--text);
  cursor: pointer;
  font-size: 13px;
}
.subtitle-status,.subtitle-eta,.region-retry {
  color: var(--muted);
  font-size: 13px;
  line-height:1.6;
  overflow-wrap:anywhere;
}
.subtitle-status.attention { flex-basis:100%; color:var(--warning); }
.subtitle-source,.subtitle-partial { color:var(--signal); background:var(--active-bg); font-size:12px; border-radius:6px; padding:4px 8px; }
.subtitle-partial { display: inline-flex; align-items: center; gap: 6px; font-variant-numeric: tabular-nums; }
.subtitle-partial::before { content: ''; width: 12px; height: 3px; flex: none; background: var(--subtitle-buffer); border-radius: 3px; }
.subtitle-eta { font-variant-numeric:tabular-nums; }
.region-retry { display:grid; gap:6px; padding:10px; border-radius:8px; background:var(--active-bg); }
.region-retry button { justify-self:start; }
.subtitle-actions progress { width: 100%; height: 4px; accent-color: var(--accent); }
.subtitle-actions button:hover,.placeholder button:hover {
  background: var(--btn-hover);
}
.errors {
  padding: 8px 16px;
  background: var(--danger-bg);
  color: var(--danger);
  font-size: 13px;
}
.main {
  --video-surround: #000;
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  background: var(--video-surround);
  overflow: hidden;
}
:root[data-theme="light"] .main { --video-surround: var(--bg); }
.main:fullscreen { width: 100%; height: 100%; }
.library-backdrop {
  position: absolute;
  z-index: 55;
  inset: 0;
  background: #0005;
  border: 0;
}
.player-library {
  position: absolute;
  z-index: 56;
  inset: 0 auto 0 0;
  width: min(300px, 88%);
  box-shadow: 6px 0 20px #0004;
}
.stage {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  background: var(--video-surround);
}
.video-box {
  position: relative;
  flex: 1;
  min-height: 0;
  background: var(--video-surround);
}
.practice-status {
  position:absolute;
  z-index:4;
  top:60px;
  left:50%;
  transform:translateX(-50%);
  display:flex;
  align-items:center;
  gap:12px;
  padding:5px 6px 5px 14px;
  border:1px solid #ffffff29;
  border-radius:20px;
  background:#151820e6;
  color:#fff;
  font-size:13px;
  font-variant-numeric:tabular-nums;
  white-space:nowrap;
}
.practice-status strong { color:#7de9cf; font-weight:600; }
.ab-status { max-width:calc(100% - 24px); flex-wrap:wrap; justify-content:center; gap:5px 10px; }
.ab-status strong { color:#ffcb71; white-space:normal; }
.practice-status button {
  padding:4px 10px; background:#ffffff20; color:inherit; border:0; border-radius:16px; cursor:pointer;
}
.practice-status button:hover { background:#ffffff40; }
video {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
  background: var(--video-surround);
}
.placeholder {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  color: var(--muted);
  padding: 20px;
  gap: 12px;
  background: var(--bg);
}
.placeholder .big {
  font-size: 22px;
  color: var(--text);
  margin: 0 0 6px;
}
:root[data-theme="light"] .placeholder { background:var(--panel-bg); }
:root[data-theme="light"] .placeholder > svg { color:var(--accent); }
:root[data-theme="light"] .placeholder button {
  background:var(--accent);
  color:var(--on-accent);
  border:0;
  padding:9px 16px;
  font-size:14px;
  font-weight:600;
}
.placeholder p {
  margin: 4px 0;
}
.video-error {
  position: absolute;
  left: 16px;
  right: 16px;
  top: 60px;
  padding: 10px 14px;
  border-radius: 8px;
  background: var(--danger-bg);
  color: var(--danger);
  font-size: 13px;
}
.float {
  position: absolute;
  top: 12px;
  right: 12px;
  max-height: calc(100% - 24px);
  width: min(380px, calc(100% - 24px));
  pointer-events: none;
  z-index: 30;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
}
.float :deep(.capsule),.float :deep(.panel) { pointer-events: auto; }
.side {
  width: clamp(240px, 26%, 360px);
  display: flex;
  flex-direction: column;
  min-height: 0;
  border-left: 1px solid var(--border);
  background: var(--bg);
}
.side-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 12px;
  border-bottom: 1px solid var(--border);
  font-size: 13px;
  color: var(--muted);
}
:root[data-theme="light"] .side { background:var(--panel-bg); border-color:var(--border-soft); }
:root[data-theme="light"] .side-head { color:var(--text); border-color:var(--border-soft); font-weight:600; }
.side-head button {
  border: none;
  background: none;
  color: var(--muted);
  cursor: pointer;
  font-size: 12px;
}
.side > :last-child {
  flex: 1;
  min-height: 0;
}
.stage-tools {
  position: absolute;
  z-index: 5;
  inset: 0 0 auto;
  display: flex;
  align-items: start;
  gap: 8px;
  padding: 14px 16px 24px;
  pointer-events: none;
  transition: opacity .18s;
  background: linear-gradient(#0007,transparent);
}
.stage-tools button {
  display: flex;
  gap: 8px;
  align-items: center;
  height: 34px;
  padding: 0 11px;
  border: 1px solid #ffffff20;
  border-radius: 7px;
  color: #fafafa;
  background: #111217a8;
  cursor: pointer;
  pointer-events: auto;
  font-size: 13px;
  white-space: nowrap;
  font-weight: 500;
}
.stage-tools button:hover { background: #27282c; }
:root[data-theme="light"] .stage-tools { background:none; }
:root[data-theme="light"] .stage-tools button {
  background:color-mix(in srgb, var(--panel-bg) 94%, transparent);
  color:var(--text);
  border-color:var(--border-soft);
  box-shadow:0 1px 4px #12162312;
}
:root[data-theme="light"] .stage-tools button:hover { background:var(--active-bg); color:var(--signal); }
.stage-tools.quiet:not(:focus-within) { opacity: 0; }
.video-box:hover .stage-tools.quiet { opacity: 1; }
.library-open { min-width: 0; }
.library-open span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.library-open svg { flex: none; }
.side-open { margin-inline-start: auto; flex: none; }
.side-head button { display:grid; place-items:center; width:28px; height:28px; }
.side-head button:hover { background: var(--hover-bg); color:var(--text); }
@media (max-width: 780px) {
  .main.with-reader, .main.with-side { flex-direction: column; }
  .side { width: 100%; height: 43%; border-left: none; border-top: 1px solid var(--border); }
  .stage-tools { padding: 8px 10px 16px; }
}
@media (max-height: 480px) and (max-width: 780px) {
  .main.with-reader, .main.with-side { flex-direction: row; }
  .side { height: 100%; width: 42%; }
}
.drop-mask {
  position: fixed;
  inset: 0;
  z-index: 100;
  display: flex;
  align-items: center;
  justify-content: center;
  background: color-mix(in srgb, var(--accent) 20%, transparent);
  border: 3px dashed var(--accent);
  font-size: 26px;
  pointer-events: none;
}
</style>
