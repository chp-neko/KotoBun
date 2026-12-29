<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { CalendarDays, Captions, CheckCircle2, ChevronDown, ChevronRight, Clock3, Layers, Pause, Play, Plus, X } from 'lucide-vue-next'
import StudyCalendar from '../components/StudyCalendar.vue'
import { useReviewQueue } from '../composables/useReviewQueue'
import { useActivity, type RecentVideo } from '../composables/useActivity'
import { controlSubtitleTask, subtitleTasks } from '../composables/useSubtitleTasks'
import { formatClock, formatDuration, formatVideoTitle, greeting } from '../lib/format'
import ResumeCard from '../components/ResumeCard.vue'
import FirstLookup from '../components/FirstLookup.vue'
import cover from '../assets/japan-cover.jpg'
import { api, ipcMessage } from '../lib/desktop'

const emit = defineEmits<{ resume: [video: RecentVideo]; goto: [view: 'library' | 'history' | 'study']; review: []; dictionaries: []; reviewSubtitles: [path: string] }>()
const { queue, counts } = useReviewQueue()
const guideKey = 'kotobun.firstLookup.dismissed'
const dismissed = ref(false)
try { dismissed.value = localStorage.getItem(guideKey) === '1' } catch { /* 仅影响本次引导 */ }
function setDismissed(value: boolean) {
  dismissed.value = value
  try { localStorage.setItem(guideKey, value ? '1' : '0') } catch { /* 仍可在本次会话跳过 */ }
}
const { recents, latestImage, totals } = useActivity()
const now = ref(new Date())
let hourTimer: ReturnType<typeof setTimeout>
function refreshClock() {
  now.value = new Date()
  const nextHour = new Date(now.value)
  nextHour.setMinutes(60, 0, 0)
  clearTimeout(hourTimer)
  hourTimer = setTimeout(refreshClock, nextHour.getTime() - now.value.getTime())
}
onMounted(() => {
  refreshClock()
  window.addEventListener('focus', refreshClock)
})
onBeforeUnmount(() => {
  clearTimeout(hourTimer)
  window.removeEventListener('focus', refreshClock)
})
const latest = computed(() => recents.value[0])
const timeLabel = computed(() => {
  const minutes = Math.floor(totals.value.watchSec / 60)
  if (minutes < 60) return formatDuration(totals.value.watchSec)
  return Math.floor(minutes / 60) + '时' + (minutes % 60 ? minutes % 60 + '分' : '')
})
const taskRank = { running: 0, queued: 1, paused: 2, failed: 3, empty: 4, done: 5 }
const running = computed(() => subtitleTasks.filter(t => t.state === 'running').length)
const queued = computed(() => subtitleTasks.filter(t => t.state === 'queued').length)
const tasks = computed(() => [...subtitleTasks].sort((a,b) => taskRank[a.state] - taskRank[b.state]))
const jobsOpen = ref(false)
const pendingJobs = computed(() => tasks.value.filter(task => task.state !== 'done' || task.error).length)
watch(pendingJobs, count => { jobsOpen.value = count > 0 }, { immediate: true })
const adding = ref(false)
const error = ref('')
async function addFiles() {
  if (!api || adding.value) return
  adding.value = true
  error.value = ''
  try {
    if (await api.library.add('files')) emit('goto', 'library')
  } catch (e) { error.value = ipcMessage(e) }
  finally { adding.value = false }
}
</script>

<template>
  <div class="home">
    <section class="hero" :class="{ welcome: !latest }">
      <div class="hero-art" aria-hidden="true">
        <img :src="latestImage || latest?.thumb || cover" alt="" />
      </div>
      <div class="hero-content">
        <div class="hero-copy">
          <div class="eyebrow">
            <template v-if="latest"><Clock3 :size="16" aria-hidden="true" />继续观看</template>
            <template v-else>{{ greeting(now.getHours()) }}<span>{{ now.toLocaleDateString('zh-CN', {month:'long', day:'numeric', weekday:'long'}) }}</span></template>
          </div>
          <h2 v-if="latest" :title="latest.name">{{ formatVideoTitle(latest.name) }}</h2>
          <h2 v-else aria-label="KotoBun"><span class="brand-name" aria-hidden="true"></span></h2>
          <div v-if="latest && latest.duration > 0" class="time">
            <progress :value="latest.position" :max="latest.duration" aria-label="播放进度" />
            <span>{{ formatClock(latest.position) }} / {{ formatClock(latest.duration) }}</span>
          </div>
          <div class="hero-actions">
            <button class="action primary" @click="latest ? emit('resume', latest) : emit('goto', api ? 'library' : 'study')">
              <Play :size="16" fill="currentColor" aria-hidden="true" />{{ latest ? '继续播放' : api ? '打开视频库' : '开始学习' }}
            </button>
            <button v-if="api" class="action import" :disabled="adding" @click="addFiles">
              <Plus :size="17" aria-hidden="true" />添加视频
            </button>
          </div>
          <p v-if="error" role="alert">{{ error }}</p>
        </div>
      </div>
    </section>

    <div class="dashboard page-frame">
      <div class="library-column">
        <FirstLookup v-if="api && !latest && !dismissed" @dismiss="setDismissed(true)" @settings="emit('dictionaries')" @library="emit('goto','library')" />
        <section v-else class="recent">
          <header>
            <h2>最近观看</h2>
            <button class="link" @click="emit('goto','history')">全部历史<ChevronRight :size="15" aria-hidden="true" /></button>
          </header>
          <div v-if="recents.length > 1" class="recent-grid">
            <ResumeCard v-for="item in recents.slice(1, 4)" :key="item.path" :video="item" @resume="emit('resume', item)" />
          </div>
          <div v-else class="empty">
            <Clock3 :size="22" aria-hidden="true" />{{ latest ? '暂无其他观看记录' : '暂无观看记录' }}
            <button v-if="api && !latest" type="button" class="link" @click="setDismissed(false)">试试字幕查词</button>
          </div>
        </section>
        <section v-if="api || tasks.length" class="jobs">
          <button class="job-summary" :aria-expanded="jobsOpen" :disabled="!tasks.length" aria-controls="task-list" @click="jobsOpen = !jobsOpen">
            <Captions :size="19" aria-hidden="true" />
            <strong>字幕任务</strong>
            <span class="status" v-if="pendingJobs">
              <template v-if="running">{{ running }} 项处理中</template>
              <template v-if="queued">{{ queued }} 项排队</template>
              <template v-if="!running && !queued">{{ pendingJobs }} 项待处理</template>
            </span>
            <span v-else-if="tasks.length" class="status"><CheckCircle2 :size="15" aria-hidden="true" />{{ tasks.length }} 项已完成</span>
            <span v-else class="status">暂无任务</span>
            <ChevronDown v-if="tasks.length" class="expand" :size="17" aria-hidden="true" />
          </button>
          <div v-show="jobsOpen" id="task-list" class="task-list">
            <div v-for="task in tasks" :key="task.path" class="task" :data-state="task.state">
              <strong :title="task.name">{{ formatVideoTitle(task.name) }}</strong>
              <small class="task-status">{{ task.pending === 'delete' ? '正在删除' : task.message }} <b v-if="task.percent !== undefined">{{ task.percent }}%</b></small>
              <small v-if="task.eta && !task.pending" class="task-eta">{{ task.eta }}</small>
              <button v-if="task.state === 'empty' || task.state === 'failed'" type="button" class="task-review"
                :disabled="!!task.pending" @click="emit('reviewSubtitles', task.path)">处理字幕<ChevronRight :size="15" /></button>
              <button v-if="task.active || task.state === 'paused'" type="button" class="icon-action task-toggle"
                :title="task.state === 'paused' ? '继续任务' : '暂停任务'" :aria-label="(task.state === 'paused' ? '继续' : '暂停') + '：' + task.name"
                :disabled="!!task.pending" @click="controlSubtitleTask(task, task.state === 'paused' ? 'resume' : 'pause')">
                <component :is="task.state === 'paused' ? Play : Pause" :size="16" fill="currentColor" aria-hidden="true" />
              </button>
              <button type="button" class="icon-action task-delete" title="删除本集字幕任务及缓存" :aria-label="'删除本集字幕任务及缓存：' + task.name"
                :disabled="!!task.pending" @click="controlSubtitleTask(task, 'delete')"><X :size="18" aria-hidden="true" /></button>
              <progress v-if="task.state === 'running' || (task.percent !== undefined && (task.active || task.state === 'paused'))"
                :value="task.percent" max="100" aria-label="字幕处理进度" />
              <small v-if="task.error" class="task-error" role="alert">{{ task.error }}</small>
            </div>
          </div>
        </section>
      </div>

      <section class="study">
        <header>
          <h2>学习记录</h2>
          <span class="today"><CalendarDays :size="15" aria-hidden="true" />{{ now.toLocaleDateString('zh-CN', {month:'short',day:'numeric',weekday:'short'}) }}</span>
        </header>
        <div class="stats">
          <div><b :title="formatDuration(totals.watchSec)">{{ timeLabel }}</b><small>总观看时长</small></div>
          <div><b>{{ totals.chars.toLocaleString() }}</b><small>读过的字</small></div>
          <div><b>{{ totals.words.toLocaleString() }}</b><small>查过的单词</small></div>
        </div>
        <button class="review-entry" @click="emit('review')">
          <Layers :size="18" aria-hidden="true" /><strong>今日复习</strong>
          <span v-if="queue.pending.length">单词 {{ counts.words }} · 语法 {{ counts.grammar }}</span>
          <span v-else>{{ Number.isFinite(queue.next) ? '本轮已完成' : '查看复习' }}</span>
          <ChevronRight :size="16" aria-hidden="true" />
        </button>
        <StudyCalendar :today="now" />
      </section>
    </div>
  </div>
</template>

<style scoped>
.home {
  --page-width:2760px;
  --page-pad:clamp(28px, calc(10vw - 96px), 180px);
  --home-caption:clamp(13px, .74vw, 18px);
  --home-label:clamp(15px, .92vw, 22px);
  --home-title:clamp(20px, 1.25vw, 32px);
}
.hero { position:relative; isolation:isolate; color:#fff; overflow:hidden; background:#19191c; }
.hero-art, .hero-art::after { position:absolute; inset:0; }
.hero-art { z-index:-1; }
.hero-art img { width:100%; height:100%; object-fit:cover; object-position:50% 38%; transition:transform 1.1s ease; }
.hero:has(.primary:hover) img { transform:scale(1.025); }
.hero-art::after {
  content:'';
  background:linear-gradient(90deg,rgba(8,8,10,.86) 0%,rgba(8,8,10,.58) 28%,rgba(8,8,10,.04) 74%),
    linear-gradient(0deg,var(--bg) 0%,rgba(19,19,21,.36) 17%,transparent 55%);
}
.hero-content {
  max-width:var(--page-width); margin:auto; display:flex; align-items:end;
  min-height:clamp(280px,43vh,510px); padding:40px var(--page-pad) clamp(38px,5vh,60px);
}
.hero-copy { min-width:0; width:min(1050px,65%); }
.eyebrow,.time,.hero-actions,.today,.status,.link,.job-summary,.empty { display:flex; align-items:center; }
.eyebrow { gap:.55em; color:#f2efed; font-size:clamp(14px,.82vw,20px); font-weight:500; }
.eyebrow svg, .hero-actions svg, .job-summary > svg, .link svg, .today svg { width:1.15em; height:1.15em; }
.eyebrow span { border-left:1px solid #ffffff50; padding-left:12px; margin-left:4px; }
.eyebrow svg { color:var(--signal); }
h2 { margin:0; font-weight:650; font-size:var(--home-title); }
.hero h2 {
  font-size:clamp(38px,min(2.55vw,5vh),68px); line-height:1.25; margin:.26em 0 .4em; font-weight:700;
  text-shadow:0 1px 6px #0004; display:-webkit-box; -webkit-line-clamp:2;
  -webkit-box-orient:vertical; overflow:hidden; overflow-wrap:anywhere;
}
.welcome h2 { padding-block: 6px; filter: drop-shadow(0 1px 6px #0004); }
.welcome .brand-name { height:clamp(32px, 3.4vw, 72px); }
.time { gap:1em; font-size:var(--home-caption); color:#f7f6f5; font-variant-numeric:tabular-nums; }
.time span { white-space:nowrap; }
progress { height:clamp(4px,.24vw,6px); width:min(46%,clamp(220px,15vw,410px)); appearance:none; overflow:hidden; border:0; border-radius:3px; }
progress::-webkit-progress-bar { background:#ffffff4a; }
progress::-webkit-progress-value { background:var(--accent); }
.hero-actions { gap:clamp(10px,.7vw,18px); margin-top:clamp(24px,2.6vh,40px); }
.hero-actions .action { font-size:clamp(14px,.84vw,20px); gap:.55em; min-height:2.9em; padding-inline:1.45em; border-radius:.5em; transition:transform .18s, background .18s; }
.hero-actions .action:enabled:hover { transform:translateY(-2px); }
.import { background:#ffffff1c; color:white; border-color:#ffffff60; backdrop-filter:blur(12px); }
.import:enabled:hover { background:#17181d99; }
.hero p { font-size:14px; color:var(--danger); }
.dashboard { display:grid; grid-template-columns:minmax(0,1.65fr) minmax(334px,1fr); gap:clamp(28px,3vw,80px); padding-top:clamp(22px,3.6vh,64px); }
.dashboard > *, .dashboard section { min-width:0; }
header { display:flex; justify-content:space-between; align-items:center; margin-bottom:clamp(18px,2vh,32px); min-height:clamp(30px,1.85vw,48px); }
.link, .today { color:var(--muted); font-size:var(--home-caption); gap:.4em; }
.link { background:none; border:0; padding:6px 0 6px 8px; cursor:pointer; }
.link:hover { color:var(--accent); }
.recent-grid { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:clamp(16px,1vw,28px); }
.empty { min-height:106px; gap:10px; color:var(--muted); font-size:14px; border-block:1px solid var(--border-soft); }
.stats { display:grid; grid-template-columns:1.4fr 1fr 1fr; gap:10px; margin-bottom:clamp(24px,2.8vh,44px); }
.stats div + div { border-inline-start:1px solid var(--border-soft); padding-left:clamp(16px,1.15vw,32px); }
.stats small { display:block; margin-top:.35em; color:var(--muted); font-size:clamp(12px,.72vw,18px); }
.stats b { font-size:clamp(22px,1.45vw,38px); line-height:1.3; font-weight:600; font-variant-numeric:tabular-nums; overflow-wrap:anywhere; }
.review-entry {
  display:flex; align-items:center; gap:.6em; width:100%; min-height:3.25em; padding:0 1em;
  margin:0 0 clamp(18px,2.4vh,32px); border:1px solid color-mix(in srgb,var(--accent) 22%,transparent);
  border-radius:10px; background:color-mix(in srgb,var(--accent) 8%,var(--panel-bg));
  color:var(--accent); font-size:var(--home-label); cursor:pointer;
}
.review-entry strong { color:var(--text); }
.review-entry span { margin-left:auto; font-size:var(--home-caption); }
.review-entry:hover { background:var(--active-bg); border-color:var(--accent); }
.review-entry svg:last-child { transition:transform .18s; }
.review-entry:hover svg:last-child { transform:translateX(3px); }
.jobs { margin-top:clamp(22px,2.7vh,44px); border-top:1px solid var(--border-soft); }
.job-summary { gap:.6em; cursor:pointer; width:100%; min-height:3.8em; padding:0; border:0; background:none; color:var(--text); font-size:var(--home-label); }
.job-summary:disabled { cursor:default; }
.job-summary svg { color:var(--muted); }
.job-summary:enabled:hover strong { color:var(--accent); }
.status { gap:6px; color:var(--muted); margin-left:auto; font-size:var(--home-caption); }
.status svg { color:var(--success); }
.expand { transition:transform .18s; }
.job-summary[aria-expanded="true"] .expand { transform:rotate(180deg); }
.task-list { max-height:270px; overflow:auto; }
.task {
  --task-color:var(--muted);
  display:grid; grid-template-columns:minmax(0,1fr) 36px minmax(0,1fr) 36px; align-items:center;
  gap:4px 10px; padding:9px 10px 9px 14px; border-left:2px solid var(--task-color);
  background:var(--panel-bg); border-radius:5px; margin-bottom:6px;
}
.task[data-state="running"] { --task-color:var(--signal); }
.task[data-state="paused"],.task[data-state="empty"] { --task-color:var(--warning); }
.task[data-state="failed"] { --task-color:var(--danger); }
.task:is(:hover,:focus-within) { background:var(--hover-bg); }
.task strong { grid-column:1 / 4; font-size:clamp(14px,.78vw,19px); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.task small { font-size:var(--home-caption); }
.task-status { grid-column:1; grid-row:2; color:var(--task-color); overflow-wrap:anywhere; }
.task[data-state="done"] .task-status { grid-column:1 / 4; }
.task:is([data-state="failed"],[data-state="empty"]) .task-status { grid-column:1 / 3; }
.task-eta,.task-review { grid-column:3; grid-row:2; justify-self:end; color:var(--muted); }
.task-review { display:flex; align-items:center; padding:5px; border:0; background:none; font-size:var(--home-caption); color:var(--signal); cursor:pointer; }
.task-review:hover { text-decoration:underline; }
.task .task-delete:enabled:is(:hover,:focus-visible) { color:var(--danger); background:var(--danger-bg); }
.task-toggle { grid-column:2; grid-row:2; }
.task-delete { grid-column:4; grid-row:1 / 4; }
.task progress { grid-column:1 / 4; grid-row:3; width:100%; --accent:var(--task-color); }
.task-error { grid-column:1 / -1; color:var(--danger); overflow-wrap:anywhere; }
:root[data-theme="light"] .home { background:var(--panel-bg); min-height:100%; }
:root[data-theme="light"] .hero-art::after {
  background:linear-gradient(90deg,rgba(14,16,24,.78),rgba(16,18,25,.40) 42%,transparent 82%),
    linear-gradient(0deg,rgba(12,15,21,.30),transparent 45%);
}
:root[data-theme="light"] .hero-content { min-height:clamp(262px,40vh,480px); align-items:center; }
:root[data-theme="light"] .hero { --signal:#ff9686; --danger:#ffc2bc; }
:root[data-theme="light"] .hero progress::-webkit-progress-value { background:#ff8675; }
:root[data-theme="light"] .study { border-inline-start:1px solid var(--border-soft); padding-inline-start:clamp(22px,2.6vw,68px); }
:root[data-theme="light"] .job-summary > svg:first-child { color:var(--accent); }
:root[data-theme="light"] .task { background:var(--bg); }
:root[data-theme="light"] .task:hover { background:var(--hover-bg); }
:root[data-theme="light"] .empty { background:var(--bg); border:0; justify-content:center; border-radius:8px; min-height:138px; }
:root[data-theme="light"] .stats b { font-weight:650; }
@media(min-width:1500px) {
  .hero-content, :root[data-theme="light"] .hero-content {
    min-height:clamp(300px,44vh,720px);
    padding-block:clamp(36px,5vh,86px);
    align-items:center;
  }
  .empty, :root[data-theme="light"] .empty { min-height:clamp(164px,12vw,320px); font-size:var(--home-caption); }
  .recent-grid :deep(.shot) { border-radius:clamp(8px,.55vw,15px); }
  .recent-grid :deep(.name) { font-size:var(--home-label); margin-top:.75em; }
  .recent-grid :deep(.meta) { font-size:var(--home-caption); margin-top:.4em; }
  .recent-grid :deep(.bar) { height:clamp(3px,.2vw,5px); }
  .task { padding-block:clamp(10px, .6vw, 16px); }
}
@media(max-width:1480px) {
  .home { --page-pad:clamp(24px,3.5vw,56px); }
}
@media(max-width:1100px) {
  .recent-grid { gap:12px; grid-template-columns:repeat(2,minmax(0,1fr)); }
  .recent-grid > :nth-child(3) { display:none; }
  .stats b { font-size:18px; }
  .stats div + div { padding-left:8px; }
}
@media(max-height:680px) and (min-width:821px) {
  :root[data-theme="light"] .hero-content { min-height:204px; }
  :root[data-theme="light"] .dashboard { padding-top:14px; }
  :root[data-theme="light"] .empty { min-height:100px; }
  :root[data-theme="light"] .jobs { margin-top:12px; }
  .hero-content { min-height:228px; padding-block:26px; }
  .hero h2 { font-size:32px; }
  .hero-actions { margin-top:16px; }
  .dashboard { padding-block:12px 16px; }
  header { margin-bottom:12px; }
  .stats { margin-bottom:12px; }
  .jobs { margin-top:14px; }
}
@media(max-width:820px) {
  :root[data-theme="light"] .study { border:0; padding:0; }
  .dashboard { grid-template-columns:1fr; gap:22px; }
  .hero h2 { font-size:30px; }
  .hero-copy { width:100%; }
}
@media(max-width:500px) {
  .hero-actions .action { padding-inline:12px; }
  .stats { gap:7px; }
  .hero-content { padding-inline:18px; }
  .dashboard { padding-inline:18px; }
  .stats b { font-size:17px; }
}
</style>
