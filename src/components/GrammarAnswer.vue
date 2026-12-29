<script setup lang="ts">
import { computed } from 'vue'
import type { StudyClip } from '../lib/studyBook'
import { grammarLabel } from '../lib/review'
import { grammarReview } from '../lib/grammarReview'
import { grammarUsages } from '../lib/grammarUsages'
import { useDictionaries } from '../composables/useDictionaries'
import DictionaryArticle from './DictionaryArticle.vue'

const props = defineProps<{ clip: StudyClip; surface: string; revealed: boolean }>()
const label = computed(() => grammarLabel(props.clip.word))
const info = computed(() => grammarReview(label.value, props.surface, props.clip.ja))
const examples = computed(() => grammarUsages(label.value))
const dictionaries = useDictionaries()
const hasDictionary = computed(() => dictionaries.state.list.some(d => d.enabled && d.kind === 'grammar'))
const meanings = computed(() => {
  const items = examples.value.map(([meaning]) => meaning)
  if (!items.length && info.value.explanation) items.push(info.value.explanation)
  return [...new Set([...items, ...(props.clip.senses ?? [])].map(s => s.trim()).filter(Boolean))]
})
</script>

<template>
  <div class="grammar-card" :class="{ answered: revealed }">
    <h2 class="review-word" lang="ja">{{ label }}</h2>
    <p v-if="!revealed" class="question">这句话里，高亮部分是什么意思？</p>
    <div v-else class="review-answer grammar-answer" tabindex="0" aria-label="语法讲解">
      <div v-if="info.connection || info.level" class="connection">
        <span v-if="info.level" class="level" title="JLPT 参考级别">{{ info.level }}</span>
        <span v-if="info.connection">{{ info.connection }}</span>
      </div>
      <section v-if="meanings.length">
        <h3>语法释义</h3>
        <ol class="grammar-meanings">
          <li v-for="meaning in meanings" :key="meaning">{{ meaning }}</li>
        </ol>
      </section>
      <section v-if="clip.meaning.trim()" class="personal-meaning">
        <h3>我的释义</h3>
        <p>{{ clip.meaning }}</p>
      </section>
      <section v-if="info.form">
        <h3>原句中的活用 <span lang="ja">{{ surface }}</span></h3>
        <p>{{ info.form }}</p>
      </section>
      <details v-if="examples.length">
        <summary>例句 · {{ examples.length }}</summary>
        <div v-for="([usage, ja, zh], i) in examples" :key="i" class="example">
          <b>{{ i + 1 }}. {{ usage }}</b>
          <p lang="ja">{{ ja }}</p>
          <p class="zh">{{ zh }}</p>
        </div>
      </details>
      <section v-if="hasDictionary">
        <h3>本地语法词典</h3>
        <DictionaryArticle kind="grammar" :term="label" :surface="surface" reader-layout />
      </section>
      <p v-else-if="!meanings.length && !clip.meaning.trim()" class="zh">暂无释义，可在设置中导入语法词典。</p>
    </div>
  </div>
</template>

<style scoped>
.grammar-card { flex:1; display:flex; flex-direction:column; align-items:center; justify-content:center; min-width:0; padding:22px 0; overflow-wrap:anywhere; }
h2,h3,p { margin:0; }
.review-word { font-size:clamp(32px,3vw,56px); line-height:1.4; text-align:center; font-weight:650; }
.question { margin-top:16px; color:var(--muted); text-align:center; font-size:clamp(15px,1.12vw,20px); }
.answered { padding:10px 0 16px; }
.answered .review-word { font-size:clamp(27px,2.25vw,42px); }
.grammar-answer {
  flex:1 1 0; height:0; min-height:180px; overflow-y:auto; width:100%; margin-top:10px;
  line-height:1.65; font-size:clamp(15px,1.06vw,19px); padding:0 5px; overscroll-behavior:contain;
}
.grammar-answer:focus-visible { outline:2px solid var(--signal); outline-offset:1px; }
.connection { display:flex; gap:9px; align-items:center; justify-content:center; color:var(--muted); font-size:.94em; margin-bottom:15px; }
.level { color:var(--accent); background:var(--active-bg); font-size:12px; font-weight:650; padding:1px 7px; border-radius:6px; }
section { border-top:1px solid var(--border-soft); padding:12px 0; }
h3 { color:var(--muted); font-size:.9em; font-weight:550; margin-bottom:6px; }
h3 span { margin-left:6px; color:var(--accent); font-size:1.1em; }
.grammar-meanings { margin:0; padding:0 0 0 1.55em; font-size:1.06em; }
.grammar-meanings li { padding-left:.25em; white-space:pre-line; }
.grammar-meanings li + li { margin-top:7px; }
.grammar-meanings li::marker { color:var(--accent); font-variant-numeric:tabular-nums; font-weight:600; }
.personal-meaning p { white-space:pre-line; }
.zh { color:var(--muted); font-size:.92em; }
details { border-top:1px solid var(--border-soft); }
summary { cursor:pointer; padding:10px 0; color:var(--muted); font-size:.93em; }
summary:hover,details[open] summary { color:var(--accent); }
.example { margin-bottom:12px; padding-left:12px; border-left:2px solid var(--border); }
.example b { font-size:.94em; }
@media (max-width:850px) {
  .grammar-answer { flex:none; height:auto; max-height:42vh; }
}
@media (max-height:710px) and (min-width:851px) {
  .answered { padding:4px 0 10px; }
  section { padding:8px 0; }
  .connection { margin-bottom:8px; }
}
</style>
