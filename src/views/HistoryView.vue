<script setup lang="ts">
import { X } from 'lucide-vue-next'
import { useActivity, type RecentVideo } from '../composables/useActivity'
import ResumeCard from '../components/ResumeCard.vue'

const emit = defineEmits<{ resume: [v: RecentVideo] }>()
const act = useActivity()

function remove(v: RecentVideo) {
  if (window.confirm(`从历史里移除“${v.name}”？\n（只删除记录，不会删除视频文件）`)) act.removeRecent(v.path)
}
</script>

<template>
  <div class="page page-frame">
    <h2 class="page-title">观看历史</h2>
    <p v-if="act.recents.value.length === 0" class="empty">暂无观看记录</p>
    <div class="list">
      <div v-for="v in act.recents.value" :key="v.path" class="item">
        <ResumeCard :video="v" @resume="emit('resume', v)" />
        <button class="x" title="从历史里移除" :aria-label="'从历史里移除 ' + v.name" @click="remove(v)"><X :size="16" aria-hidden="true" /></button>
      </div>
    </div>
  </div>
</template>

<style scoped>
h2 {
  margin: 0 0 24px;
}
.empty {
  color: var(--muted);
}
.list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  gap: 26px 20px;
}
.item {
  min-width: 0;
  position: relative;
}
.x {
  position: absolute;
  top: 6px;
  right: 6px;
  display:grid;
  place-items:center;
  padding:0;
  width:28px;
  height:28px;
  border: none;
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.6);
  color: #fff;
  cursor: pointer;
  opacity: 0;
}
.item:is(:hover,:focus-within) .x {
  opacity: 1;
}
</style>
