<script setup lang="ts">
/** What only the operator knows: its value, or a mark that nobody can miss */
defineProps<{ detail: { label: string; value: string | null } }>()
</script>

<template>
  <template v-if="detail.value?.trim()">{{ detail.value }}</template>
  <mark
    v-else
    class="rounded-sm bg-amber-200 px-1 text-amber-950 dark:bg-amber-400/25 dark:text-amber-100"
    >[to be filled in: {{ detail.label }}]</mark
  >
</template>
