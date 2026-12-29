<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { BookOpen, ChevronRight, DatabaseBackup, Info, MessagesSquare, RefreshCw, Stethoscope, Subtitles } from 'lucide-vue-next'
import { version } from '../../package.json'
import AiSettings from '../components/settings/AiSettings.vue'
import DiagnosticsPanel from '../components/settings/DiagnosticsPanel.vue'
import DictionaryManager from '../components/settings/DictionaryManager.vue'
import LearningBackup from '../components/settings/LearningBackup.vue'
import SubtitleFonts from '../components/settings/SubtitleFonts.vue'
import UpdateSettings from '../components/settings/UpdateSettings.vue'
import { useDictionaries } from '../composables/useDictionaries'
import type { Settings } from '../composables/useSettings'
import { available, offer, updateInfo } from '../composables/useUpdates'
import { isDesktop } from '../lib/desktop'
import { clips } from '../lib/studyBook'
import AboutView from './AboutView.vue'

const props = defineProps<{ settings: Settings; initialSection?: 'updates' | 'dictionaries' }>()
const updatePanel = ref<HTMLDetailsElement>()
// 重新检查会暂时清空 available，面板保持展开，方便查看检查结果。
watch([updatePanel, available], ([panel, release]) => {
  if (!panel || !release) return
  panel.open = true
  if (props.initialSection === 'updates') panel.scrollIntoView({ block: 'nearest' })
}, { flush: 'post' })
const { state: dictionaries } = useDictionaries()
const enabledBooks = computed(() => dictionaries.list.filter(book => book.enabled).length)

// 展开底部选项时，保留标题，同时让第一组操作进入视野。
function revealPanel(event: MouseEvent) {
  const panel = (event.currentTarget as HTMLElement).parentElement as HTMLDetailsElement
  if (panel.open || event.defaultPrevented) return
  requestAnimationFrame(() => {
    if (panel.open) panel.scrollIntoView({ block: 'nearest' })
  })
}
</script>

<template>
  <div class="settings-page page-frame">
    <h2 class="page-title">设置</h2>
    <div class="groups">
      <section class="group" aria-labelledby="tools-heading">
        <h3 id="tools-heading">学习工具</h3>
        <details class="dictionary-settings" :open="initialSection === 'dictionaries'">
          <summary class="row" @click="revealPanel">
            <BookOpen class="symbol" aria-hidden="true" />
            <span class="label">
              <span class="title">词典管理
                <small v-if="dictionaries.progress">正在导入 {{ dictionaries.progress.pct }}%</small>
                <small v-else-if="dictionaries.loaded && dictionaries.list.length">已启用 {{ enabledBooks }} / {{ dictionaries.list.length }} 本</small>
              </span>
              <span class="description">导入词书和文法词典，调整查词顺序</span>
            </span>
            <ChevronRight class="arrow" aria-hidden="true" />
          </summary>
          <DictionaryManager v-if="isDesktop" />
          <p v-else class="description">本地词典仅在桌面版可用。</p>
        </details>
        <details class="subtitle-fonts">
          <summary class="row" @click="revealPanel">
            <Subtitles class="symbol" aria-hidden="true" />
            <span class="label">
              <span class="title">字幕与字体</span>
              <span class="description">调整默认字体、字号、字间距和生词高亮</span>
            </span>
            <ChevronRight class="arrow" aria-hidden="true" />
          </summary>
          <SubtitleFonts :settings="settings" />
        </details>
        <details v-if="isDesktop" class="ai">
          <summary class="row" @click="revealPanel">
            <MessagesSquare class="symbol" aria-hidden="true" />
            <span class="label">
              <span class="title">AI 问答</span>
              <span class="description">选择本机模型或配置在线服务</span>
            </span>
            <ChevronRight class="arrow" aria-hidden="true" />
          </summary>
          <AiSettings />
        </details>
      </section>

      <section v-if="isDesktop" class="group" aria-labelledby="app-heading">
        <h3 id="app-heading">应用与数据</h3>
        <details ref="updatePanel" class="updates" :open="initialSection === 'updates'" @toggle="offer = false">
          <summary class="row" @click="revealPanel">
            <RefreshCw class="symbol" aria-hidden="true" />
            <span class="label">
              <span class="title">软件更新
                <small v-if="available" class="available">新版本 {{ available.version }}</small>
                <small v-else>当前版本 {{ updateInfo?.current || version }}</small>
              </span>
              <span class="description">查看版本公告，检查或安装更新</span>
            </span>
            <ChevronRight class="arrow" aria-hidden="true" />
          </summary>
          <UpdateSettings />
        </details>
        <details class="backup">
          <summary class="row" @click="revealPanel">
            <DatabaseBackup class="symbol" aria-hidden="true" />
            <span class="label">
              <span class="title">学习数据与备份<small v-if="clips.length">{{ clips.length.toLocaleString() }} 条收藏</small></span>
              <span class="description">导出或恢复收藏、笔记和观看记录</span>
            </span>
            <ChevronRight class="arrow" aria-hidden="true" />
          </summary>
          <LearningBackup />
        </details>
        <details class="feedback">
          <summary class="row" @click="revealPanel">
            <Stethoscope class="symbol" aria-hidden="true" />
            <span class="label">
              <span class="title">诊断与反馈</span>
              <span class="description">检查运行环境，预览并提交问题报告</span>
            </span>
            <ChevronRight class="arrow" aria-hidden="true" />
          </summary>
          <DiagnosticsPanel />
        </details>
      </section>
    </div>
    <details class="about">
      <summary class="row" @click="revealPanel">
        <Info aria-hidden="true" />关于 KotoBun<ChevronRight class="arrow" aria-hidden="true" />
      </summary>
      <AboutView />
    </details>
  </div>
</template>

<style scoped>
.settings-page {
  --page-width:2400px;
  --page-pad:clamp(26px,calc(10vw - 72px),168px);
  --gap:clamp(18px,min(2.1vw,3vh),42px);
  --inset:clamp(18px,1.65vw,40px);
  --label:clamp(16px,1.03vw,25px);
  --note:clamp(13px,.77vw,18px);
  padding-block:clamp(24px,5.4vh,84px) var(--gap);
}
.page-title {
  margin-bottom:clamp(24px,4.6vh,68px);
  font-size:clamp(28px,1.85vw,46px);
  letter-spacing:.02em;
}
.groups { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:var(--gap); align-items:start; }
.group {
  display:grid; grid-template-columns:minmax(0,1fr);
  gap:clamp(12px,1.6vh,24px);
}
.group:only-child { grid-column:1 / -1; }
h3 { margin:0 0 .22em; font-size:clamp(18px,1.15vw,28px); font-weight:650; }
.group > details {
  min-width:0; padding-inline:var(--inset); scroll-margin-block:var(--gap);
  border:1px solid var(--border-soft); border-radius:clamp(12px,.8vw,18px);
  background:var(--panel-bg); box-shadow:0 2px 5px #11182704;
  transition:border-color .18s,box-shadow .18s;
}
.group > details:has(> summary:is(:hover,:focus-visible)), .group > details[open] {
  border-color:color-mix(in srgb,var(--accent) 40%,var(--border-soft));
}
.row {
  list-style:none; display:flex; align-items:center; cursor:pointer;
  font-size:var(--label); gap:clamp(14px,1.1vw,28px); line-height:1.4;
}
.group .row {
  margin-inline:calc(-1 * var(--inset)); padding:1em var(--inset);
  min-height:clamp(100px,min(16.8vh,10vw),222px);
  border-radius:inherit; outline-offset:-3px;
}
.label { display:grid; min-width:0; gap:.45em; }
.title { display:flex; align-items:center; gap:.35em .75em; flex-wrap:wrap; font-weight:650; transition:color .18s; }
.description { font-size:var(--note); color:var(--muted); line-height:1.55; }
.title small {
  display:inline-block; padding:.26em .65em; font-size:clamp(12px,.66vw,16px);
  font-weight:500; color:var(--muted); background:var(--hover-bg); border-radius:.55em;
  font-variant-numeric:tabular-nums;
}
.title .available { color:var(--signal); background:var(--active-bg); }
.symbol {
  width:2.9em; height:2.9em; padding:.73em; border-radius:.85em;
  color:var(--tone,var(--signal)); background:color-mix(in srgb,currentColor 10%,var(--panel-bg));
}
.subtitle-fonts, .updates { --tone:var(--example); }
.ai, .backup { --tone:var(--definition); }
.arrow { width:1.15em; height:1.15em; margin-left:auto; color:var(--muted); transition:transform .18s,color .18s; }
.row:is(:hover,:focus-visible) :is(.title,.arrow), details[open] > .row :is(.title,.arrow) { color:var(--signal); }
details[open] > .row .arrow { transform:rotate(90deg); }
.group > details[open] > .row {
  min-height:0; margin-bottom:1em; border-bottom:1px solid var(--border-soft);
  border-bottom-left-radius:0; border-bottom-right-radius:0;
}
.dictionary-settings[open] { padding-bottom:var(--inset); }
.about { margin-top:var(--gap); border-top:1px solid var(--border-soft); }
.about > .row { width:fit-content; gap:.55em; padding-block:1.2em; font-size:var(--note); font-weight:500; color:var(--muted); }
.about > .row:hover { color:var(--signal); }
.about svg { width:1.15em; height:1.15em; }
@media (min-width:1600px) {
  .group > details[open] > :not(summary) { zoom:clamp(1,calc(100vw / 1660px),1.32); }
}
@media (max-width:1150px) {
  .subtitle-fonts :deep(.pickers) { grid-template-columns:1fr; gap:0; }
  .row { gap:12px; }
  .symbol { width:2.5em; height:2.5em; padding:.6em; }
}
@media (min-width:861px) and (max-height:740px) {
  .settings-page { --gap:16px; padding-block:16px 8px; }
  .page-title { margin-bottom:16px; font-size:25px; }
  .group { gap:10px; }
  .group .row { min-height:clamp(80px,15.5vh,102px); padding-block:.75em; }
  .about > .row { padding-block:.9em; }
}
@media (max-width:860px) {
  .groups { grid-template-columns:minmax(0,1fr); gap:26px; }
  .settings-page { --page-pad:16px; --inset:16px; padding-top:20px; }
  .page-title { font-size:24px; margin-bottom:18px; }
  .group { gap:10px; }
  .group .row { min-height:78px; padding-block:12px; }
}
</style>
