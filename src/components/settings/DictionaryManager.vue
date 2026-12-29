<script setup lang="ts">
import { ArrowDown, ArrowUp, BookOpen, Languages, Trash2 } from 'lucide-vue-next'
import { onMounted } from 'vue'
import { useDictionaries } from '../../composables/useDictionaries'
import StarterAction from '../StarterAction.vue'

const { state, refresh, importFromDialog, setEnabled, move, remove, starter } = useDictionaries()
onMounted(refresh)
</script>

<template>
  <section class="mgr">
    <div v-if="state.loaded && !starter" class="starter">
      <span><b>日中入门词典</b>无需联网，收录日常会话常用词。可随时停用或删除。</span>
      <StarterAction />
    </div>
    <p class="note">
      支持单分册 EB / EPWING、Yomitan ZIP 和 MDict（MDX、ZIP、TAR.GZ）。
    </p>

    <div class="btns">
      <button type="button" class="primary" :disabled="state.busy" @click="importFromDialog('word')"><BookOpen :size="16" />导入词书</button>
      <button type="button" :disabled="state.busy" @click="importFromDialog('grammar')"><Languages :size="16" />导入文法</button>
    </div>

    <div v-if="state.progress" class="progress" role="status">
      <div class="bar"><div class="fill" :style="{ width: state.progress.pct + '%' }" /></div>
      <small>{{ state.progress.file }}：{{ state.progress.stage }} {{ state.progress.pct }}%</small>
    </div>

    <p v-for="(m, i) in state.messages" :key="i" class="msg" :class="m.kind">{{ m.kind === 'ok' ? '✓' : '✗' }} {{ m.text }}</p>

    <ul v-if="state.list.length" class="dicts">
      <li v-for="(d, i) in state.list" :key="d.id" :class="{ off: !d.enabled }">
        <label class="on" :title="d.enabled ? '查词时使用这本词典' : '已停用'">
          <input type="checkbox" :checked="d.enabled" @change="setEnabled(d.id, ($event.target as HTMLInputElement).checked)" />
        </label>
        <div class="info">
          <b :title="d.title">{{ d.title }}</b>
          <small>
            {{ d.kind === 'grammar' ? '语法' : '单词' }} · {{ d.termCount.toLocaleString() }} 条<template v-if="d.sourceLanguage || d.targetLanguage"> · {{ d.sourceLanguage || '?' }}→{{ d.targetLanguage || '?' }}</template>
          </small>
          <details v-if="d.description">
            <summary>简介</summary>
            <p>{{ d.description }}</p>
            <p v-if="d.url" class="url">{{ d.url }}</p>
          </details>
        </div>
        <div class="ops">
          <button title="排前面（查词时先显示）" :disabled="i === 0" @click="move(i, -1)"><ArrowUp :size="15" /></button>
          <button title="排后面" :disabled="i === state.list.length - 1" @click="move(i, 1)"><ArrowDown :size="15" /></button>
          <button class="del" title="删除这本词典" @click="remove(d.id)"><Trash2 :size="15" /></button>
        </div>
      </li>
    </ul>
    <p v-else-if="state.loaded" class="empty">
      暂无已导入的词典
    </p>
  </section>
</template>

<style scoped>
.starter { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:12px; padding:14px 16px; margin-bottom:14px; border-radius:9px; background:var(--hover-bg); font-size:13px; color:var(--muted); }
.starter b { display:block; font-size:14px; color:var(--text); margin-bottom:4px; }
.note {
  margin: 2px 0 8px;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.7;
}
.btns {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin: 14px 0;
}
.btns button {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 8px 14px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--btn-bg);
  color: var(--text);
  cursor: pointer;
  font-size: 13px;
}
.btns button.primary {
  border-color: var(--accent);
  background: var(--accent);
  color: var(--on-accent);
}
.btns button:disabled {
  opacity: 0.6;
  cursor: default;
}
.progress {
  margin: 8px 0;
}
.bar {
  height: 6px;
  border-radius: 3px;
  background: var(--btn-bg);
  overflow: hidden;
}
.fill {
  height: 100%;
  background: var(--accent);
  transition: width 0.2s;
}
.progress small {
  color: var(--muted);
  font-size: 12px;
}
.msg {
  margin: 6px 0;
  font-size: 12px;
  line-height: 1.6;
}
.msg.ok {
  color: var(--success);
}
.msg.error {
  color: var(--danger);
}
.dicts {
  list-style: none;
  margin: 10px 0 0;
  padding: 0;
}
.dicts li {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 15px 0;
  border-bottom: 1px solid var(--border-soft);
}
.dicts li.off .info {
  opacity: 0.5;
}
.on {
  padding-top: 2px;
  cursor: pointer;
}
.info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.info b {
  font-size: 15px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.info small {
  color: var(--muted);
  font-size: 12px;
}
details {
  font-size: 12px;
  color: var(--muted);
}
details summary {
  cursor: pointer;
}
details p {
  margin: 4px 0;
  line-height: 1.6;
  word-break: break-all;
}
.url {
  opacity: 0.7;
}
.ops {
  display: flex;
  gap: 2px;
  flex: none;
}
.ops button {
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  border: 1px solid var(--border);
  border-radius: 5px;
  background: var(--btn-bg);
  color: var(--text);
  cursor: pointer;
  font-size: 12px;
  padding: 0;
}
.ops button:disabled {
  opacity: 0.3;
  cursor: default;
}
.ops .del:hover {
  color: var(--danger);
}
.empty {
  margin: 12px 0;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.8;
}

</style>
