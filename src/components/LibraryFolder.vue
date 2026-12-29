<script setup lang="ts">
import { ChevronRight, FileVideo, Folder, Play } from 'lucide-vue-next'
import { computed } from 'vue'
import type { LibraryFolder } from '../lib/libraryTree'
import type { RecentVideo } from '../composables/useActivity'
import { formatClock, formatVideoTitle } from '../lib/format'
import { readEpisode } from '../lib/episode'

const props = defineProps<{
  folder: LibraryFolder
  history: Map<string, RecentVideo>
  busy: boolean
  expanded?: boolean
  picker?: boolean
  currentPath?: string
}>()
defineEmits<{ open: [path: string]; remove: [path: string] }>()

const rows = computed(() => {
  const entries = props.folder.videos.map(video => ({
    video,
    title: formatVideoTitle(video.name, props.picker),
    pending: !props.picker && video.subtitleCandidates?.length &&
      JSON.stringify(readEpisode(video.path).companionChoice?.options) !== JSON.stringify(video.subtitleCandidates),
  }))
  const counts = new Map<string, number>()
  for (const { title } of entries) counts.set(title, (counts.get(title) ?? 0) + 1)
  return entries.map(({ video, title, pending }) => ({
    video, pending,
    title: counts.get(title) === 1 ? title : video.name,
  }))
})

function isCurrentFolder() {
  if (!props.currentPath) return false
  const folder = props.folder.path.replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase()
  return props.currentPath.replace(/\\/g, '/').toLowerCase().startsWith(folder + '/')
}
</script>

<template>
  <details :open="expanded || (picker && isCurrentFolder())" class="folder" :class="{ compact: picker }">
    <summary :title="folder.path">
      <ChevronRight class="chevron" :size="16" aria-hidden="true" />
      <Folder class="folder-icon" :size="19" aria-hidden="true" />
      <strong>{{ folder.name }}</strong>
      <small v-if="!picker">{{ folder.path }}</small>
      <span v-if="folder.videos.length && !picker" class="count">{{ folder.videos.length }} 个视频</span>
    </summary>
    <div class="contents">
      <LibraryFolder v-for="child in folder.folders" :key="child.path" :folder="child" :history="history" :busy="busy" :picker="picker" :current-path="currentPath"
        @open="$emit('open', $event)" @remove="$emit('remove', $event)" />
      <button v-for="{ video: v, title, pending } in rows" :key="v.path" type="button" class="video-row" :class="picker ? 'picker-video' : 'episode'"
        :title="v.name" :aria-current="picker && currentPath?.toLowerCase() === v.path.toLowerCase() ? 'true' : undefined"
        @click="$emit('open', v.path)">
        <Play v-if="picker" class="play-mark" :size="11" fill="currentColor" aria-hidden="true" />
        <img v-else-if="history.get(v.path)?.thumb" :src="history.get(v.path)?.thumb" alt="" />
        <span v-else class="missing-thumb"><FileVideo :size="18" aria-hidden="true" /></span>
        <span class="filename">{{ title }}</span>
        <small v-if="pending" class="subtitle-pending">字幕待确认</small>
        <small v-else-if="!picker && v.hasSubtitles">外挂字幕</small>
        <small v-if="!picker && history.get(v.path)?.duration" class="progress">{{ formatClock(history.get(v.path)!.position) }} / {{ formatClock(history.get(v.path)!.duration) }}</small>
      </button>
      <p v-if="!folder.videos.length && !folder.folders.length">此文件夹中没有可用视频</p>
      <button v-if="!picker && folder.source" type="button" :disabled="busy" class="remove" @click="$emit('remove', folder.source)">
        从视频库移除文件夹
      </button>
    </div>
  </details>
</template>

<style scoped>
.video-row > small.subtitle-pending { color:var(--warning); }
.folder { margin:0; border-bottom:1px solid var(--border-soft); }
.folder:not(.compact) > summary { min-height:54px; padding-inline:8px; border-radius:6px; }
.folder:not(.compact) > summary strong { font-size:16px; }
.missing-thumb { display:grid; place-items:center; background:var(--btn-bg); color:var(--muted); }
:root[data-theme="light"] .missing-thumb { background:var(--placeholder-bg); }
:root[data-theme="light"] .episode { gap:14px; padding-block:9px; border-radius:6px; }
:root[data-theme="light"] .episode :is(img,.missing-thumb) { width:88px; }
:root[data-theme="light"] .episode:hover { background:var(--active-bg); }
:root[data-theme="light"] .episode:hover .filename { color:var(--signal); }
:root[data-theme="light"] .folder:not(.compact) > .contents { border-left:1px solid var(--border-soft); }
.episode img, .missing-thumb { flex:none; width:72px; aspect-ratio:16/9; object-fit:cover; border-radius:5px; }
.episode .filename { font-size:14px; font-weight:500; }
.folder:not(.compact) .progress { min-width:115px; text-align:right; }
.folder + .folder { margin-top: 4px; }
summary, .video-row { display: flex; align-items: center; gap: 10px; min-width: 0; }
summary { list-style: none; cursor: pointer; padding: 12px; }
summary::-webkit-details-marker { display: none; }
summary:hover, .video-row:hover, .remove:hover { background: var(--hover-bg); }
.chevron { color: var(--muted); font-size: 21px; line-height: 16px; transition: transform .16s ease; }
.folder[open] > summary .chevron { transform: rotate(90deg); }
.folder-icon { width: 18px; height: 18px; flex: none; color: var(--signal); }
summary strong, summary small, .filename { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
summary small, .filename { flex: 1; }
.count, small, p { color: var(--muted); font-size: 12px; }
.count, .episode small { flex: none; }
.contents { margin-left: 24px; padding: 0 0 12px 8px; }
.video-row, .remove { color: var(--text); border: 0; border-radius: 4px; background: transparent; cursor: pointer; }
.video-row { width: 100%; text-align: left; min-height: 44px; padding: 7px 8px; }

.progress { font-variant-numeric: tabular-nums; }
.remove { padding: 6px 8px; margin-top: 3px; color: var(--muted); font-size: 12px; }
.remove:hover { color:var(--danger); }
@media(max-width:600px) {
  .folder:not(.compact) > summary small, .episode small:not(.progress) { display:none; }
  .contents { margin-left:0; padding-left:0; }
  .episode img,.missing-thumb { width:48px; }
  .folder:not(.compact) .progress { min-width:0; font-size:11px; }
}
.remove:disabled { cursor: default; }
.compact { background: transparent; border: 0; }
.compact + .compact { margin-top: 2px; }
.compact > summary { padding: 8px 4px; gap: 6px; font-size: 13px; }
.compact .folder-icon { width: 15px; height: 15px; }
.compact > .contents { border-top: 0; border-left: 1px solid var(--border); margin-left: 8px; padding: 0 0 2px 5px; }
.picker-video { gap: 5px; min-height: 32px; padding: 4px 6px; font-size: 13px; }
.play-mark { width: 10px; flex: none; text-align: center; color: var(--muted); }
.picker-video[aria-current="true"] { background: var(--active-bg); box-shadow: inset 2px 0 var(--accent); }
.picker-video[aria-current="true"] .play-mark { color: var(--accent); }
</style>
