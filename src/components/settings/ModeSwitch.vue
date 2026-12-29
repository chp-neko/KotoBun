<script setup lang="ts">
import type { DisplayMode } from '../../types'

/** 显示 / 模糊 / 隐藏 三选一的分段按钮 */
defineProps<{ modelValue: DisplayMode; label: string; hint?: string }>()
defineEmits<{ 'update:modelValue': [value: DisplayMode] }>()

const options: { value: DisplayMode; label: string }[] = [
  { value: 'show', label: '显示' },
  { value: 'blur', label: '模糊' },
  { value: 'hide', label: '隐藏' },
]
</script>

<template>
  <div class="row">
    <div class="name">
      <span>{{ label }}</span>
      <small v-if="hint">{{ hint }}</small>
    </div>
    <div class="seg" role="radiogroup" :aria-label="label">
      <button
        v-for="o in options"
        :key="o.value"
        role="radio"
        :aria-checked="modelValue === o.value"
        :class="{ on: modelValue === o.value }"
        @click="$emit('update:modelValue', o.value)"
      >
        {{ o.label }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 7px 0;
}
.name {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.name small {
  color: var(--muted);
  font-size: 11px;
  margin-top: 2px;
}
.seg {
  display: inline-flex;
  flex: none;
  border: 1px solid var(--border);
  border-radius: 7px;
  overflow: hidden;
}
.seg button {
  padding: 4px 11px;
  border: none;
  background: var(--btn-bg);
  color: var(--text);
  cursor: pointer;
  font-size: 12px;
}
.seg button + button {
  border-left: 1px solid var(--border);
}
.seg button.on {
  background: var(--accent);
  color: var(--on-accent);
}
</style>
