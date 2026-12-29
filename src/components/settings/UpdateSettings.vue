<script setup lang="ts">
import { ref, watch } from 'vue'
import { Download, RefreshCw, FolderOpen, RotateCw } from 'lucide-vue-next'
import { api } from '../../lib/desktop'
import { version } from '../../../package.json'
import { updateInfo as info, available, step, updateText, updateError, percent, configureUpdate,
  checkUpdate, localPackage, restartUpdate, downloadUpdate, blocked, activeDelta, canFallback, updateSize, transferText } from '../../composables/useUpdates'
const url = ref('')
const releases = import.meta.glob<string>('../../../docs/releases/*.txt', {
  query: '?raw', import: 'default', eager: true,
})
const currentNotes = releases['../../../docs/releases/' + version + '.txt']?.trim()
watch(info, value => { url.value = value?.feed ?? '' }, { immediate: true })
</script>

<template>
  <div v-if="info" class="update-panel">
    <div class="headline">
      <strong>KotoBun {{ info.current }}</strong>
      <label><input type="checkbox" :checked="info.automatic && !!info.feed" :disabled="step !== 'idle' || !info.feed"
        @change="configureUpdate(info.feed, ($event.target as HTMLInputElement).checked)">启动时检查更新</label>
    </div>
    <details v-if="currentNotes && info.current === version" class="current-release">
      <summary>当前版本更新公告 · {{ version }}</summary>
      <p class="notes">{{ currentNotes }}</p>
    </details>
    <p v-if="!info.portable">开发环境仅支持检查版本。请在 Windows 便携版中安装更新。</p>
    <p v-if="info.portable && info.feed && !available && step === 'idle' && !updateError">
      {{ info.automatic ? '启动时自动检查新版本，发现新版会在首页显示更新公告。' : '已关闭启动检查，可随时手动检查更新。' }}点击「下载更新」后才会下载，安装前会自动备份学习数据。
    </p>
    <div v-if="available" class="release">
      <div><strong>新版本 {{ available.version }}</strong> · {{ activeDelta ? '增量更新' : (localPackage ? '离线完整包' : '完整更新') }} · {{ updateSize(activeDelta?.bytes ?? available.bytes) }}</div>
      <p v-if="activeDelta">复用本地未变动的文件，比下载完整包节省 {{ updateSize(available.bytes - activeDelta.bytes) }}。</p>
      <p v-else-if="!localPackage && step === 'idle'">当前版本没有匹配的增量包，需下载完整包。</p>
      <p v-if="available.notes" class="notes">{{ available.notes }}</p>
      <p v-if="canFallback && step === 'idle'">可重试增量更新，或手动选择下载完整包。</p>
      <p v-else-if="info.portable && step === 'idle' && !localPackage">点击「下载更新」，完成后选择「重启更新」。重启前会自动备份学习数据。</p>
      <div v-if="step === 'transfer' || step === 'prepare'" role="status">
        {{ transferText }}
        <progress max="100" :value="step === 'transfer' ? percent : undefined"></progress>
      </div>
      <p v-if="step === 'ready'">{{ blocked || '更新包已就绪，重启前将自动备份学习数据。' }}</p>
      <p v-if="step === 'install'">正在准备学习备份…</p>
    </div>
    <div class="actions">
      <button v-if="step === 'ready'" class="primary" :disabled="!!blocked" @click="restartUpdate"><RotateCw :size="15"/>重启更新</button>
      <button v-if="step === 'transfer'" @click="api?.updates.cancel()">取消下载</button>
      <template v-if="step === 'idle' || step === 'checking'">
        <button v-if="available && info.portable" class="primary" @click="downloadUpdate()">
          <Download :size="15"/>{{ localPackage ? '准备更新' : (canFallback ? '重试下载更新' : '下载更新') }}
        </button>
        <button v-if="canFallback && available && info.portable" class="full-fallback" @click="downloadUpdate(true)">
          下载完整包 · {{ updateSize(available.bytes) }}
        </button>
        <button v-if="info.feed" :disabled="step !== 'idle'" @click="checkUpdate()">
          <RefreshCw :size="15"/>{{ step === 'checking' ? '正在检查…' : '检查更新' }}
        </button>
      </template>
    </div>
    <p v-if="updateError" role="alert">{{ updateError }}</p>
    <p v-else-if="updateText" role="status">{{ updateText }}</p>
    <details v-if="step === 'idle' || step === 'checking'" :open="!info.feed" class="offline">
      <summary>离线更新</summary>
      <p>已有更新包时，将签名清单与未解压的完整 ZIP 放在同一文件夹，保留 ZIP 原名，再选择清单文件。</p>
      <button :disabled="step !== 'idle'" @click="checkUpdate(true)"><FolderOpen :size="15"/>选择本地更新</button>
    </details>
    <details v-if="step === 'idle'">
      <summary>更新地址</summary>
      <form @submit.prevent="configureUpdate(url, info.automatic)">
        <input type="url" v-model="url" placeholder="https://…/latest.json" aria-label="更新清单地址">
        <button type="submit">保存</button>
      </form>
    </details>
  </div>
</template>

<style scoped>
.update-panel { display:grid; gap:12px; padding:0 0 20px; color:var(--muted); font-size:14px; }
.headline,.actions,form,label,button { display:flex; align-items:center; flex-wrap:wrap; gap:8px; }
.headline { justify-content:space-between; }
strong { color:var(--text); }
.release { padding:14px; border-radius:10px; background:var(--hover-bg); display:grid; gap:8px; }
.notes { white-space:pre-line; overflow-wrap:anywhere; }
.offline p { margin:8px 0; }
.current-release .notes { margin-top:8px; line-height:1.7; color:var(--text); }
button,input[type=url] { border:1px solid var(--border); border-radius:8px; background:var(--btn-bg); color:var(--text); padding:8px 12px; font:inherit; }
input[type=url] { flex:1; min-width:180px; }
form { margin-top:10px; }
summary,button,label { cursor:pointer; }
.primary,button:hover:enabled { color:var(--signal); background:var(--active-bg); border-color:transparent; }
button:disabled { opacity:.5; cursor:default; }
progress { display:block; width:100%; margin-top:6px; accent-color:var(--signal); }
p { margin:0; line-height:1.6; }
[role=alert] { color:var(--danger); }
</style>
