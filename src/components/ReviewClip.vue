<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { Film, Pause, Play, Repeat1, RotateCcw, VideoOff } from 'lucide-vue-next'
import HardSubMask from './HardSubMask.vue'
import { api } from '../lib/desktop'
import { readEpisode } from '../lib/episode'
import { readSeries } from '../lib/series'
import { formatClock, formatVideoTitle } from '../lib/format'
import type { Geometry } from '../lib/hardsub'
import type { StudyClip } from '../lib/studyBook'

const props = defineProps<{ clip: StudyClip; revealed: boolean; geometry: Geometry }>()
const clip = props.clip // 每个出处各自挂载，切换时释放上一段媒体。
const mask = readEpisode(clip.path).layout?.maskGeometry ?? readSeries(clip.path).layout?.maskGeometry ?? props.geometry
const title = formatVideoTitle(clip.path.split(/[\\/]/).pop() || '收藏片段')
const video = ref<HTMLVideoElement>()
const url = ref('')
const missing = ref(false)
const playing = ref(false)
const looping = ref(false)
const width = ref(0)
const height = ref(0)
const aspect = computed(() => width.value && height.value && !missing.value ? width.value / height.value : 16 / 9)
const elapsed = ref(0)
const end = ref(clip.end)
const duration = computed(() => end.value - clip.start)
let frame = 0
let disposed = false

onMounted(async () => {
  if (!api || !/^(?:[a-z]:[\\/]|\/(?![\\/]))/i.test(clip.path) || duration.value <= 0) {
    missing.value = true
    return
  }
  try {
    const handle = await api.video.register(clip.path, 'preview')
    if (!disposed) url.value = handle.url
  } catch { missing.value = true }
})
onBeforeUnmount(() => {
  disposed = true
  cancelAnimationFrame(frame)
  const el = video.value
  if (!el) return
  el.pause()
  el.removeAttribute('src')
  el.load()
})
function measure() {
  const el = video.value
  if (!el) return
  width.value = el.videoWidth
  height.value = el.videoHeight
}
function ready() {
  const el = video.value
  if (!el) return
  measure()
  end.value = Math.min(clip.end, el.duration)
  if (!(duration.value > 0)) { missing.value = true; return }
  replay()
}
function play() {
  const el = video.value
  if (!el || disposed) return
  void el.play().catch(e => {
    if (disposed || e.name === 'AbortError' || e.name === 'NotAllowedError') return
    missing.value = true
  })
}
function replay() {
  const el = video.value
  if (!el || !width.value || disposed) return
  el.currentTime = clip.start
  elapsed.value = 0
  play()
}
function toggle() {
  const el = video.value
  if (!el) return
  if (!el.paused) el.pause()
  else if (el.currentTime < clip.start || el.currentTime >= end.value || el.ended) replay()
  else play()
}
function tick() {
  cancelAnimationFrame(frame)
  const el = video.value
  if (!el || disposed || el.seeking) return
  elapsed.value = Math.max(0, Math.min(duration.value, el.currentTime - clip.start))
  if (el.currentTime >= end.value || el.ended) {
    if (looping.value && (!el.paused || el.ended)) replay()
    else el.pause()
  } else if (!el.paused) frame = requestAnimationFrame(tick)
}
function loop() {
  looping.value = !looping.value
  if (looping.value && !playing.value) replay()
}
defineExpose({ replay })
</script>

<template>
  <section class="media" :style="{ '--clip-aspect': aspect }">
    <div v-if="missing" class="review-fallback">
      <VideoOff :size="30" />
      <strong>暂时无法播放原片</strong>
      <span>可以用下方保存的例句继续复习</span>
    </div>
    <template v-else>
      <div class="screen">
        <video v-if="url" ref="video" class="review-video" :src="url" playsinline preload="auto"
          @click="toggle" @loadedmetadata="ready" @resize="measure" @error="missing = true" @play="playing = true"
          @pause="playing = false" @playing="tick" @timeupdate="tick" @seeked="tick" @ended="tick" />
        <HardSubMask v-if="width && !revealed" :geometry="mask" :enabled="true"
          ja-mode="show" zh-mode="blur" :video-width="width" :video-height="height"
          :revealed="false" :reveal-on-hover="false" :adjusting="false" />
        <span v-if="!width" class="loading">正在打开原片…</span>
      </div>
      <div class="timeline"><i :style="{ width: (100 * elapsed / duration) + '%' }" /></div>
      <div class="controls">
        <button class="icon-action" :aria-label="playing ? '暂停' : '播放'" :disabled="!width" @click="toggle">
          <component :is="playing ? Pause : Play" :size="17" fill="currentColor" />
        </button>
        <button class="review-replay" :disabled="!width" @click="replay"><RotateCcw :size="15" />重播 <kbd>R</kbd></button>
        <button :aria-pressed="looping" :disabled="!width" @click="loop"><Repeat1 :size="17" />循环</button>
        <span>{{ formatClock(clip.start) }} – {{ formatClock(end) }}</span>
      </div>
    </template>
    <div class="source"><Film :size="15" /><span :title="title">{{ title }}</span></div>
    <slot />
  </section>
</template>

<style scoped>
.media { position:relative; background:var(--panel-bg); }
.screen,.review-fallback { position:relative; width:100%; aspect-ratio:var(--clip-aspect); background:#09090a; display:grid; place-items:center; }
.review-video { position:absolute; width:100%; height:100%; object-fit:contain; cursor:pointer; }
.screen :deep(.mask.blur) { background:#0d101433; border-radius:8px; pointer-events:none; }
.loading { color:#ddd; font-size:14px; }
.review-fallback { align-content:center; gap:12px; background:var(--placeholder-bg); color:var(--muted); font-size:14px; }
.review-fallback strong { font-size:18px; color:var(--text); }
.timeline { height:3px; background:var(--border-soft); }
.timeline i { display:block; height:100%; background:var(--accent); }
.source,.controls,.controls button { display:flex; align-items:center; gap:8px; }
.controls { padding:8px 16px; border-bottom:1px solid var(--border-soft); }
.controls button { font-size:14px; color:var(--text); background:transparent; border:0; padding:7px 9px; border-radius:7px; cursor:pointer; }
.controls button:hover { background:var(--hover-bg); }
.controls button[aria-pressed=true] { color:var(--accent); background:var(--active-bg); }
.controls span { margin-left:auto; font-size:13px; color:var(--muted); font-variant-numeric:tabular-nums; }
.controls kbd { font-size:11px; color:var(--muted); }
.source { position:absolute; top:14px; left:16px; max-width:calc(100% - 32px); padding:6px 10px; border-radius:7px; background:#111116aa; color:white; font-size:13px; pointer-events:none; }
.source span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
@media (min-width:851px) {
  /* 用可用高度约束整列的宽度，让画面和字幕遮罩始终共用原片比例。 */
  .media { --clip-height:max(240px,calc(100vh - 390px)); max-width:calc(var(--clip-height) * var(--clip-aspect) + 2px); }
}
@media (min-width:851px) and (max-height:760px) {
  .media { --clip-height:max(220px,calc(100vh - 350px)); }
  .controls { padding-block:4px; }
}
@media (max-width:480px) {
  .controls { gap:2px; padding:6px; }
  .controls kbd { display:none; }
}
</style>
