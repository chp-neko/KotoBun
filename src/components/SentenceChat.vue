<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { BookmarkPlus, Check, Send, Settings2, Square, Trash2 } from 'lucide-vue-next'
import type { AiConfig, AiTurn } from '../../electron/shared/ipc'
import { api, ipcMessage } from '../lib/desktop'
import { clips, sameClip, saveAiNote, type StudyClip } from '../lib/studyBook'
import { conversationKey, readConversation, writeConversation, type ChatContext } from '../lib/sentenceHistory'
import AiSettings from './settings/AiSettings.vue'

const props = defineProps<{ context: ChatContext; item: StudyClip | null }>()
const ai = api!.ai
const config = ref<AiConfig | null>(null)
const configuring = ref(false)
const ready = ref(false)
const draft = ref('')
const pending = ref('')
const failure = ref('')
const includeAfter = ref(false)
const transcript = ref<HTMLElement>()
const turns = shallowRef<AiTurn[]>([])
const loading = ref(false)
const clearing = ref(false)
const storageError = ref('')
const thread = computed(() => config.value && props.context.path ? conversationKey(props.context, config.value) : null)
const shortcuts = ['这里什么意思', '为什么这么说', '换个说法']
const existing = computed(() => {
  const item = props.item
  return item && clips.value.find(c => sameClip(c, item))
})
function saved(turn: AiTurn) {
  return existing.value?.aiNotes?.some(n => n.question === turn.question && n.answer === turn.answer)
}
const target = computed(() => props.item?.kind === '语法' ? '语法库' : '生词库')
async function bookmark(turn: AiTurn) {
  if (!props.item || !config.value) return
  try {
    await saveAiNote(props.item, { ...turn, model: config.value.model })
    failure.value = ''
  } catch { failure.value = '保存失败，请检查本机存储空间' }
}

function configure(value: AiConfig | null) {
  config.value = value
  configuring.value = !value
  failure.value = ''
}
onMounted(async () => {
  try { configure(await ai.get()) }
  catch (e) { failure.value = ipcMessage(e); configuring.value = true }
  finally { ready.value = true }
})

let active = ''
function stop() {
  if (!active) return
  void ai.cancel(active).catch(() => {})
  active = ''
  pending.value = ''
}
onBeforeUnmount(stop)

// 父组件重新渲染会创建新的 context 对象，只有对话标识变化才重读。
let generation = 0
let readable = false
watch(() => JSON.stringify(thread.value), async (_, __, onCleanup) => {
  const key = thread.value
  const version = ++generation
  onCleanup(() => { generation++ })
  stop()
  turns.value = []
  includeAfter.value = false
  storageError.value = ''
  clearing.value = false
  readable = false
  loading.value = !!key
  if (!key) return
  try {
    const saved = await readConversation(key)
    if (version !== generation) return
    if (saved) {
      turns.value = saved.turns
      includeAfter.value = saved.includeAfter
    }
    readable = true
  } catch {
    if (version === generation) storageError.value = '无法读取本机对话，本次问答仅临时显示。'
  } finally {
    if (version === generation) {
      loading.value = false
      if (turns.value.length) void revealLast()
    }
  }
})

async function clearHistory() {
  const key = thread.value
  if (!key || active || clearing.value || !window.confirm('清空这段对话？已保存到「我的释义」的内容会保留。')) return
  const version = generation
  clearing.value = true
  try {
    await writeConversation(key, null)
    if (version !== generation) return
    turns.value = []
    includeAfter.value = false
    failure.value = storageError.value = ''
  } catch {
    if (version === generation) storageError.value = '清空失败，请重试。'
  } finally {
    if (version === generation) clearing.value = false
  }
}

async function revealLast() {
  await nextTick()
  const area = transcript.value
  if (area?.lastElementChild) area.scrollTop = (area.lastElementChild as HTMLElement).offsetTop
}

async function ask(input: string) {
  const question = input.trim()
  if (active || loading.value || clearing.value || !config.value || !question) return
  const key = thread.value
  const version = generation
  const { selection, current, before, after } = props.context
  const id = crypto.randomUUID()
  active = id
  pending.value = question
  failure.value = ''
  void revealLast()
  try {
    const answer = await ai.ask({
      id, config: { ...config.value }, question,
      context: { selection, current, before: [...before], after: includeAfter.value ? [...after] : [] },
      history: turns.value.slice(-3).map(t => ({ ...t })),
    })
    if (active !== id) return
    const next = [...turns.value, { question, answer }]
    if (key && readable) {
      try {
        await writeConversation(key, { turns: next, includeAfter: includeAfter.value })
        if (version === generation) storageError.value = ''
      } catch {
        if (version === generation) storageError.value = '本次回答未能保存，请检查本机存储空间。'
      }
    }
    if (active !== id) return
    turns.value = next
    if (question === draft.value.trim()) draft.value = ''
    void revealLast()
  } catch (e) {
    if (active === id) failure.value = ipcMessage(e, '提问失败')
  } finally {
    if (active === id) { active = ''; pending.value = '' }
  }
}
function submit(e: KeyboardEvent) {
  if (e.isComposing || e.shiftKey) return
  e.preventDefault()
  void ask(draft.value)
}
</script>

<template>
  <section class="chat" aria-label="问这句">
    <header>
      <strong>问这句</strong>
      <span v-if="config" :title="config.baseUrl">{{ config.mode === 'local' ? '本机' : '云端' }} · {{ config.model }}</span>
      <button v-if="thread && readable && turns.length && !configuring" :disabled="!!pending || clearing" title="清空这段对话" aria-label="清空这段对话" @click="clearHistory"><Trash2 :size="16"/></button>
      <button v-if="config" :disabled="!!pending || clearing" title="模型设置" aria-label="模型设置" :aria-pressed="configuring" @click="configuring = !configuring"><Settings2 :size="17"/></button>
    </header>
    <div v-if="configuring" class="options">
      <AiSettings @saved="configure" />
    </div>
    <small v-else-if="loading" role="status">正在读取本机对话…</small>
    <template v-else-if="config">
      <div ref="transcript" class="transcript">
        <div class="source">
          <p lang="ja">{{ context.current }}</p>
          <details>
            <summary>发送内容 · 当前句{{ context.before.length ? '和前' + context.before.length + '句' : '' }}{{ includeAfter ? '及后文' : '' }}{{ turns.length ? ' · 最近' + Math.min(turns.length,3) + '轮问答' : '' }}</summary>
            <small>{{ config.baseUrl }}</small>
            <p>选中「{{ context.selection }}」</p>
            <p v-for="(text,i) in context.before" :key="i" lang="ja">前 {{ context.before.length - i }}　{{ text }}</p>
            <p lang="ja">本句　{{ context.current }}</p>
            <template v-if="includeAfter">
              <p v-for="(text,i) in context.after" :key="i" lang="ja">后 {{ i+1 }}　{{ text }}</p>
            </template>
          </details>
          <label v-if="context.after.length"><input v-model="includeAfter" :disabled="!!pending || !!turns.length" type="checkbox">带上后 {{ context.after.length }} 句</label>
        </div>
        <article v-for="(turn,i) in turns" :key="i">
          <strong>{{ turn.question }}</strong>
          <p>{{ turn.answer }}</p>
          <button v-if="item" :disabled="saved(turn)" @click="bookmark(turn)">
            <component :is="saved(turn) ? Check : BookmarkPlus" :size="14"/>
            {{ saved(turn) ? '已保存到我的释义' : existing ? '保存到我的释义' : '加入' + target + '并保存释义' }}
          </button>
        </article>
        <article v-if="pending" role="status"><strong>{{ pending }}</strong><p>正在分析…</p></article>
      </div>
      <div class="compose">
        <div class="shortcuts">
          <button v-for="q in shortcuts" :key="q" :disabled="!!pending || clearing" @click="ask(q)">{{ q }}</button>
        </div>
        <div class="entry">
          <textarea v-model="draft" maxlength="600" :disabled="!!pending" rows="2" aria-label="问题" :placeholder="turns.length ? '继续追问…' : '这句台词哪里没听懂？'" @keydown.enter="submit"></textarea>
          <button v-if="pending" title="停止回答" aria-label="停止回答" @click="stop"><Square :size="16"/></button>
          <button v-else :disabled="clearing || !draft.trim()" title="发送" aria-label="发送" @click="ask(draft)"><Send :size="17"/></button>
        </div>
        <small>{{ thread && !storageError ? '对话保存在本机 · ' : '' }}AI 回答可能有误{{ config.mode === 'cloud' ? ' · 服务商可能收费' : '' }}</small>
      </div>
    </template>
    <small v-else-if="!ready">读取设置中…</small>
    <small v-if="storageError" role="alert">{{ storageError }}</small>
    <small v-if="failure" role="alert">{{ failure }}</small>
  </section>
</template>

<style scoped>
.chat { flex:1 0 310px; min-width:0; display:flex; flex-direction:column; overflow-wrap:anywhere; line-height:1.6; }
header,.shortcuts,.entry,button,label { display:flex; align-items:center; gap:6px; }
header { padding:6px 0; border-bottom:1px solid var(--border); }
header strong { flex:none; margin-right:auto; }
header span { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
header span,small,summary,label { font-size:12px; color:var(--muted); }
button { background:none; border:none; font:inherit; font-size:13px; color:var(--accent); padding:5px; }
button,summary,label { cursor:pointer; }
button:disabled { color:var(--muted); cursor:default; }
button:enabled:hover,button[aria-pressed=true] { background:var(--active-bg); border-radius:5px; }
.transcript,.options { flex:1; overflow:auto; position:relative; min-height:0; scrollbar-width:thin; }
.transcript { user-select:text; }
.source,article { padding:10px 4px 12px 0; border-bottom:1px solid var(--border-soft); }
p { margin:4px 0 8px; white-space:pre-wrap; font-size:15px; }
details p { font-size:13px; }
label { margin-top:6px; }
input { margin:0; accent-color:var(--accent); }
article strong,[role=alert] { color:var(--accent); }
.shortcuts { flex-wrap:wrap; justify-content:space-between; padding:6px 0; gap:0; }
.entry { padding:6px; background:var(--bar-bg); border:1px solid var(--border); border-radius:7px; }
.entry:focus-within { border-color:var(--accent); }
textarea { flex:1; min-width:0; resize:none; background:none; color:inherit; border:0; outline:0; font:inherit; }
.compose small { display:block; margin-top:4px; text-align:center; }
</style>
