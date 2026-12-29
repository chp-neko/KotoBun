<script setup lang="ts">
defineProps<{ full?: boolean }>()
</script>

<template>
  <div class="brand" :class="{ 'brand-full': full }">
    <img class="brand-icon" src="../assets/kotobun.svg" alt="" />
    <span>
      <span class="brand-name" role="img" aria-label="KotoBun"></span>
      <span v-if="full" class="brand-caption"><span lang="ja">ことぶん</span>｜语言学习工作台</span>
    </span>
  </div>
</template>
