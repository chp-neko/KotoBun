<script setup lang="ts">
import { ref, useId } from 'vue'
import { CheckCircle2, Download, Send, Stethoscope } from 'lucide-vue-next'
import { api } from '../../lib/desktop'
import { feedbackEndpoint } from '../../../electron/shared/feedback'

const messageId = useId()
const busy = ref<'' | 'check' | 'save' | 'upload'>('')
const report = ref('')
const note = ref('')
const sent = ref(false)
const status = ref('')
const failure = ref('')

async function run(action: 'check' | 'save' | 'upload') {
  if (!api || busy.value || (action !== 'check' && !report.value)) return
  if (action === 'upload' && (!feedbackEndpoint || sent.value)) return
  busy.value = action
  status.value = failure.value = ''
  try {
    if (action === 'check') {
      const next = await api.app.previewDiagnostics()
      if (sent.value) note.value = ''
      sent.value = false
      report.value = next
    } else if (action === 'save') {
      const saved = await api.app.saveDiagnostics(report.value)
      status.value = saved ? '已保存到本机。' : '已取消保存。'
    } else {
      const result = await api.app.submitFeedback(report.value, note.value)
      if (result === 'received') sent.value = true
      else if (result === 'pending') status.value = '暂时无法确认是否收到。请保留这份报告，稍后重试以核对结果。'
      else failure.value = result === 'limited' ? '操作频繁，请稍后重试。' : '暂时无法确认是否收到。请在本页重试，或先将报告保存到本机。'
    }
  } catch {
    failure.value = action === 'check' ? '检测失败，请重试。'
      : action === 'save' ? '保存失败，请选择新的 .txt 文件名。' : '未能确认接收，请稍后重试。'
  } finally {
    busy.value = ''
  }
}
</script>

<template>
  <section class="diagnostics">
    <p>在本机检查系统环境、字幕工具和任务状态，汇总本次运行的异常。生成报告时不会上传。</p>
    <p v-if="!feedbackEndpoint" class="offline">此版本暂未开放上传，可在本机查看或保存报告。</p>
    <p v-if="sent" class="received" role="status">
      <CheckCircle2 :size="18" aria-hidden="true" />已收到反馈，谢谢。修复说明可在「软件更新」的版本公告中查看。
    </p>
    <template v-if="report && !sent">
      <details class="preview">
        <summary>查看诊断报告</summary>
        <pre tabindex="0" aria-label="诊断报告预览">{{ report }}</pre>
      </details>
      <template v-if="feedbackEndpoint">
        <label :for="messageId">补充说明（可选）</label>
        <textarea :id="messageId" v-model="note" maxlength="1000" rows="2" :disabled="!!busy"
          placeholder="例如：切换剧集后，上一集的识别进度消失了。"></textarea>
        <p>点击上传后，报告和说明会通过 Cloudflare 发送到开发者的私有 GitHub 仓库。请勿填写账号、密钥或私人路径。</p>
      </template>
    </template>
    <div class="actions">
      <button v-if="report && feedbackEndpoint && !sent" class="action primary upload" :disabled="!!busy" @click="run('upload')">
        <Send :size="16" aria-hidden="true" />{{ busy === 'upload' ? '正在上传…' : '上传反馈' }}
      </button>
      <button class="action inspect" :class="{primary: !report}" :disabled="!!busy" @click="run('check')">
        <Stethoscope :size="16" aria-hidden="true" />{{ busy === 'check' ? '正在检测…' : report ? '重新检测' : '生成诊断报告' }}
      </button>
      <button v-if="report && !sent" class="save" :disabled="!!busy" @click="run('save')">
        <Download :size="15" aria-hidden="true" />保存到本机
      </button>
    </div>
    <p v-if="status" role="status">{{ status }}</p>
    <p v-if="failure" role="alert">{{ failure }}</p>
  </section>
</template>

<style scoped>
.diagnostics { padding-bottom:18px; font-size:14px; }
p { color:var(--muted); font-size:13px; line-height:1.6; margin:0 0 10px; }
.offline { color:var(--warning); }
.preview { margin:12px 0 16px; }
summary { color:var(--signal); cursor:pointer; font-weight:550; }
textarea { display:block; resize:vertical; min-height:64px; width:100%; margin:8px 0 10px; padding:10px 12px; border:1px solid var(--border); border-radius:8px; background:var(--bg); color:var(--text); font:inherit; line-height:1.55; }
textarea:focus-visible { outline:2px solid var(--accent); outline-offset:1px; }
.actions, .save, .received { display:flex; flex-wrap:wrap; gap:10px; align-items:center; }
.actions { margin:12px 0; }
.action { font-size:13px; padding:8px 12px; }
.save { gap:5px; cursor:pointer; font-size:13px; border:0; padding:6px; color:var(--muted); background:none; }
.save:hover { color:var(--accent); }
pre { margin:10px 0 0; background:var(--hover-bg); color:var(--text); padding:14px; font-size:13px; line-height:1.65; white-space:pre-wrap; overflow-wrap:anywhere; border-radius:10px; max-height:220px; overflow:auto; user-select:text; }
[role=alert] { color:var(--danger); }
[role=status] { color:var(--definition); }
</style>
