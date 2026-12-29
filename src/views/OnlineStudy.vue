<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { api, ipcMessage } from '../lib/desktop'
import { useActivity } from '../composables/useActivity'
import { useTokenizer } from '../composables/useTokenizer'
import SubtitleLine, { type LookupInfo } from '../components/SubtitleLine.vue'
import WordPopup from '../components/WordPopup.vue'

const props = defineProps<{ source: { url: string; key: string } }>()
defineEmits<{ library: []; dictionaries: [] }>()
const activity = useActivity()
const tokenizer = useTokenizer()
const stage = ref<HTMLElement>()
const embed = computed(() => {
  const source = new URL(props.source.url)
  const id = source.pathname.split('/').pop()!
  const url = new URL('https://player.bilibili.com/player.html')
  url.searchParams.set(id.startsWith('BV') ? 'bvid' : 'aid', id.replace(/^av/, ''))
  url.searchParams.set('p', source.searchParams.get('p') || '1')
  url.searchParams.set('autoplay', '0')
  return url.href
})
type Box = { x: number; y: number; w: number; h: number }
const storageKey = 'subtrainer.online-mask.' + props.source.key
const mask = ref<Box>({ x: 0.08, y: 0.81, w: 0.84, h: 0.09 })
const covered = ref(false)
try {
  const saved = JSON.parse(localStorage.getItem(storageKey) || 'null')
  const b = saved?.box
  if (b && [b.x, b.y, b.w, b.h].every(Number.isFinite) && b.x >= 0 && b.y >= 0 && b.w > 0 && b.h > 0 && b.x + b.w <= 1.00001 && b.y + b.h <= 1.00001) {
    mask.value = b
    covered.value = saved.on === true
  }
} catch { /* Start with the default mask when settings cannot be read. */ }
watch([mask, covered], () => {
  try { localStorage.setItem(storageKey, JSON.stringify({ box: mask.value, on: covered.value })) }
  catch { message.value = '本次遮罩设置未能保存' }
})
const mode = ref<'mask' | 'ocr' | null>(null)
const drag = ref<Box>()
let start: { x: number; y: number; pointer: number } | null = null
const busy = ref(false)
const snapshot = ref<{ id: string; preview: string }>()
const original = ref(false)
const waitingOriginal = ref(false)
const originalBlocked = ref(false)
const message = ref('')
async function openOriginal() {
  if (!api || waitingOriginal.value || busy.value) return
  choose(null)
  original.value = true
  waitingOriginal.value = true
  try {
    const frame = await api.video.originalStudy(props.source.url)
    if (!alive) return
    if (frame === 'blocked') {
      original.value = false
      originalBlocked.value = true
      message.value = 'B 站拒绝了原站窗口的访问（412），已返回当前分 P。'
    } else if (frame) {
      originalBlocked.value = false
      snapshot.value = frame
      sentence.value = ''
      mode.value = 'ocr'
      message.value = '画面已定格，请框选日文字幕'
    } else original.value = false
  } catch (error) {
    if (alive) { original.value = false; message.value = ipcMessage(error, '无法打开哔哩哔哩') }
  } finally { waitingOriginal.value = false }
}
async function openInBrowser() {
  try { await api?.shell.openExternal(props.source.url) }
  catch (error) { message.value = ipcMessage(error, '无法打开浏览器') }
}
function showText(text: string, emptyMessage: string) {
  sentence.value = text
  message.value = text ? '' : emptyMessage
  if (text) { activity.pushLine(text, ''); activity.addChars(text.length) }
}
async function clipboardLookup() {
  if (busy.value || !api) return
  choose(null)
  sentence.value = ''
  busy.value = true
  message.value = '正在识别截图…'
  try {
    const text = await api.video.clipboardSubtitleText()
    if (alive) showText(text, '截图内未读到日文，请重新截取字幕行')
  } catch (e) { if (alive) message.value = ipcMessage(e) }
  finally { busy.value = false }
}
const sentence = ref('')
const popup = ref<LookupInfo | null>(null)
const reload = ref(0)
let alive = true
onBeforeUnmount(() => { alive = false; if (original.value) void api?.video.closeOriginalStudy() })
function choose(target: 'mask' | 'ocr' | null) {
  snapshot.value = undefined
  mode.value = target && mode.value !== target ? target : null
  drag.value = undefined
  start = null
  popup.value = null
  message.value = ''
}
function reloadEmbed() {
  choose(null)
  if (original.value) {
    original.value = false
    void api?.video.closeOriginalStudy()
  }
  reload.value++
}
async function freezeForLookup() {
  if (busy.value || !api) return
  if (original.value) { await openOriginal(); return }
  if (snapshot.value) { choose(null); return }
  choose(null)
  busy.value = true
  sentence.value = ''
  try {
    // Paint the uncovered player before capturing, including when a mask was enabled.
    await nextTick()
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    if (!alive) return
    const frame = await api.video.captureOnlineFrame()
    if (!alive) return
    snapshot.value = frame
    mode.value = 'ocr'
    message.value = '画面已定格，请框选日文字幕'
  } catch (e) { if (alive) message.value = ipcMessage(e) }
  finally { busy.value = false }
}
function unitPoint(e: PointerEvent) {
  const rect = stage.value!.getBoundingClientRect()
  const clamp = (n: number) => Math.min(1, Math.max(0, n))
  return { x: clamp((e.clientX - rect.left) / rect.width), y: clamp((e.clientY - rect.top) / rect.height) }
}
function down(e: PointerEvent) {
  if (e.button !== 0 || start || busy.value) return
  start = { ...unitPoint(e), pointer: e.pointerId }
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  move(e)
}
function move(e: PointerEvent) {
  if (!start || e.pointerId !== start.pointer) return
  const p = unitPoint(e)
  drag.value = { x: Math.min(start.x, p.x), y: Math.min(start.y, p.y), w: Math.abs(start.x - p.x), h: Math.abs(start.y - p.y) }
}
async function up(e: PointerEvent) {
  if (!start || e.pointerId !== start.pointer || !stage.value) return
  move(e)
  const b = drag.value!
  const rect = stage.value.getBoundingClientRect()
  start = null
  drag.value = undefined
  if (b.w * rect.width < 8 || b.h * rect.height < 8) { message.value = '选区太小，请重新框选'; return }
  const selected = mode.value
  if (selected === 'mask') { choose(null); mask.value = b; covered.value = true; return }
  if (selected !== 'ocr' || !api || !snapshot.value) return
  busy.value = true
  sentence.value = ''
  message.value = '正在识别…'
  try {
    const text = await api.video.onlineFrameText(snapshot.value.id, { x: b.x, y: b.y, width: b.w, height: b.h })
    if (!alive) return
    showText(text, '未读到日文，可在定格画面上重选整行')
  } catch (e) { if (alive) message.value = ipcMessage(e) }
  finally { busy.value = false }
}
const boxStyle = (b: Box) => ({ left: b.x * 100 + '%', top: b.y * 100 + '%', width: b.w * 100 + '%', height: b.h * 100 + '%' })
function lookup(info: LookupInfo) {
  popup.value = info
  activity.addWord(info.word)
}
</script>

<template>
  <section class="online-study">
    <header>
      <button type="button" @click="$emit('library')">‹ 视频库</button>
      <strong>{{ source.key }}</strong>
      <button v-if="api" type="button" :disabled="waitingOriginal || busy" title="使用 B 站原站画质菜单，按 F2 截取当前画面查词" @click="openOriginal">原站画质学习</button>
      <button type="button" :disabled="busy" @click="reloadEmbed">{{ original ? '返回内嵌播放' : '重新加载播放器' }}</button>
    </header>
    <div ref="stage" class="stage">
      <iframe v-if="!original" :key="reload" :src="embed" title="B 站在线播放器" sandbox="allow-scripts allow-same-origin allow-presentation" allow="autoplay; encrypted-media" />
      <div v-if="covered && !mode && !busy" class="mask" :style="boxStyle(mask)"></div>
      <img v-if="snapshot" class="frozen" :src="snapshot.preview" alt="定格画面" draggable="false" />
      <div v-if="mode" class="selection" tabindex="0" :aria-label="mode === 'mask' ? '框选遮罩范围' : '框选日文字幕'"
        @pointerdown.prevent="down" @pointermove="move" @pointerup="up" @pointercancel="choose(null)" @keydown.esc="choose(null)">
        <div v-if="drag" class="outline" :style="boxStyle(drag)"></div>
      </div>
    </div>
    <div class="tools">
      <label><input v-model="covered" type="checkbox" :disabled="busy || original" /> 字幕遮罩</label>
      <button type="button" :aria-pressed="mode === 'mask'" :disabled="busy || original" @click="choose('mask')">{{ mode === 'mask' ? '取消框选' : '框选遮罩' }}</button>
      <button v-if="api" type="button" :aria-pressed="mode === 'ocr'" :disabled="busy || waitingOriginal" title="字幕出现时点击，定格后拖选日文" @click="freezeForLookup">{{ original ? '回到原站视频' : snapshot ? '返回播放画面' : '框选日文查词' }}</button>
      <span role="status">{{ message }}</span>
    </div>
    <div v-if="originalBlocked && !original" class="tools">
      <button type="button" @click="openInBrowser">用浏览器打开</button>
      <button type="button" :disabled="busy" @click="clipboardLookup" title="截取浏览器中的日文字幕行后点击">识别剪贴板截图</button>
    </div>
    <SubtitleLine v-if="sentence" :text="sentence" lang="ja" mode="show" revealed :reveal-on-hover="false" furigana :tokenize="tokenizer.tokenize" @lookup="lookup" />
    <WordPopup v-if="popup" :key="popup.word + popup.rect.left" :info="popup" :line="sentence" @close="popup = null" @open-dictionaries="$emit('dictionaries')" />
  </section>
</template>

<style scoped>
.online-study { box-sizing: border-box; height: 100%; overflow: auto; padding: 16px clamp(12px, 3%, 40px); background:var(--panel-bg); color:var(--text); }
header, .tools { display: flex; align-items: center; flex-wrap: wrap; gap: 12px; padding-block: 8px; }
header strong { flex: 1; }
.stage { width: min(100%, calc((100vh - 215px) * 1.77778)); margin: 0 auto; aspect-ratio: 16/9; position: relative; background: black; }
iframe, .selection { width: 100%; height: 100%; border: 0; position: absolute; inset: 0; }
.frozen { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
.mask, .outline { position: absolute; pointer-events: none; }
.mask { background: #080808; }
.selection { cursor: crosshair; touch-action: none; }
.outline { outline: 2px solid var(--signal); background: rgb(255 255 255 / 12%); }
button { border:1px solid var(--border); border-radius:6px; padding:7px 11px; background:var(--btn-bg); color:var(--text); cursor:pointer; }
button:enabled:hover { background:var(--btn-hover); }
button:disabled { opacity:.55; cursor:default; }
button[aria-pressed=true] { border-color:var(--signal); color:var(--signal); background:var(--active-bg); }
.tools { margin-block: 4px; }
.tools label { cursor: pointer; }
[role=status] { color: var(--muted); }
</style>
