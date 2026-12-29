<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import DictionarySearch from './DictionarySearch.vue'

const selector = '.dict-body, .dialogue-text'
const action = ref<{ text: string; x: number; y: number } | null>(null)
const query = ref('')
const drawer = ref<HTMLDialogElement | null>(null)
let frame = 0

function updateSelection() {
  cancelAnimationFrame(frame)
  frame = requestAnimationFrame(() => {
    action.value = null
    if (drawer.value?.open) return
    const selection = window.getSelection()
    if (!selection || selection.isCollapsed || !selection.rangeCount) return
    const range = selection.getRangeAt(0)
    const ancestor = range.commonAncestorContainer
    const element = ancestor instanceof Element ? ancestor : ancestor.parentElement
    const region = element?.closest(selector)
    if (!region || element?.closest('rt, rp')) return
    const content = range.cloneContents()
    for (const note of content.querySelectorAll('rt, rp')) note.remove()
    if (region.closest('.hide-english')) {
      for (const row of content.querySelectorAll('.translationRow.en, .translationBlock.en, .patternTranslation.en')) row.remove()
    }
    const text = content.textContent?.trim().replace(/\s+/g, ' ') ?? ''
    if (!text || text.length > 100) return
    const rect = range.getBoundingClientRect()
    if (!rect.width || rect.bottom < 0 || rect.top > innerHeight) return
    action.value = {
      text,
      x: Math.max(8, Math.min(rect.left, innerWidth - 92)),
      y: rect.top >= 78 ? rect.top - 37 : Math.min(rect.bottom + 4, innerHeight - 38),
    }
  })
}

async function open() {
  if (!action.value) return
  query.value = action.value.text
  action.value = null
  await nextTick()
  if (query.value && drawer.value && !drawer.value.open) drawer.value.showModal()
}

function close() {
  clearAction()
  window.getSelection()?.removeAllRanges()
  query.value = ''
}

function clearAction() {
  cancelAnimationFrame(frame)
  action.value = null
}

onMounted(() => {
  document.addEventListener('pointerup', updateSelection)
  document.addEventListener('keyup', updateSelection)
  document.addEventListener('scroll', clearAction, true)
  window.addEventListener('resize', clearAction)
})
onBeforeUnmount(() => {
  clearAction()
  document.removeEventListener('pointerup', updateSelection)
  document.removeEventListener('keyup', updateSelection)
  document.removeEventListener('scroll', clearAction, true)
  window.removeEventListener('resize', clearAction)
})
</script>

<template>
  <Teleport to="body">
    <button v-if="action" type="button" class="selection-action" :style="{ left: action.x + 'px', top: action.y + 'px' }"
      @pointerdown.prevent @click="open">検索</button>
    <dialog ref="drawer" class="lookup-drawer" aria-labelledby="selection-lookup-heading" @close="close"
      @click.self="drawer?.close()" @keydown.stop>
      <div class="drawer-content">
        <header>
          <h2 id="selection-lookup-heading">検索</h2>
          <button type="button" aria-label="关闭搜索" title="关闭搜索" @click="drawer?.close()">×</button>
        </header>
        <DictionarySearch v-if="query" :initial-query="query" in-drawer />
      </div>
    </dialog>
  </Teleport>
</template>

<style scoped>
.selection-action { position:fixed; z-index:100; padding:5px 12px; border:1px solid var(--border); border-radius:5px; background:var(--popup-bg); color:var(--accent); box-shadow:0 3px 12px #0005; font:inherit; font-size:13px; cursor:pointer; }
.lookup-drawer { inset:40px 0 0 auto; margin:0; padding:0; height:calc(100% - 40px); max-height:none; width:min(440px,100vw); max-width:none; border:0; border-inline-start:1px solid var(--border); background:var(--popup-bg); color:var(--text); box-shadow:-8px 0 24px #0004; overflow:auto; }
.lookup-drawer::backdrop { background:#0002; }
.drawer-content { min-height:100%; padding:16px; }
.drawer-content > header { display:flex; justify-content:space-between; align-items:center; margin-bottom:14px; }
.drawer-content h2 { margin:0; font-size:19px; }
.drawer-content > header button { width:30px; height:30px; border:1px solid var(--border); border-radius:5px; background:var(--btn-bg); color:var(--text); font-size:19px; cursor:pointer; }
</style>
