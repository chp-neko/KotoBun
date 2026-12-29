<script setup lang="ts">
import { Clapperboard, Play } from 'lucide-vue-next'
import type { RecentVideo } from '../composables/useActivity'
import { formatAgo, formatClock, formatVideoTitle } from '../lib/format'

defineProps<{ video: RecentVideo }>()
defineEmits<{ resume: [] }>()
</script>

<template>
  <button class="card" :title="'继续观看：' + video.name" @click="$emit('resume')">
    <div class="shot">
      <img v-if="video.thumb" :src="video.thumb" alt="" />
      <div v-else class="noshot"><Clapperboard :size="30" aria-hidden="true" /></div>
      <span class="play"><Play :size="19" fill="currentColor" aria-hidden="true" /></span>
      <div v-if="video.duration > 0" class="bar"><i :style="{ width: Math.min(100, (video.position / video.duration) * 100) + '%' }" /></div>
    </div>
    <div class="name" :title="video.name">{{ formatVideoTitle(video.name) }}</div>
    <div class="meta">
      <template v-if="video.duration > 0">{{ formatClock(video.position) }} / {{ formatClock(video.duration) }} · </template>{{ formatAgo(video.lastOpened) }}
    </div>
  </button>
</template>

<style scoped>
.card {
  display:block; min-width:0; width:100%; padding:0; border:0; background:transparent;
  color:var(--text); text-align:left; cursor:pointer; border-radius:8px; align-self:start;
}
.shot { position:relative; aspect-ratio:16/9; overflow:hidden; border-radius:8px; background:var(--placeholder-bg); }
.shot img { width:100%; height:100%; object-fit:cover; display:block; transition:transform .32s; }
.noshot, .play { display:grid; place-items:center; }
.noshot { height:100%; color:var(--muted); }
.play { position:absolute; inset:0; color:#fff; background:#09090b55; opacity:0; transition:opacity .18s; }
.card:is(:hover,:focus-visible) img { transform:scale(1.05); }
.card:is(:hover,:focus-visible) .play { opacity:1; }
.card:is(:hover,:focus-visible) .name { color:var(--signal); }
.bar { position:absolute; inset:auto 0 0; height:3px; background:#ffffff35; }
.bar i { display:block; height:100%; background:var(--accent); }
.name { margin-top:10px; font-size:15px; font-weight:600; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.meta { margin-top:4px; color:var(--muted); font-size:12px; font-variant-numeric:tabular-nums; }
</style>
