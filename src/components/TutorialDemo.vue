<script setup lang="ts">
import { ref, watchEffect } from 'vue'
import {
  BookOpen, Check, ChevronDown, FileVideo, Folder, FolderPlus, MousePointer2, Pause, Play,
  Repeat2, RotateCcw, Subtitles, Volume2,
} from 'lucide-vue-next'
import type { Tutorial } from '../lib/tutorials'
import cover from '../assets/japan-cover.jpg'

const props = defineProps<{ topic: Tutorial; active: boolean }>()
// 每篇教程按 id 重新挂载，演示仅使用本地示例，不调用实际学习功能。
const { id, scene, cues } = props.topic
const step = ref(0)
const paused = ref(window.matchMedia('(prefers-reduced-motion: reduce)').matches)
function jump(index: number) {
  step.value = index
  paused.value = true
}
watchEffect(cleanup => {
  if (paused.value || !props.active) return
  const timer = window.setInterval(() => { step.value = (step.value + 1) % cues.length }, 4800)
  cleanup(() => clearInterval(timer))
})
</script>

<template>
  <div class="walkthrough">
    <div class="theater">
      <div aria-hidden="true" class="scene">
        <div class="mini-nav">
          <span class="brand-dot"></span>
          <span :class="{ lit:id === 'ocr' && step > 0 }">首页</span>
          <span :class="{ lit:scene === 'library', hot:id === 'import' && step === 0 }">视频库</span>
          <span :class="{ lit:id === 'grammar' && step === 2 }">语法库</span>
          <span :class="{ lit:id === 'save' && step === 2 }">生词库</span>
          <span class="right" :class="{ lit:scene === 'video' || scene === 'word' }">学习</span>
          <span :class="{ lit:scene === 'settings' }">设置</span>
        </div>
        <div v-if="id === 'import'" class="screen">
          <div class="line"><strong>视频库</strong>
            <span class="right chip" :class="{ hot:step === 1 }"><FolderPlus :size="14" />添加文件夹</span>
            <span class="chip">添加视频</span>
          </div>
          <div class="folder" :class="{ dim:step < 2 }">
            <div class="line"><ChevronDown :size="14" /><Folder :size="16" />日语短片</div>
            <div class="posters">
              <div v-for="n in 3" :key="n" :class="{ hot:step === 2 && n === 1 }">
                <img :src="cover" alt="" /><span>第 {{ n }} 集</span>
              </div>
            </div>
          </div>
        </div>
        <div v-else-if="scene === 'settings' || scene === 'library'" class="screen">
          <strong>{{ scene === 'settings' ? '设置' : id === 'relink' ? '视频库 · 失联视频' : '选择本集字幕' }}</strong>
          <div v-for="(cue, n) in cues" :key="cue" class="row" :class="{ hot:n === step }">
            <FileVideo v-if="id === 'sidecar' && !n" :size="16" />
            <BookOpen v-else-if="id === 'dictionary'" :size="16" />
            <Check v-else-if="n < step" :size="16" />
            <Folder v-else :size="16" />{{ cue }}
            <span v-if="id === 'dictionary' && n === 2" class="right">↑　↓</span>
            <span v-if="id === 'relink' && n === 1" class="right">第1集.mp4</span>
            <span v-if="id === 'sidecar' && n === 1" class="right">第1集.zh.srt</span>
          </div>
        </div>
        <div v-else-if="scene === 'review'" class="screen review">
          <div class="line"><strong :class="{ hot:!step }">今日复习</strong><span class="right">单词　1 / 5</span></div>
          <div class="recall">昨日、<b>映画</b>を見ました。<small>{{ step === 2 ? 'えいが　·　电影' : ' ' }}</small></div>
          <div v-if="step < 2" class="chip" :class="{ hot:step === 1 }">查看答案</div>
          <div v-else class="line"><span class="chip">1　忘记了</span><span class="chip">2　有点模糊</span><span class="chip hot">3　记住了</span></div>
        </div>
        <div v-else-if="id === 'ocr' && step" class="screen">
          <strong :class="{ hot:step === 1 }">字幕任务</strong>
          <div class="row"><Subtitles :size="18" />第1集.mp4 <span class="right">42%</span>
            <span class="chip" :class="{ hot:step === 2 }"><Pause :size="13" /> / <Play :size="13" /></span>
          </div>
          <div class="track"></div>
        </div>
        <div v-else class="movie">
          <img :src="cover" alt="" />
          <template v-if="scene === 'word'">
            <div v-if="id !== 'lookup' || step === 2" class="popover dictionary">
              <strong :class="{ hot:id === 'grammar' && !step }">
                {{ id === 'grammar' ? '本句语法' : '映画' }}<small v-if="id !== 'grammar'">えいが</small>
              </strong>
              <span>{{ id === 'grammar' ? '〜に行く　·　去做某事' : '名词　·　电影' }}</span>
              <span v-if="id === 'lookup'" class="chip"><Volume2 :size="14" />重听原句</span>
              <span v-else class="chip" :class="{ hot:step > 0 }"><Check v-if="step === 2" :size="14" />{{ step === 2 ? '已加入' + cues[2] : cues[1] }}</span>
            </div>
            <div class="sub" lang="ja">昨日、<span :class="{ hot:(id === 'lookup' && step > 0) || (id === 'save' && !step) }">映画<MousePointer2 v-if="id === 'lookup' && step === 1" class="cursor" :size="22" /></span>を見に行きました。</div>
          </template>
          <template v-else-if="id === 'mask'">
            <span class="chip hot">{{ cues[step] }}</span>
            <div class="sub">昨日、映画を見に行きました。</div>
            <div class="mask" :class="{ wide:step > 0, revealed:step === 2 }">昨天去看电影了。</div>
          </template>
          <template v-else-if="id === 'listen' || id === 'loop'">
            <div class="chip hot"><RotateCcw v-if="id === 'listen' && !step" :size="15" /><Repeat2 v-else :size="15" />{{ cues[step] }}</div>
            <div class="sub">昨日、映画を見に行きました。</div>
            <div v-if="id === 'loop'" class="track loop">
              <b v-if="step < 2">A</b><b v-if="step === 1">B</b>
            </div>
          </template>
          <div v-else-if="id === 'correct'" class="popover">
            <strong :class="{ hot:!step }">句子列表</strong>
            <span :class="{ hot:step === 1 }">昨日、映画を見ました。<s v-if="step < 2">駅前</s></span>
            <span class="chip" :class="{ hot:step === 2 }">{{ step ? '保存' : '编辑字幕' }}</span>
          </div>
          <div v-else class="popover">
            <strong :class="{ hot:!step && id === 'subtitles' }">加载字幕</strong>
            <span class="chip" :class="{ hot:step === 2 || id === 'ocr' }">加载查词字幕</span>
            <span class="chip" :class="{ hot:step === 1 }">只用遮罩</span>
          </div>
        </div>
      </div>
      <div class="controls">
        <button class="play" :aria-label="paused ? '继续演示' : '暂停演示'" :title="paused ? '继续演示' : '暂停演示'" @click="paused = !paused">
          <Play v-if="paused" :size="15" fill="currentColor" /><Pause v-else :size="15" fill="currentColor" />
        </button>
        <span>{{ step + 1 }} / {{ cues.length }}</span>
        <strong>{{ cues[step] }}</strong>
        <span class="right">操作演示</span>
      </div>
    </div>
    <div class="steps">
      <slot name="heading"></slot>
      <ol>
        <li v-for="(instruction, i) in topic.steps" :key="i">
          <button :aria-current="step === i ? 'step' : undefined" @click="jump(i)">
            <span>{{ i + 1 }}</span>{{ instruction }}
          </button>
        </li>
      </ol>
      <div class="actions"><slot name="actions"></slot></div>
    </div>
  </div>
</template>

<style scoped>
.walkthrough {
  display:grid; grid-template-columns:minmax(0,1.04fr) minmax(0,1fr); gap:clamp(22px,3vw,46px);
  align-items:start; padding-top:clamp(0px,calc(10vh - 68px),40px);
}
.theater {
  position:sticky; top:0; container-type:inline-size; border-radius:16px; overflow:hidden;
  background:#191a21; color:#f8f8fc; box-shadow:0 12px 32px #0002; border:1px solid #ffffff12;
}
.scene { font-size:clamp(12px,2.9cqw,16px); }
.line, .row, .mini-nav, .controls, .chip, .actions { display:flex; align-items:center; gap:10px; }
.mini-nav {
  font-size:clamp(11px,2.55cqw,14px); color:#b9bbc5; background:#22232b;
  height:10cqw; gap:3cqw; padding:0 4cqw;
}
.mini-nav .lit { color:#ffac98; font-weight:600; }
.brand-dot { width:3.5cqw; height:3.5cqw; border-radius:35%; background:#fa806c; }
.right { margin-left:auto; }
.screen, .movie { height:56.25cqw; }
.screen { padding:5cqw; display:flex; flex-direction:column; gap:3cqw; align-items:start; }
.screen strong { font-size:3.6cqw; }
.screen > .line, .folder, .row, .track { width:100%; }
.row, .chip { background:#353743; padding:1.5cqw 2.5cqw; border-radius:1.4cqw; }
.row { padding:2.25cqw 3cqw; }
.chip { display:inline-flex; gap:1cqw; white-space:nowrap; font-size:clamp(11px,2.6cqw,15px); }
.folder { border-top:1px solid #ffffff24; padding-top:3cqw; transition:opacity .3s; }
.dim { opacity:.48; }
.posters { display:grid; grid-template-columns:repeat(3,1fr); gap:3cqw; margin-top:3cqw; }
.posters > div { background:#30303a; border-radius:1.6cqw; overflow:hidden; }
.posters img { display:block; width:100%; aspect-ratio:16/9; object-fit:cover; }
.posters div:nth-child(2) img { filter:hue-rotate(-36deg); }
.posters div:nth-child(3) img { filter:saturate(.6); }
.posters span { display:block; padding:1.4cqw 2cqw; }
.review { align-items:center; }
.review .line:last-child { justify-content:center; gap:2cqw; }
.recall { flex:1; display:grid; place-content:center; grid-template-columns:auto auto auto; font-size:4.3cqw; }
.recall b { color:#ffae9e; }
.recall small { grid-column:1/-1; text-align:center; padding-top:2cqw; min-height:6cqw; color:#efbdaf; }
.movie { display:grid; place-items:center; isolation:isolate; position:relative; }
.movie img, .movie::after {
  position:absolute; inset:0; width:100%; height:100%; object-fit:cover; z-index:-1;
}
.movie::after { content:''; background:linear-gradient(#0002,#0001 40%,#080719cc); }
.popover {
  display:flex; flex-direction:column; align-items:start; gap:2.3cqw; border-radius:2cqw; padding:3.5cqw 4cqw;
  background:#1a1b22f5; border:1px solid #ffffff38; box-shadow:0 6px 20px #0005;
  min-width:40cqw; animation:reveal .22s ease;
}
@keyframes reveal { from { transform:translateY(5px); opacity:.5; } }
.dictionary { position:absolute; bottom:16cqw; left:19%; }
.dictionary strong { font-size:4cqw; }
.dictionary small { margin-left:2cqw; font-size:2.9cqw; color:#ffd99d; font-weight:400; }
.sub {
  position:absolute; bottom:7.7cqw; font-size:4.2cqw; font-weight:600; line-height:1.4;
  color:#fff; text-shadow:0 1px 3px #000,0 0 6px #0008;
}
.mask {
  position:absolute; bottom:1cqw; text-align:center; border:1px dashed #ffd365; width:60%; padding:1cqw;
  background:#16171e; color:transparent; transition:width .36s, background-color .24s;
}
.mask.wide { width:98%; }
.mask.revealed { background:transparent; color:white; border-color:transparent; }
.scene .hot {
  position:relative; background:#713832; color:#fff; border-radius:1cqw;
  box-shadow:0 0 0 1cqw #713832,0 0 0 1.35cqw #ffaf99; animation:reveal .28s ease;
}
.sub span { display:inline-block; margin:0 1.4cqw; }
.cursor { position:absolute; top:70%; right:-1.5cqw; color:#1a1620; fill:#fff; }
.track { height:4px; border-radius:4px; background:linear-gradient(90deg,#ff9886 42%,#ffffff42 42%); }
.loop { position:absolute; bottom:4cqw; width:86%; }
.loop b { position:absolute; top:-1cqw; left:26%; color:#fff; background:#c44238; padding:0 1cqw; }
.loop b + b { left:71%; }
.controls { font-size:13px; padding:12px 16px; font-variant-numeric:tabular-nums; color:#c4c5cd; }
.controls strong { font-weight:550; color:white; }
.controls .right { font-size:12px; }
.play {
  cursor:pointer; display:grid; place-items:center; color:white; border:1px solid #ffffff38;
  border-radius:50%; background:#ffffff14; width:32px; height:32px;
}
.play:hover { background:#ffffff35; }
ol { list-style:none; margin:20px 0; padding:0; display:grid; gap:6px; }
li button {
  border:1px solid transparent; border-radius:12px; width:100%; padding:12px 14px; display:flex; gap:12px;
  align-items:start; background:none; cursor:pointer; text-align:left; color:var(--text);
  font-size:15px; line-height:1.75; transition:background .18s;
}
li span {
  flex:none; display:grid; place-items:center; width:24px; height:24px; border-radius:50%;
  font-size:13px; line-height:1; margin-top:2px; border:1px solid var(--border); color:var(--muted);
}
li button:hover { background:var(--hover-bg); }
li button[aria-current] { background:var(--active-bg); }
li button[aria-current] span { color:var(--on-accent); background:var(--accent); border-color:transparent; }
.actions { flex-wrap:wrap; padding-top:18px; border-top:1px solid var(--border-soft); }
@media (max-width:1000px), (max-height:700px) {
  .walkthrough { grid-template-columns:minmax(0,.94fr) minmax(0,1fr); gap:20px; }
  ol { margin:8px 0; gap:4px; }
  li button { font-size:14px; line-height:1.65; padding:7px; gap:8px; }
  .actions { padding-top:12px; }
}
@media (max-width:760px) {
  .walkthrough { display:block; }
  .theater { position:relative; max-width:480px; margin:0 auto 20px; }
}
</style>
