<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { Repeat1, Square } from 'lucide-vue-next'
import { detectGrammar, type GrammarHit } from '../lib/grammar'
import DictionaryArticle from './DictionaryArticle.vue'
import { readingScale, zoomReading } from '../composables/useTheme'
import { clips, pathKey, saveClip } from '../lib/studyBook'
import type { Cue } from '../types'
import type { Settings } from '../composables/useSettings'

const props = defineProps<{
  cues: Cue[]
  activeIndex: number
  practiceStart?: number
  settings: Settings
  revealed: boolean
  videoPath?: string
  offset?: number
}>()

const emit = defineEmits<{
  seek: [cue: Cue]
  practice: [cue: Cue]
  edit: [cue: Cue, ja: string, zh: string]
}>()

const listEl = ref<HTMLElement | null>(null)
const editing = ref<Cue | null>(null)
const draftJa = ref('')
const draftZh = ref('')
const saveError = ref('')
const expanded = ref('')
const grammar = computed(() => props.videoPath ? props.cues.map(c => detectGrammar(c.ja)) : [])
const saved = computed(() => new Set(clips.value.filter(c => c.kind === '语法' && pathKey(c.path) === pathKey(props.videoPath ?? ''))
  .map(c => c.cueStart + ':' + c.word)))
async function remember(c: Cue, hit: GrammarHit) {
  if (!props.videoPath) return
  try {
    const offset = props.offset ?? 0
    await saveClip({ path: props.videoPath, cueStart: c.start, start: Math.max(0, c.start + offset),
      end: Math.max(0, c.end + offset), ja: c.ja, zh: c.zh, kind: '语法', surface: hit.surface,
      word: hit.label, meaning: '', reading: '', learned: false })
    saveError.value = ''
  } catch { saveError.value = '未能保存这条语法，请检查本机存储空间。' }
}

async function startEdit(cue: Cue) {
  editing.value = cue
  draftJa.value = cue.ja
  draftZh.value = cue.zh
  await nextTick()
  listEl.value?.querySelector<HTMLTextAreaElement>('textarea')?.focus()
}

async function closeEdit() {
  const id = editing.value?.id
  editing.value = null
  await nextTick()
  listEl.value?.querySelector<HTMLButtonElement>(`[data-edit-id="${id}"]`)?.focus({ preventScroll: true })
}

function saveEdit(cue: Cue) {
  emit('edit', cue, draftJa.value.trim(), draftZh.value.trim())
  void closeEdit()
}

function editorKey(event: KeyboardEvent, cue: Cue) {
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 'Escape') {
    event.preventDefault()
    void closeEdit()
  } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault()
    saveEdit(cue)
  }
}

watch(() => props.cues, cues => {
  // 补扫较早的时间段会改变列表序号。用时间和内容找到正在校对的句子。
  const previous = editing.value
  if (!previous) return
  editing.value = cues.find(c => c.start === previous.start && c.end === previous.end &&
    c.ja === previous.ja && c.zh === previous.zh && c.other === previous.other) ?? null
})

function fmt(t: number): string {
  const s = Math.floor(t)
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  const mm = String(m).padStart(2, '0')
  const ss = String(sec).padStart(2, '0')
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`
}

function cls(mode: Settings['jaMode']) {
  const concealed = mode !== 'show' && !props.revealed
  return [concealed ? mode : '', { concealed, hoverable: props.settings.reveal }]
}

// 当前句变化时，把它滚动到可见区域
watch(
  () => props.activeIndex,
  async (i) => {
    if (i < 0 || editing.value) return
    await nextTick()
    const el = listEl.value?.querySelector<HTMLElement>(`[data-idx="${i}"]`)
    el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  },
)
</script>

<template>
  <div ref="listEl" class="list">
    <p v-if="saveError" role="alert">{{ saveError }}</p>
    <div v-if="cues.length === 0" class="empty">还没有字幕。导入 srt / vtt / ass 文件后，这里会列出所有句子，点击可跳转。</div>
    <div
      v-for="(c, i) in cues"
      :key="JSON.stringify([c.start, c.end, c.ja, c.zh, c.other])"
      class="item"
      :class="{ active: i === activeIndex }"
      :data-idx="i"
    >
      <form v-if="editing?.id === c.id" class="editor" data-cue-editor
        @submit.prevent="saveEdit(c)" @keydown.stop="editorKey($event, c)">
        <span class="time">{{ fmt(c.start) }}</span>
        <label>日文<textarea v-model="draftJa" lang="ja" rows="2" /></label>
        <label>中文<textarea v-model="draftZh" lang="zh" rows="2" /></label>
        <div class="actions">
          <button type="button" @click="closeEdit">取消</button>
          <button class="save" type="submit">保存</button>
        </div>
      </form>
      <template v-else>
        <button type="button" class="seek" @click="emit('seek', c)">
          <span class="time">{{ fmt(c.start) }}</span>
          <span class="texts">
            <span v-if="c.ja" class="ja" :class="cls(settings.jaMode)">{{ c.ja }}</span>
            <span v-if="c.zh" class="zh" :class="cls(settings.zhMode)">{{ c.zh }}</span>
            <span v-if="c.other" class="other">{{ c.other }}</span>
          </span>
        </button>
        <button type="button" class="practice-cue" :aria-pressed="practiceStart === c.start"
          :aria-label="(practiceStart === c.start ? '停止精听 ' : '精听 ') + fmt(c.start)"
          :title="practiceStart === c.start ? '停止精听' : '精听这句'" @click="emit('practice', c)">
          <component :is="practiceStart === c.start ? Square : Repeat1" :size="15" />
        </button>
        <button class="edit" type="button" data-cue-editor :data-edit-id="c.id"
          :aria-label="`编辑 ${fmt(c.start)} 字幕`" title="编辑字幕" @click="startEdit(c)">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="m15 5 4 4M4 20l4-1L20 7a2.8 2.8 0 0 0-4-4L4 15z" />
          </svg>
        </button>
        <div v-if="grammar[i]?.length && (settings.jaMode === 'show' || revealed)" class="grammar-list">
          <div v-for="hit in grammar[i]" :key="hit.index">
            <strong lang="ja">{{ hit.surface }}</strong><small>{{ hit.label }}</small>
            <button type="button" :disabled="saved.has(c.start + ':' + hit.label)" @click="remember(c, hit)">{{ saved.has(c.start + ':' + hit.label) ? '已收藏' : '收藏语法' }}</button>
            <button @click="expanded = expanded === c.start + ':' + hit.index ? '' : c.start + ':' + hit.index">词典释义</button>
            <div v-if="expanded === c.start + ':' + hit.index" class="grammar-reader" @wheel="zoomReading">
              <DictionaryArticle reader-layout kind="grammar" :term="hit.label" :surface="hit.surface" :style="{ zoom: readingScale / 100 }" />
            </div>
          </div>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.list {
  overflow-y: auto;
  height: 100%;
}
.empty {
  padding: 20px;
  color: var(--muted);
  font-size: 13px;
  line-height: 1.7;
}
.item {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: 4px;
  padding: 0 6px 0 0;
  border-bottom: 1px solid var(--border-soft);
}
.grammar-list { flex:1 0 100%; box-sizing:border-box; padding:0 8px 6px 12px; }
.grammar-list > div { display:flex; flex-wrap:wrap; align-items:baseline; gap:3px 6px; padding:4px 0; }
.grammar-reader { flex:1 0 100%; min-width:0; padding:8px; box-sizing:border-box; color:var(--text); background:var(--panel-bg); }
.grammar-list strong { color:var(--accent); font-size:13px; }
.grammar-list small,.grammar-list p { color:var(--muted); font-size:12px; }
.grammar-list button { margin-left:auto; color:var(--accent); background:transparent; border:0; cursor:pointer; }
.grammar-list button:disabled { color:var(--muted); }
.grammar-list p { flex-basis:100%; margin:0; line-height:1.45; }
.item:hover {
  background: var(--hover-bg);
}
.item.active {
  background: var(--active-bg);
  border-left: 3px solid var(--accent);
}
.item.active .seek, .item.active .editor {
  padding-left: 9px;
}
.seek, .edit, .practice-cue {
  border: 0;
  background: transparent;
  font: inherit;
  cursor: pointer;
}
.seek {
  display: flex;
  align-self: stretch;
  align-items: flex-start;
  flex: 1;
  gap: 8px;
  min-width: 0;
  padding: 8px 0 8px 12px;
  text-align: left;
}
.edit, .practice-cue {
  display: grid;
  place-items: center;
  flex: none;
  width: 28px;
  height: 28px;
  margin-top: 4px;
  color: var(--muted);
  border-radius: 5px;
}
.practice-cue[aria-pressed="true"] { color:var(--signal); background:var(--active-bg); }
.edit:hover, .edit:focus-visible, .practice-cue:hover, .practice-cue:focus-visible {
  color: var(--text);
  background: var(--hover-bg);
}
.editor {
  display: grid;
  gap: 6px;
  width: 100%;
  padding: 8px 4px 10px 12px;
}
.editor label {
  display: grid;
  gap: 3px;
  font-size: 12px;
  color: var(--muted);
}
.editor textarea {
  box-sizing: border-box;
  width: 100%;
  resize: vertical;
  padding: 5px 7px;
  color: var(--text);
  background: var(--bar-bg);
  border: 1px solid var(--border);
  border-radius: 5px;
  font: inherit;
  font-size: 14px;
}
.actions {
  display: flex;
  justify-content: flex-end;
  gap: 6px;
}
.actions button {
  padding: 4px 10px;
  border: 1px solid var(--border);
  border-radius: 5px;
  color: var(--text);
  background: var(--btn-bg);
  cursor: pointer;
}
.actions .save {
  border-color: var(--accent);
  color: var(--accent);
}
.time {
  flex: none;
  width: 48px;
  color: var(--muted);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  padding-top: 2px;
}
.texts {
  min-width: 0;
  flex: 1;
  overflow-wrap: anywhere;
}
.texts > span {
  display: block;
}
.ja {
  color: var(--ja-color);
  font-size: 15px;
  white-space: pre-wrap;
}
.zh {
  color: var(--zh-color);
  font-size: 13px;
  margin-top: 2px;
  white-space: pre-wrap;
}
.other {
  color: var(--muted);
  font-size: 12px;
  white-space: pre-wrap;
}

.concealed.blur {
  filter: blur(5px);
  user-select: none;
}
.concealed.hide {
  color: transparent;
  background: var(--placeholder-bg);
  border-radius: 4px;
  user-select: none;
}
.concealed.hoverable:hover {
  filter: none;
}
.concealed.hide.hoverable:hover {
  background: transparent;
}
.concealed.hide.hoverable.ja:hover {
  color: var(--ja-color);
}
.concealed.hide.hoverable.zh:hover {
  color: var(--zh-color);
}
</style>
