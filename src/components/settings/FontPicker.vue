<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { JA_FONTS, ZH_FONTS, customName, customValue, isCustom, type FontKind } from '../../lib/fonts'

/**
 * 字体选择：一组常见字体的预设，加一个“自定义”，可以填本机已安装的任意字体名。
 */
const props = defineProps<{ modelValue: string; kind: FontKind; label: string }>()
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

const presets = computed(() => (props.kind === 'ja' ? JA_FONTS : ZH_FONTS))
const CUSTOM = '__custom__'

const custom = ref(customName(props.modelValue))
const selected = computed(() => (isCustom(props.modelValue) ? CUSTOM : props.modelValue))

watch(
  () => props.modelValue,
  (v) => {
    if (isCustom(v)) custom.value = customName(v)
  },
)

function onSelect(e: Event) {
  const v = (e.target as HTMLSelectElement).value
  emit('update:modelValue', v === CUSTOM ? customValue(custom.value || '') : v)
}

function onCustomInput(e: Event) {
  custom.value = (e.target as HTMLInputElement).value
  emit('update:modelValue', customValue(custom.value))
}

</script>

<template>
  <div class="picker">
    <span class="label">{{ label }}</span>
    <select :aria-label="label" :value="selected" @change="onSelect">
      <option v-for="p in presets" :key="p.id" :value="p.id">{{ p.label }}</option>
      <option :value="CUSTOM">自定义字体名…</option>
    </select>
    <input
      v-if="selected === CUSTOM"
      class="custom"
      type="text"
      :value="custom"
      :aria-label="'自定义' + label"
      placeholder="输入本机已安装的字体名"
      @input="onCustomInput"
    />
  </div>
</template>

<style scoped>
.picker {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 6px 0 10px;
}
.label {
  color: var(--muted);
  font-size: 12px;
}
select,
.custom {
  width: 100%;
  padding: 5px 7px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--btn-bg);
  color: var(--text);
  font-size: 12px;
}
</style>
