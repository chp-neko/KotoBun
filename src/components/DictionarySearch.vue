<script setup lang="ts">
import { nextTick, onMounted, ref, watch } from 'vue'
import { Search } from 'lucide-vue-next'
import { readingScale, zoomReading } from '../composables/useTheme'
import type { LookupEntry, LookupRequest } from '../../electron/shared/ipc'
import { applyDictStyles } from '../composables/useDictStyles'
import { useDictionaries } from '../composables/useDictionaries'
import { getTokenizer } from '../composables/useTokenizer'
import { grammarHeading } from '../lib/grammarHeading'
import { api, ipcMessage } from '../lib/desktop'
import DictionaryEntry from './DictionaryEntry.vue'
import StarterAction from './StarterAction.vue'

const props = defineProps<{ initialQuery?: string; inDrawer?: boolean }>()
const emit = defineEmits<{ settings: [] }>()
type Kind = NonNullable<LookupRequest['kind']>
const scopes = [
  { value: 'all', label: '全部' },
  { value: 'word', label: '单词' },
  { value: 'grammar', label: '语法' },
] as const
const scope = ref<typeof scopes[number]['value']>('all')
const text = ref(props.initialQuery ?? '')
const query = ref({ text: text.value, reading: '' })
const dictionaries = useDictionaries()
const groups = ref<{ kind: Kind; entries: LookupEntry[] }[]>([])
const relatedGrammar = ref<string[]>([])
const searchForm = ref<HTMLFormElement>()
const resultsPane = ref<HTMLElement>()
const loading = ref(false)
const failure = ref('')
onMounted(() => {
  if (!dictionaries.state.loaded) void dictionaries.refresh().catch(e => { failure.value = ipcMessage(e) })
})

function submit(reading = '') {
  const term = text.value.trim()
  query.value = { text: term, reading }
}

function selectScope(next: typeof scope.value) {
  scope.value = next
  if (text.value.trim() !== query.value.text) submit()
}

function searchRelated(headword: string) {
  text.value = headword
  scope.value = 'grammar'
  submit()
}

watch([query, scope, () => dictionaries.state.list], async ([request, filter], _, onCleanup) => {
  let active = true
  onCleanup(() => { active = false })
  const scroller = searchForm.value?.closest<HTMLElement>('.lookup-drawer, .scroll')
  searchForm.value?.classList.remove('pinned')
  if (scroller) scroller.scrollTop = 0
  groups.value = []
  relatedGrammar.value = []
  failure.value = ''
  const dictionary = api?.dictionary
  loading.value = !!dictionary && !!request.text
  if (!dictionary || !request.text) return
  const kinds: Kind[] = filter === 'all' ? ['word', 'grammar'] : [filter]
  try {
    const results = await Promise.all(kinds.map(async kind => {
      const term = request.text
      const input = { kind, base: term, surface: term, reading: request.reading || undefined, includeRelatedGrammar: kind === 'grammar' }
      const result = await dictionary.lookup(input)
      if (active && kind === 'word' && !request.reading && !result.entries.length && /\p{Script=Han}/u.test(term)) {
        const tokenizer = await getTokenizer().catch(() => null)
        const token = tokenizer?.tokenize(term).find(t => t.surface === term)
        if (active && token?.reading) return { kind, result: await dictionary.lookup({ ...input, reading: token.reading }) }
      }
      return { kind, result }
    }))
    if (!active) return
    for (const { result } of results) applyDictStyles(result.styles)
    relatedGrammar.value = results.find(r => r.kind === 'grammar')?.result.relatedGrammar ?? []
    groups.value = results.flatMap(({ kind, result }) => result.entries.length ? [{ kind, entries: result.entries }] : [])
  } catch (e) {
    if (active) failure.value = ipcMessage(e, '搜索失败')
  } finally {
    if (active) loading.value = false
  }
  const grammar = groups.value.find(group => group.kind === 'grammar')
  if (!active || !grammar) return
  await nextTick()
  const article = resultsPane.value?.querySelector<HTMLElement>('[data-kind="grammar"] .dict-body')
  if (!active || !article) return
  const heading = grammarHeading(article, grammar.entries[0].expression)
  if (!heading) return
  heading.classList.add('kb-grammar-match')
  // 「全部」中单词排在前面时不跳过单词。仅在本次结果刚显示时定位一次。
  const form = searchForm.value
  const pane = form?.closest<HTMLElement>('.lookup-drawer, .scroll')
  if (!form || !pane || groups.value[0].kind !== 'grammar') return
  const pin = form.offsetHeight < pane.clientHeight * .45
  form.classList.toggle('pinned', pin)
  const top = heading.getBoundingClientRect().top - pane.getBoundingClientRect().top
  if (top > pane.clientHeight * .5) pane.scrollTop += top - (pin ? form.offsetHeight : 0) - 16
}, { immediate: true })

function followEntry(event: MouseEvent) {
  if (!(event.target instanceof Element)) return
  const link = event.target.closest<HTMLAnchorElement>('a')
  if (!link) return
  event.preventDefault()
  const target = link.dataset.lookup?.trim()
  if (target && target.length <= 100) {
    text.value = target
    submit(link.dataset.lookupReading?.slice(0, 100))
  } else if (link.dataset.external) {
    void api?.shell.openExternal(link.dataset.external).catch(e => { failure.value = ipcMessage(e) })
  }
}
</script>

<template>
  <div class="dictionary-search" :class="{ drawer: inDrawer }">
    <form v-if="api" ref="searchForm" class="search-form" role="search" @submit.prevent="submit()">
      <div class="query-row">
        <Search :size="18" aria-hidden="true" />
        <input v-model="text" type="search" maxlength="100" :placeholder="scope === 'grammar' ? '输入句型或例句，如 たばかり' : '输入日语单词、假名或句型'" aria-label="搜索词条" autofocus>
        <button class="submit" type="submit" :disabled="!text.trim()">検索</button>
      </div>
      <div class="scope" role="group" aria-label="搜索范围">
        <button v-for="option in scopes" :key="option.value" type="button" :aria-pressed="scope === option.value" @click="selectScope(option.value)">{{ option.label }}</button>
      </div>
      <div v-if="relatedGrammar.length" class="related-grammar" role="group" aria-label="相关语法">
        <span>{{ groups.length ? '相关语法' : '你可能在找' }}</span>
        <div class="related-terms">
          <button v-for="term in relatedGrammar" :key="term" type="button" lang="ja" @click="searchRelated(term)">{{ term }}</button>
        </div>
      </div>
    </form>
    <p v-if="!api" class="status" role="status">本地辞书仅在桌面版可用。</p>
    <p v-else-if="loading" class="status" role="status">正在查询…</p>
    <p v-else-if="failure" class="status error" role="alert">{{ failure }}</p>
    <template v-else-if="dictionaries.state.loaded && !dictionaries.state.list.some(book => book.enabled && book.termCount && (scope === 'all' || book.kind === scope))">
      <p class="status">{{ scope === 'grammar' ? '暂无启用的文法词典，可在设置中导入。' : '安装日中入门词典，或在设置中导入自己的词书。' }}</p>
      <StarterAction v-if="scope !== 'grammar'" />
      <button v-if="!inDrawer" type="button" class="settings-link" @click="emit('settings')">词典管理</button>
    </template>
    <p v-else-if="query.text && !groups.length" class="status" role="status">
      {{ relatedGrammar.length ? '没有完全匹配的词条，可点击上方句型查看释义。' : '没有找到「' + query.text + '」。' }}
    </p>
    <div v-else ref="resultsPane" class="results" @click="followEntry" @wheel="zoomReading">
      <section v-for="group in groups" :key="group.kind" :data-kind="group.kind" class="result-group">
        <h2>{{ group.kind === 'word' ? '单词' : '语法' }}<span>{{ group.entries.length }}</span></h2>
        <div :style="{ zoom: readingScale / 100 }">
          <DictionaryEntry v-for="(entry, index) in group.entries" :key="index" :entry="entry" show-source reader-layout />
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.dictionary-search { color: var(--text); min-width: 0; }
.search-form { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; }
.search-form.pinned { position: sticky; top: 0; z-index: 2; background: var(--panel-bg); padding-top: 4px; }
.drawer .search-form.pinned { background: var(--popup-bg); }
.results :deep(.dict-body .kb-grammar-match) {
  background: color-mix(in srgb, var(--accent) 13%, var(--panel-bg)) !important;
  color: var(--text) !important;
  border-radius: 5px;
  box-shadow: inset 3px 0 var(--accent);
  padding: .3em .65em;
}
.query-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 5px 5px 5px 15px;
  min-width: 0;
  color: var(--muted);
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--popup-bg);
  transition: border-color .16s, box-shadow .16s;
}
.query-row:focus-within {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 12%, transparent);
}
.query-row svg { flex: none; }
input, button { font: inherit; color: var(--text); background: transparent; border: 0; }
input { flex: 1; width: 100%; min-width: 0; outline: none; padding: 6px 0; }
input::placeholder { color: var(--muted); }
button { padding: 8px 16px; cursor: pointer; font-size: 14px; border-radius: 6px; white-space: nowrap; }
.submit, .settings-link { min-width: 76px; background: var(--accent); color: var(--on-accent); font-weight: 600; }
.submit:disabled { color: var(--muted); background: var(--btn-bg); cursor: default; }
.scope { display: flex; align-items: center; gap: 18px; border-bottom: 1px solid var(--border-soft); }
.scope button {
  padding: 6px 8px 11px;
  border-bottom: 2px solid transparent;
  border-radius: 0;
  color: var(--muted);
}
.scope button:hover { color: var(--text); }
.scope button[aria-pressed=true] { border-color: var(--accent); color: var(--accent); font-weight: 600; }
.related-grammar {
  display: flex;
  align-items: center;
  gap: 12px;
  color: var(--muted);
  font-size: 13px;
  white-space: nowrap;
}
.related-terms { display: flex; gap: 6px; min-width: 0; overflow-x: auto; scrollbar-width: thin; padding: 2px 1px; }
.related-terms button {
  font-size: 13px;
  padding: 4px 10px;
  background: var(--hover-bg);
  color: var(--text);
  transition: background-color .15s, color .15s;
}
.related-terms button:hover, .related-terms button:focus-visible {
  color: var(--accent);
  background: color-mix(in srgb, var(--accent) 10%, transparent);
  outline: 1px solid currentColor;
  outline-offset: -1px;
}
.result-group { margin-top: 24px; }
.result-group + .result-group { padding-top: 20px; border-top: 1px solid var(--border-soft); }
.result-group h2 { display: flex; align-items: baseline; gap: 7px; margin: 0 0 10px; font-size: 17px; }
.result-group h2 span { font-size: 13px; font-weight: 400; color: var(--muted); }
.status { color: var(--muted); font-size: 14px; line-height: 1.6; overflow-wrap: anywhere; }
.error { color: var(--danger); }
.drawer .search-form { gap: 8px; }
.drawer .query-row { padding: 4px 4px 4px 10px; gap: 8px; }
.drawer input { font-size: 14px; }
.drawer .submit { min-width: 54px; padding: 6px 10px; font-size: 13px; }
.drawer .scope { gap: 10px; }
.drawer .result-group { margin-top: 16px; }
</style>
