<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { ArrowRight, Eye, EyeOff } from 'lucide-vue-next'
import { api, ipcMessage } from '../lib/desktop'
import { useDictionaries } from '../composables/useDictionaries'
import StarterAction from './StarterAction.vue'

defineEmits<{ dismiss: []; settings: []; library: [] }>()
const { state, hasWords, refresh } = useDictionaries()
const reveal = ref(false)
const error = ref('')
const selected = ref('')
const meaning = ref('')
const example = [
  { surface: '昨日', base: '昨日', reading: 'きのう', after: '、' },
  { surface: '友達', base: '友達', reading: 'ともだち', after: 'と' },
  { surface: '映画', base: '映画', reading: 'えいが', after: 'を' },
  { surface: '見', base: '見る', reading: 'みる', after: 'に' },
  { surface: '行き', base: '行く', reading: 'いく', after: 'ました。' },
]
let request = 0
async function lookup(part: typeof example[number]) {
  if (!api) return
  const id = ++request
  selected.value = part.surface
  meaning.value = error.value = ''
  try {
    const { base, surface, reading } = part
    const { entries } = await api.dictionary.lookup({ kind: 'word', surface, base, reading })
    if (id !== request) return
    const entry = entries[0]
    meaning.value = entry
      ? [entry.expression, entry.reading, entry.summary.join('、')].filter(Boolean).join(' · ')
      : '当前词书没有收录「' + base + '」，可在设置中添加词典。'
  } catch (e) {
    if (id === request) error.value = ipcMessage(e, '查询失败，请重新点词')
  }
}
onMounted(async () => {
  if (!state.loaded) {
    try { await refresh() }
    catch (e) { error.value = ipcMessage(e, '无法读取词典，请在设置中检查') }
  }
})
</script>

<template>
  <section class="first-lookup" aria-labelledby="first-title">
    <header>
      <h2 id="first-title">试试字幕查词</h2>
      <button class="subtle" @click="$emit('dismiss')">收起</button>
    </header>
    <div class="lesson">
      <div class="line" lang="ja">
        <template v-for="part in example" :key="part.surface">
          <button v-if="hasWords" class="token" :aria-pressed="selected === part.surface"
            @click="lookup(part)">{{ part.surface }}</button><span v-else>{{ part.surface }}</span>{{ part.after }}
        </template>
      </div>
      <button class="mask" :aria-expanded="reveal" @click="reveal = !reveal">
        <component :is="reveal ? EyeOff : Eye" :size="15" aria-hidden="true" />
        {{ reveal ? '昨天我和朋友去看了电影。' : '显示中文翻译' }}
      </button>
      <p v-if="error" role="alert">{{ error }}</p>
      <template v-else-if="!state.loaded"><p role="status">正在读取本地词典…</p></template>
      <template v-else-if="!hasWords">
        <p>入门词典可离线查日常用词。只想遮住字幕练听力，可以直接打开视频库。</p>
        <div class="buttons">
          <StarterAction />
          <button class="subtle" @click="$emit('settings')">导入自己的词典</button>
        </div>
      </template>
      <template v-else>
        <p class="result" role="status">{{ selected ? meaning || '查询中…' : '点上方带下划线的词，查看读音和中文释义。' }}</p>
        <div class="buttons">
          <button class="next" @click="$emit('library')">去视频库 <ArrowRight :size="15" aria-hidden="true" /></button>
          <button class="subtle" @click="$emit('settings')">管理词典</button>
        </div>
      </template>
    </div>
  </section>
</template>

<style scoped>
header, .buttons, .next, .mask { display:flex; align-items:center; gap:8px; }
header { justify-content:space-between; margin-bottom:15px; }
h2 { margin:0; font-size:20px; font-weight:650; }
button { background:none; padding:0; border:0; color:inherit; cursor:pointer; }
.lesson { background:var(--hover-bg); padding:16px 20px; border-radius:12px; }
.line { font-size:clamp(17px,1.45vw,21px); font-weight:550; line-height:1.8; color:var(--ja-color); }
.token { font:inherit; text-decoration:underline; text-underline-offset:5px; text-decoration-color:var(--signal); border-radius:4px; }
.token:hover, .token[aria-pressed=true] { color:var(--signal); background:var(--active-bg); }
.mask { font-size:13px; color:var(--muted); margin:8px 0 0; padding:3px 0; }
p { font-size:13px; color:var(--muted); margin:12px 0; line-height:1.55; }
.result { color:var(--definition); white-space:pre-line; max-height:88px; overflow:auto; overflow-wrap:anywhere; }
[role=alert] { color:var(--danger); }
.buttons { flex-wrap:wrap; column-gap:18px; }
.subtle { font-size:13px; color:var(--muted); padding:6px 0; }
.subtle:hover, .mask:hover { color:var(--accent); }
.next { border-radius:7px; color:var(--on-accent); background:var(--accent); font-size:13px; font-weight:600; padding:8px 12px; }
.next:hover { filter:brightness(1.08); }
@media (min-width:1500px) {
  h2 { font-size:var(--home-title); }
  .lesson { padding:clamp(22px,1.6vw,44px); }
  .line { font-size:clamp(22px,1.38vw,36px); }
  .subtle, .mask, p, .next, .buttons :deep(button) { font-size:var(--home-caption); }
  p { margin-block:1em; }
  .mask { margin-top:.7em; }
}
</style>
