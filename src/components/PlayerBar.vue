<script setup lang="ts">
import { computed, ref } from 'vue'
import { Repeat1, Square } from 'lucide-vue-next'
import { Maximize, Minimize, Pause, Play, RotateCcw, SkipBack, SkipForward, SlidersHorizontal, Volume2, VolumeX } from 'lucide-vue-next'
import { formatTime } from '../lib/layout'
import type { SubtitleRange } from '../../electron/shared/ipc'

const props = defineProps<{
  time: number
  duration: number
  paused: boolean
  panelOpen: boolean
  hasCues: boolean
  practicing?: boolean
  practiceLabel?: string
  abStart?: number
  abEnd?: number
  canMark: boolean
  subtitleHint?: string
  subtitleRanges?: SubtitleRange[]
  fullscreen: boolean
}>()

const emit = defineEmits<{
  toggle: []
  settings: []
  subtitles: []
  jump: [direction: -1 | 1]
  replay: []
  practice: []
  ab: []
  fullscreen: []
  seek: [t: number]
  volume: [v: number]
  rate: [r: number]
}>()

const volume = ref(1)
const rate = ref(1)
const rates = [0.5, 0.75, 1, 1.25, 1.5, 2]
const abLabel = computed(() => props.abEnd !== undefined ? '清除 AB 循环 (Esc)'
  : props.abStart !== undefined ? '标记终点 B 并循环 (])' : 'AB 循环 · 标记起点 A ([)')

function onSeek(e: Event) {
  emit('seek', Number((e.target as HTMLInputElement).value))
}
const previousVolume = ref(1)
function toggleMute() {
  if (volume.value) {
    previousVolume.value = volume.value
    volume.value = 0
  } else volume.value = previousVolume.value
  emit('volume', volume.value)
}
function onVolume(e: Event) {
  volume.value = Number((e.target as HTMLInputElement).value)
  emit('volume', volume.value)
}
function onRate(e: Event) {
  rate.value = Number((e.target as HTMLSelectElement).value)
  emit('rate', rate.value)
}
</script>

<template>
  <div class="player-bar">
    <div class="timeline">
      <div v-if="subtitleRanges?.length && duration > 0" class="subtitle-buffer" aria-hidden="true">
        <span v-for="[start, end] in subtitleRanges" :key="start" class="buffer-range"
          :data-start="start" :data-end="end"
          :style="{ left: start / duration * 100 + '%', width: (end - start) / duration * 100 + '%' }" />
      </div>
      <input class="seek" aria-label="播放进度" type="range" min="0" :max="duration || 0" step="0.1"
        :value="time" :disabled="!duration" :style="{ '--played': (duration ? time / duration * 100 : 0) + '%' }" @input="onSeek" />
      <div v-if="abStart !== undefined && duration > 0" class="ab-track" aria-hidden="true">
        <span v-if="abEnd !== undefined" class="ab-range"
          :style="{ left: abStart / duration * 100 + '%', width: (abEnd - abStart) / duration * 100 + '%' }" />
        <span class="ab-point" :style="{ left: abStart / duration * 100 + '%' }" />
        <span v-if="abEnd !== undefined" class="ab-point" :style="{ left: abEnd / duration * 100 + '%' }" />
      </div>
    </div>
    <div class="controls">
      <button type="button" class="play" :aria-label="paused ? '播放' : '暂停'" :title="paused ? '播放 (空格)' : '暂停 (空格)'" @click="emit('toggle')">
        <component :is="paused ? Play : Pause" :size="20" fill="currentColor" />
      </button>
      <div v-if="hasCues" class="cue-controls">
        <button type="button" title="上一句 (A)" aria-label="上一句" @click="emit('jump', -1)"><SkipBack :size="17" /></button>
        <button type="button" title="重听本句 (R)" aria-label="重听本句" @click="emit('replay')"><RotateCcw :size="18" /></button>
        <button type="button" title="下一句 (D)" aria-label="下一句" @click="emit('jump', 1)"><SkipForward :size="17" /></button>
        <button type="button" class="practice-toggle" :aria-pressed="!!practicing" :title="practiceLabel"
          :aria-label="practicing ? '停止精听' : '单句精听'" @click="emit('practice')">
          <component :is="practicing ? Square : Repeat1" :size="16" />
          <span>{{ practicing ? '停止' : '精听' }}</span>
        </button>
      </div>
      <button v-if="canMark" type="button" class="ab-toggle" :class="{ marking: abStart !== undefined }"
        :title="abLabel" :aria-label="abLabel" :aria-pressed="abEnd !== undefined" @click="emit('ab')">
        {{ abEnd !== undefined ? 'AB ×' : abStart !== undefined ? '设 B' : 'A–B' }}
      </button>
      <span class="time">{{ formatTime(time) }} <span>/ {{ formatTime(duration) }}</span></span>
      <button v-if="subtitleHint" type="button" class="subtitle-hint" :title="subtitleHint + '，查看字幕进度'"
        @click="emit('subtitles')">{{ subtitleHint }}</button>
      <div class="audio">
        <button type="button" :title="volume ? '静音' : '取消静音'" :aria-label="volume ? '静音' : '取消静音'" @click="toggleMute">
          <component :is="volume ? Volume2 : VolumeX" :size="18" />
        </button>
        <input class="volume" aria-label="音量" type="range" min="0" max="1" step="0.05" :value="volume"
          :style="{ '--played': volume * 100 + '%' }" @input="onVolume" />
      </div>
      <select :value="rate" title="播放速度" aria-label="播放速度" @change="onRate">
        <option v-for="r in rates" :key="r" :value="r">{{ r }}×</option>
      </select>
      <button class="panel-toggle" type="button" aria-label="播放设置" title="播放设置 (Tab)"
        :aria-expanded="panelOpen" @click="emit('settings')">
        <SlidersHorizontal :size="18" />
      </button>
      <button type="button" :aria-label="fullscreen ? '退出全屏' : '全屏'" :title="fullscreen ? '退出全屏 (F)' : '全屏 (F)'" @click="emit('fullscreen')">
        <component :is="fullscreen ? Minimize : Maximize" :size="18" />
      </button>
    </div>
  </div>
</template>

<style scoped>
.player-bar {
  flex: none;
  container-type: inline-size;
  background: var(--bar-bg);
  color: var(--text);
  padding: 0 18px 10px;
}
.controls,.audio,.cue-controls { display: flex; align-items: center; }
:root[data-theme="light"] .player-bar { box-shadow:inset 0 1px var(--border-soft); }
.controls { gap: 8px; }
.audio { margin-inline-start: auto; gap: 3px; }
.cue-controls { gap: 2px; }
.time { font-size: 12px; white-space: nowrap; font-variant-numeric: tabular-nums; }
.time span { color: var(--muted); }
button,select {
  height: 34px;
  color: inherit;
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: 6px;
}
button { display: grid; place-items: center; width: 34px; padding: 0; flex: none; }
button:hover,select:hover { background: var(--hover-bg); }
.practice-toggle { display:flex; gap:4px; align-items:center; justify-content:center; width:auto; padding:0 8px; font-size:12px; }
.practice-toggle[aria-pressed="true"] { color: var(--signal); background: var(--active-bg); }
@container (max-width: 645px) {
  .practice-toggle span { display:none; }
  .practice-toggle { padding:0; width:30px; }
}
button[aria-expanded="true"] { color: var(--signal); background: var(--active-bg); }
.play { background: var(--accent); color: var(--on-accent); border-radius: 50%; width: 36px; height: 36px; }
.play:hover { background: var(--accent); filter: brightness(1.08); }
.subtitle-hint {
  display: block;
  flex: 0 1 auto;
  width: auto;
  min-width: 0;
  height: 26px;
  padding: 0 8px;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--signal);
  background: var(--active-bg);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
@container (max-width: 700px) {
  .subtitle-hint { display: none; }
}
select { font: inherit; font-size: 13px; padding: 0 3px; }
option { background: var(--bar-bg); color: var(--text); }
input[type="range"] {
  appearance: none;
  display: block;
  height: 18px;
  margin: 0;
  cursor: pointer;
  background: transparent;
}
input[type="range"]::-webkit-slider-runnable-track {
  height: 4px;
  border-radius: 4px;
  background: linear-gradient(to right,var(--accent) var(--played),var(--border) var(--played));
}
input[type="range"]::-webkit-slider-thumb {
  appearance: none;
  width: 11px;
  height: 11px;
  border-radius: 50%;
  margin-top: -3.5px;
  background: var(--accent);
  transition: transform .15s;
}
input[type="range"]:is(:hover,:focus-visible)::-webkit-slider-thumb { transform: scale(1.25); }
input:disabled { opacity: .6; cursor: default; }
.seek { width: 100%; }
.timeline { position: relative; }
.ab-toggle { width:42px; font-size:12px; font-weight:650; white-space:nowrap; }
.ab-toggle.marking { background:var(--active-bg); color:var(--signal); }
.ab-track {
  position:absolute;
  inset:auto 5.5px 0;
  height:3px;
  pointer-events:none;
  color:#ffbf53;
}
:root[data-theme="light"] .ab-track { color:#ac6400; }
.ab-range,.ab-point { position:absolute; background:currentColor; border-radius:2px; }
.ab-range { height:100%; min-width:2px; }
.ab-point { bottom:0; width:3px; height:10px; transform:translateX(-50%); }
.subtitle-buffer {
  position: absolute;
  pointer-events: none;
  inset: 0 5.5px auto;
  height: 3px;
  overflow: hidden;
  border-radius: 3px;
  background: var(--border-soft);
}
.buffer-range {
  position: absolute;
  height: 100%;
  min-width: 1px;
  background: var(--subtitle-buffer);
  border-radius: inherit;
}
.volume { width: 74px; }
@container (max-width: 700px) {
  .controls,.cue-controls { gap: 2px; }
  .time { font-size: 11px; }
  .volume { width: 46px; }
}
@container (max-width: 550px) {
  .volume,.time span { display: none; }
  button,.play { width: 30px; height: 30px; }
  .controls,.cue-controls { gap: 0; }
}
@container (max-width: 425px) {
  .controls { flex-wrap: wrap; }
  .time { display: none; }
}
</style>
