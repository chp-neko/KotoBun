<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { Download, RotateCw, X } from 'lucide-vue-next'
import type { UpdateOffer } from '../../electron/shared/update'
import { api } from '../lib/desktop'
import { activeDelta, blocked, canFallback, deferUpdate, downloadUpdate, inBackground, offer, percent,
  restartUpdate, step, transferText, updateError, updateInfo, updateSize, updateText } from '../composables/useUpdates'

const props = defineProps<{ release: UpdateOffer }>()
const dialog = ref<HTMLDialogElement>()
const downloading = computed(() => step.value === 'transfer' || step.value === 'prepare')
const changes = computed(() => {
  const lines = props.release.notes.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  // 发布清单的第一行通常是 “KotoBun 版本号 · Windows x64 内测版”。
  const title = lines[0]?.split('·')[0].trim()
  if (title === 'KotoBun ' + props.release.version) lines.shift()
  return lines.map(line => line.replace(/^[-*•]\s+/, ''))
})

function dismiss() {
  if (step.value === 'install') return
  if (downloading.value) inBackground.value = true
  else offer.value = false
}

// 检查结果可能在用户阅读帮助或划词时返回，等现有对话框关闭再展示。
function showWhenFree() {
  if (!document.querySelector('dialog[open]')) dialog.value?.showModal()
}
onMounted(() => {
  document.addEventListener('close', showWhenFree, true)
  showWhenFree()
})
onBeforeUnmount(() => {
  document.removeEventListener('close', showWhenFree, true)
  dialog.value?.close()
})
</script>

<template>
  <dialog ref="dialog" class="update-notice" aria-labelledby="update-title" @cancel.prevent="dismiss">
    <header>
      <img src="../assets/kotobun.svg" alt="" width="48" height="48" />
      <div>
        <h2 id="update-title" tabindex="-1" autofocus>KotoBun {{ release.version }}</h2>
        <div class="meta">
          当前版本 {{ updateInfo?.current }}
          <span>{{ activeDelta ? '增量更新' : '完整更新' }} · {{ updateSize(activeDelta?.bytes ?? release.bytes) }}</span>
        </div>
      </div>
      <button class="icon-action" :disabled="step === 'install'" :aria-label="downloading ? '转到后台下载' : '关闭更新公告'"
        :title="downloading ? '转到后台下载' : '本次暂不提醒 (Esc)'" @click="dismiss">
        <X :size="19" aria-hidden="true" />
      </button>
    </header>
    <section aria-labelledby="changes-title">
      <h3 id="changes-title">本次更新</h3>
      <ul v-if="changes.length" class="notes" tabindex="0" aria-label="更新内容">
        <li v-for="(line, index) in changes" :key="index">{{ line }}</li>
      </ul>
      <p v-else>此版本暂未提供更新说明。</p>
    </section>
    <footer>
      <p v-if="updateError" role="alert">{{ updateError }}</p>
      <div v-if="downloading" role="status">
        {{ transferText }}
        <progress max="100" :value="step === 'transfer' ? percent : undefined" :aria-label="transferText"></progress>
      </div>
      <p v-else-if="step === 'ready'" role="status">{{ blocked || '更新已就绪。重启前会自动备份学习数据。' }}</p>
      <p v-else-if="step === 'install'" role="status">正在准备学习备份…</p>
      <p v-else-if="updateText" role="status">{{ updateText }}</p>
      <p v-else-if="!updateError">选择继续使用旧版本后，本版不再提醒。可随时在「设置 → 软件更新」中更新。</p>
      <div class="actions">
        <template v-if="step === 'idle'">
          <button class="action" @click="deferUpdate">继续使用旧版本</button>
          <button v-if="canFallback" class="action full-fallback" @click="downloadUpdate(true)">下载完整包 · {{ updateSize(release.bytes) }}</button>
          <button class="action primary" @click="downloadUpdate()">
            <Download :size="16" aria-hidden="true" />{{ updateError ? '重试下载' : '立即更新' }}
          </button>
        </template>
        <template v-else-if="downloading">
          <button v-if="step === 'transfer'" class="action" @click="api?.updates.cancel()">取消下载</button>
          <button class="action primary" @click="dismiss">{{ step === 'transfer' ? '后台下载' : '后台处理' }}</button>
        </template>
        <template v-else-if="step === 'ready'">
          <button class="action" @click="dismiss">稍后重启</button>
          <button class="action primary" :disabled="!!blocked" @click="restartUpdate">
            <RotateCw :size="16" aria-hidden="true" />备份并重启
          </button>
        </template>
      </div>
    </footer>
  </dialog>
</template>

<style scoped>
.update-notice {
  width: min(536px, calc(100vw - 32px));
  max-height: calc(100dvh - 48px);
  padding: 0;
  color: var(--text);
  background: var(--popup-bg);
  border: 1px solid var(--border);
  border-radius: 20px;
  box-shadow: 0 24px 80px #0004;
  overflow-wrap: anywhere;
}
.update-notice[open] { display: flex; flex-direction: column; }
.update-notice::backdrop { background: rgb(10 14 23 / 52%); backdrop-filter: blur(4px); }
header, .meta, .actions { display: flex; align-items: center; }
header { flex: none; gap: 14px; padding: 24px 26px 20px; }
.icon-action { align-self: flex-start; margin: -8px -10px 0 auto; flex: none; }
h2, h3, p, ul { margin: 0; }
h2 { font-size: 21px; font-weight: 650; outline: none; }
.meta { margin-top: 6px; flex-wrap: wrap; gap: 6px 12px; font-size: 13px; color: var(--muted); }
.meta span { background: var(--active-bg); color: var(--signal); padding: 3px 9px; border-radius: 6px; font-size: 12px; }
section {
  display: flex; flex-direction: column; min-height: 84px;
  padding: 18px 26px 22px; border-block: 1px solid var(--border-soft);
}
h3 { font-size: 15px; margin-bottom: 10px; }
.notes { padding: 0 8px 0 18px; max-height: 38dvh; overflow-y: auto; overscroll-behavior: contain; font-size: 14px; line-height: 1.75; }
.notes:focus-visible { outline: 2px solid var(--signal); outline-offset: 3px; }
li { padding-left: 3px; }
li + li { margin-top: 9px; }
li::marker { color: var(--accent); }
footer { flex: none; padding: 16px 26px 22px; display: grid; gap: 16px; }
footer, section p { color: var(--muted); font-size: 13px; line-height: 1.65; }
[role=alert] { color: var(--danger); max-height: 16dvh; overflow-y: auto; }
progress { display: block; width: 100%; margin-top: 6px; }
.actions { flex-wrap: wrap; justify-content: flex-end; gap: 10px; }
.actions:empty { display: none; }
.action { min-height: 40px; border-color: var(--border); border-radius: 9px; }
.action.primary { min-width: 126px; }
@media (max-width: 480px) {
  header, section, footer { padding: 16px; }
  header img { display: none; }
  .action { flex: 1; }
}
</style>
