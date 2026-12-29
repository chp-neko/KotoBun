<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ArrowUpRight, PanelLeftClose } from 'lucide-vue-next'
import type { LibraryListing } from '../../electron/shared/ipc'
import { nowReading, useActivity } from '../composables/useActivity'
import { api, ipcMessage } from '../lib/desktop'
import { buildLibraryTree } from '../lib/libraryTree'
import LibraryFolder from './LibraryFolder.vue'

defineEmits<{ open: [path: string]; collapse: []; manage: [] }>()
const listing = ref<LibraryListing>({ folders: [], videos: [], unavailable: [] })
const tree = computed(() => buildLibraryTree(listing.value))
const { recents } = useActivity()
const history = computed(() => new Map(recents.value.map(v => [v.path, v])))
const busy = ref(true)
const error = ref('')
let request = 0

async function refresh() {
  if (!api) return
  const current = ++request
  busy.value = true
  error.value = ''
  try {
    const result = await api.library.list()
    if (request === current) listing.value = result
  } catch (e) {
    if (request === current) error.value = ipcMessage(e)
  } finally {
    if (request === current) busy.value = false
  }
}

watch(() => nowReading.path, path => {
  if (path && !listing.value.videos.some(video => video.path === path)) void refresh()
})
onMounted(() => {
  void refresh()
  window.addEventListener('focus', refresh)
})
onBeforeUnmount(() => window.removeEventListener('focus', refresh))
</script>

<template>
  <aside class="player-library" aria-label="视频库选集">
    <header>
      <strong>视频库</strong>
      <button type="button" aria-label="收起视频库" title="收起视频库" @click="$emit('collapse')"><PanelLeftClose :size="17" /></button>
    </header>
    <div class="folders" :aria-busy="busy">
      <p v-if="busy && !tree.length" role="status">正在读取视频库…</p>
      <p v-if="error" role="alert">{{ error }} <button @click="refresh">重试</button></p>
      <p v-for="path in listing.unavailable" :key="path">无法访问 · {{ path }}</p>
      <p v-if="!busy && !error && !listing.unavailable.length && !tree.length">库中还没有视频</p>
      <LibraryFolder v-for="folder in tree" :key="folder.path" :folder="folder" :history="history"
        :busy="busy" :current-path="nowReading.path" picker expanded @open="$emit('open', $event)" />
    </div>
    <button class="manage" @click="$emit('manage')">管理视频库 <ArrowUpRight :size="15" /></button>
  </aside>
</template>

<style scoped>
.player-library { display: flex; flex-direction: column; min-width: 0; min-height: 0; border-right: 1px solid var(--border); background: var(--bar-bg); }
header { display: flex; align-items: center; justify-content: space-between; min-height: 52px; padding: 5px 10px 5px 14px; border-bottom: 1px solid var(--border); }
header strong { font-size: 15px; }
button { color: var(--muted); background: transparent; border: 0; cursor: pointer; border-radius: 4px; }
button:hover { color: var(--text); background: var(--hover-bg); }
header button { width: 30px; height: 30px; display: grid; place-items: center; }
.folders { flex: 1; min-height: 0; overflow: auto; padding: 6px; scrollbar-width: thin; }
p { margin: 8px 6px; color: var(--muted); font-size: 12px; overflow-wrap: anywhere; }
.manage { display: flex; align-items: center; justify-content: space-between; min-height: 44px; align-self: stretch; border-top: 1px solid var(--border); border-radius: 0; padding: 9px 14px; font-size: 12px; text-align: left; }
</style>
