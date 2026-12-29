<script setup lang="ts">
import type { LookupEntry } from '../../electron/shared/ipc'

defineProps<{ entry: LookupEntry; showSource?: boolean; readerLayout?: boolean }>()
</script>

<template>
  <section class="dictionary-entry" :class="{ 'reader-layout': readerLayout }">
    <header>
      <small v-if="showSource">{{ entry.dictTitle }}</small>
      <b lang="ja">{{ entry.expression }}</b>
      <span v-if="entry.match === 'reading'">按读音匹配</span>
      <span v-if="entry.reading && entry.reading !== entry.expression" lang="ja">{{ entry.reading }}</span>
    </header>
    <div class="dict-body" :data-dict="entry.dictId" v-html="entry.html" />
  </section>
</template>

<style scoped>
.dictionary-entry { line-height: 1.6; overflow-wrap: anywhere; }
.dictionary-entry + .dictionary-entry { margin-top: 12px; padding-top: 10px; border-top: 1px solid var(--border-soft); }
header { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 8px; margin-bottom: 5px; }
header small, header span { color: var(--muted); }
header span { font-size: .9em; }
.dict-body { user-select: text; }
.dict-body :deep([data-sc-content="text"]), .dict-body :deep(.eb-lines) { white-space: pre-wrap; }
.dict-body :deep(.eb-section + .eb-section) { margin-top: 12px; }
.dict-body :deep(.eb-heading) { font-weight: 650; margin-bottom: 3px; }
.dict-body :deep(.eb-example) { margin: 4px 0 0; padding-inline-start: 10px; border-inline-start: 2px solid var(--border); }
.dict-body :deep(a) { color: var(--accent); }
.dict-body :deep(img) { max-width: 100%; }
.dict-body :deep(ul), .dict-body :deep(ol) { margin: 2px 0; padding-inline-start: 1.2em; }
.dict-body :deep(rt) { font-size: .6em; }
.dict-body :deep(table) { border-collapse: collapse; font-size: .85em; }
.dict-body :deep(th), .dict-body :deep(td) { border: 1px solid var(--border); padding: 2px 6px; }
.dict-body :deep(.mdict-content [data-orgtag="meaning"] b),
.dict-body :deep(.mdict-content [data-orgtag="subheadword"]) { color: var(--definition) !important; }
.dict-body :deep(.mdict-content [type="語義区分2"]) { color: var(--sense-label) !important; }
.dict-body :deep(.mdict-content [data-orgtag="example"]),
.dict-body :deep(.mdict-content jae) { color: var(--example) !important; }
.dict-body :deep(.mdict-content ja_cn),
.dict-body :deep(.mdict-content .pinyin_h),
.dict-body :deep(.mdict-content .subhw_meaning) { color: var(--muted) !important; }
.dict-body :deep(.mdict-content [data-orgtag="subhead"]),
.dict-body :deep(.mdict-content [data-orgtag="column"]::after) { color: var(--text) !important; }
.reader-layout :deep(.mdict-content .heading .keyword) { color:var(--accent) !important; }
.reader-layout :deep(.mdict-content .examples .sentence:has(> .translationRow.zh)) {
  display:grid !important;
  grid-template-columns:max-content minmax(0, 1fr);
  column-gap:.5em;
  align-items:baseline;
  padding-inline-start:0;
}
.reader-layout :deep(.mdict-content .examples .sentence:has(> .translationRow.zh) > .sentenceHeader) {
  margin-inline-end:0;
}
.reader-layout :deep(.mdict-content .examples .sentence:has(> .translationRow.zh) > .sentenceContent),
.reader-layout :deep(.mdict-content .examples .sentence:has(> .translationRow.zh) > .translationRow) {
  grid-column:2;
  margin-inline-start:0;
  padding-inline-start:0;
}
.reader-layout :deep(.mdict-content .examples .sentence > .translationRow.zh > .translationHeader) {
  display:none !important;
}
.reader-layout :deep(.mdict-content .explains) {
  margin:16px 0; padding:4px 0 4px 14px; border:0;
  border-inline-start:2px solid var(--border); border-radius:0;
  background:transparent !important; text-align:start;
}
.reader-layout :deep(.mdict-content .translationBlock) { margin:8px 0 0; padding:0; border:0; background:transparent !important; }
.reader-layout :deep(.mdict-content .subtitle) { background:var(--bar-bg) !important; color:var(--text) !important; }
.reader-layout :deep(.mdict-content .patternTranslation) { margin-inline-start:0; }
.reader-layout :deep(.mdict-content :is(.translationRow, .translationContent, .translationBlock, .patternTranslation).zh) { color:var(--sense-label) !important; }
.reader-layout :deep(.mdict-content :is(.translationRow, .translationContent, .translationBlock, .patternTranslation).en) { color:var(--example) !important; }
.reader-layout :deep(.mdict-content :is(.translationTag, .patternTranslationLabel)) { color:var(--muted) !important; background:var(--bar-bg) !important; }
</style>
