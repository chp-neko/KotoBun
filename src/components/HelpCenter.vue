<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import {
  ArrowLeft, ArrowRight, BookOpen, BookOpenCheck, Bookmark, Check, CircleCheck, CirclePlay,
  DatabaseBackup, Files, FolderPlus, FolderSearch, GraduationCap, Headphones, Languages,
  MessageSquareText, MousePointerClick, PencilLine, Repeat2, ScanText, Search, SearchX,
  SquareDashed, Subtitles, X,
} from 'lucide-vue-next'
import { isDesktop } from '../lib/desktop'
import { tutorials, type Tutorial } from '../lib/tutorials'
import DiagnosticsPanel from './settings/DiagnosticsPanel.vue'
import TutorialDemo from './TutorialDemo.vue'

const dialog = ref<HTMLDialogElement>()
const search = ref<HTMLInputElement>()
const catalog = ref<HTMLElement>()
const detail = ref<HTMLElement>()
const tab = ref<'learn' | 'feedback'>('learn')
const current = ref<Tutorial>()
const feedbackVisited = ref(false)
const query = ref('')
const group = ref('全部')
const categories = [...new Set(tutorials.map(t => t.category))]
const icons: Record<string, typeof BookOpen> = {
  import: FolderPlus, subtitles: Subtitles, lookup: MousePointerClick,
  sidecar: Files, mask: SquareDashed, ocr: ScanText, dictionary: BookOpen,
  save: Bookmark, grammar: Languages, listen: Headphones, loop: Repeat2,
  review: GraduationCap, correct: PencilLine, relink: FolderSearch, backup: DatabaseBackup,
}

const storageKey = 'kotobun.help.completed.v1'
function loadProgress() {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]')
    if (Array.isArray(saved)) return tutorials.filter(t => saved.includes(t.id)).map(t => t.id)
  } catch { /* 本机未开放存储时，仍可以在本次使用中标记。 */ }
  return []
}
const learned = ref(new Set(loadProgress()))
const percent = computed(() => Math.round(learned.value.size * 100 / tutorials.length))
function toggle(id: string) {
  if (learned.value.has(id)) learned.value.delete(id)
  else learned.value.add(id)
  try { localStorage.setItem(storageKey, JSON.stringify([...learned.value])) } catch { /* 仅保留本次进度 */ }
}

const matches = computed(() => {
  const words = query.value.trim().toLowerCase().split(/\s+/)
  return tutorials.filter(t => {
    if (group.value !== '全部' && group.value !== t.category) return false
    const content = [t.category, t.title, t.summary, t.keywords, ...t.steps, ...t.cues].join(' ').toLowerCase()
    return words.every(word => content.includes(word))
  })
})
const groups = computed(() => categories.map(name => ({
  name, items: matches.value.filter(t => t.category === name),
})).filter(g => g.items.length))
const next = computed(() => current.value && matches.value[matches.value.findIndex(t => t.id === current.value?.id) + 1])

function open() {
  if (dialog.value?.open) return
  tab.value = 'learn'
  group.value = '全部'
  query.value = ''
  dialog.value?.showModal()
  void nextTick(() => {
    catalog.value?.scrollTo(0, 0)
    search.value?.focus()
  })
}
function select(t?: Tutorial) {
  const previous = current.value
  current.value = t
  void nextTick(() => {
    if (t) {
      detail.value?.scrollTo(0, 0)
      detail.value?.querySelector('h2')?.focus({ preventScroll: true })
    } else {
      catalog.value?.querySelector<HTMLButtonElement>('[data-topic="' + previous?.id + '"]')?.focus()
    }
  })
}
function filter(name: string) {
  group.value = name
  catalog.value?.scrollTo(0, 0)
}
function clear() {
  query.value = ''
  filter('全部')
  search.value?.focus()
}
defineExpose({ open })
</script>

<template>
  <dialog ref="dialog" aria-labelledby="help-title" class="help-center" @close="current = undefined">
    <header>
      <h1 id="help-title">帮助</h1>
      <div class="tabs" role="group" aria-label="帮助内容">
        <button :aria-pressed="tab === 'learn'" @click="tab = 'learn'"><BookOpen :size="17" />使用教程</button>
        <button :aria-pressed="tab === 'feedback'" @click="feedbackVisited = true; tab = 'feedback'"><MessageSquareText :size="17" />问题反馈</button>
      </div>
      <button class="icon-action" aria-label="关闭帮助" title="关闭帮助 (Esc)" @click="dialog?.close()"><X :size="21" /></button>
    </header>
    <section v-show="tab === 'learn'" class="tutorials" aria-label="使用教程">
      <div class="tools">
        <div v-show="!current" class="search">
          <Search :size="18" />
          <input ref="search" v-model="query" autofocus aria-label="搜索教程" placeholder="搜索教程，例如「遮罩」「查词」「OCR」"
            @input="catalog?.scrollTo(0, 0)" @keydown.enter="matches.length && !$event.isComposing && select(matches[0])" />
          <button v-if="query" class="icon-action" aria-label="清空搜索" @click="query = ''; search?.focus()"><X :size="16" /></button>
        </div>
        <button v-if="current" class="back" @click="select()"><ArrowLeft :size="18" />返回教程列表</button>
        <div class="progress">
          <span>已学会 <b>{{ learned.size }} / {{ tutorials.length }}</b></span><strong>{{ percent }}%</strong>
          <progress :value="learned.size" :max="tutorials.length" aria-label="教程进度"></progress>
        </div>
      </div>
      <div v-show="!current" class="filters" role="group" aria-label="教程分类">
        <button v-for="name in ['全部', ...categories]" :key="name" :aria-pressed="group === name" @click="filter(name)">{{ name }}</button>
      </div>
      <div v-show="!current" ref="catalog" class="catalog scroller">
        <section v-for="g in groups" :key="g.name">
          <h2>{{ g.name }} <small>{{ g.items.filter(t => learned.has(t.id)).length }} / {{ g.items.length }}</small></h2>
          <div class="cards">
            <button v-for="t in g.items" :key="t.id" :data-topic="t.id" class="card" @click="select(t)">
              <span class="topic"><component :is="icons[t.id] || BookOpen" :size="19" />{{ t.title }}</span>
              <span class="summary">{{ t.summary }}</span>
              <span class="meta" :class="{ learned: learned.has(t.id) }">
                <template v-if="learned.has(t.id)"><CircleCheck :size="15" />已学会</template>
                <template v-else><CirclePlay :size="15" />查看演示</template>
                <ArrowRight :size="16" />
              </span>
            </button>
          </div>
        </section>
        <div v-if="!matches.length" class="empty" role="status">
          <SearchX :size="32" /><p>没有找到相关教程</p>
          <button class="action" @click="clear">查看全部教程</button>
        </div>
      </div>
      <article v-if="current" ref="detail" class="detail scroller">
        <TutorialDemo :key="current.id" :topic="current" :active="tab === 'learn'">
          <template #heading>
            <span class="category">{{ current.category }}</span>
            <h2 tabindex="-1">{{ current.title }}</h2>
            <p>{{ current.summary }}</p>
          </template>
          <template #actions>
            <button class="action mark" :class="{ primary: !learned.has(current.id) }" :aria-pressed="learned.has(current.id)"
              :title="learned.has(current.id) ? '取消已学会' : undefined" @click="toggle(current.id)">
              <Check :size="16" />{{ learned.has(current.id) ? '已学会' : '标记为已学会' }}
            </button>
            <button v-if="next" class="action next" :title="next.title" @click="select(next)">下一篇<ArrowRight :size="15" /></button>
            <button v-else class="action" @click="select()">返回列表</button>
          </template>
        </TutorialDemo>
      </article>
    </section>
    <section v-if="feedbackVisited" v-show="tab === 'feedback'" class="feedback scroller" aria-label="问题反馈">
      <div class="feedback-content">
        <h2><MessageSquareText :size="21" />问题反馈</h2>
        <DiagnosticsPanel v-if="isDesktop" />
        <p v-else>请在 KotoBun 桌面版中打开帮助，生成诊断报告。</p>
        <aside v-if="isDesktop">
          <BookOpenCheck :size="18" />
          <div><strong>怎样描述问题？</strong><p>写下刚才的操作、预期结果和实际发生的情况。比如「在视频库打开第 2 集，选择加载查词字幕后，一直显示正在等待」。</p></div>
        </aside>
      </div>
    </section>
  </dialog>
</template>

<style scoped>
.help-center {
  --pad: clamp(20px, 2.6vw, 36px);
  width:min(1190px, 94vw); height:min(870px, calc(100dvh - 78px));
  max-width:100%; max-height:none; margin: max(58px, calc((100dvh - 870px) / 2)) auto 0;
  padding:0; overflow:hidden; border:1px solid var(--border-soft); border-radius:20px;
  background:var(--bg); color:var(--text); box-shadow:0 24px 90px #0004;
}
.help-center[open], .tutorials { display:flex; flex-direction:column; }
.help-center::backdrop { background:rgba(11,12,17,.52); backdrop-filter:blur(5px); }
header, .tools, .filters, .tabs, .search, .topic, .meta, .feedback h2 { display:flex; align-items:center; }
header {
  gap:26px; padding:15px var(--pad); border-bottom:1px solid var(--border-soft);
  background:var(--panel-bg);
}
h1, h2, p { margin:0; }
h1 { font-size:21px; font-weight:670; }
header > button { margin-left:auto; margin-right:-7px; }
.tabs { padding:4px; border-radius:12px; gap:4px; background:var(--bg); }
.tabs button, .filters button, .card, .back {
  color:var(--muted); background:none; font-size:14px; border:0; cursor:pointer;
}
.tabs button, .back { display:flex; align-items:center; gap:7px; padding:7px 15px; border-radius:9px; }
.tabs button:hover, .filters button:hover { color:var(--text); background:var(--hover-bg); }
.tabs button[aria-pressed=true] {
  font-weight:650; color:var(--signal); background:var(--popup-bg); box-shadow:0 1px 4px #0002;
}
.tutorials { min-height:0; flex:1; }
.tools { justify-content:space-between; gap:5%; padding:22px var(--pad) 16px; }
.search {
  flex:1; height:43px; min-width:0; gap:10px; border:1px solid var(--border); border-radius:12px;
  color:var(--muted); padding:0 5px 0 14px; background:var(--panel-bg);
}
.search:focus-within { border-color:var(--accent); box-shadow:0 0 0 3px var(--active-bg); }
.search input { flex:1; min-width:0; border:none; color:var(--text); background:none; outline:0; font-size:14px; }
.search input::placeholder { color:var(--muted); }
.progress {
  display:grid; grid-template-columns:1fr auto; gap:7px; width:31%; color:var(--muted); font-size:13px;
  font-variant-numeric:tabular-nums;
}
.progress b { color:var(--text); margin-left:4px; font-weight:600; }
.progress strong { color:var(--signal); }
progress { width:100%; height:6px; grid-column:1 / -1; border:0; appearance:none; }
progress::-webkit-progress-bar { border-radius:4px; background:var(--border-soft); }
progress::-webkit-progress-value { border-radius:4px; background:var(--accent); transition:width .24s; }
.filters { flex-wrap:wrap; gap:5px; padding:0 var(--pad) 12px; }
.filters button { padding:7px 14px; border-radius:20px; }
.filters button[aria-pressed=true] { background:var(--active-bg); color:var(--signal); font-weight:650; }
.scroller { overflow:auto; overscroll-behavior:contain; padding:0 var(--pad) 26px; flex:1; }
.catalog section { margin:10px auto 24px; }
.catalog h2 { font-size:17px; margin-bottom:12px; }
small { color:var(--muted); font-size:12px; font-weight:500; margin-left:6px; }
.cards { display:grid; gap:14px; grid-template-columns:repeat(3,minmax(0,1fr)); }
.card {
  display:flex; flex-direction:column; text-align:left; padding:17px 18px 14px;
  background:var(--panel-bg); border:1px solid var(--border-soft); border-radius:14px;
  transition:border-color .18s, box-shadow .18s, transform .18s;
}
.card:is(:hover,:focus-visible) {
  transform:translateY(-2px); border-color:var(--accent); box-shadow:0 5px 15px #0000000a; filter:none;
}
.topic { color:var(--text); font-weight:630; font-size:16px; gap:9px; line-height:1.5; }
.topic svg, .card:hover .meta { color:var(--signal); }
.summary { text-wrap:pretty; color:var(--muted); font-size:14px; line-height:1.65; margin:8px 0 16px; }
.meta { width:100%; margin-top:auto; font-size:12px; gap:5px; }
.meta svg:last-child { margin-left:auto; }
.meta.learned, .mark[aria-pressed=true] { color:var(--success); }
.empty { text-align:center; padding:32px 0; color:var(--muted); }
.empty p { margin:10px 0 18px; }
.back { padding:7px 0; }
.back:hover { color:var(--signal); }
.detail { padding-top:16px; }
.category { font-size:13px; font-weight:600; color:var(--signal); }
.detail h2 { margin:7px 0; font-size:clamp(20px,2vw,25px); line-height:1.45; outline:none; }
.detail p, .feedback p { font-size:14px; color:var(--muted); line-height:1.75; }
.feedback-content {
  max-width:760px; margin:clamp(20px,5vh,50px) auto 0; padding:var(--pad); background:var(--panel-bg);
  border:1px solid var(--border-soft); border-radius:16px;
}
.feedback h2 { gap:9px; font-size:20px; margin-bottom:13px; }
.feedback svg, aside svg { color:var(--signal); }
aside { display:flex; gap:10px; border-top:1px solid var(--border-soft); padding-top:22px; font-size:14px; }
aside p { margin-top:5px; font-size:13px; }
@media (max-width:1040px) {
  .cards { gap:10px; }
  .card { padding:13px 12px 12px; }
  .topic { font-size:14px; gap:6px; }
  .summary { font-size:13px; margin:6px 0 12px; }
  .filters button { padding-inline:10px; }
}
@media (max-height:720px) {
  header { padding-block:9px; }
  .tools { padding-block:13px; }
  .filters { padding-bottom:5px; }
  .detail { padding-top:6px; padding-bottom:14px; }
  .detail h2 { font-size:19px; margin:3px 0; }
}
@media (max-width:840px) {
  .cards { grid-template-columns:repeat(2,minmax(0,1fr)); }
}
@media (max-width:700px) {
  .help-center { --pad:15px; margin:3vh auto; height:94dvh; }
  .cards { grid-template-columns:1fr; }
  header { gap:8px; }
  .tabs button { padding:7px; font-size:13px; }
  .tabs svg { display:none; }
  .tools { flex-wrap:wrap; row-gap:10px; }
  .search { flex-basis:100%; }
  .progress { min-width:115px; flex:auto; }
}
</style>
