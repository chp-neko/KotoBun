<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { LookupEntry } from '../../electron/shared/ipc'
import { api, ipcMessage } from '../lib/desktop'
import { applyDictStyles } from '../composables/useDictStyles'
import { useDictionaries } from '../composables/useDictionaries'
import { splitReadingMatches } from '../lib/wordSenses'
import DictionaryEntry from './DictionaryEntry.vue'

const props = defineProps<{ kind: 'word' | 'grammar'; term: string; surface?: string; reading?: string; readerLayout?: boolean }>()
const entries = ref<LookupEntry[]>([])
const readings = computed(() => splitReadingMatches(entries.value, props.kind === 'word' ? props.reading : undefined))
const showEnglish = ref(false)
const hasEnglish = computed(() => props.readerLayout && entries.value.some(entry =>
  /class="[^"]*\b(?:translationRow|translationBlock|patternTranslation)\s+en\b/.test(entry.html)))
const status = ref('')
const dictionaries = useDictionaries()
watch([() => props.kind, () => props.term, () => props.surface, () => props.reading, () => dictionaries.state.list], async (_, __, cleanup) => {
  let active = true
  cleanup(() => { active = false })
  entries.value = []
  status.value = '正在查询…'
  if (!api) { status.value = '本地词典仅在桌面版可用'; return }
  try {
    const result = await api.dictionary.lookup({ kind: props.kind, base: props.term, surface: props.surface || props.term, reading: props.reading || undefined })
    if (!active) return
    applyDictStyles(result.styles)
    entries.value = result.entries
    status.value = result.entries.length ? '' : '已启用的' + (props.kind === 'grammar' ? '语法' : '单词') + '词典中未找到这个条目'
  } catch (e) { if (active) status.value = ipcMessage(e) }
}, { immediate: true })
</script>
<template>
  <div class="dictionary-article" :class="{ 'hide-english': hasEnglish && !showEnglish }">
    <p v-if="status" role="status">{{ status }}</p>
    <label v-if="hasEnglish" class="english-toggle">
      <input v-model="showEnglish" type="checkbox"> 英文译文
    </label>
    <DictionaryEntry v-for="(entry, i) in readings.entries" :key="i" :entry="entry" :reader-layout="readerLayout" show-source />
    <details v-if="readings.otherReadings.length" :key="term + ':' + reading" class="other-readings">
      <summary>其他读音</summary>
      <DictionaryEntry v-for="(entry, i) in readings.otherReadings" :key="i" :entry="entry" :reader-layout="readerLayout" show-source />
    </details>
  </div>
</template>
<style scoped>
.dictionary-article { line-height:1.6; overflow-wrap:anywhere; }
[role=status], summary { color:var(--muted); }
.other-readings { margin-top: 12px; border-top: 1px solid var(--border); padding-top: 8px; }
summary { cursor: pointer; }
details[open] > summary { margin-bottom: 8px; }
.english-toggle { display:flex; align-items:center; gap:6px; width:fit-content; margin:0 0 10px; color:var(--muted); font-size:13px; cursor:pointer; }
.hide-english :deep(.mdict-content :is(.translationRow, .translationBlock, .patternTranslation).en.en) { display:none !important; }
</style>
