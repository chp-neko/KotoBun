<script setup lang="ts">
import { onMounted, ref } from 'vue'
import BrandMark from '../components/BrandMark.vue'
import { api } from '../lib/desktop'
import type { AppInfo } from '../../electron/shared/ipc'

const info = ref<AppInfo | null>(null)
onMounted(async () => {
  if (api) info.value = await api.app.info().catch(() => null)
})
</script>

<template>
  <div class="page">
    <BrandMark full />
    <p v-if="info" class="ver">版本 {{ info.version }} · Electron {{ info.electron }} · Chromium {{ info.chrome }}</p>
    <p class="note">可选用 KotoBun 日中入门词典，也可导入自己的词典。入门词典仅收录部分日常用词，释义供学习参考。</p>
  </div>
</template>

<style scoped>
.page {
  padding: 0 0 18px 28px;
  line-height: 1.8;
}
.brand { margin: 4px 0 16px; }
.ver,
.note {
  color: var(--muted);
  font-size: 13px;
  margin: 0 0 8px;
}
</style>
