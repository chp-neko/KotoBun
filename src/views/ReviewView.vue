<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ArrowLeft, ArrowRight, BookOpen, CheckCircle2, ChevronRight, Eye, Layers, Shuffle } from 'lucide-vue-next'
import ReviewClip from '../components/ReviewClip.vue'
import { useReviewQueue } from '../composables/useReviewQueue'
import { api, ipcMessage } from '../lib/desktop'
import type { Geometry } from '../lib/hardsub'
import { grammarLabel, reviewChoices, readingKey, reviewQueue, type Rating, type ReviewMode } from '../lib/review'
import GrammarAnswer from '../components/GrammarAnswer.vue'
import { detectGrammar } from '../lib/grammar'
import { clips, rateCard } from '../lib/studyBook'
import { reviewSenses, wordSenses } from '../lib/wordSenses'

const props = defineProps<{ geometry: Geometry; initialMode: ReviewMode }>()
const emit = defineEmits<{ goto: [view: 'home' | 'words' | 'grammar' | 'library'] }>()
const { cards, counts, now, refresh } = useReviewQueue()
const modes = { mixed: '混合', words: '单词', grammar: '语法' } as const
const mode = ref<ReviewMode>(props.initialMode)
const queue = computed(() => reviewQueue(cards.value.filter(c =>
  mode.value === 'mixed' || c.examples[0].kind === (mode.value === 'grammar' ? '语法' : '单词')
), now.value))
const video = ref<InstanceType<typeof ReviewClip>>()
const active = ref('')
const example = ref(0)
const revealed = ref(false)
const saving = ref(false)
const error = ref('')
const lookup = ref<string[]>([])
const looking = ref(false)
const rated = ref({ grammar: 0, words: 0 })
const done = computed(() => mode.value === 'mixed' ? rated.value.grammar + rated.value.words : rated.value[mode.value])
const hasItems = computed(() => clips.value.some(c => c.kind !== '表达' &&
  (mode.value === 'mixed' || c.kind === (mode.value === 'grammar' ? '语法' : '单词'))))
const category = computed(() => mode.value === 'mixed' ? '单词或语法' : modes[mode.value])
function switchMode(value: ReviewMode) {
  if (value === mode.value || saving.value) return
  active.value = ''
  mode.value = value
  refresh()
}
const total = computed(() => done.value + queue.value.pending.length)
// 短时重试刚刚到期时，保留正在回答的卡片。
watch(queue, ({ pending }) => {
  if (pending.some(c => c.key === active.value)) return
  active.value = pending[0]?.key ?? ''
  const first = pending[0]
  example.value = first?.examples[0].kind === '语法' ? (first.review?.fsrs?.reps ?? first.review?.stage ?? 0) % first.examples.length : 0
  revealed.value = false
  error.value = ''
}, { immediate: true })
const card = computed(() => queue.value.pending.find(c => c.key === active.value))
const clip = computed(() => card.value?.examples[example.value] ?? card.value?.examples[0])
const grammar = computed(() => clip.value?.kind === '语法')
const library = computed(() => grammar.value || mode.value === 'grammar' ? 'grammar' : 'words')
const line = computed(() => {
  const c = clip.value
  if (!c) return []
  if (c.kind === '语法') {
    const label = grammarLabel(c.word)
    const hits = detectGrammar(c.ja).filter(hit => hit.label === label)
    const hit = hits.find(h => h.surface === c.surface) ?? hits[0]
    if (hit) return [c.ja.slice(0, hit.index), hit.surface, c.ja.slice(hit.index + hit.surface.length)]
  }
  const target = [c.surface, c.word.replace(/^[～〜~]/, '')].find(s => s && c.ja.includes(s))
  if (!target) return [c.ja]
  const start = c.ja.indexOf(target)
  return [c.ja.slice(0, start), target, c.ja.slice(start + target.length)]
})
const savedMeaning = computed(() => clip.value?.meaning.trim())
const savedSenses = computed(() => clip.value?.senses?.filter(s => s.trim()) ?? [])
const senses = computed(() => reviewSenses(savedSenses.value.length ? savedSenses.value : lookup.value))
const detailed = computed(() => revealed.value && !savedMeaning.value && senses.value.length > 0)
watch([clip, revealed], async ([c, show], _, cleanup) => {
  lookup.value = []
  looking.value = false
  if (!show || !c || c.kind === '语法' || savedMeaning.value || savedSenses.value.length || !api) return
  let current = true
  cleanup(() => { current = false })
  looking.value = true
  try {
    const result = await api.dictionary.lookup({ kind: 'word', base: c.word, surface: c.surface || c.word, reading: c.reading || undefined })
    if (current) lookup.value = wordSenses(c.word, c.surface, c.reading, result.entries)
  } catch { /* 词典不可用时仍可查看原句 */ }
  finally { if (current) looking.value = false }
})
const choices = computed(() => reviewChoices(card.value?.review, now.value))
watch(revealed, show => { if (show) refresh() })
const nextTime = computed(() => {
  if (!Number.isFinite(queue.value.next)) return ''
  const date = new Date(queue.value.next)
  const today = new Date(now.value)
  const day = date.toDateString() === today.toDateString() ? '今天' : date.toLocaleDateString('zh-CN', {
    year: date.getFullYear() === today.getFullYear() ? undefined : 'numeric', month: 'long', day: 'numeric',
  })
  return day + (date.getHours() || date.getMinutes() || date.getSeconds() ? ' ' + date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }) : '')
})
async function rate(rating: Rating) {
  if (!clip.value || !revealed.value || saving.value) return
  saving.value = true
  error.value = ''
  try {
    const current = clip.value
    await rateCard(current, rating)
    rated.value[current.kind === '语法' ? 'grammar' : 'words']++
    refresh()
  } catch (e) { error.value = '没有保存成功，请重试。' + ipcMessage(e) }
  finally { saving.value = false }
}
function keydown(event: KeyboardEvent) {
  if (!clip.value || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing) return
  if (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable=true], dialog, [role=dialog]')) return
  if (event.code === 'Space' && !revealed.value) {
    event.preventDefault()
    if (!event.repeat) revealed.value = true
  } else if (!event.repeat && event.code === 'KeyR') {
    event.preventDefault()
    video.value?.replay()
  } else if (revealed.value && !event.repeat && /^[123]$/.test(event.key)) {
    event.preventDefault()
    void rate(choices.value[Number(event.key) - 1].id)
  }
}
onMounted(() => window.addEventListener('keydown', keydown))
onBeforeUnmount(() => window.removeEventListener('keydown', keydown))
</script>

<template>
  <section class="review-page page-frame">
    <header>
      <button class="icon-action" title="返回首页" aria-label="返回首页" @click="emit('goto','home')"><ArrowLeft :size="21" /></button>
      <h1 class="page-title">今日复习</h1>
      <div class="modes" role="group" aria-label="复习类型">
        <button v-for="(label, key) in modes" :key="key" type="button" :data-mode="key"
          :aria-pressed="mode === key" :disabled="saving" @click="switchMode(key)">
          {{ label }} <b>{{ counts[key] }}</b>
        </button>
      </div>
      <button class="link" @click="emit('goto',library)"><BookOpen :size="17" />{{ library === 'grammar' ? '语法库' : '生词库' }}<ChevronRight :size="15" /></button>
    </header>
    <template v-if="clip && card">
      <div class="progress">
        <span>本轮进度 <b>{{ done }} / {{ total }}</b></span>
        <progress :value="done" :max="total" aria-label="已复习" />
        <span>待复习 {{ queue.due }}<i />{{ mode === 'grammar' ? '新句型' : mode === 'words' ? '新词' : '新卡' }} {{ queue.fresh }}</span>
      </div>
      <div class="board">
        <ReviewClip ref="video" class="context panel" :key="JSON.stringify([active, example, clip.path])"
          :clip="clip" :geometry="geometry" :revealed="revealed">
          <div class="sentence">
            <div class="caption">
              <span>收藏原句</span>
              <button v-if="card.examples.length > 1" class="link" @click="example = (example + 1) % card.examples.length">
                <Shuffle :size="15" />换一句 · {{ example + 1 }}/{{ card.examples.length }}
              </button>
            </div>
            <p lang="ja"><template v-for="(part, i) in line" :key="i"><mark v-if="i === 1">{{ part }}</mark><template v-else>{{ part }}</template></template></p>
            <p v-if="revealed && clip.zh" class="translation"><span v-if="grammar">整句译文</span>{{ clip.zh }}</p>
          </div>
        </ReviewClip>
        <section class="prompt panel" :key="active">
          <div class="caption">
            <span class="tag"><Layers :size="15" />{{ grammar ? (card.review ? '语法复习' : '新句型') : (card.review ? '单词复习' : '新词') }}</span>
            <span>第 {{ done + 1 }} 张</span>
          </div>
          <GrammarAnswer v-if="grammar" :key="example" :clip="clip" :surface="line[1] || clip.surface" :revealed="revealed" />
          <div v-else class="front" :class="{ detailed }">
            <h2 class="review-word" lang="ja">{{ clip.word }}</h2>
            <div v-if="revealed" class="review-answer">
              <div v-if="clip.reading" lang="ja" class="reading">{{ readingKey(clip.reading) }}</div>
              <ol v-if="detailed" :key="example" class="definitions" aria-label="词典释义" tabindex="0">
                <li v-for="(sense, i) in senses" :key="i">
                  <span v-if="senses.length > 1" class="ordinal" aria-hidden="true">{{ i + 1 }}</span>
                  <div class="definition">
                    <div v-if="sense.heading" lang="ja" class="qualifier">{{ sense.heading }}</div>
                    <div v-for="(line, j) in sense.lines" :key="j" class="gloss">
                      <span v-if="line.usage" lang="ja" class="usage">{{ line.usage }}</span>
                      <span>{{ line.meaning }}</span>
                    </div>
                  </div>
                </li>
              </ol>
              <p v-else>{{ savedMeaning || (looking ? '正在查本地词典…' : '暂无释义，可在生词库补充') }}</p>
            </div>
            <p v-else class="hint">还记得它的读音和意思吗？</p>
          </div>
          <button v-if="!revealed" class="action primary review-reveal" @click="revealed = true">
            <Eye :size="19" />查看答案 <kbd>空格</kbd>
          </button>
          <div v-else class="rating">
            <p v-if="error" class="error" role="alert">{{ error }}</p>
            <div class="choices" role="group" aria-label="这次记得怎么样？">
              <button v-for="(option, i) in choices" :key="option.id" :data-rating="option.id" :disabled="saving"
                :aria-keyshortcuts="String(i + 1)" :aria-label="option.label + '，' + option.time + '复习'"
                :title="option.label + ' · ' + option.time + '复习（快捷键 ' + (i + 1) + '）'" @click="rate(option.id)">
                <strong><kbd aria-hidden="true">{{ i + 1 }}</kbd>{{ option.label }}</strong>
                <small>{{ option.time }}</small>
              </button>
            </div>
          </div>
        </section>
      </div>
    </template>
    <div v-else class="review-complete panel">
      <CheckCircle2 v-if="nextTime || hasItems" :size="44" /><Layers v-else :size="44" />
      <h2>{{ nextTime || done ? '本轮复习已完成' : hasItems ? '已全部掌握' : '还没有收藏' + category }}</h2>
      <p v-if="done">本轮已复习 {{ done }} 张</p>
      <p v-if="nextTime">下次复习时间为 {{ nextTime }}，到时会自动更新。</p>
      <p v-else-if="!hasItems">{{ mode === 'grammar' ? '在语法库的本集台词旁点击「加入复习」，就能用原片练习。' : '在学习页点选日语字幕，收藏后就能用原片复习。' }}</p>
      <button v-if="counts.mixed" class="action primary" @click="switchMode('mixed')">继续复习剩余 {{ counts.mixed }} 张<ArrowRight :size="16" /></button>
      <button v-else-if="mode === 'grammar' && !hasItems" class="action primary" @click="emit('goto','grammar')">去语法库<ArrowRight :size="16" /></button>
      <button v-else class="action primary" @click="emit('goto', 'library')">去视频库<ArrowRight :size="16" /></button>
    </div>
  </section>
</template>

<style scoped>
.review-page { --page-width:1640px; padding-top:clamp(20px,4vh,54px); }
header,.caption,.link,.progress,.progress span,.tag { display:flex; align-items:center; }
header { gap:12px; margin-bottom:clamp(14px,2.6vh,32px); }
.modes { display:flex; background:var(--placeholder-bg); border-radius:10px; padding:3px; gap:2px; margin-left:10px; }
.modes button { display:flex; align-items:center; gap:7px; padding:6px 14px; border:0; font-size:14px; border-radius:8px; cursor:pointer; background:transparent; color:var(--muted); }
.modes b { font-size:12px; font-weight:500; font-variant-numeric:tabular-nums; }
.modes button[aria-pressed=true] { background:var(--panel-bg); color:var(--accent); font-weight:600; box-shadow:0 1px 4px #0001; }
.modes button:hover { color:var(--accent); }
@media (max-width:660px) {
  header { flex-wrap:wrap; }
  .modes { order:1; width:100%; margin-left:0; }
  .modes button { flex:1; justify-content:center; padding:6px; }
}
header .icon-action { border:1px solid var(--border-soft); color:var(--text); }
.link { margin-left:auto; font-size:14px; color:var(--muted); gap:7px; background:none; border:0; padding:6px 0; cursor:pointer; }
.link:hover { color:var(--accent); }
.progress { color:var(--muted); font-size:14px; gap:24px; margin:0 0 clamp(16px,3vh,36px); }
.progress span { gap:12px; }
.progress b { font-variant-numeric:tabular-nums; color:var(--text); }
.progress i { border-radius:50%; width:4px; height:4px; background:var(--muted); }
progress { flex:1; min-width:20px; height:6px; appearance:none; border:0; border-radius:10px; overflow:hidden; }
progress::-webkit-progress-bar { background:var(--border-soft); }
progress::-webkit-progress-value { background:var(--accent); transition:width .2s; }
.board { display:flex; gap:clamp(18px,2vw,36px); }
.context { flex:0 1 60%; }
.panel { min-width:0; overflow:hidden; background:var(--panel-bg); border-radius:18px; border:1px solid var(--border-soft); }
.prompt { flex:1; min-width:354px; display:flex; flex-direction:column; padding:clamp(21px,2.25vw,40px); background:radial-gradient(ellipse 95% 55% at 50% 0,color-mix(in srgb,var(--accent) 8%,transparent),transparent),var(--panel-bg); }
.sentence { padding:16px clamp(20px,2vw,34px) 26px; }
.caption { justify-content:space-between; color:var(--muted); font-size:14px; min-height:32px; }
.caption .link { font-size:13px; }
.tag { background:var(--active-bg); color:var(--accent); border-radius:24px; gap:6px; font-weight:550; padding:6px 12px; }
p,h2 { margin:0; overflow-wrap:anywhere; }
.sentence p { margin:10px 0 0; font-size:clamp(20px,1.62vw,30px); font-weight:550; line-height:1.6; white-space:pre-wrap; }
mark { background:var(--active-bg); color:var(--signal); border-radius:5px; padding:1px 3px; }
.sentence .translation { color:var(--zh-color); font-size:clamp(15px,1.12vw,21px); font-weight:400; }
.translation span { display:inline-block; font-size:.83em; color:var(--muted); margin-right:10px; }
.front { flex:1; display:flex; flex-direction:column; align-items:center; justify-content:center; text-align:center; padding:clamp(32px,4vh,64px) 0; min-width:0; }
.review-word { font-weight:650; font-size:clamp(42px,4.2vw,76px); line-height:1.32; max-width:100%; letter-spacing:.025em; }
.hint { margin-top:22px; color:var(--muted); font-size:clamp(15px,1.1vw,20px); }
.review-answer { max-width:100%; overflow-wrap:anywhere; }
.reading { color:var(--accent); margin:10px auto; font-size:clamp(18px,1.55vw,28px); letter-spacing:.08em; }
.review-answer p { margin-top:22px; line-height:1.65; font-size:clamp(18px,1.55vw,26px); white-space:pre-line; max-height:25vh; overflow:auto; }
.front.detailed { padding:8px 0 14px; }
.detailed .review-word { font-size:clamp(32px,3vw,52px); }
.detailed .reading { margin:2px auto 12px; font-size:clamp(16px,1.3vw,22px); }
.detailed .review-answer { width:100%; flex:1; display:flex; flex-direction:column; }
.definitions {
  flex:1 1 0; height:0; min-height:150px; margin:0; padding:0 6px 0 0; list-style:none;
  text-align:left; overflow-y:auto; line-height:1.6; font-size:clamp(16px,1.2vw,20px);
  border-block:1px solid var(--border-soft);
}
.definitions:focus-visible { outline:2px solid var(--signal); outline-offset:2px; }
.definitions li { display:flex; gap:12px; padding:10px 0; }
.definitions li + li { border-top:1px solid var(--border-soft); }
.ordinal { flex:none; min-width:24px; height:24px; border-radius:7px; background:var(--active-bg); color:var(--accent); text-align:center; font-size:13px; font-weight:600; line-height:24px; font-variant-numeric:tabular-nums; }
.definition { min-width:0; white-space:pre-line; }
.qualifier,.usage { color:var(--muted); font-size:.9em; }
.qualifier { margin-bottom:3px; }
.gloss { display:flex; align-items:baseline; flex-wrap:wrap; column-gap:10px; }
.gloss + .gloss { margin-top:3px; }
.usage { min-width:6.5em; }
.review-reveal { height:56px; font-size:17px; border-radius:11px; gap:10px; }
.review-reveal kbd { border:1px solid currentColor; color:inherit; background:none; font-size:12px; opacity:.8; }
.rating .error { margin:0 0 12px; color:var(--danger); font-size:14px; }
.choices {
  display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:1px;
  padding:4px; border-radius:14px; background:var(--directory-bg); border:1px solid var(--border-soft);
}
.choices button {
  --tone:var(--danger);
  position:relative; display:grid; justify-items:center; align-content:center; row-gap:4px;
  min-height:64px; padding:7px 2px; border:0; border-radius:10px; background:transparent;
  color:var(--text); cursor:pointer; line-height:1.4; font-size:clamp(14px,1.05vw,18px);
  transition:background-color .16s,color .16s;
}
.choices button + button::before {
  content:''; width:1px; position:absolute; left:-1px; top:22%; bottom:22%; background:var(--border-soft);
}
.choices button[data-rating=hard] { --tone:var(--warning); }
.choices button[data-rating=good] { --tone:var(--success); }
.choices strong { display:flex; align-items:center; gap:.42em; font-weight:600; }
.choices kbd {
  display:grid; place-items:center; min-width:1.6em; height:1.6em; padding:0;
  color:var(--tone); background:color-mix(in srgb,var(--tone) 10%,transparent); border:0;
  border-radius:6px; font:600 .82em/1 'Segoe UI',sans-serif;
}
.choices small { color:var(--muted); font-size:clamp(12px,.88vw,15px); }
.choices button:is(:enabled:hover,:focus-visible) { background:color-mix(in srgb,var(--tone) 9%,var(--panel-bg)); color:var(--tone); }
.choices button:focus-visible { outline-color:var(--tone); outline-offset:0; }
.choices button:enabled:active { background:color-mix(in srgb,var(--tone) 16%,var(--panel-bg)); }
.choices button:disabled { cursor:default; opacity:.6; }
.review-complete { min-height:50vh; padding:38px; display:grid; justify-items:center; align-content:center; gap:15px; text-align:center; }
.review-complete > svg { color:var(--accent); }
.review-complete p { color:var(--muted); }
.review-complete button { margin-top:12px; }
@media (max-width:850px) {
  .board { flex-direction:column; }
  .context,.prompt { flex:none; min-width:0; }
  .definitions { flex:none; height:auto; max-height:35vh; }
  .front { padding:20px 0; }
  .progress { gap:10px; font-size:12px; }
  .progress span { gap:6px; }
}
@media (max-height:760px) and (min-width:851px) {
  .review-page { padding-block:14px; }
  header,.progress { margin-bottom:12px; }
  .sentence { padding-block:10px 16px; }
  .front { padding:18px 0; }
}
</style>
