<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { measureSubtitle } from '../lib/subtitle/selection'
import type { DisplayMode } from '../types'
import type { Token } from '../lib/japanese'
import { isPendingWord } from '../lib/studyBook'

export interface LookupInfo {
  /** 用来查词的文本（词的基本形，或用户选中的文本） */
  word: string
  /** 字幕里实际出现的形式 */
  surface: string
  /** 仅拖选时提供，指向去掉选区首尾空白后的原句起点。 */
  selectionStart?: number
  reading: string
  pos: string
  rect: { left: number; right: number; top: number; bottom: number }
}

const props = defineProps<{
  text: string
  lang: 'ja' | 'zh' | 'other'
  mode: DisplayMode
  /** 临时全部显示（按住 Shift） */
  revealed: boolean
  revealOnHover: boolean
  furigana: boolean
  highlightWords?: boolean
  /** 字号（px）。不传时继承外层（覆盖层用百分比字号，随画面缩放） */
  fontSize?: number
  tokenize?: (line: string) => Token[] | null
}>()

const emit = defineEmits<{ lookup: [info: LookupInfo]; selecting: [] }>()
const root = ref<HTMLElement>()
const selecting = ref(false)

const lines = computed(() => (props.text === '' ? [] : props.text.split('\n')))
const concealed = computed(() => props.mode !== 'show' && !props.revealed && !selecting.value)

function tokensOf(line: string): Token[] | null {
  if (props.lang !== 'ja' || !props.tokenize) return null
  return props.tokenize(line)
}

function hasRuby(t: Token): boolean {
  return t.ruby.some((p) => p.ruby)
}

function rectOf(r: DOMRect) {
  return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }
}

let drag: { id: number; x: number; y: number; layout?: ReturnType<typeof measureSubtitle>; anchor: number; end: number } | undefined
let ignoreClick = false

function clearSelection() {
  const sel = window.getSelection()
  if (sel?.anchorNode && root.value?.contains(sel.anchorNode)) sel.removeAllRanges()
}

function cancelDrag() {
  if (drag) {
    ignoreClick = true
    clearSelection()
  }
  drag = undefined
  selecting.value = false
}
watch(() => props.text, () => { cancelDrag(); clearSelection() })

function begin(e: PointerEvent) {
  if (props.lang !== 'ja' || !e.isPrimary || e.button !== 0) return
  e.preventDefault()
  ignoreClick = concealed.value && !props.revealOnHover
  if (ignoreClick) return
  clearSelection()
  const target = e.target as Element
  target.setPointerCapture(e.pointerId)
  drag = { id: e.pointerId, x: e.clientX, y: e.clientY, anchor: -1, end: -1 }
}

function extend(e: PointerEvent) {
  if (!drag || drag.id !== e.pointerId || !root.value) return
  if (!drag.layout) {
    if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 4) return
    ignoreClick = true
    drag.layout = measureSubtitle(root.value)
    if (!drag.layout) return
    drag.anchor = drag.layout.nearest(drag.x, drag.y)
    selecting.value = true
    emit('selecting')
  }
  const end = drag.layout.nearest(e.clientX, e.clientY)
  if (drag.end !== end) {
    drag.end = end
    drag.layout.select(drag.anchor, end)
  }
}

function finish(e: PointerEvent) {
  if (!drag || drag.id !== e.pointerId) return
  extend(e)
  const finished = drag
  drag = undefined
  selecting.value = false
  if (finished.layout) {
    const { text, selectionStart, range } = finished.layout.select(finished.anchor, finished.end)
    if (text) lookupText(text, selectionStart, range)
  }
}

defineExpose({ clearSelection })

function onTokenClick(t: Token, ev: MouseEvent) {
  if (!t.clickable || (ev.detail && ignoreClick)) return
  const el = ev.currentTarget as HTMLElement
  emit('lookup', {
    word: t.base,
    surface: t.surface,
    reading: t.reading,
    pos: t.pos,
    rect: rectOf(el.getBoundingClientRect()),
  })
}

function lookupText(text: string, selectionStart: number, range: Range) {
  emit('lookup', {
    word: text,
    surface: text,
    selectionStart,
    reading: tokensOf(text)?.find(token => token.surface === text)?.reading ?? '',
    pos: '',
    rect: rectOf(range.getBoundingClientRect()),
  })
}
</script>

<template>
  <div
    v-if="lines.length > 0"
    ref="root"
    class="line"
    :class="[lang, { concealed, hoverable: revealOnHover }, concealed ? mode : '']"
    :style="fontSize ? { fontSize: fontSize + 'px' } : undefined"
    @pointerdown="begin"
    @pointermove="extend"
    @pointerup="finish"
    @pointercancel="cancelDrag"
    @lostpointercapture="cancelDrag"
    @click.stop
    @dblclick.stop
  >
    <div v-for="(line, i) in lines" :key="i" class="row">
      <template v-if="tokensOf(line)">
        <span
          v-for="(t, j) in tokensOf(line)"
          :key="j"
          class="tok"
          :class="{ clickable: t.clickable, 'saved-word': highlightWords && tokenize && isPendingWord(t, tokenize) }"
          @click="onTokenClick(t, $event)"
        >
          <template v-if="furigana && hasRuby(t)">
            <template v-for="(p, k) in t.ruby" :key="k">
              <ruby v-if="p.ruby">{{ p.text }}<rt>{{ p.ruby }}</rt></ruby>
              <template v-else>{{ p.text }}</template>
            </template>
          </template>
          <template v-else>{{ t.surface }}</template>
        </span>
      </template>
      <template v-else>{{ line }}</template>
    </div>
  </div>
</template>

<style scoped>
.line {
  line-height: 1.5;
  transition: filter 0.15s, color 0.15s, background-color 0.15s;
}
.line {
  font-family: inherit;
  font-weight: inherit;
  letter-spacing: inherit;
}
.line.ja {
  color: var(--ja-color);
  touch-action: none;
  cursor: text;
  /* 给假名留出空间，避免有/无注音时行高跳动 */
  line-height: 1.7;
}
.line.ja ::selection { background: #b53f31; color: white; text-shadow: none; }
.line.zh {
  color: var(--zh-color);
}
.line.other {
  color: var(--muted);
  font-size: 0.7em;
}

.row {
  white-space: pre-wrap;
}

.tok.clickable {
  cursor: pointer;
  border-radius: 4px;
}
.tok.clickable:hover {
  background: var(--hover-bg);
}

/* 只在字幕可见时绘制，避免在隐藏和模糊模式下泄露生词位置。 */
.line:not(.concealed) .tok.saved-word,
.line.concealed.hoverable:hover .tok.saved-word {
  background-color: rgb(235 142 33 / 24%);
  box-shadow: inset 0 -0.105em #ffb54b;
}
.line:not(.concealed) .tok.saved-word:hover,
.line.concealed.hoverable:hover .tok.saved-word:hover {
  background-color: rgb(235 142 33 / 42%);
}

rt {
  font-size: 0.45em;
  color: var(--ruby-color);
  user-select: none; /* 选中文本时不要把读音一起复制进去 */
}

/* 模糊 */
.concealed.blur {
  filter: blur(8px);
  user-select: none;
}
/* 隐藏：保留占位，避免布局跳动 */
.concealed.hide {
  color: transparent;
  background: var(--placeholder-bg);
  text-shadow: none;
  border-radius: 6px;
  user-select: none;
}
.concealed.hide rt {
  color: transparent;
}
.concealed.hide .tok.clickable:hover {
  background: transparent;
}

/* 悬停揭示 */
.concealed.hoverable:hover {
  filter: none;
  user-select: auto;
}
.concealed.hide.hoverable:hover {
  color: var(--ja-color);
  text-shadow: inherit;
  background: transparent;
}
.concealed.hide.hoverable.zh:hover {
  color: var(--zh-color);
}
.concealed.hide.hoverable:hover rt {
  color: var(--ruby-color);
}
</style>
