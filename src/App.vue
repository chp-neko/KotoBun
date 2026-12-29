<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Bookmark, BookOpen, CircleHelp, Clapperboard, History, House, Moon, Play, Search, Settings, Sun } from 'lucide-vue-next'
import { formatVideoTitle } from './lib/format'
import HelpCenter from './components/HelpCenter.vue'
import BrandMark from './components/BrandMark.vue'
import PlayerView from './views/PlayerView.vue'
import OnlineStudy from './views/OnlineStudy.vue'
import { videoLink } from '../electron/shared/bilibili'
import HomeView from './views/HomeView.vue'
import LibraryView from './views/LibraryView.vue'
import HistoryView from './views/HistoryView.vue'
import SettingsView from './views/SettingsView.vue'
import LearningLibrary from './views/LearningLibrary.vue'
import type { ReviewMode } from './lib/review'
import ReviewView from './views/ReviewView.vue'
import DictionarySearch from './components/DictionarySearch.vue'
import { appTheme } from './composables/useTheme'
import { useSettings } from './composables/useSettings'
import SelectionLookup from './components/SelectionLookup.vue'
import { renameCorpus } from './lib/subtitleCorpus'
import { api, isDesktop } from './lib/desktop'
import { renameEpisode } from './lib/episode'
import { renameConversations } from './lib/sentenceHistory'
import { moveSeriesFolder } from './lib/series'
import { clips, renameClips } from './lib/studyBook'
import { flushActivity, nowReading, useActivity, type RecentVideo } from './composables/useActivity'
import type { RelinkPlan } from '../electron/shared/ipc'
import { subtitleTasks } from './composables/useSubtitleTasks'
import { dataNotice, dataError } from './lib/learningData'
import UpdateNotice from './components/UpdateNotice.vue'
import { initUpdates, available, offer, inBackground } from './composables/useUpdates'
type SettingsSection = 'updates' | 'dictionaries'
const settingsSection = ref<SettingsSection>()
function openSettings(section: SettingsSection) {
  if (section === 'updates') offer.value = false
  settingsSection.value = section
  view.value = 'settings'
}

type ViewId = 'home' | 'library' | 'grammar' | 'words' | 'review' | 'search' | 'history' | 'study' | 'settings'

const NAV = [
  { id: 'home', label: '首页', icon: House },
  { id: 'library', label: '视频库', icon: Clapperboard },
  { id: 'grammar', label: '语法库', icon: BookOpen },
  { id: 'words', label: '生词库', icon: Bookmark },
  { id: 'search', label: '検索', icon: Search },
] as const

const view = ref<ViewId>('home')
const reviewMode = ref<ReviewMode>('mixed')
function openReview(mode: ReviewMode) {
  reviewMode.value = mode
  view.value = 'review'
}
watch(view, value => { if (value !== 'settings') settingsSection.value = undefined })
const themeLabel = computed(() => appTheme.value === 'light' ? '切换到深色模式' : '切换到浅色模式')
watch(appTheme, theme => {
  document.documentElement.dataset.theme = theme
  void api?.app?.setTheme?.(theme).catch(() => console.warn('窗口配色未能同步'))
}, { immediate: true, flush: 'sync' })
const player = ref<InstanceType<typeof PlayerView> | null>(null)
const help = ref<InstanceType<typeof HelpCenter>>()
function showHelp() {
  if (view.value === 'study' && !online.value) player.value?.pauseForHelp()
  help.value?.open()
}
const library = ref<InstanceType<typeof LibraryView> | null>(null)
const activity = useActivity()
const settings = useSettings()
const online = ref<ReturnType<typeof videoLink> | null>(null)

async function moveRecords(renames: RelinkPlan['changes']) {
  for (const { from, to } of renames) {
    await renameEpisode(from, to)
    await renameCorpus(from, to)
    await renameClips(from, to)
    const name = to.split(/[\\/]/).pop() || to
    await renameConversations(from, to).catch(() => { dataNotice.value = '视频位置已更新，部分问答记录未能迁移。' })
    player.value?.renameVideo(from, to)
    activity.renameVideo(from, to, name)
    for (const task of subtitleTasks) {
      if (task.path === from) Object.assign(task, { path: to, name })
    }
  }
}

async function commitRelink(plan: RelinkPlan) {
  if (!api || dataError.value) throw Error(dataError.value || '请在桌面版操作')
  await syncing?.result
  const result = await api.library.commitRelink(plan.id)
  try {
    if (plan.folder) moveSeriesFolder(plan.from, plan.to)
    await moveRecords(plan.changes)
    flushActivity()
  } catch {
    dataNotice.value = '视频库位置已更新，部分记录尚未同步。请检查存储空间后重新打开应用。'
    throw Error(dataNotice.value)
  }
  return result
}

async function applyRenames(paths: Set<string>) {
  const changes = new Map<string, string>()
  if (!api) return changes
  const list = [...paths].filter(path => !path.startsWith('https://'))
  for (let i = 0; i < list.length; i += 512) {
    const renames = await api.video.resolveRenames(list.slice(i, i + 512))
    await moveRecords(renames)
    for (const { from, to } of renames) changes.set(from, to)
  }
  return changes
}

// 启动、切页和打开视频有时会同时触发，共用同一次扫描和记录迁移。
let syncing: { paths: Set<string>; result: Promise<Map<string, string>> } | undefined
async function resolvePath(path = ''): Promise<string> {
  for (;;) {
    if (!syncing) {
      const paths = new Set([...activity.recents.value.map(r => r.path), ...subtitleTasks.map(t => t.path), ...clips.value.map(c => c.path)])
      if (path) paths.add(path)
      if (nowReading.path) paths.add(nowReading.path)
      syncing = { paths, result: applyRenames(paths).finally(() => { syncing = undefined }) }
    }
    const current = syncing
    const changes = await current.result
    if (!path || current.paths.has(path)) return changes.get(path) ?? path
  }
}

function syncTitles() {
  if (isDesktop && !document.hidden) void resolvePath().catch(e => console.warn('同步视频文件名失败', e))
}
function onFocus() {
  syncTitles()
  void library.value?.refresh()
}
let refreshTimer: ReturnType<typeof setInterval>
onMounted(() => {
  if (!isDesktop) return
  void initUpdates()
  syncTitles()
  window.addEventListener('focus', onFocus)
  document.addEventListener('visibilitychange', syncTitles)
  refreshTimer = setInterval(() => {
    if (view.value === 'home' || view.value === 'history') syncTitles()
  }, 30_000)
})
watch(view, syncTitles)
onBeforeUnmount(() => {
  clearInterval(refreshTimer)
  window.removeEventListener('focus', onFocus)
  document.removeEventListener('visibilitychange', syncTitles)
})

async function resume(v: RecentVideo) {
  await openVideo(v.path)
}

async function openVideo(path: string, reviewSubtitles = false) {
  if (path.startsWith('https://')) {
    const video = videoLink(path)
    online.value = video
    view.value = 'study'
    activity.touchRecent({ path: video.url, name: video.key })
    activity.startReading(video.url, video.key)
    return
  }
  online.value = null
  view.value = 'study'
  await nextTick()
  if (await player.value?.openPath(path) && reviewSubtitles) player.value?.showSubtitlePanel()
}
</script>

<template>
  <div class="shell">
    <div v-if="dataError || dataNotice" class="learning-notice" :role="dataError ? 'alert' : 'status'">
      {{ dataError || dataNotice }}
      <button v-if="!dataError" aria-label="关闭提示" @click="dataNotice = ''">×</button>
    </div>
    <nav class="nav" :class="{ desktop: isDesktop }" aria-label="主导航">
      <BrandMark />
      <div class="nav-links">
        <button v-for="n in NAV" :key="n.id" :aria-current="view === n.id ? 'page' : undefined"
          @click="view = n.id">
          <component :is="n.icon" :size="17" aria-hidden="true" />{{ n.label }}
        </button>
      </div>
      <div class="nav-tools">
        <button class="study-link" :aria-current="view === 'study' ? 'page' : undefined"
          :aria-label="nowReading.name ? '返回学习 ' + nowReading.name : '学习'" :title="nowReading.name || '学习'" @click="view = 'study'">
          <Play :size="15" fill="currentColor" aria-hidden="true" />
          <span>{{ nowReading.name && view !== 'study' ? formatVideoTitle(nowReading.name) : '学习' }}</span>
        </button>
        <button class="icon-action theme-switch" :title="themeLabel" :aria-label="themeLabel"
          @click="appTheme = appTheme === 'light' ? 'dark' : 'light'">
          <component :is="appTheme === 'light' ? Moon : Sun" :size="18" aria-hidden="true" />
        </button>
        <button class="icon-action" title="观看历史" aria-label="观看历史" :aria-current="view === 'history' ? 'page' : undefined" @click="view = 'history'">
          <History :size="19" aria-hidden="true" />
        </button>
        <button class="icon-action help-link" title="帮助" aria-label="帮助" aria-haspopup="dialog" @click="showHelp">
          <CircleHelp :size="19" aria-hidden="true" /><span>帮助</span>
        </button>
        <button class="icon-action" title="设置" aria-label="设置" :aria-current="view === 'settings' ? 'page' : undefined" @click="view = 'settings'">
          <Settings :size="19" aria-hidden="true" />
        </button>
      </div>
    </nav>

    <main class="content">
      <UpdateNotice v-if="view === 'home' && offer && available && !inBackground" :release="available" />
      <div v-show="view === 'study' && !online" class="fill"><PlayerView ref="player" :defaults="settings" :active="view === 'study' && !online" :resolve-path="resolvePath" @library="view = 'library'" /></div>
      <OnlineStudy v-if="view === 'study' && online" :key="online.key" :source="online" @library="view = 'library'" @dictionaries="openSettings('dictionaries')" />
      <div v-if="view !== 'study'" class="scroll">
        <HomeView v-if="view === 'home'" @resume="resume" @goto="view = $event" @review="openReview('mixed')" @dictionaries="openSettings('dictionaries')" @review-subtitles="openVideo($event, true)" />
        <LibraryView v-else-if="view === 'library'" ref="library" :commit-relink="commitRelink" @open="openVideo" />
        <LearningLibrary v-else-if="view === 'grammar' || view === 'words'" :mode="view" @review="openReview" />
        <ReviewView v-else-if="view === 'review'" :initial-mode="reviewMode" :geometry="settings.maskGeometry" @goto="view = $event" />
        <section v-else-if="view === 'search'" class="search-page">
          <div class="search-content">
            <h1>検索</h1>
            <DictionarySearch @settings="openSettings('dictionaries')" />
          </div>
        </section>
        <HistoryView v-else-if="view === 'history'" @resume="resume" />
        <SettingsView v-else-if="view === 'settings'" :settings="settings" :initial-section="settingsSection" />
      </div>
    </main>
    <HelpCenter ref="help" />
    <SelectionLookup v-if="isDesktop" :key="view" />
  </div>
</template>

<style scoped>
.learning-notice {
  position:fixed; top:58px; left:50%; transform:translateX(-50%); z-index:999;
  max-width:min(720px,90vw); border:1px solid var(--border); border-radius:10px;
  padding:10px 14px; background:var(--panel-bg); color:var(--text); font-size:14px;
  box-shadow:0 6px 24px #0002; overflow-wrap:anywhere;
}
.learning-notice[role=alert] { color:var(--danger); }
.learning-notice button { cursor:pointer; border:none; background:none; margin-left:10px; color:inherit; }
.shell {
  height: 100%;
  display: flex;
  flex-direction: column;
}
.nav {
  display: flex;
  flex: none;
  align-items: center;
  gap: 22px;
  height: 56px;
  padding: 0 22px;
  background: var(--nav-bg);
  border-bottom: 1px solid var(--border-soft);
  user-select: none;
}
.nav.desktop {
  padding-right: calc(100vw - env(titlebar-area-width, 100vw) + 16px);
  -webkit-app-region: drag;
}
.nav.desktop button { -webkit-app-region: no-drag; }
.nav-links, .nav-tools, .study-link, .nav-links button {
  display: flex;
  align-items: center;
}
.nav-links { align-self: stretch; gap: 4px; }
.nav-links button, .study-link {
  border: 0;
  background: transparent;
  color: var(--muted);
  font-size: 14px;
  font-weight: 500;
  padding: 0 13px;
  gap: 7px;
  white-space: nowrap;
  cursor: pointer;
}
.nav-links button {
  position: relative;
  height: 100%;
}
.nav-links button::after {
  content: '';
  position: absolute;
  inset: auto 11px -1px;
  height: 3px;
  background: var(--nav-accent);
  transform: scaleX(0);
  transition: transform .18s ease-out;
}
.nav button:is(:hover, :focus-visible) { color: var(--text); }
.nav button:focus-visible { outline-offset: -3px; }
.nav button[aria-current="page"] { color: var(--nav-accent); }
.nav button[aria-current="page"]::after { transform: scaleX(1); }
.nav-tools {
  margin-left: auto;
  min-width: 0;
  gap: 3px;
}
.nav-tools .icon-action { flex: none; }
@media (min-width: 1120px) {
  .nav-tools .help-link { display:flex; align-items:center; width:auto; padding:0 9px; gap:6px; font-size:14px; }
}
@media (max-width: 1119px) {
  .help-link span { display:none; }
}
@media (max-width: 970px) {
  .nav.desktop .nav-links button { padding-inline:8px; }
}
.study-link {
  min-width: 34px;
  max-width: 220px;
  height: 34px;
  margin-right: 6px;
  padding-inline: 10px;
  font-size: 13px;
  border-radius: 6px;
  color: var(--text);
}
.study-link span { overflow: hidden; text-overflow: ellipsis; }
.study-link svg { color: inherit; flex: none; }
.study-link:is(:hover, :focus-visible) { background: var(--hover-bg); }
@media (max-width: 1110px) {
  .nav { gap: 12px; padding-left: 14px; }
  .nav-links { gap: 0; }
  .nav-links button { padding-inline: 9px; }
}
@media (max-width: 970px) {
  .nav-links svg { display: none; }
  .nav-links button { padding-inline: 11px; }
}
@media (max-width: 760px) {
  .study-link span { display: none; }
  .nav .nav-links button { padding-inline: 7px; }
  .nav, .nav-tools { gap: 3px; }
  .nav { padding-inline: 8px; }
}
@media (max-width: 480px) {
  .nav { flex-wrap: wrap; height: auto; padding-top: 4px; }
  .nav-links { width: 100%; order: 1; justify-content: space-between; height: 40px; }
}
.nav-links button[aria-current] { font-weight: 650; }
.nav-links button:hover { background: var(--hover-bg); }
.nav-links button[aria-current]::after { border-radius: 2px 2px 0 0; }
.nav-tools .theme-switch:hover { color:var(--accent); }
.nav-tools .study-link:not([aria-current]) { background: var(--hover-bg); }
.nav-tools .study-link:not([aria-current]):hover { background:var(--accent); color:var(--on-accent); }
.study-link:not([aria-current]):hover svg { color:inherit; }
@media (max-width: 1020px) {
  .study-link span { display:none; }
  .nav-tools .study-link { justify-content:center; padding:0; }
}
.content {
  flex: 1;
  min-height: 0;
  position: relative;
}
.fill {
  height: 100%;
}
.scroll {
  height: 100%;
  overflow-y: auto;
}
.search-page { min-height:100%; background:var(--panel-bg); color:var(--text); }
.search-content { max-width:1080px; margin-inline:auto; padding:32px var(--page-pad); }
.search-page h1 { margin:0 0 22px; font-size:25px; }
</style>
