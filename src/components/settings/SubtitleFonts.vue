<script setup lang="ts">
import type { Settings } from '../../composables/useSettings'
import { subtitleFontStyle } from '../../lib/fonts'
import FontPicker from './FontPicker.vue'

defineProps<{ settings: Settings; compact?: boolean; episode?: boolean; hasCustomSizes?: boolean }>()
defineEmits<{ resetSizes: [] }>()
const sizes = [
  { key: 'jaSize', label: '日文字号' },
  { key: 'zhSize', label: '中文字号' },
] as const
</script>

<template>
  <section class="font-editor" :class="{ compact }">
    <div class="sample" aria-label="字幕预览">
      <div lang="ja" :style="subtitleFontStyle('ja', settings, compact ? 375 : 500)">
        <ruby v-if="settings.furigana">明日<rt>あした</rt></ruby><template v-else>明日</template>、またね。
      </div>
      <div lang="zh" :style="subtitleFontStyle('zh', settings, compact ? 375 : 500)">明天见。</div>
    </div>
    <div class="pickers">
      <FontPicker v-model="settings.jaFont" kind="ja" label="日文字体" />
      <FontPicker v-model="settings.zhFont" kind="zh" label="中文字体" />
    </div>
    <label v-for="s in sizes" :key="s.key" class="size">
      {{ s.label }}
      <input v-model.number="settings[s.key]" type="range" min="2" max="8" step="0.1" :aria-label="s.label" />
      <span>{{ settings[s.key].toFixed(1) }}%</span>
    </label>
    <label class="size">字间距
      <input v-model.number="settings.letterSpacing" type="range" min="0" max="0.2" step="0.01" aria-label="字间距" />
      <span>{{ settings.letterSpacing.toFixed(2) }}em</span>
    </label>
    <div class="checks">
      <label><input v-model="settings.bold" type="checkbox" />加粗</label>
      <label v-if="!compact"><input v-model="settings.highlightWords" type="checkbox" />高亮未掌握的收藏单词</label>
      <label v-if="compact"><input v-model="settings.furigana" type="checkbox" />汉字上方显示读音</label>
      <button v-if="episode && hasCustomSizes" type="button" @click="$emit('resetSizes')">使用默认字号</button>
    </div>
    <p v-if="episode">字号只对本集生效，其他样式在各集间共享。</p>
    <p v-else>字号按画面高度的百分比设置。单独调整过字号的剧集保留原设置。画面中烧录的字幕无法更改字体。</p>
  </section>
</template>

<style scoped>
.font-editor { padding:0 0 18px; font-size:14px; }
.sample { min-height:124px; display:grid; align-content:center; gap:6px; background:#202633; color:#fff; text-align:center; line-height:1.4; padding:16px 6px; border-radius:10px; overflow-wrap:anywhere; }
rt { font-size:.5em; }
.pickers { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:16px; margin-top:10px; }
.size { display:grid; align-items:center; grid-template-columns:5em minmax(0,1fr) 5em; min-height:34px; gap:8px; }
.size span { text-align:right; font-variant-numeric:tabular-nums; }
input { accent-color:var(--accent); cursor:pointer; margin:0; }
input[type=range] { width:100%; min-width:0; }
.checks, .checks label { display:flex; align-items:center; gap:6px; flex-wrap:wrap; }
.checks { margin-top:10px; gap:8px 20px; }
.checks label { cursor:pointer; }
button { border:0; background:transparent; padding:0; color:var(--signal); font:inherit; cursor:pointer; }
button:hover { text-decoration:underline; }
p { margin:12px 0 0; color:var(--muted); font-size:13px; line-height:1.6; }
.compact { padding-bottom:0; font-size:13px; }
.compact .sample { min-height:94px; }
.compact .pickers { grid-template-columns:1fr; gap:0; }
.compact p { font-size:12px; }
@media(max-width:560px) { .pickers { grid-template-columns:1fr; gap:0; } }
</style>
