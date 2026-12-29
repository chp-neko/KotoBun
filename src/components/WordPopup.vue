<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ChevronLeft, Headphones, MessagesSquare, Square, X } from 'lucide-vue-next'
import type { LookupResult } from '../../electron/shared/ipc'
import type { ChatContext } from '../lib/sentenceHistory'
import SentenceChat from './SentenceChat.vue'
import type { LookupInfo } from './SubtitleLine.vue'
import { api, ipcMessage } from '../lib/desktop'
import { mojiSearchUrl, openMoji } from '../lib/moji'
import { applyDictStyles } from '../composables/useDictStyles'
import { useDictionaries } from '../composables/useDictionaries'
import StarterAction from './StarterAction.vue'
import { readingScale, zoomReading } from '../composables/useTheme'

import { clips, kinds, sameClip, saveClip, updateClipMeaning, type StudyClip } from '../lib/studyBook'
import { useClipAudio } from '../composables/useClipAudio'
import { detectGrammar, selectedGrammar, type GrammarHit } from '../lib/grammar'
import { splitReadingMatches, wordSenses } from '../lib/wordSenses'
import DictionaryArticle from './DictionaryArticle.vue'
import DictionaryEntry from './DictionaryEntry.vue'

const props = defineProps<{ info: LookupInfo; clip?: StudyClip | null; docked?: boolean; context?: Omit<ChatContext, 'selection'>; line?: string }>()
const asking = ref(false)
const emit = defineEmits<{ close: []; openDictionaries: []; pause: [] }>()
const kind = ref<StudyClip['kind']>(props.clip?.kind ?? '单词')
const term = ref(props.info.word)
const meaning = ref('')
const editing = ref(false)
const saveError = ref('')
const { play, stop, playing, error: audioError } = useClipAudio()
watch(() => props.clip, c => {
  kind.value = c?.kind ?? '单词'
  term.value = props.info.word
  editing.value = false
  meaning.value = saveError.value = ''
  stop()
})
const candidate = computed<StudyClip | null>(() => props.clip && term.value.trim() ? {
  ...props.clip, kind: kind.value, word: term.value.trim(),
  surface: kind.value === '语法' && selectedPattern.value?.label === term.value ? selectedPattern.value.surface : props.clip.surface,
  reading: kind.value !== '语法' && term.value.trim() === props.info.word ? props.clip.reading || props.info.reading : '',
  meaning: meaning.value.trim(),
  senses: kind.value !== '语法' && term.value.trim() === props.info.word ? [...senses.value] : undefined,
} : null)
const saved = computed(() => {
  const item = candidate.value
  return item && clips.value.find(c => sameClip(c, item))
})
const meaningChanged = computed(() => !!saved.value && (saved.value.meaning ?? '') !== meaning.value.trim())
const libraryName = computed(() => kind.value === '语法' ? '语法库' : '生词库')
async function collect(item: StudyClip | null) {
  if (!item) return
  try {
    if (item === candidate.value && saved.value) await updateClipMeaning(saved.value, item.meaning)
    else await saveClip(item)
    saveError.value = ''
  }
  catch { saveError.value = '无法保存收藏，请检查本机存储空间。' }
}
function replay() {
  if (!props.clip) return
  emit('pause')
  if (playing.value) stop()
  else void play(props.clip)
}

const root = ref<HTMLElement | null>(null)
const { state: dicts, hasWords } = useDictionaries()

// ------------------------------------------------------------ 查词（桌面版）

interface Frame {
  grammar?: boolean
  word: string
  surface: string
  reading: string
  pos: string
}

/** 在词典释义里点交叉引用会进入新词，用栈记下来，才能点“返回” */
const stack = ref<Frame[]>([{ word: props.info.word, surface: props.info.surface, reading: props.info.reading, pos: props.info.pos }])
const cur = computed<Frame>(() => {
  const word = term.value.trim()
  if (stack.value.length === 1 && kind.value !== '语法' && word && word !== props.info.word) {
    return { word, surface: word, reading: '', pos: '' }
  }
  return stack.value[stack.value.length - 1]
})
const lookupReading = computed(() => stack.value.length === 1 && cur.value.word === props.info.word
  ? props.clip?.reading || cur.value.reading : cur.value.reading)

const result = ref<LookupResult | null>(null)
const senses = computed(() => kind.value === '语法' ? [] : wordSenses(cur.value.word, cur.value.surface, lookupReading.value, result.value?.entries ?? []))
const simple = computed(() => !!props.clip && stack.value.length === 1)
const sourceLine = computed(() => props.clip?.ja ?? props.line ?? props.context?.current)
const selectedPattern = computed(() => {
  const line = sourceLine.value
  if (!line) return
  const hit = selectedGrammar(line, props.info.surface, props.info.selectionStart)
  // 单击动词等词元仍按原有查词方式处理，只有主动划选才向两侧补全。
  return !props.info.pos || hit?.surface === props.info.surface ? hit : undefined
})
const dictionaryPattern = ref<GrammarHit>()
watch([sourceLine, () => props.info.surface, selectedPattern, () => dicts.list], async ([line, selection, known], _, cleanup) => {
  dictionaryPattern.value = undefined
  const surface = selection.trim()
  if (!api || !line || known || !surface || surface.length > 100 || !dicts.list.some(d => d.kind === 'grammar' && d.enabled)) return
  const index = props.info.selectionStart ?? line.indexOf(surface)
  if (index < 0 || !line.startsWith(surface, index)) return
  let active = true
  cleanup(() => { active = false })
  try {
    const result = await api.dictionary.lookup({ kind: 'grammar', base: surface, surface })
    if (active && result.entries.length) {
      const headword = result.entries[0].expression.replace(/^[～〜~]/, '')
      dictionaryPattern.value = { label: '～' + headword, surface, index, explanation: '' }
    }
  } catch {
    // Sentence rules are still available if the dictionary cannot be queried.
  }
}, { immediate: true })
const sentencePatterns = computed(() => {
  const clip = props.clip
  if (!clip) return []
  const labels = new Set<string>()
  const hits = detectGrammar(clip.ja)
  if (dictionaryPattern.value) hits.push(dictionaryPattern.value)
  return hits.flatMap(hit => {
    if (labels.has(hit.label)) return []
    labels.add(hit.label)
    const item: StudyClip = { ...clip, kind: '语法', word: hit.label, surface: hit.surface, reading: '', meaning: '', senses: undefined }
    return [{ hit, item, saved: clips.value.some(c => sameClip(c, item)) }]
  })
})
const openedLabel = ref('')
const openedPattern = computed(() => sentencePatterns.value.find(p => p.hit.label === openedLabel.value))
const chosenPattern = computed(() => selectedPattern.value ??
  (props.info.selectionStart !== undefined && !props.info.pos && props.info.surface.length > 1 ? dictionaryPattern.value : undefined))
watch([() => props.clip, chosenPattern], () => {
  openedLabel.value = ''
  if (!chosenPattern.value || editing.value || stack.value.length > 1) return
  kind.value = '语法'
  term.value = chosenPattern.value.label
  meaning.value = ''
}, { immediate: true })
const grammarTerm = computed(() => cur.value.grammar ? cur.value.word
  : stack.value.length === 1 ? openedPattern.value?.hit.label ?? (kind.value === '语法' ? term.value : '') : '')
watch(saved, (item, previous) => {
  if (item && previous && sameClip(item, previous) && item.meaning === previous.meaning) return
  if (item) meaning.value = item.meaning ?? ''
  else if (previous && meaning.value === previous.meaning) meaning.value = ''
}, { immediate: true })
const otherPatterns = computed(() => sentencePatterns.value.filter(p => p.hit.label !== grammarTerm.value))
const grammarSurface = computed(() => {
  if (cur.value.grammar) return cur.value.surface
  if (openedPattern.value) return openedPattern.value.hit.surface
  if (chosenPattern.value?.label === term.value.trim()) return chosenPattern.value.surface
  return term.value.trim() === props.info.word ? props.info.surface : term.value.trim()
})
const highlighted = computed(() => {
  const hit = openedPattern.value?.hit ?? chosenPattern.value
  const line = props.clip?.ja ?? ''
  const surface = hit?.surface ?? props.info.surface
  const index = hit?.index ?? props.info.selectionStart ?? line.indexOf(surface)
  if (!surface || index < 0 || !line.startsWith(surface, index) ||
      (!hit && props.info.selectionStart === undefined && index !== line.lastIndexOf(surface))) return
  return { surface, before: line.slice(0, index), after: line.slice(index + surface.length) }
})
const loading = ref(false)
const failure = ref('')
let seq = 0

async function run(f: Frame) {
  const mine = ++seq
  if (!api || grammarTerm.value) {
    result.value = null
    failure.value = ''
    loading.value = false
    return
  }
  loading.value = true
  result.value = null
  failure.value = ''
  try {
    const r = await api.dictionary.lookup({ kind: 'word', surface: f.surface, base: f.word, reading: lookupReading.value || undefined })
    if (mine !== seq) return // 已经点了别的词，这次的结果作废
    applyDictStyles(r.styles)
    result.value = r
  } catch (e) {
    if (mine !== seq) return
    result.value = null
    failure.value = ipcMessage(e, '查词失败')
  } finally {
    if (mine === seq) loading.value = false
  }
}
watch([cur, grammarTerm, () => dicts.list], () => run(cur.value), { immediate: true })

interface Group {
  id: number
  title: string
  note: string
  entries: LookupResult['entries']
}

/** 按词典分组，词典的先后顺序就是用户在词典管理里排的优先级 */
const groups = computed<Group[]>(() => {
  const out: Group[] = []
  for (const e of readings.value.entries) {
    let g = out.find((x) => x.id === e.dictId)
    if (!g) {
      g = { id: e.dictId, title: e.dictTitle, note: result.value?.notes[e.dictId] ?? '', entries: [] }
      out.push(g)
    }
    g.entries.push(e)
  }
  return out
})
const readings = computed(() => splitReadingMatches(result.value?.entries ?? [],
  kind.value === '语法' && stack.value.length === 1 ? undefined : lookupReading.value))

function back() {
  if (asking.value) { asking.value = false; return }
  if (stack.value.length > 1) stack.value = stack.value.slice(0, -1)
  else openedLabel.value = ''
}

/** 词典释义里的链接：词典内部引用 → 在弹窗里查这个词；外部链接 → 系统浏览器 */
function onResultsClick(ev: MouseEvent) {
  const a = (ev.target as HTMLElement | null)?.closest?.('a')
  if (!a) return
  ev.preventDefault()
  const lookup = a.getAttribute('data-lookup')
  const external = a.getAttribute('data-external')
  if (lookup && stack.value.length < 20) {
    const reading = a.getAttribute('data-lookup-reading') ?? ''
    stack.value = [...stack.value, { word: lookup, surface: lookup, reading, pos: '', grammar: !!grammarTerm.value }]
  } else if (external && api) {
    api.shell.openExternal(external).catch(() => undefined)
  }
}

// ------------------------------------------------------------ 位置

/** 放在词的上方还是下方：哪边空间大放哪边，并据此限制弹窗的最大高度 */
const placement = computed(() => {
  const r = props.info.rect
  const above = r.top > window.innerHeight - r.bottom
  const room = above ? r.top : window.innerHeight - r.bottom
  return { above, maxHeight: Math.max(180, Math.min(room - 24, 520)) }
})

const style = computed(() => {
  const r = props.info.rect
  const cx = (r.left + r.right) / 2
  const half = api ? 220 : 160
  const x = Math.min(Math.max(cx, half + 8), window.innerWidth - half - 8)
  const p = placement.value
  return p.above
    ? { left: x + 'px', top: r.top - 10 + 'px', transform: 'translate(-50%, -100%)', maxHeight: p.maxHeight + 'px' }
    : { left: x + 'px', top: r.bottom + 10 + 'px', transform: 'translate(-50%, 0)', maxHeight: p.maxHeight + 'px' }
})

// ------------------------------------------------------------ 其他

const differs = computed(() => cur.value.surface !== cur.value.word)

/** 桌面版：应用内的查词窗口，反复查词只会覆盖同一个窗口；网页版：复用同名标签页 */
function openMojiFor(word: string) {
  if (api) api.shell.openLookup(mojiSearchUrl(word)).catch((e) => (failure.value = ipcMessage(e, '打开查词窗口失败')))
  else openMoji(word)
}
function lookupMoji() {
  openMojiFor(cur.value.word)
}

function onDocMouseDown(e: MouseEvent) {
  if (root.value && !root.value.contains(e.target as Node)) emit('close')
}

onMounted(() => {
  if (!props.docked) document.addEventListener('mousedown', onDocMouseDown)
  // 词典列表为空时再读一次，避免显示过期的“还没有导入词典”
  if (api && dicts.list.length === 0) void useDictionaries().refresh()
})
onBeforeUnmount(() => document.removeEventListener('mousedown', onDocMouseDown))
</script>

<template>
  <div ref="root" class="popup" :class="{ wide: !!api, docked }"
    :style="docked ? undefined : style" :role="docked ? 'complementary' : 'dialog'" aria-label="词典释义">
    <div class="head">
      <button v-if="asking || stack.length > 1 || openedPattern" class="back" title="返回上一词条" aria-label="返回上一词条" @click="back"><ChevronLeft :size="19" /></button>
      <ruby class="word">
        {{ grammarTerm || cur.word }}<rt v-if="!grammarTerm && cur.reading && !differs">{{ cur.reading }}</rt>
      </ruby>
      <button v-if="!asking && api?.ai && context && stack.length === 1" class="ask-button" @click="emit('pause'); asking = true"><MessagesSquare :size="16" />问这句</button>
      <button class="close" title="关闭 (Esc)" aria-label="关闭释义" @click="emit('close')"><X :size="18" /></button>
    </div>

    <SentenceChat v-if="asking && context" :context="{ ...context, selection: (openedPattern?.hit.surface || candidate?.surface || info.surface).slice(0,512) }"
      :item="openedPattern?.item ?? candidate" />
    <template v-else>
    <div v-if="!grammarTerm && (differs || cur.reading || cur.pos)" class="meta">
      <span v-if="differs">出现形式：{{ cur.surface }}</span>
      <span v-if="cur.reading">读音：{{ cur.reading }}</span>
      <span v-if="cur.pos">词性：{{ cur.pos }}</span>
    </div>

    <!-- 词典释义：只有桌面版有 -->
    <div v-if="simple && clip" class="context">
      <p lang="ja"><template v-if="highlighted">{{ highlighted.before }}<mark>{{ highlighted.surface }}</mark>{{ highlighted.after }}</template><template v-else>{{ clip.ja }}</template></p>
      <p v-if="clip.zh" class="translation">{{ clip.zh }}</p>
      <section v-if="otherPatterns.length && !openedPattern" class="patterns" aria-label="本句语法">
        <h4>本句语法</h4>
        <div v-for="pattern in otherPatterns" :key="pattern.hit.label" class="pattern-row">
          <button type="button" class="pattern-term" @click="openedLabel = pattern.hit.label">{{ pattern.hit.label }}</button>
          <button type="button" class="pattern-save" :disabled="pattern.saved" @click="collect(pattern.item)">{{ pattern.saved ? '已加入语法库' : '加入语法库' }}</button>
        </div>
      </section>
    </div>
    <div v-if="grammarTerm" :key="grammarTerm" class="results grammar-reader" @wheel="zoomReading" @click="onResultsClick">
      <DictionaryArticle reader-layout kind="grammar" :term="grammarTerm" :surface="grammarSurface" :style="{ zoom: readingScale / 100 }" />
    </div>
    <div v-else-if="api" class="results" @wheel="zoomReading" @click="onResultsClick">
      <div :style="{ zoom: readingScale / 100 }">
      <p v-if="dicts.loaded && !hasWords && !groups.length" class="hint">
        暂无启用的词书，安装后可直接查看这个词的释义。
        <StarterAction />
        <button class="link" @click="emit('openDictionaries')">管理词典</button>
      </p>
      <p v-else-if="loading && !result" class="hint">查询中…</p>
      <p v-else-if="failure" class="hint err">{{ failure }}</p>
      <p v-else-if="result && groups.length === 0" class="hint">词典里没有查到“{{ cur.word }}”。可以试试下面的“在 MOJi 查”。</p>

      <section v-for="g in groups" :key="g.id" class="dict">
        <h4>
          {{ g.title }}
          <span v-if="g.note" class="info" :title="g.note">ⓘ</span>
        </h4>
        <DictionaryEntry v-for="(e, i) in g.entries" :key="i" :entry="e" />
      </section>
      <details v-if="readings.otherReadings.length" :key="cur.word + ':' + cur.reading" class="other-readings">
        <summary>其他读音</summary>
        <DictionaryEntry v-for="(entry, i) in readings.otherReadings" :key="i" :entry="entry" show-source />
      </details>
      </div>
    </div>

    <div v-if="clip && stack.length === 1" class="collect">
      <div v-if="editing && !openedPattern" class="fields"><select v-model="kind" aria-label="收藏分类"><option v-for="k in kinds" :key="k">{{ k }}</option></select>
        <input v-model="term" aria-label="收藏词条" maxlength="256">
        <input v-model="meaning" list="clip-senses" aria-label="此处释义" placeholder="选择或填写释义" maxlength="512">
        <datalist id="clip-senses"><option v-for="sense in senses" :key="sense" :value="sense" /></datalist></div>
      <div class="actions">
        <button @click="replay"><component :is="playing ? Square : Headphones" :size="15" />{{ playing ? '停止原声' : '重听原句' }}</button>
        <button v-if="openedPattern" class="primary" :disabled="openedPattern.saved" @click="collect(openedPattern.item)">{{ openedPattern.saved ? '已加入语法库' : '加入语法库' }}</button>
        <template v-else>
          <button v-if="meaningChanged" class="primary" @click="collect(candidate)">保存释义</button>
          <button v-else class="primary" :disabled="(loading && kind !== '语法') || !candidate || !!saved" @click="collect(candidate)">{{ saved ? '已加入' : '加入' }}{{ libraryName }}</button>
          <button :aria-expanded="editing" @click="editing = !editing">{{ editing ? '收起编辑' : '调整词条' }}</button>
        </template></div>
      <small v-if="saveError || audioError" role="alert">{{ saveError || audioError }}</small>
    </div>
    <div v-if="!grammarTerm" class="actions">
      <button :class="{primary: !simple}" @click="lookupMoji">在 MOJi 查「{{ cur.word.length > 8 ? cur.word.slice(0, 8) + '…' : cur.word }}」</button>
      <button v-if="differs" @click="openMojiFor(cur.surface)">查出现形式</button>
    </div>
    </template>
  </div>
</template>

<style scoped>
.ask-button { display:flex; align-items:center; flex:none; gap:5px; cursor:pointer; padding:7px 9px; border:0; border-radius:6px; background:var(--active-bg); color:var(--accent); }
.ask-button:hover { background:var(--hover-bg); }
.context { overflow:auto; min-height:0; flex:0 1 auto; line-height:1.55; }
.context p { margin:4px 0; overflow-wrap:anywhere; }
.context mark { color:inherit; background:var(--active-bg); border-bottom:2px solid var(--accent); }
.translation,.gloss small { color:var(--muted); }
.patterns { margin:8px 0; }
.patterns h4 { margin:0 0 3px; color:var(--muted); font-size:12px; font-weight:500; }
.pattern-row { display:flex; justify-content:space-between; align-items:baseline; gap:8px; }
.pattern-term, .pattern-save { background:none; border:0; padding:4px 0; color:var(--accent); cursor:pointer; }
.pattern-term { text-align:start; font:inherit; }
.pattern-term:hover, .pattern-save:hover:enabled { text-decoration:underline; }
.pattern-save { white-space:nowrap; }
.pattern-save:disabled { color:var(--muted); cursor:default; }
.grammar-reader { background:var(--panel-bg); }
.popup { box-sizing:border-box; max-width:calc(100vw - 16px); overflow-y:auto; }
.collect { border-top:1px solid var(--border); padding:8px 0; }
.fields { display:grid;grid-template-columns:auto 1fr 1.3fr;gap:5px; }
.fields input,.fields select { min-width:0; border:1px solid var(--border); background:var(--bar-bg); color:var(--text); border-radius:4px; padding:5px; }
.popup {
  position: fixed;
  z-index: 50;
  width: 320px;
  display: flex;
  flex-direction: column;
  padding: 12px 14px;
  border-radius: 10px;
  background: var(--popup-bg);
  color: var(--text);
  border: 1px solid var(--border);
  box-shadow: 0 8px 28px rgba(0, 0, 0, 0.45);
  font-size: 14px;
}
.popup.wide {
  width: 440px;
}
.head {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  flex: none;
}
.word {
  flex: 1;
  font-size: 26px;
  font-weight: 600;
  line-height: 1.8;
}
.word, .context, .results { user-select: text; }
.word rt {
  user-select: none;
  font-size: 12px;
  color: var(--ruby-color);
}
.back,
.close {
  background: none;
  border: none;
  color: var(--muted);
  cursor: pointer;
  font-size: 16px;
  padding: 4px 6px;
}
.back:hover,
.close:hover {
  color: var(--text);
}
.meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
  color: var(--muted);
  font-size: 13px;
  margin-bottom: 8px;
  flex: none;
}
.results {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  margin: 0 -6px 8px;
  padding: 0 6px;
  border-top: 1px solid var(--border-soft);
}
.hint {
  margin: 10px 0;
  color: var(--muted);
  font-size: 13px;
  line-height: 1.7;
}
.hint.err {
  color: var(--danger);
}
.link {
  margin-left: 6px;
  padding: 0;
  border: none;
  background: none;
  color: var(--accent);
  cursor: pointer;
  font-size: 13px;
}
.dict h4 {
  margin: 12px 0 4px;
  font-size: 12px;
  font-weight: 500;
  color: var(--muted);
  letter-spacing: 0;
}
.info {
  margin-left: 4px;
  cursor: help;
  color: var(--warning);
}
.other-readings {
  margin-top: 10px;
  border-top: 1px solid var(--border-soft);
  padding-top: 8px;
}
.other-readings summary {
  color: var(--muted);
  cursor: pointer;
}
.other-readings[open] > summary { margin-bottom: 8px; }
.actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  flex: none;
}
.actions button {
  padding: 6px 12px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--btn-bg);
  color: var(--text);
  cursor: pointer;
  font-size: 13px;
}
.actions button:hover {
  background: var(--btn-hover);
}
.actions .primary {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--on-accent);
}
.actions .primary:hover {
  filter: brightness(1.1);
}
.popup.docked {
  position: relative;
  flex: none;
  width: clamp(352px, 30%, 440px);
  max-width: 100%;
  height: 100%;
  padding: 16px 18px;
  border: none;
  border-inline-start: 1px solid var(--border-soft);
  border-radius: 0;
  box-shadow: none;
  background: var(--panel-bg);
  scrollbar-width: thin;
}
.docked .head { align-items: center; }
.docked .word { min-width: 0; overflow-wrap: anywhere; }
.docked .meta { padding-block: 2px 5px; }
.docked .context { flex: none; margin-bottom: 10px; padding-block: 9px; border-top: 1px solid var(--border-soft); }
.docked .context p[lang="ja"] { font-size: 16px; text-wrap: balance; }
.docked .context p[lang="ja"] mark { word-break: keep-all; overflow-wrap: anywhere; }
.docked .context mark { color: var(--accent); border: none; border-radius: 3px; }
.docked .translation { font-size: 13px; }
.docked .patterns { margin: 14px 0 0; }
.docked .results { flex: 1 0 128px; padding-top: 10px; scrollbar-width: thin; overflow-wrap: anywhere; }
.docked .back,.docked .close { display: grid; place-items: center; border-radius: 6px; width: 30px; height: 30px; }
.docked .back:hover,.docked .close:hover { background: var(--hover-bg); }
.docked .actions { gap: 6px; }
.actions button { display: inline-flex; align-items: center; justify-content: center; gap: 5px; }
.docked .actions button { padding: 7px 9px; font-size: 12px; }
.docked .actions button:disabled { opacity: .65; cursor: default; }
.docked > .actions button:not(.primary) { padding: 3px 0; background: none; border: 0; color: var(--muted); }
.docked > .actions button:hover { color: var(--accent); }
.docked .fields { grid-template-columns: auto minmax(0, 1fr); margin-bottom: 8px; }
.docked .fields input:last-of-type { grid-column: 1 / -1; }
@media (max-width: 780px) {
  .popup.docked { width: 100%; height: 46%; border-inline-start: 0; border-top: 1px solid var(--border); padding: 10px 14px; }
  .docked .results { flex: none; overflow: visible; }
  .docked .head { position: sticky; top: -10px; background: var(--panel-bg); z-index: 1; }
}
@media (max-height: 480px) and (max-width: 780px) {
  .popup.docked { width: 45%; height: 100%; }
}
</style>
