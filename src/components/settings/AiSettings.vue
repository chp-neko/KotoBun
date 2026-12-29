<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { Check, ListChecks, Trash2 } from 'lucide-vue-next'
import type { AiConfig } from '../../../electron/shared/ipc'
import { api, ipcMessage } from '../../lib/desktop'

const emit = defineEmits<{ saved: [value: AiConfig | null] }>()
const current = ref<AiConfig | null>(null)
const mode = ref<AiConfig['mode']>('local')
const localModel = ref('qwen2.5:3b')
const cloudModel = ref('')
const baseUrl = ref('')
const key = ref('')
const error = ref('')
const status = ref('')
const busy = ref(true)
const readFailed = ref(false)
const sameService = computed(() => current.value?.mode === 'cloud' && current.value.baseUrl === baseUrl.value.trim())
const checking = ref(false)
const modelIds = ref<string[]>([])
const listedId = computed(() => modelIds.value.includes(cloudModel.value) ? cloudModel.value : '')
watch([mode, baseUrl, key], () => { modelIds.value = [] }, { flush: 'sync' })
function selectModel(event: Event) {
  const id = (event.target as HTMLSelectElement).value
  if (!modelIds.value.includes(id)) return
  cloudModel.value = id
  status.value = id === current.value?.model ? '当前已保存此模型' : '模型已更改，尚未保存'
}
const canCheck = computed(() => sameService.value && mode.value === 'cloud' && !key.value && current.value?.model === cloudModel.value.trim())
async function checkModel() {
  if (busy.value || checking.value || !canCheck.value || !current.value || !api?.ai) return
  const config = current.value
  checking.value = true
  modelIds.value = []
  status.value = error.value = ''
  try {
    const ids = await api.ai.check({ ...config })
    if (!canCheck.value || current.value !== config) return
    modelIds.value = ids
    if (!ids.length) status.value = '服务没有返回可选模型'
    else status.value = ids.includes(config.model)
      ? '列表中有该模型。尚未验证 Chat Completions 权限。'
      : '当前 ID 未列出，服务返回了 ' + ids.length + ' 个可选模型'
  } catch (e) {
    if (canCheck.value && current.value === config) error.value = ipcMessage(e)
  } finally { checking.value = false }
}
watch(mode, () => { key.value = '' }, { flush: 'sync' })
watch([mode, baseUrl, localModel, cloudModel, key], () => { status.value = error.value = '' }, { flush: 'sync' })

function apply(value: AiConfig | null) {
  current.value = value
  mode.value = value?.mode ?? 'local'
  baseUrl.value = value?.mode === 'cloud' ? value.baseUrl : ''
  cloudModel.value = value?.mode === 'cloud' ? value.model : ''
  localModel.value = value?.mode === 'local' ? value.model : 'qwen2.5:3b'
  key.value = ''
}
onMounted(async () => {
  try {
    if (!api?.ai) { error.value = '问答服务尚未加载，请完全退出并重新打开软件'; return }
    const value = await api.ai.get()
    apply(value)
    if (value) status.value = value.mode === 'cloud' ? '密钥已加密保存' : '已保存'
  }
  catch (e) { readFailed.value = true; error.value = ipcMessage(e) }
  finally { busy.value = false }
})

async function save(clear = false) {
  if (busy.value || checking.value || !api?.ai) return
  if (!clear) {
    status.value = ''
    if (mode.value === 'cloud' && !baseUrl.value.trim()) { error.value = '请填写 HTTPS 服务地址'; return }
    if (!(mode.value === 'local' ? localModel.value : cloudModel.value).trim()) { error.value = '请填写模型名称'; return }
    if (mode.value === 'cloud' && !key.value.trim() && !sameService.value) {
      error.value = current.value?.mode === 'cloud' ? '更换服务地址后，请填写对应的 API Key' : '请填写 API Key'
      return
    }
  }
  busy.value = true
  error.value = status.value = ''
  try {
    const value = await api.ai.set(clear ? null : {
      mode: mode.value, baseUrl: baseUrl.value, model: mode.value === 'local' ? localModel.value : cloudModel.value,
    }, !clear && mode.value === 'cloud' ? key.value.trim() : undefined)
    apply(value)
    readFailed.value = false
    status.value = clear ? '已清除' : value?.mode === 'cloud' ? '设置已保存，密钥已加密' : '已保存'
    emit('saved', value)
  } catch (e) { error.value = ipcMessage(e) }
  finally { busy.value = false }
}
</script>

<template>
  <form class="ai-settings" novalidate @submit.prevent="save()">
    <div class="modes">
      <button v-for="m in (['local','cloud'] as const)" :key="m" type="button" :aria-pressed="mode === m" @click="mode = m">
        {{ m === 'local' ? '本机 Ollama' : '自带 API Key' }}
      </button>
    </div>
    <template v-if="mode === 'cloud'">
      <label>服务地址<input v-model="baseUrl" type="url" placeholder="https://…/v1" required maxlength="512" spellcheck="false"></label>
      <label>模型 ID<input v-model="cloudModel" required maxlength="128" placeholder="服务商提供的模型 ID" spellcheck="false"></label>
      <label v-if="modelIds.length">可选模型
        <select :value="listedId" @change="selectModel">
          <option disabled value="">选择模型 ID（{{ modelIds.length }}）</option>
          <option v-for="id in modelIds" :key="id" :value="id">{{ id }}</option>
        </select>
      </label>
      <label>API Key<input v-model="key" type="password" autocomplete="off" maxlength="1024" :required="!sameService" :placeholder="sameService ? '已加密保存，留空沿用' : '请输入密钥'"></label>
      <small>仅支持兼容 OpenAI Chat Completions 的服务。提问内容将发送至该地址，费用由服务商收取。</small>
    </template>
    <template v-else>
      <label>本机模型<input v-model="localModel" required maxlength="128" spellcheck="false"></label>
      <small>需已启动 Ollama 并下载本地模型。使用本地模型无需 API 费用。</small>
      <small v-if="current?.mode === 'cloud'">保存本机配置将清除已存的云端密钥。</small>
    </template>
    <div class="buttons">
      <button type="submit" :disabled="busy || checking || !api?.ai"><Check :size="15"/>保存设置</button>
      <button v-if="mode === 'cloud'" type="button" class="check-model" :disabled="busy || checking || !canCheck"
        :title="canCheck ? '只查询模型列表，不发送字幕' : '请先保存设置'" @click="checkModel">
        <ListChecks :size="15"/>{{ checking ? '检查中…' : '检查模型' }}
      </button>
      <button v-if="current || readFailed" class="clear" type="button" :disabled="busy || checking" @click="save(true)"><Trash2 :size="14"/>清除配置</button>
      <small role="status">{{ status }}</small>
    </div>
    <small v-if="error" role="alert">{{ error }}</small>
  </form>
</template>

<style scoped>
.ai-settings { display:grid; gap:12px; max-width:480px; padding:6px 0 18px; font-size:14px; }
.modes,.buttons,button { display:flex; align-items:center; gap:6px; flex-wrap:wrap; }
.modes { border-bottom:1px solid var(--border); }
button { background:none; color:var(--muted); border:0; padding:8px; cursor:pointer; font:inherit; }
button:hover,button[aria-pressed=true],button[type=submit],[role=alert] { color:var(--accent); }
button[aria-pressed=true] { box-shadow:inset 0 -2px var(--accent); }
button[type=submit] { background:var(--active-bg); border-radius:6px; }
button:disabled { opacity:.55; cursor:default; }
label { display:grid; gap:5px; min-width:0; }
input,select { border:1px solid var(--border); border-radius:6px; padding:9px; background:var(--bar-bg); font:inherit; color:var(--text); min-width:0; width:100%; }
select { cursor:pointer; text-overflow:ellipsis; }
small { color:var(--muted); line-height:1.55; font-size:12px; }
</style>
