<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import type { DisplayMode } from '../types'
import type { Geometry } from '../lib/hardsub'
import { containRect, maskCoverage, maskRect, pointInRect, type Rect } from '../lib/layout'

/**
 * 原字幕遮罩：视频里烧的字幕没有文本，只能在对应位置盖一层模糊或涂黑。
 *
 * 只在开启遮挡的行接住点击，悬停和 Shift 临时揭开时也保持相同范围。
 *
 * 和识别字幕完全隔离：
 *  - 识别字幕通常正叠在原字幕的位置上。鼠标移到识别字幕（或设置面板、查词弹窗）上时，
 *    不算“悬停在原字幕上”，不会把遮罩揭开。
 *  - 是否允许悬停/Shift 揭开，由父组件按「原字幕」自己的开关决定（revealOnHover / revealed），
 *    和识别字幕的开关互不影响。
 */
const props = defineProps<{
  /** 是否遮挡。关闭时不画遮罩（调整位置时仍然画出虚线框，方便对位） */
  enabled: boolean
  geometry: Geometry
  jaMode: DisplayMode
  zhMode: DisplayMode
  videoWidth: number
  videoHeight: number
  /** 临时全部揭开（按住 Shift 且原字幕允许揭开） */
  revealed: boolean
  /** 鼠标悬停在被遮住的原字幕上时揭开 */
  revealOnHover: boolean
  /** 正在调整位置：画出虚线框 */
  adjusting: boolean
}>()

/** 这些元素盖在原字幕上面，鼠标在它们上面时不算悬停在原字幕上 */
const OTHER_LAYERS = '.overlay, .float, .popup'

const root = ref<HTMLElement | null>(null)
const box = ref({ w: 0, h: 0 })
const pointer = ref<{ x: number; y: number } | null>(null)

let ro: ResizeObserver | null = null
let parent: HTMLElement | null = null

function onMove(e: MouseEvent) {
  const target = e.target as Element | null
  if (target?.closest?.(OTHER_LAYERS)) {
    pointer.value = null
    return
  }
  const r = root.value?.getBoundingClientRect()
  if (r) pointer.value = { x: e.clientX - r.left, y: e.clientY - r.top }
}
const onLeave = () => (pointer.value = null)

onMounted(() => {
  const el = root.value!
  const measure = () => (box.value = { w: el.clientWidth, h: el.clientHeight })
  measure()
  ro = new ResizeObserver(measure)
  ro.observe(el)
  parent = el.parentElement
  parent?.addEventListener('mousemove', onMove)
  parent?.addEventListener('mouseleave', onLeave)
})
onBeforeUnmount(() => {
  ro?.disconnect()
  parent?.removeEventListener('mousemove', onMove)
  parent?.removeEventListener('mouseleave', onLeave)
})

/** 画面实际占据的区域（视频用 object-fit: contain，上下或左右会有黑边） */
const content = computed(() => containRect(box.value.w, box.value.h, props.videoWidth, props.videoHeight))

const lines = computed(() => {
  const { x, w, zhY, zhH, jaY, jaH } = props.geometry
  const c = content.value
  const zh = maskRect(c, { x, w, y: zhY, h: zhH })
  const ja = maskRect(c, { x, w, y: jaY, h: jaH })

  function line(key: 'zh' | 'ja', label: string, row: Rect, other: Rect, mode: DisplayMode) {
    const cover = props.adjusting || mode === 'show' || !row.width || !row.height
      ? null : maskCoverage(c, row, other, mode === 'blur')
    const rect = cover?.rect ?? row
    const style = {
      left: rect.left + 'px',
      top: rect.top + 'px',
      width: rect.width + 'px',
      height: rect.height + 'px',
      ...(cover && mode === 'blur' && {
        '--blur': Math.min(36, Math.max(8, row.height * 0.32)) + 'px',
        '--fade-left': cover.fadeLeft + 'px',
        '--fade-right': cover.fadeRight + 'px',
        '--fade-top': cover.fadeTop + 'px',
        '--fade-bottom': cover.fadeBottom + 'px',
      }),
    }
    return { key, label, mode, rect, style }
  }
  return [line('zh', '中文行', zh, ja, props.zhMode), line('ja', '日文行', ja, zh, props.jaMode)]
})

function isOpen(rect: Rect) {
  const p = pointer.value
  return props.revealed || (props.revealOnHover && p && pointInRect(p.x, p.y, rect))
}
</script>

<template>
  <div ref="root" class="mask-root">
    <template v-if="enabled || adjusting">
      <div
        v-for="it in lines"
        :key="it.key"
        class="mask"
        :class="[isOpen(it.rect) || it.mode === 'show' ? 'open' : it.mode, { adjusting, shield: enabled && it.mode !== 'show' }]"
        :style="it.style"
      >
        <span v-if="adjusting" class="tag" :class="it.key">原字幕 {{ it.label }}</span>
      </div>
    </template>
  </div>
</template>

<style scoped>
.mask-root {
  position: absolute;
  inset: 0;
  pointer-events: none;
  overflow: hidden;
}
.mask {
  position: absolute;
}
.mask.shield {
  pointer-events: auto;
}
/* 羽化只作用于画面，整块遮罩（包括透明边缘）仍然接住点击。 */
.mask.blur:not(.adjusting)::before {
  content: '';
  position: absolute;
  inset: 0;
  pointer-events: none;
  -webkit-backdrop-filter: blur(var(--blur));
  backdrop-filter: blur(var(--blur));
  mask-image:
    linear-gradient(to right, transparent, black var(--fade-left), black calc(100% - var(--fade-right)), transparent),
    linear-gradient(to bottom, transparent, black var(--fade-top), black calc(100% - var(--fade-bottom)), transparent);
  mask-composite: intersect;
}
.mask.hide:not(.adjusting) {
  background: #0e1014;
}
@supports not (backdrop-filter: blur(1px)) {
  .mask.blur:not(.adjusting) {
    background: #0e1014;
  }
}
/* 调整位置时：始终显示虚线框，遮罩变半透明方便看到下面的字幕 */
.mask.adjusting {
  outline: 2px dashed #ffd479;
  outline-offset: -1px;
  background: rgba(255, 212, 121, 0.16);
}
.tag {
  pointer-events: none;
  position: absolute;
  left: 4px;
  top: -18px;
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 11px;
  color: #14161a;
  background: #ffd479;
  white-space: nowrap;
}
.tag.ja {
  top: auto;
  bottom: 100%;
}
</style>
