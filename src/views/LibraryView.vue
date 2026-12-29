<script setup lang="ts">
import { FileVideo, FolderPlus, RefreshCw, FolderSearch, FileSearch } from 'lucide-vue-next'
import { computed, onMounted, ref } from 'vue'
import type { LibraryListing, RelinkPlan } from '../../electron/shared/ipc'
import { episodePrefix } from '../../electron/shared/learning'
import { clips, pathKey } from '../lib/studyBook'
import { corpusPaths } from '../lib/subtitleCorpus'
import { manualFiles } from '../lib/episode'
import { subtitleTasks } from '../composables/useSubtitleTasks'
import { api, ipcMessage } from '../lib/desktop'
import { useActivity } from '../composables/useActivity'
import { buildLibraryTree } from '../lib/libraryTree'
import { readOnlineVideos, writeOnlineVideos, type OnlineVideo } from '../lib/onlineLibrary'
import LibraryFolder from '../components/LibraryFolder.vue'

defineEmits<{ open: [path: string] }>()
const props = defineProps<{ commitRelink: (plan: RelinkPlan) => Promise<{ cacheWarnings: number }> }>()
const listing = ref<LibraryListing>({ folders: [], videos: [], unavailable: [] })
const busy = ref(false)
const error = ref('')
const { recents } = useActivity()
const history = computed(() => new Map(recents.value.map(r => [r.path, r])))
const tree = computed(() => buildLibraryTree(listing.value))
const onlineVideos = ref(readOnlineVideos(localStorage))
const missing = ref<string[]>([])
const missingFolders = computed(() => listing.value.folders.filter(path => listing.value.unavailable.includes(path)))
const otherIssues = computed(() => listing.value.unavailable.filter(path => !missingFolders.value.includes(path) && !missing.value.includes(path)))
const plan = ref<RelinkPlan>()
const notice = ref('')
function tracked() {
  // 历史记录有数量上限，仍需让早期剧集可单独找回。优先保留原文件名的大小写。
  const paths = new Map<string, string>()
  for (const path of [...recents.value.map(video => video.path), ...clips.value.map(clip => clip.path),
    ...subtitleTasks.map(task => task.path), ...Object.keys(localStorage).filter(key => key.startsWith(episodePrefix)).map(key => key.slice(episodePrefix.length))]) {
    if (path && !/^https?:\/\//i.test(path) && !paths.has(pathKey(path))) paths.set(pathKey(path), path)
  }
  return [...paths.values()]
}

async function locate(from: string, folder: boolean) {
  if (busy.value || !api) return
  busy.value = true
  notice.value = error.value = ''
  plan.value = undefined
  try {
    plan.value = await api.library.planRelink(from, folder, tracked()) ?? undefined
  } catch (e) { error.value = ipcMessage(e) }
  finally { busy.value = false }
}

async function confirmRelink() {
  const selected = plan.value
  if (!selected || busy.value) return
  await refresh(async () => {
    const occupied = new Set([...tracked(), ...await corpusPaths()].map(pathKey))
    for (const { to } of selected.changes) {
      if (occupied.has(pathKey(to)) || localStorage.getItem(episodePrefix + to.toLowerCase()) !== null || (await manualFiles(to)).length) {
        throw Error('新位置已有独立的学习记录，为避免覆盖，已保留原关联。')
      }
    }
    plan.value = undefined
    const { cacheWarnings } = await props.commitRelink(selected)
    notice.value = selected.folder ? '文件夹位置已更新，已关联 ' + selected.changes.length + ' 集。' : '已关联到新位置。'
    if (selected.skipped) notice.value += '另有 ' + selected.skipped + ' 集保留原记录，可单独定位。'
    if (cacheWarnings) notice.value += '有 ' + cacheWarnings + ' 集的字幕缓存未能恢复，请重新加载。'
  })
}

function removeOnlineVideo(video: OnlineVideo) {
  try {
    const remaining = onlineVideos.value.filter(item => item.key !== video.key)
    writeOnlineVideos(localStorage, remaining)
    onlineVideos.value = remaining
  } catch (e) {
    error.value = ipcMessage(e)
  }
}

async function refresh(change?: () => Promise<unknown>) {
  if (!api || busy.value) return
  busy.value = true
  error.value = ''
  try {
    await change?.()
    listing.value = await api.library.list()
    missing.value = await api.library.missing(tracked())
  } catch (e) {
    error.value = ipcMessage(e)
  } finally {
    busy.value = false
  }
}
onMounted(() => void refresh())
defineExpose({ refresh })
</script>

<template>
  <section class="page page-frame">
    <header>
      <h2 class="page-title">视频库</h2>
      <template v-if="api">
        <button class="action primary" :disabled="busy" @click="refresh(api.library.add)"><FolderPlus :size="17" />添加文件夹</button>
        <button class="action" :disabled="busy" @click="refresh(() => api!.library.add('files'))"><FileVideo :size="17" />添加视频</button>
        <button class="icon-action" :disabled="busy" title="刷新视频库" aria-label="刷新视频库" @click="refresh()"><RefreshCw :size="17" /></button>
      </template>
    </header>
    <p v-if="!api">本地视频库仅在桌面版可用。</p>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="notice" role="status" class="notice">{{ notice }}</p>
    <div v-if="plan" class="relink-preview" role="region" aria-label="确认新位置">
      <strong>{{ plan.folder ? '确认文件夹新位置' : '确认视频新位置' }}</strong>
      <dl>
        <dt>原位置</dt><dd>{{ plan.from }}</dd>
        <dt>新位置</dt><dd>{{ plan.to }}</dd>
      </dl>
      <p v-if="plan.unverified" class="warn">旧记录缺少可核对的信息，请确认这是同一集。关联后，观看进度、收藏和手动字幕将跟随新视频。</p>
      <p v-else-if="plan.folder">可关联 {{ plan.changes.length }} 集的学习记录。<span v-if="plan.skipped" class="warn">另有 {{ plan.skipped }} 集无法确认，将保留原记录。</span></p>
      <p v-else>视频信息匹配，观看进度、收藏和手动字幕将跟随新位置。</p>
      <div class="choices">
        <button class="action primary relink-confirm" :disabled="busy" @click="confirmRelink">{{ plan.unverified ? '确认是同一集' : '确认关联' }}</button>
        <button class="action" :disabled="busy" @click="plan = undefined">取消</button>
      </div>
    </div>
    <section v-else-if="missingFolders.length || missing.length" class="missing">
      <strong>找不到原视频</strong>
      <p>如果移动了视频，请选择新位置。移动硬盘未连接时，接入后刷新即可。</p>
      <div v-for="path in missingFolders" :key="path" class="lost-row">
        <FolderSearch :size="18" /><span>{{ path }}</span>
        <button class="action relink-folder" :disabled="busy" @click="locate(path, true)">重新定位文件夹</button>
      </div>
      <details v-if="missing.length" :open="!missingFolders.length">
        <summary>失联视频 · {{ missing.length }}</summary>
        <div v-for="path in missing" :key="path" class="lost-row">
          <FileSearch :size="18" /><span>{{ path }}</span>
          <button class="action relink-file" :disabled="busy" @click="locate(path, false)">重新定位视频</button>
        </div>
      </details>
    </section>
    <p v-for="path in otherIssues" :key="path" role="status">无法访问 · {{ path }}</p>
    <p v-if="busy" role="status">正在扫描…</p>
    <p v-else-if="api && !tree.length && !onlineVideos.length && !listing.unavailable.length && !missing.length">还没有添加视频或文件夹。</p>
    <details v-if="onlineVideos.length" class="online-videos" open>
      <summary>B 站在线视频 · {{ onlineVideos.length }}</summary>
      <ul>
        <li v-for="video in onlineVideos" :key="video.key">
          <button type="button" class="action online-open" :title="video.url" @click="$emit('open', video.url)">
            {{ video.key }}
          </button>
          <button type="button" class="action" :aria-label="'移除 ' + video.key" @click="removeOnlineVideo(video)">移除</button>
        </li>
      </ul>
    </details>
    <LibraryFolder v-for="folder in tree" :key="folder.path" :folder="folder" :history="history" :busy="busy" expanded
      @open="$emit('open', $event)" @remove="refresh(() => api!.library.remove($event))" />
  </section>
</template>

<style scoped>

header { display: flex; flex-wrap: wrap; align-items: center; gap: 9px; margin-bottom: 24px; }
:root[data-theme="light"] .page > .folder { background:var(--panel-bg); padding-inline:12px; }
.missing,.relink-preview { background:var(--panel-bg); border:1px solid var(--border-soft); border-radius:14px; padding:18px 20px; margin:0 0 18px; }
.missing strong,.warn { color:var(--warning); }
.missing p,.relink-preview p { font-size:14px; line-height:1.6; margin:6px 0 12px; }
.lost-row,.choices { display:flex; gap:12px; align-items:center; }
.lost-row { border-top:1px solid var(--border-soft); padding:10px 0; }
.lost-row span { flex:1; min-width:0; overflow-wrap:anywhere; font-size:14px; }
.lost-row svg,.notice { color:var(--signal); }
.missing summary { cursor:pointer; padding:8px 0; color:var(--muted); }
.relink-preview dl { display:grid; grid-template-columns:auto 1fr; gap:8px 16px; font-size:14px; }
.relink-preview dt { color:var(--muted); }
.relink-preview dd { margin:0; overflow-wrap:anywhere; }
.online-videos { margin: 16px 0; }
.online-videos summary { cursor: pointer; }
.online-videos ul { display: grid; gap: 6px; padding: 0; list-style: none; }
.online-videos li { display: flex; justify-content: space-between; gap: 8px; }
.online-open { text-align: left; flex: 1; }
h2 { margin-right: auto; }
[role="alert"] { color:var(--danger); }
@media(max-width:700px) { h2 { flex-basis:100%; margin-bottom:6px; } }
p { color: var(--muted); overflow-wrap: anywhere; }
</style>
