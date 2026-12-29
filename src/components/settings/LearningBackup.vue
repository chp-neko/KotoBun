<script setup lang="ts">
import { computed, ref } from 'vue'
import { Download, FolderOpen, RotateCcw } from 'lucide-vue-next'
import { api, ipcMessage } from '../../lib/desktop'
import { captureBrowser, dataError } from '../../lib/learningData'
import { clips, settleClips } from '../../lib/studyBook'
import { subtitleTasks } from '../../composables/useSubtitleTasks'
import { flushActivity } from '../../composables/useActivity'

const busy = ref(false)
const error = ref('')
const status = ref('')
const working = computed(() => subtitleTasks.some(t => t.active || t.state === 'paused' || t.pending))
async function perform(mode: 'save' | 'restore' | 'directory') {
  const service = api?.learning
  if (!service || busy.value) return
  busy.value = true
  error.value = status.value = ''
  try {
    if (mode === 'directory') return await service.backups()
    await settleClips()
    if (mode === 'restore') {
      if (working.value) throw Error('请先结束字幕任务，再恢复备份。')
      if (await service.select()) {
        status.value = '正在重新加载并恢复学习数据…'
        window.location.reload()
      }
    } else {
      flushActivity()
      status.value = '正在整理学习数据…'
      status.value = await service.export(await captureBrowser()) ? '学习备份已导出。' : ''
    }
  } catch (e) {
    status.value = ''
    error.value = ipcMessage(e, '操作未完成，请检查备份文件和可用空间。')
  } finally {
    busy.value = false
  }
}
</script>
<template>
  <div class="backup-panel">
    <p>本机有 <strong>{{ clips.length }}</strong> 条收藏。备份包含收藏和笔记、观看记录、学习日历、分集设置、字幕校对、手动字幕和语料。</p>
    <p>备份不含视频、视频库目录、词典或自动识别缓存。原声回听需要原路径的视频。备份文件含原文与本机路径，未经加密，请妥善保管。</p>
    <div class="actions">
      <button :disabled="busy || !!dataError" @click="perform('save')"><Download :size="15"/>导出学习数据</button>
      <button :disabled="busy || working || !!dataError" @click="perform('restore')"><RotateCcw :size="15"/>从备份恢复</button>
      <button :disabled="busy" @click="perform('directory')"><FolderOpen :size="15"/>自动备份目录</button>
    </div>
    <p v-if="working">有未结束的字幕任务，完成后可恢复备份。</p>
    <p v-if="status" role="status">{{ status }}</p>
    <p v-if="error || dataError" role="alert">{{ error || dataError }}</p>
  </div>
</template>
<style scoped>
.backup-panel { padding:0 0 20px; color:var(--muted); font-size:13px; line-height:1.7; }
p { margin:0 0 5px; }
strong { color:var(--text); }
.actions { display:flex; gap:10px; margin:14px 0 10px; flex-wrap:wrap; }
button { border:1px solid var(--border-soft); border-radius:8px; background:var(--btn-bg); color:var(--text); display:flex; align-items:center; gap:7px; padding:8px 12px; cursor:pointer; }
button:first-child { color:var(--signal); background:var(--active-bg); border-color:transparent; }
button:hover:enabled { color:var(--signal); border-color:currentColor; }
button:disabled { opacity:.55; cursor:default; }
[role=alert] { color:var(--danger); }
[role=status] { color:var(--success); }
</style>
