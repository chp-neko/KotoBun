<script setup lang="ts">
import { BookOpen } from 'lucide-vue-next'
import { useDictionaries } from '../composables/useDictionaries'
const { state, starter, installStarter } = useDictionaries()
</script>

<template>
  <span v-if="!starter?.enabled" class="starter-action">
    <button type="button" class="starter-install" :disabled="state.busy" @click="installStarter">
      <BookOpen :size="15" aria-hidden="true" />
      {{ state.installing ? '正在准备…' : starter ? '启用入门词典' : '安装入门词典' }}
    </button>
    <span v-if="state.starterError" role="alert">{{ state.starterError }}</span>
  </span>
</template>

<style scoped>
.starter-action { display:inline-flex; align-items:center; gap:6px; flex-wrap:wrap; }
.starter-install {
  display:inline-flex; align-items:center; gap:7px; padding:8px 12px;
  font-size:13px; line-height:1.3; font-weight:600; border:0; border-radius:7px;
  color:var(--on-accent); background:var(--accent); cursor:pointer;
}
.starter-install:hover:enabled { filter:brightness(1.08); }
.starter-install:disabled { opacity:.6; cursor:wait; }
[role=alert] { color:var(--danger); font-size:13px; }
</style>
