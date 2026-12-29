<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { Bookmark, Check, ChevronDown, Clapperboard, Play, Search, Square } from 'lucide-vue-next'
import { corpusPaths, corpusRevision, readCorpus, readCachedCorpus, type EpisodeText } from '../lib/subtitleCorpus'
import { nowReading, useActivity } from '../composables/useActivity'
import { readEpisode } from '../lib/episode'
import { clips, pathKey, removeClip, saveClip, setWordLearned, pendingWords, type StudyClip } from '../lib/studyBook'
import { toHiragana } from '../lib/japanese'
import { detectGrammar } from '../lib/grammar'
import DictionaryArticle from '../components/DictionaryArticle.vue'
import { levels, studyLevel } from '../lib/jlpt'
import { useClipAudio } from '../composables/useClipAudio'
import { readingScale, zoomReading } from '../composables/useTheme'
import { formatClock, formatVideoTitle } from '../lib/format'
import { api, ipcMessage } from '../lib/desktop'

const props = defineProps<{ mode: 'grammar' | 'words' }>()
const emit = defineEmits<{ review: [mode: 'grammar' | 'words'] }>()
function episodeLabel(path: string) {
  const parts = path.split(/[\\/]/)
  const name = formatVideoTitle(parts.pop() ?? '')
  const folder = parts.pop()
  if (!folder || name.toLowerCase().startsWith(folder.toLowerCase() + ' · ')) return name
  return folder + ' / ' + name
}
const paths = ref<string[]>([])
const cached = shallowRef(new Map<string, string>())
const { recents } = useActivity()
const userSelected = ref(false)
const path = ref('')
const source = shallowRef<EpisodeText>()
const query = ref('')
const bookmarksOnly = ref(false)
const problem = ref('')
const loading = ref(false)
const selected = ref('')
const level = ref('全部')
const dialogueExpanded = ref(false)
const { play, stop, error, playing } = useClipAudio()
const relevant = computed(() => clips.value.filter(c => props.mode === 'grammar' ? c.kind === '语法' : c.kind !== '语法'))
const choices = computed(() => [...new Set([...(props.mode === 'grammar' ? paths.value : []), ...relevant.value.map(c => pathKey(c.path))])].sort((a,b) => a.localeCompare(b, 'ja', { numeric:true })))
watch([choices, () => props.mode], ([options, mode], previous) => {
  if (mode !== previous?.[1]) userSelected.value = false
  const preferred = pathKey(nowReading.path || recents.value[0]?.path || '')
  if (mode === 'grammar' && !userSelected.value && options.includes(preferred)) path.value = preferred
  else if (!options.includes(path.value)) path.value = options[0] ?? ''
}, { immediate:true })
watch([corpusRevision, () => props.mode], async ([,mode], __, cleanup) => {
  let active = true
  cleanup(() => { active = false })
  if (mode !== 'grammar') return
  try {
    const list = await corpusPaths()
    if (!active) return
    paths.value = [...new Set([...list, ...cached.value.keys()])]
    const disk = await api?.library.cachedEpisodes() ?? []
    if (!active) return
    cached.value = new Map(disk.filter(p => readEpisode(p).subtitleChoice !== 'mask').map(p => [pathKey(p), p]))
    paths.value = [...new Set([...list, ...cached.value.keys()])]
  }
  catch (e) { if (active) problem.value = ipcMessage(e) }
}, { immediate:true })
watch([path, corpusRevision, () => props.mode, () => cached.value.get(path.value)], async ([p,,mode, diskPath], _, cleanup) => {
  let active = true
  cleanup(() => { active = false })
  source.value = undefined
  loading.value = false
  if (!p || mode !== 'grammar') return
  loading.value = true
  try {
    let data = await readCorpus(p)
    if (active && !data?.cues.length && diskPath) data = await readCachedCorpus(diskPath)
    if (active) source.value = data
  }
  catch (e) { if (active) problem.value = ipcMessage(e) }
  finally { if (active) loading.value = false }
}, { immediate:true })
const groups = computed(() => {
  const map = new Map<string, Map<number, StudyClip>>()
  function add(c: StudyClip) {
    let examples = map.get(c.word)
    if (!examples) { examples = new Map(); map.set(c.word, examples) }
    examples.set(c.cueStart, c)
  }
  const episode = source.value
  if (props.mode === 'grammar' && episode && !bookmarksOnly.value) {
    for (const cue of episode.cues) {
      const common = { path:episode.path, start:Math.max(0,cue.start + episode.offset), end:Math.max(0,cue.end + episode.offset),
        cueStart:cue.start, ja:cue.ja, zh:cue.zh, learned:false, reading:'' }
      for (const h of detectGrammar(cue.ja)) add({ ...common, kind:'语法', word:h.label, surface:h.surface, meaning:'' })
    }
  }
  for (const c of relevant.value) if (pathKey(c.path) === path.value) add(c)
  return [...map].sort((a,b) => b[1].size - a[1].size)
})
const visible = computed(() => groups.value.filter(([word]) => word.includes(query.value.trim())
  && (level.value === '全部' || studyLevel(word, props.mode) === level.value)))
const savingBookmark = ref(false)
async function addGrammar(c: StudyClip) {
  if (savingBookmark.value || c.kind !== '语法') return
  savingBookmark.value = true
  problem.value = ''
  try { await saveClip(c) }
  catch (e) { problem.value = ipcMessage(e) }
  finally { savingBookmark.value = false }
}
async function removeBookmark(c: StudyClip) {
  try { await removeClip(c) }
  catch (e) { problem.value = ipcMessage(e) }
}
const current = computed(() => visible.value.find(([word]) => word === selected.value) ?? visible.value[0])
const currentTerm = computed(() => current.value?.[0])
const savingMastery = ref(false)
const wordVariants = computed(() => {
  const variants = new Map<string, StudyClip>()
  if (props.mode === 'words' && currentTerm.value) {
    for (const c of relevant.value) {
      if (c.kind === '单词' && c.word === currentTerm.value && pathKey(c.path) === path.value) {
        variants.set(toHiragana(c.reading.normalize('NFKC').trim()), c)
      }
    }
  }
  return Array.from(variants, ([reading, clip]) => ({
    clip, reading, learned: !pendingWords.value.get(clip.word)?.has(reading),
  }))
})
async function markWord(clip: StudyClip, learned: boolean) {
  if (savingMastery.value) return
  savingMastery.value = true
  problem.value = ''
  try { await setWordLearned(clip, learned) }
  catch (e) { problem.value = ipcMessage(e) }
  finally { savingMastery.value = false }
}
const examples = computed(() => [...(current.value?.[1].values() ?? [])].sort((a,b) => a.start - b.start))
const dictionaryExample = computed(() => examples.value.find(c => c.reading) ?? examples.value[0])
const dictionarySurface = computed(() => {
  const clip = dictionaryExample.value
  if (!clip) return
  // 旧收藏改名后仍带原字幕选区，只有读音或句型能对应时才用它扩展查词。
  if (clip.kind === '语法') {
    return detectGrammar(clip.ja).find(hit => hit.label === clip.word)?.surface ?? clip.word.replace(/^[～〜]/, '')
  }
  return clip.reading ? clip.surface : clip.word
})
const preview = computed(() => examples.value.find(c => c.meaning?.trim() || c.aiNotes?.length) ?? examples.value[0])
const dialogueLines = computed(() => {
  const rows = dialogueExpanded.value ? examples.value : [preview.value]
  return rows.map(clip => ({ clip, highlight: dialogueHighlight(clip) }))
})
const reader = ref<HTMLElement | null>(null)
const dialogueList = ref<HTMLOListElement | null>(null)
watch([path, () => props.mode], () => { selected.value = query.value = ''; bookmarksOnly.value = false; stop() })
watch([path, () => props.mode, currentTerm, bookmarksOnly, () => examples.value.length > 1], () => {
  dialogueExpanded.value = false
})
watch(current, () => {
  stop()
  if (reader.value) reader.value.scrollTop = 0
  if (dialogueList.value) dialogueList.value.scrollTop = 0
})

function toggleDialogue() {
  dialogueExpanded.value = !dialogueExpanded.value
  if (!dialogueExpanded.value) {
    if (playing.value && playing.value !== preview.value) stop()
    if (dialogueList.value) dialogueList.value.scrollTop = 0
  }
}

function dialogueHighlight(clip: StudyClip) {
  if (clip.kind === '语法') {
    const hits = detectGrammar(clip.ja).filter(hit => hit.label === clip.word)
    const hit = hits.find(hit => hit.surface === clip.surface) ?? hits[0]
    if (hit) return hit
  }
  // An edited headword can still carry the surface form of the previously selected word.
  const surface = clip.kind === '语法' ? clip.word.replace(/^[～〜]/, '') :
    clip.kind === '单词' && clip.reading && clip.surface ? clip.surface : clip.word
  if (!surface) return
  const index = clip.ja.indexOf(surface)
  if (index >= 0 && index === clip.ja.lastIndexOf(surface)) return { surface, index }
}
</script>

<template>
  <section class="collection">
    <header class="collection-toolbar">
      <h2>{{ mode === 'grammar' ? '语法库' : '生词库' }}
        <button class="review-link" :title="mode === 'grammar' ? '复习跨集收藏的语法' : '复习所有视频收藏的生词'" @click="emit('review', mode)">今日复习</button>
      </h2>
      <label class="video-filter">
        <Clapperboard :size="17" aria-hidden="true" />
        <select v-model="path" aria-label="视频" :title="cached.get(path) ?? path" :disabled="!choices.length" @change="userSelected = true">
          <option v-if="!choices.length" value="" disabled>暂无视频</option>
          <option v-for="p in choices" :key="p" :value="p" :title="cached.get(p) ?? p">{{ episodeLabel(cached.get(p) ?? p) }}</option>
        </select>
        <ChevronDown :size="15" aria-hidden="true" />
      </label>
    </header>
    <p v-if="problem || error" class="error" role="alert">{{ problem || error }}</p>
    <div class="entries">
      <aside class="directory" aria-label="词条目录">
        <div class="filters">
          <label class="filter-search">
            <Search :size="16" aria-hidden="true" />
            <input v-model="query" type="search" :placeholder="mode === 'grammar' ? '搜索句型' : '搜索单词'" aria-label="搜索词条">
          </label>
          <label class="level-filter">
            <select v-model="level" aria-label="参考级别">
              <option value="全部">全部级别</option>
              <option v-for="l in [...levels, '未分级']" :key="l">{{ l }}</option>
            </select>
            <ChevronDown :size="14" aria-hidden="true" />
          </label>
          <label v-if="mode === 'grammar'" class="bookmark-filter">
            <input v-model="bookmarksOnly" type="checkbox"> 仅已收藏
          </label>
        </div>
        <div class="term-list">
          <button v-for="[word, rows] in visible" :key="word" type="button" :aria-current="current?.[0] === word ? 'true' : undefined" @click="selected = word">
            <span lang="ja">{{ word }}</span><small>{{ rows.size }} 句</small>
          </button>
        </div>
      </aside>
      <section ref="reader" class="reader" aria-label="词条正文" @wheel="zoomReading">
        <div class="reading-content">
          <p v-if="!choices.length" class="empty">{{ mode === 'words' ? '暂无收藏的单词或表达。' : '暂无已归档字幕。' }}</p>
          <p v-else-if="loading" class="empty" role="status">正在读取…</p>
          <p v-else-if="!current" class="empty">当前视频和筛选条件下没有词条。</p>
          <template v-else>
            <div class="entry-heading">
              <h3 lang="ja">{{ current[0] }}</h3>
              <small>{{ studyLevel(current[0], mode) }}</small>
              <button v-for="variant in wordVariants" :key="variant.reading" type="button" class="toggle-learned"
                :disabled="savingMastery" :aria-pressed="variant.learned"
                :title="variant.learned ? '恢复为生词，在各集字幕中重新高亮' : '标记为已掌握，所有视频中不再高亮这个词'"
                @click="markWord(variant.clip, !variant.learned)">
                <Check v-if="variant.learned" :size="15" aria-hidden="true" />
                <span v-if="wordVariants.length > 1">{{ variant.reading || '无读音' }} · </span>
                {{ variant.learned ? '已掌握' : '标记为已掌握' }}
              </button>
            </div>
            <section v-if="examples.length" class="dialogue" aria-labelledby="dialogue-heading">
              <header class="dialogue-header">
                <div class="dialogue-label">
                  <h4 id="dialogue-heading">本集台词</h4>
                </div>
                <button v-if="examples.length > 1" type="button" class="dialogue-toggle" :aria-expanded="dialogueExpanded" aria-controls="library-dialogue" @click="toggleDialogue">
                  {{ dialogueExpanded ? '收起台词' : `查看全部 ${examples.length} 句` }}
                  <ChevronDown class="dialogue-chevron" :size="15" aria-hidden="true" />
                </button>
              </header>
              <ol id="library-dialogue" ref="dialogueList" class="dialogue-list" :class="{ expanded: dialogueExpanded }">
                <li v-for="{ clip: c, highlight } in dialogueLines" :key="c.cueStart" :class="{ playing: playing === c }">
                  <button type="button" class="clip-play" :aria-label="(playing === c ? '停止原声 ' : '播放原声 ') + formatClock(c.start)" @click="playing === c ? stop() : play(c)">
                    <component :is="playing === c ? Square : Play" :size="12" fill="currentColor" aria-hidden="true" />
                    {{ formatClock(c.start) }}
                  </button>
                  <div class="dialogue-text" :style="{ zoom: readingScale / 100 }">
                    <p lang="ja"><template v-if="highlight">{{ c.ja.slice(0, highlight.index) }}<mark>{{ highlight.surface }}</mark>{{ c.ja.slice(highlight.index + highlight.surface.length) }}</template><template v-else>{{ c.ja }}</template></p>
                    <p v-if="c.zh" lang="zh-CN" class="dialogue-translation">{{ c.zh }}</p>
                    <p v-if="c.meaning?.trim()" class="personal-meaning"><span>我的释义</span>{{ c.meaning }}</p>
                    <details v-for="(note,i) in c.aiNotes" :key="i" class="personal-meaning ai-note">
                      <summary><span :title="note.model">我的释义 · AI</span>{{ note.question }}</summary>
                      <p>{{ note.answer }}</p>
                    </details>
                  </div>
                  <button v-if="clips.includes(c)" type="button" class="clip-remove" title="取消收藏" aria-label="取消收藏" @click="removeBookmark(c)">
                    <Bookmark :size="17" fill="currentColor" aria-hidden="true" />
                  </button>
                  <button v-else-if="mode === 'grammar'" type="button" class="add-grammar" :disabled="savingBookmark"
                    title="收藏这句台词并加入语法复习" @click="addGrammar(c)"><Bookmark :size="15" />加入复习</button>
                </li>
              </ol>
            </section>
            <DictionaryArticle reader-layout :style="{ zoom: readingScale / 100 }" :kind="mode === 'grammar' ? 'grammar' : 'word'" :term="current[0]" :surface="dictionarySurface" :reading="dictionaryExample?.reading" />
          </template>
        </div>
      </section>
    </div>
  </section>
</template>

<style scoped>
.toggle-learned {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 6px 10px;
  border: 1px solid var(--border);
  border-radius: 8px;
  font-size: 13px;
  color: var(--text);
  background: transparent;
  cursor: pointer;
}
.toggle-learned:hover { background: var(--hover-bg); }
.toggle-learned[aria-pressed="true"] { background: var(--active-bg); color: var(--signal); border-color: transparent; }
.toggle-learned:disabled { opacity: .6; cursor: wait; }
.collection {
  --directory-width: clamp(252px, 23vw, 322px);
  --text-inset: clamp(20px, 2.6vw, 44px);
  height: 100%;
  display: flex;
  flex-direction: column;
  color: var(--text);
  background: var(--bar-bg);
}
.collection-toolbar {
  display: grid;
  grid-template-columns: var(--directory-width) minmax(0, 1fr);
  align-items: center;
  padding: 12px 20px 12px 0;
  border-bottom: 1px solid var(--border-soft);
}
h2 { font-size: 20px; margin: 0; padding-left: 22px; }
.review-link { margin-left:10px; font-size:13px; color:var(--accent); background:var(--active-bg); padding:6px 10px; vertical-align:middle; }
button, select, input { font: inherit; color: inherit; border: 0; background: transparent; }
button, select { cursor: pointer; border-radius: 6px; }
button { display: inline-flex; gap: 6px; align-items: center; justify-content: center; }
button:hover { background: var(--hover-bg); color: var(--text); }
select { appearance: none; padding: 0 30px 0 10px; height: 34px; text-overflow: ellipsis; }
select:disabled { color: var(--muted); cursor: default; }
option { background: var(--panel-bg); color: var(--text); }
.video-filter, .level-filter, .filter-search { position: relative; display: flex; align-items: center; }
.video-filter svg, .level-filter svg, .filter-search svg {
  position: absolute;
  color: var(--muted);
  pointer-events: none;
}
.video-filter { justify-self: start; margin-inline: calc(var(--text-inset) - 10px) 14px; min-width: 0; }
.video-filter svg:first-child, .filter-search svg { left: 10px; }
.video-filter svg:last-child, .level-filter svg { right: 9px; }
.video-filter select { max-width: 100%; padding-left: 36px; font-size: 14px; font-weight: 550; }
.video-filter select:enabled:hover { background: var(--hover-bg); }
.entries { display: grid; grid-template-columns: var(--directory-width) minmax(0, 1fr); flex: 1; min-height: 0; }
.directory { display: flex; flex-direction: column; min-height: 0; border-inline-end: 1px solid var(--border-soft); background:var(--directory-bg); }
.filters {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px 6px;
  margin: 0 16px 10px;
  padding-block: 18px 14px;
  border-bottom: 1px solid var(--border-soft);
  font-size: 13px;
}
.filter-search { flex-basis: 100%; min-width: 0; }
.filter-search input, .level-filter select {
  background: var(--panel-bg);
  border: 1px solid var(--border-soft);
  border-radius: 6px;
}
.filter-search input { width: 100%; min-width: 0; height: 36px; padding-inline: 34px 8px; }
.filter-search input::placeholder { color: var(--muted); }
.level-filter select { height: 30px; }
.add-grammar { padding:6px 8px; font-size:13px; color:var(--accent); white-space:nowrap; }
.bookmark-filter { display: flex; gap: 7px; align-items: center; cursor: pointer; color: var(--muted); }
.bookmark-filter input { margin: 0; cursor: pointer; width: 15px; height: 15px; }
.bookmark-filter:has(:checked) { color: var(--accent); }
.term-list { overflow: auto; padding: 0 10px 16px; scrollbar-width: thin; }
.term-list button {
  display: flex;
  width: 100%;
  justify-content: space-between;
  padding: 11px 12px;
  gap: 10px;
  margin-bottom: 2px;
  text-align: left;
  font-size: 15px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.term-list small { flex: none; color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
.term-list button:focus-visible { outline-offset: -2px; }
.term-list button[aria-current] {
  color: var(--accent);
  background: var(--active-bg);
  font-weight: 600;
  box-shadow: inset 3px 0 var(--accent);
}
.term-list button[aria-current] small { color: inherit; }
.reader { min-height: 0; min-width: 0; overflow: auto; background: var(--panel-bg); color: var(--text); }
.reading-content { padding: 24px var(--text-inset) 42px; overflow-wrap: anywhere; }
.entry-heading { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 14px; }
.entry-heading h3 { margin: 0; font-size: 29px; line-height: 1.4; }
.entry-heading small { font-size: 13px; font-weight:600; color: var(--accent); background:var(--active-bg); border-radius:4px; padding:2px 6px; }
.dialogue { margin: 16px 0 22px; padding: 10px 0 14px; border-block: 1px solid var(--border-soft); }
:root[data-theme="light"] .reader .dialogue { padding:12px 16px; background:var(--bg); border:0; border-left:3px solid var(--accent); }
.dialogue-header { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 4px; }
.dialogue-header h4 { margin: 0; color: var(--muted); font-size: 13px; line-height: 28px; font-weight: 550; }
.dialogue-toggle { color: var(--accent); padding: 4px 6px; font-size: 13px; }
.dialogue-chevron { transition: transform .16s; }
.dialogue-toggle[aria-expanded=true] .dialogue-chevron { transform: rotate(180deg); }
.dialogue-list { padding: 0; margin: 0; list-style: none; }
.dialogue-list.expanded { max-height: 36vh; overflow: auto; scrollbar-width: thin; }
.dialogue-list li {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: start;
  gap: 6px 16px;
  padding-block: 8px 2px;
}
.dialogue-list li + li { padding-block: 12px; border-top: 1px solid var(--border-soft); }
.dialogue-list.expanded li:first-child { padding-bottom: 12px; }
.clip-play {
  color: var(--accent);
  background: var(--active-bg);
  padding: 0 9px;
  min-height: 28px;
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.clip-play:hover, .playing .clip-play { color: var(--on-accent); background: var(--accent); }
.clip-remove { width: 30px; height: 30px; color: var(--accent); }
.dialogue-text p { margin: 0; line-height: 1.65; white-space: pre-line; }
.dialogue-text [lang=ja] { font-size: 18px; font-weight: 500; }
.dialogue-text mark { background: var(--active-bg); color: var(--accent); border-radius: 3px; }
.dialogue-translation { color: var(--muted); font-size: 15px; margin-top: 3px; }
.dialogue-text .personal-meaning { margin-top: 6px; font-size: 16px; overflow-wrap: anywhere; }
.personal-meaning span { color: var(--accent); margin-right: 10px; font-size: 13px; font-weight: 600; }
.ai-note summary { cursor:pointer; }
.ai-note p { white-space:pre-wrap; user-select:text; }
.empty { color: var(--muted); }
.error { color: var(--danger); margin: 8px 24px; }
@media (max-width: 760px) {
  .collection { --directory-width: clamp(132px, 30vw, 210px); --text-inset: 14px; }
  .collection-toolbar { padding: 8px 10px 8px 0; }
  h2 { font-size: 17px; padding-left: 12px; }
  .filters { margin-inline: 9px; padding-block: 12px; }
  .term-list { padding-inline: 6px; }
  .term-list button { padding: 9px; font-size: 14px; }
  .term-list small { display: none; }
  .dialogue-list li { grid-template-columns: 1fr auto; }
  .clip-play { justify-self: start; }
  .dialogue-text { grid-area: 2 / 1 / 3 / -1; }
  .clip-remove { grid-area: 1 / 2; }
}
@media (max-width: 510px) {
  .collection-toolbar { grid-template-columns: minmax(0,1fr); gap: 6px 0; }
  .video-filter { grid-area: 2 / 1 / 3 / -1; }
  .entry-heading h3 { font-size: 23px; }
  .reading-content { padding-top: 16px; }
}
</style>
