<script setup lang="ts">
import { ref } from 'vue'
import { updateClipMeaning, type StudyClip } from '../lib/studyBook'
import { ipcMessage } from '../lib/desktop'

const props = defineProps<{ clip: StudyClip }>()
const dialog = ref<HTMLDialogElement>()
const draft = ref('')
const error = ref('')
const saving = ref(false)
function open(text = '') {
  draft.value = text
  error.value = ''
  dialog.value?.showModal()
}
async function save(value: string) {
  if (saving.value) return
  saving.value = true
  error.value = ''
  try {
    await updateClipMeaning(props.clip, value)
    dialog.value?.close()
  } catch (e) {
    error.value = '保存失败，请重试。' + ipcMessage(e)
  } finally {
    saving.value = false
  }
}
defineExpose({ open })
</script>

<template>
  <dialog ref="dialog" class="meaning-editor" aria-labelledby="meaning-title" @keydown.stop @cancel="saving && $event.preventDefault()">
    <form @submit.prevent="save(draft.trim())">
      <h3 id="meaning-title">本句释义</h3>
      <p lang="ja">{{ clip.ja }}</p>
      <p v-if="clip.zh" class="zh">{{ clip.zh }}</p>
      <textarea v-model="draft" aria-label="本句释义" maxlength="512" rows="3" autofocus
        placeholder="写下这句里高亮部分的意思" :disabled="saving" />
      <small>只保存在这条原句里，其他例句仍用各自的释义。</small>
      <p v-if="error" role="alert">{{ error }}</p>
      <div class="actions">
        <button v-if="clip.meaning.trim()" type="button" class="reset" :disabled="saving" @click="save('')">恢复自动解释</button>
        <button class="action" type="button" :disabled="saving" @click="dialog?.close()">取消</button>
        <button class="action primary" type="submit" :disabled="!draft.trim() || saving">保存</button>
      </div>
    </form>
  </dialog>
</template>

<style scoped>
dialog { width:min(480px,92vw); padding:24px; border:1px solid var(--border-soft); background:var(--panel-bg); color:var(--text); border-radius:16px; box-shadow:0 18px 55px #0003; text-align:left; }
dialog::backdrop { background:#09091366; }
h3 { font-size:18px; margin:0 0 14px; }
p { font-size:16px; margin:0 0 6px; line-height:1.5; overflow-wrap:anywhere; }
.zh,small { font-size:14px; color:var(--muted); }
textarea { display:block; width:100%; padding:10px; resize:vertical; margin:18px 0 6px; border-radius:8px; font:inherit; font-size:16px; border:1px solid var(--border); color:var(--text); background:var(--bg); }
.actions { display:flex; align-items:center; justify-content:flex-end; gap:10px; margin-top:22px; }
.reset { border:0; background:none; color:var(--muted); margin-right:auto; padding:0; cursor:pointer; }
.reset:hover { color:var(--accent); }
[role=alert] { color:var(--danger); margin-top:10px; }
</style>
