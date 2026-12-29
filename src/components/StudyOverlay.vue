<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { GripHorizontal } from 'lucide-vue-next'
import type { Cue } from '../types'
import type { Settings } from '../composables/useSettings'
import type { Token } from '../lib/japanese'
import { containRect, fitSubtitleLayout, type SubtitleSize } from '../lib/layout'
import { subtitleFontStyle } from '../lib/fonts'
import { groupBounds } from '../lib/hardsub'
import SubtitleLine, { type LookupInfo } from './SubtitleLine.vue'

/**
 * 识别字幕层：铺满视频容器，识别字幕画在自己的位置（settings.studyGeometry），
 * 和原字幕遮罩的位置互相独立。
 *
 * - 字号用“容器内画面高度的百分比”，窗口缩放、全屏、打开侧边栏后和原字幕保持相对大小。
 * - 文字按实际宽高避让，拖动时只保存用户设置的位置，不回写临时缩放。
 */
const props = defineProps<{
  cue: Cue | null
  settings: Settings
  /** 临时全部显示（按住 Shift 且识别字幕允许揭开） */
  revealed: boolean
  tokenize: (line: string) => Token[] | null
  /** 容器尺寸和视频尺寸，用来算出画面实际占据的区域 */
  boxWidth: number
  boxHeight: number
  videoWidth: number
  videoHeight: number
  /** 正在调整位置：画出虚线框，没有当前字幕时显示示例文字 */
  adjusting: boolean
}>()

const emit = defineEmits<{
  lookup: [info: LookupInfo]
  selecting: []
  /** 拖动：dx、dy 是这一小步移动的距离，占画面宽高的比例 */
  move: [dx: number, dy: number]
}>()

const SAMPLE: Cue = { id: -1, start: 0, end: 0, ja: 'サンプルの字幕です', zh: '这是示例字幕', other: '' }
const shown = computed(() => props.cue ?? (props.adjusting ? SAMPLE : null))
const japanese = ref<InstanceType<typeof SubtitleLine>>()
defineExpose({
  clearSelection: () => japanese.value?.clearSelection(),
})

const content = computed(() => containRect(props.boxWidth, props.boxHeight, props.videoWidth, props.videoHeight))

// 测量未变换的文字层。切换字幕、加载分词和字体、改变字距或开合侧栏都会触发重新排版。
// 只对测量结果做 transform，不改变被观察元素的排版尺寸。
const jaText = ref<HTMLElement>()
const zhText = ref<HTMLElement>()
const sizes = ref<Record<'ja' | 'zh', SubtitleSize>>({
  ja: { width: 0, height: 0 }, zh: { width: 0, height: 0 },
})
watch([jaText, zhText], ([ja, zh], _, cleanup) => {
  if (!ja || !zh) return
  const observer = new ResizeObserver(entries => {
    for (const entry of entries) {
      const size = entry.borderBoxSize[0]
      sizes.value[entry.target === ja ? 'ja' : 'zh'] = { width: size.inlineSize, height: size.blockSize }
    }
  })
  observer.observe(ja)
  observer.observe(zh)
  cleanup(() => observer.disconnect())
}, { flush: 'post' })
const layout = computed(() => fitSubtitleLayout(content.value, props.settings.studyGeometry, sizes.value))

/** 一行字所在的矩形（像素）和字体样式 */
function lineStyle(kind: 'ja' | 'zh') {
  const c = content.value
  const s = props.settings
  const g = s.studyGeometry
  const fit = layout.value[kind]
  const h = kind === 'ja' ? g.jaH : g.zhH
  return {
    left: layout.value.left + 'px',
    top: c.top + c.height * (kind === 'ja' ? g.jaY : g.zhY) + 'px',
    width: layout.value.width + 'px',
    height: c.height * h + 'px',
    '--text-y': fit.top + fit.height / 2 - fit.center + 'px',
    '--text-scale': fit.scale,
    ...subtitleFontStyle(kind, s, c.height),
  }
}
const jaStyle = computed(() => lineStyle('ja'))
const zhStyle = computed(() => lineStyle('zh'))

// ------------------------------------------------------------------ 拖动手柄

const dragging = ref(false)
let last: { x: number; y: number } | null = null

/** 手柄放在整组字幕的正上方；贴着画面顶部时放进画面里 */
const gripStyle = computed(() => {
  const c = content.value
  const g = props.settings.studyGeometry
  const b = groupBounds(g)
  const fit = layout.value
  const centerX = fit.left + fit.width / 2
  const groupTop = Math.min(c.top + c.height * b.top, fit.ja.top, fit.zh.top)
  const top = Math.max(c.top + 2, groupTop - 26)
  return { left: centerX + 'px', top: top + 'px' }
})

function onGripDown(e: PointerEvent) {
  const el = e.currentTarget as HTMLElement
  el.setPointerCapture(e.pointerId)
  last = { x: e.clientX, y: e.clientY }
  dragging.value = true
  // 拖动手柄时不要触发下面视频的“点击播放/暂停”，也不要选中文字
  e.preventDefault()
  e.stopPropagation()
}

function onGripMove(e: PointerEvent) {
  if (!dragging.value || !last) return
  const c = content.value
  if (c.width <= 0 || c.height <= 0) return
  emit('move', (e.clientX - last.x) / c.width, (e.clientY - last.y) / c.height)
  last = { x: e.clientX, y: e.clientY }
}

function onGripUp(e: PointerEvent) {
  const el = e.currentTarget as HTMLElement
  if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId)
  dragging.value = false
  last = null
}
</script>

<template>
  <div class="overlay">
    <template v-if="shown">
      <!-- 每种语言独立定位，允许中文或日文在上方。 -->
      <div class="line-box" :class="{ adjusting }" :style="zhStyle">
        <span v-if="adjusting" class="tag">识别字幕 中文行</span>
        <div ref="zhText" class="caption-text">
          <SubtitleLine
            :text="shown.zh"
            lang="zh"
            :mode="settings.zhMode"
            :revealed="revealed"
            :reveal-on-hover="settings.reveal"
            :furigana="false"
          />
        </div>
      </div>
      <div class="line-box" :class="{ adjusting }" :style="jaStyle">
        <span v-if="adjusting" class="tag ja">识别字幕 日文行</span>
        <div ref="jaText" class="caption-text">
          <SubtitleLine
            ref="japanese"
            :key="shown.start + ':' + shown.end"
            :text="shown.ja"
            lang="ja"
            :mode="settings.jaMode"
            :revealed="revealed"
            :reveal-on-hover="settings.reveal"
            :furigana="settings.furigana"
            :highlight-words="settings.highlightWords && shown !== SAMPLE"
            :tokenize="tokenize"
            @lookup="$emit('lookup', $event)"
            @selecting="$emit('selecting')"
          />
        </div>
      </div>
    </template>

    <div
      v-if="shown || dragging"
      class="grip"
      :class="{ dragging, adjusting }"
      :style="gripStyle"
      title="按住拖动，移动识别字幕的位置"
      @pointerdown="onGripDown"
      @pointermove="onGripMove"
      @pointerup="onGripUp"
      @pointercancel="onGripUp"
    >
      <GripHorizontal :size="17" />
    </div>
  </div>
</template>

<style scoped>
.overlay {
  --ja-color: #fff;
  --zh-color: #d6d6db;
  --ruby-color: #ffdfb2;
  --hover-bg: color-mix(in srgb, var(--accent) 65%, #111);
  position: absolute;
  inset: 0;
  /* 容器本身不拦截鼠标，只有字幕文字和手柄可操作，这样点视频空白处仍然是播放/暂停 */
  pointer-events: none;
  overflow: hidden;
}
.line-box {
  position: absolute;
  display: flex;
  align-items: center;
  justify-content: center;
  text-align: center;
  /* 白字深色描边：叠在任何画面上都清楚 */
  text-shadow:
    0 0 4px rgba(0, 0, 0, 0.95),
    1px 1px 2px rgba(0, 0, 0, 0.95),
    -1px -1px 2px rgba(0, 0, 0, 0.95);
}
/* 先给略长的字幕最多 25% 的排版余量，等比缩小到框内。更长的句子均衡分行。
   每个 .row 对应字幕文件的一行，保留原有换行和逐字查词节点。 */
.caption-text {
  flex: none;
  width: max-content;
  max-width: 125%;
  transform: translateY(var(--text-y)) scale(var(--text-scale));
  pointer-events: auto;
}
.caption-text :deep(.row) {
  text-wrap: balance;
  overflow-wrap: anywhere;
}
.caption-text .line.ja::before {
  content: '';
  position: absolute;
  inset: -3px -10px;
}
.caption-text .line.ja { position: relative; }
.line-box :deep(.line.ja .row) { position: relative; }
.line-box.adjusting {
  outline: 2px dashed #7dd3fc;
  outline-offset: -1px;
  background: rgba(125, 211, 252, 0.1);
  border-radius: 6px;
}
.tag {
  position: absolute;
  left: 4px;
  top: -18px;
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 11px;
  color: #08222e;
  background: #7dd3fc;
  white-space: nowrap;
  text-shadow: none;
  pointer-events: none;
}
.tag.ja {
  top: auto;
  bottom: 100%;
}

.grip {
  position: absolute;
  transform: translateX(-50%);
  display: grid;
  place-items: center;
  padding: 2px 12px;
  border-radius: 999px;
  background: rgba(20, 22, 26, 0.8);
  border: 1px solid rgba(255, 255, 255, 0.25);
  color: #e6e8ec;
  font-size: 11px;
  line-height: 18px;
  white-space: nowrap;
  pointer-events: auto;
  cursor: grab;
  user-select: none;
  touch-action: none;
  opacity: 0;
  transition: opacity 0.15s;
}
.overlay:hover .grip,
.grip.adjusting,
.grip.dragging {
  opacity: 1;
}
.grip.dragging {
  cursor: grabbing;
}
</style>
