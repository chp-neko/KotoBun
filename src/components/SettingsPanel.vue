<script setup lang="ts">
import { practiceCounts, practiceGaps } from '../composables/useSentencePractice'
import { computed, ref } from 'vue'
import type { SubtitleFileInfo, LangSetting } from '../types'
import type { Settings } from '../composables/useSettings'
import { DEFAULT_GEOMETRY } from '../lib/hardsub'
import ModeSwitch from './settings/ModeSwitch.vue'
import SubtitleFonts from './settings/SubtitleFonts.vue'
import DictionaryManager from './settings/DictionaryManager.vue'
import { isDesktop } from '../lib/desktop'

/** cover：遮挡原字幕；subs：加载识别字幕；font：识别字幕的字体；dict：词典（只有桌面版有） */
export type TabId = 'cover' | 'subs' | 'font' | 'dict' | 'series'

const props = defineProps<{
  settings: Settings
  episode: boolean
  hasCustomSizes: boolean
  tab: TabId
  /** 位置是否来自识别工具生成的位置文件 */
  hasLayoutFile: boolean
  files: SubtitleFileInfo[]
  cueCount: number
  sideOpen: boolean
  tokenizerStatus: 'loading' | 'ready' | 'error'
  tokenizerError: string
  offset: number
}>()

const emit = defineEmits<{
  'update:tab': [t: TabId]
  'update:offset': [v: number]
  'update:sideOpen': [v: boolean]
  close: []
  resetSizes: []
  addSubtitles: [files: File[]]
  removeSubtitle: [id: number]
  setLang: [id: number, lang: LangSetting]
  importLayout: [file: File]
}>()

const tabs: { id: TabId; label: string }[] = [
  { id: 'cover', label: '遮挡原字幕' },
  { id: 'subs', label: '加载字幕' },
  { id: 'font', label: '字体' },
  ...(isDesktop ? [{ id: 'dict' as const, label: '词典' }] : []),
  ...(isDesktop ? [{ id: 'series' as const, label: '剧集' }] : []),
]

const subInput = ref<HTMLInputElement | null>(null)
const layoutInput = ref<HTMLInputElement | null>(null)

function onSubs(e: Event) {
  const el = e.target as HTMLInputElement
  if (el.files?.length) emit('addSubtitles', Array.from(el.files))
  el.value = ''
}
function onLayout(e: Event) {
  const el = e.target as HTMLInputElement
  const f = el.files?.[0]
  if (f) emit('importLayout', f)
  el.value = ''
}

function bump(delta: number) {
  emit('update:offset', Math.round((props.offset + delta) * 10) / 10)
}

const maskG = computed(() => props.settings.maskGeometry)
const studyG = computed(() => props.settings.studyGeometry)

const sliders = [
  { key: 'zhY', label: '中文行 上边', min: 0.3, max: 1 },
  { key: 'zhH', label: '中文行 高度', min: 0.02, max: 0.3 },
  { key: 'jaY', label: '日文行 上边', min: 0.3, max: 1 },
  { key: 'jaH', label: '日文行 高度', min: 0.02, max: 0.3 },
  { key: 'x', label: '左边界', min: 0, max: 0.6 },
  { key: 'w', label: '宽度', min: 0.2, max: 1 },
] as const

/** 导入了字幕，但原字幕还露在画面上：提示去遮挡，不替用户做决定 */
const needCoverHint = computed(() => props.cueCount > 0 && !props.settings.coverEnabled)

function widenMask() {
  props.settings.maskGeometry = { ...maskG.value, x: 0, w: 1 }
}

function resetMask() {
  props.settings.maskGeometry = { ...DEFAULT_GEOMETRY }
}
/** 让识别字幕回到原字幕的位置 */
function alignStudy() {
  props.settings.studyGeometry = { ...props.settings.maskGeometry }
}
</script>

<template>
  <div class="capsule" role="tablist">
    <button
      v-for="t in tabs"
      :key="t.id"
      role="tab"
      :aria-selected="tab === t.id"
      :class="{ on: tab === t.id }"
      @click="emit('update:tab', t.id)"
    >
      {{ t.label }}
    </button>
    <span class="sep" />
    <button class="close" title="收起 (Tab / Esc)" @click="emit('close')">收起</button>
  </div>

  <div :key="tab" class="panel">
    <slot v-if="tab === 'subs'" name="subtitle-actions" :choose-file="() => subInput?.click()" />
    <!-- ============ 遮挡原字幕：视频画面里烧录的字幕，只能盖住 ============ -->
    <section v-if="tab === 'cover'">
      <label class="switch">
        <input v-model="settings.coverEnabled" type="checkbox" />
        <span>遮挡视频画面里烧录的字幕</span>
      </label>
      <p class="note">字幕烧在画面上，没有文字，只能在它的位置盖一层模糊或涂黑。</p>

      <ModeSwitch v-model="settings.origJaMode" label="日文行" />
      <ModeSwitch v-model="settings.origZhMode" label="中文行" />
      <label class="check" title="打开后，鼠标移到被遮住的原字幕上、或按住 Shift，会临时露出原字幕。和识别字幕无关">
        <input v-model="settings.origReveal" type="checkbox" /> 悬停或按住 Shift 时临时露出原字幕
      </label>

      <h3>遮罩的位置</h3>
      <slot name="region-retry" />
      <p class="note">让<b class="y">黄色虚线框</b>对准原字幕。播放时左右会自动加宽，长句仍露字时可铺满宽度。</p>
      <label v-for="s in sliders" :key="s.key" class="slider">
        {{ s.label }} <b>{{ (maskG[s.key] * 100).toFixed(1) }}%</b>
        <input v-model.number="maskG[s.key]" type="range" :min="s.min" :max="s.max" step="0.002" />
      </label>
      <div class="btns">
        <button type="button" class="widen-mask" @click="widenMask">铺满宽度</button>
        <button @click="layoutInput?.click()">导入位置文件…</button>
        <button @click="resetMask">恢复默认</button>
        <input ref="layoutInput" type="file" accept=".json" hidden @change="onLayout" />
      </div>
      <p class="note" v-if="hasLayoutFile">已使用识别工具生成的位置文件。</p>
      <p class="note" v-else>
        识别工具处理视频时会生成 <code>*.layout.json</code>，导入后遮罩和识别字幕会自动对准原字幕。
      </p>
    </section>

    <!-- ============ 加载字幕：识别出来的字幕，可以点词查词 ============ -->
    <section v-else-if="tab === 'subs'">
      <div v-if="needCoverHint" class="hint">
        视频里原来的字幕还在画面上，会和识别字幕重叠。
        <button @click="settings.coverEnabled = true">遮挡原字幕</button>
      </div>

      <h3 class="first">识别字幕的显示</h3>
      <ModeSwitch v-model="settings.jaMode" label="日文行" />
      <ModeSwitch v-model="settings.zhMode" label="中文行" />
      <label class="check" title="打开后，鼠标移到被模糊/隐藏的识别字幕上、或按住 Shift，会临时显示。和原字幕无关">
        <input v-model="settings.reveal" type="checkbox" /> 悬停或按住 Shift 时临时显示
      </label>
      <p class="keys">快捷键：<kbd>J</kbd> 日文　<kbd>C</kbd> 中文</p>

      <h3>识别字幕的位置</h3>
      <p class="note">
        画面上的<b class="b">蓝色虚线框</b>是识别字幕。可以拖动滑块，也可以直接在画面上按住字幕上方的
        <kbd>⠿ 拖动</kbd> 手柄移动。和遮罩的位置互不影响。
      </p>
      <label v-for="s in sliders" :key="s.key" class="slider">
        {{ s.label }} <b>{{ (studyG[s.key] * 100).toFixed(1) }}%</b>
        <input v-model.number="studyG[s.key]" type="range" :min="s.min" :max="s.max" step="0.002" />
      </label>
      <div class="btns">
        <button @click="alignStudy">对齐到原字幕的位置</button>
      </div>

      <h3>学习</h3>
      <div class="practice-options">
        <label>单句精听
          <select v-model.number="settings.practiceCount" class="practice-count" aria-label="精听遍数">
            <option v-for="n in practiceCounts" :key="n" :value="n">{{ n }} 遍</option>
          </select>
        </label>
        <label>跟读间隔
          <select v-model.number="settings.practiceGap" class="practice-gap" aria-label="跟读间隔">
            <option v-for="n in practiceGaps" :key="n" :value="n">{{ n ? n + ' 秒' : '无间隔' }}</option>
          </select>
        </label>
      </div>
      <label class="check"><input v-model="settings.highlightWords" class="highlight-words" type="checkbox" /> 高亮未掌握的收藏单词</label>
      <label class="check"><input v-model="settings.pauseOnWordClick" type="checkbox" /> 点词时暂停视频</label>
      <label class="check" title="每句话说完后自动暂停，适合精听"><input v-model="settings.pauseAtCueEnd" type="checkbox" /> 每句结束后暂停</label>
      <label class="check">
        <input :checked="sideOpen" type="checkbox" @change="emit('update:sideOpen', ($event.target as HTMLInputElement).checked)" />
        显示右侧句子列表
      </label>
      <div class="offset" title="字幕和画面对不上时调整。正数 = 字幕更晚出现">
        字幕时间偏移
        <button @click="bump(-0.5)">−0.5</button>
        <b>{{ offset > 0 ? '+' : '' }}{{ offset.toFixed(1) }}s</b>
        <button @click="bump(0.5)">+0.5</button>
        <button v-if="offset !== 0" @click="emit('update:offset', 0)">重置</button>
      </div>
      <p class="status" :class="tokenizerStatus" :title="tokenizerError">
        <template v-if="tokenizerStatus === 'loading'">分词器加载中…（首次约几秒）</template>
        <template v-else-if="tokenizerStatus === 'ready'">分词器就绪，可以点词</template>
        <template v-else>分词器加载失败，点词功能不可用</template>
      </p>
      <details class="subtitle-files">
        <summary>管理字幕文件</summary>
        <div class="btns">
          <button class="primary" @click="subInput?.click()">导入字幕（srt / ass / vtt）…</button>
          <input ref="subInput" type="file" accept=".srt,.vtt,.ass,.ssa" multiple hidden @change="onSubs" />
        </div>
        <ul class="files">
          <li v-for="f in files" :key="f.id">
            <div class="fname" :title="f.name">{{ f.name }}</div>
            <div class="fmeta">
              <small>{{ f.source }} · 日 {{ f.stats.ja }} · 中 {{ f.stats.zh }}</small>
              <select
                :value="f.lang"
                title="这个文件的语言。纯汉字的日文句子靠自动判断会被当成中文，识别工具生成的文件请选对应语言"
                @change="emit('setLang', f.id, ($event.target as HTMLSelectElement).value as LangSetting)"
              >
                <option value="auto">自动</option>
                <option value="ja">日文</option>
                <option value="zh">中文</option>
              </select>
              <button class="x" title="移除" @click="emit('removeSubtitle', f.id)">✕</button>
            </div>
          </li>
          <li v-if="files.length === 0 && cueCount" class="empty">已载入 {{ cueCount }} 句，整集识别完成后可在这里管理字幕文件。</li>
          <li v-else-if="files.length === 0" class="empty">还没有字幕。导入后，字幕会出现在画面上，可以点词查词。</li>
        </ul>
      </details>
    </section>

    <slot v-else-if="tab === 'series'" name="series" />

    <!-- ============ 词典：只有桌面版 ============ -->
    <DictionaryManager v-else-if="tab === 'dict'" />

    <!-- ============ 字体：只影响识别字幕 ============ -->
    <SubtitleFonts v-else-if="tab === 'font'" :settings="settings" compact :episode="episode"
      :has-custom-sizes="hasCustomSizes" @reset-sizes="emit('resetSizes')" />
  </div>
</template>

<style scoped>
.capsule {
  max-width: 100%;
  flex: none;
  flex-wrap: wrap;
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 4px;
  border-radius: 999px;
  background: var(--bar-bg);
  border: 1px solid var(--border);
  box-shadow: 0 4px 16px #0003;
}
.capsule button {
  padding: 5px 10px;
  border: none;
  border-radius: 999px;
  background: transparent;
  color: var(--muted);
  cursor: pointer;
  font-size: 13px;
}
.capsule button:hover {
  color: var(--text);
  background: var(--btn-hover);
}
.capsule button.on {
  background: var(--accent);
  color: var(--on-accent);
}
.sep {
  width: 1px;
  height: 16px;
  margin: 0 4px;
  background: var(--border);
}
.capsule .close {
  font-size: 12px;
}

.panel {
  margin-top: 8px;
  width: min(100%, 360px);
  min-height: 0;
  max-height: min(72vh, 600px);
  overflow-y: auto;
  padding: 10px 14px 14px;
  border-radius: 8px;
  background: var(--popup-bg);
  color: var(--text);
  border: 1px solid var(--border);
  box-shadow: 0 8px 24px #0003;
  font-size: 13px;
}
h3 {
  margin: 14px 0 2px;
  padding-top: 10px;
  border-top: 1px solid var(--border-soft);
  font-size: 13px;
  color: var(--text);
}
h3.first {
  margin-top: 2px;
  padding-top: 0;
  border-top: none;
}
.note {
  margin: 3px 0 6px;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.6;
}
.note .y {
  color: var(--warning);
  font-weight: 500;
}
.note .b {
  color: var(--accent);
  font-weight: 500;
}
.keys {
  margin: 4px 0 0;
  color: var(--muted);
  font-size: 12px;
}
code {
  padding: 0 4px;
  border-radius: 4px;
  background: var(--btn-bg);
}
.switch {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 0;
  font-size: 14px;
  font-weight: 500;
  cursor: pointer;
}
.switch input {
  width: 16px;
  height: 16px;
}
.check {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 0;
  cursor: pointer;
  user-select: none;
}
.practice-options { display:flex; align-items:center; flex-wrap:wrap; gap:8px 16px; margin:6px 0 10px; }
.practice-options label { display:flex; gap:6px; align-items:center; font-size:13px; }
.practice-options select {
  font:inherit; color:var(--text); background:var(--bar-bg); border:1px solid var(--border);
  border-radius:6px; padding:4px; cursor:pointer;
}
.slider {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 5px 0;
  color: var(--muted);
  font-size: 12px;
}
.slider b {
  color: var(--text);
  font-weight: 500;
  float: right;
}
.slider input {
  width: 100%;
}
.btns {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  margin: 8px 0;
}
.btns button,
.offset button,
.hint button {
  padding: 5px 11px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--btn-bg);
  color: var(--text);
  cursor: pointer;
  font-size: 12px;
}
.btns button:hover,
.offset button:hover,
.hint button:hover {
  background: var(--btn-hover);
}
.btns .primary {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--on-accent);
}
.hint {
  display: flex;
  align-items: center;
  gap: 10px;
  justify-content: space-between;
  margin: 8px 0;
  padding: 8px 10px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--warning) 9%, var(--popup-bg));
  border: 1px solid var(--border);
  color: var(--warning);
  font-size: 12px;
  line-height: 1.5;
}
.hint button {
  flex: none;
}
.subtitle-files { margin-top: 12px; border-top: 1px solid var(--border-soft); }
.subtitle-files summary { padding: 8px 0; color: var(--muted); cursor: pointer; }
.files {
  list-style: none;
  margin: 8px 0;
  padding: 0;
}
.files li {
  padding: 7px 0;
  border-bottom: 1px solid var(--border-soft);
}
.files .empty {
  color: var(--muted);
  border: none;
  font-size: 12px;
}
.fname {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
}
.fmeta {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 3px;
}
.fmeta small {
  color: var(--muted);
  flex: 1;
}
.fmeta select {
  background: var(--btn-bg);
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: 5px;
  font-size: 11px;
}
.x {
  border: none;
  background: none;
  color: var(--muted);
  cursor: pointer;
}
.x:hover {
  color: var(--text);
}
.offset {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  padding: 8px 0;
  color: var(--muted);
  font-size: 12px;
}
.offset b {
  min-width: 46px;
  text-align: center;
  color: var(--text);
  font-weight: 500;
}
.status {
  margin: 6px 0 0;
  font-size: 12px;
  color: var(--muted);
}
.status.ready {
  color: var(--success);
}
.status.error {
  color: var(--danger);
}
</style>
