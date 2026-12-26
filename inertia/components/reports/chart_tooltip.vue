<script setup lang="ts">
/** The floating box of a chart. The same figures are in the page's tables. */
defineProps<{
  x: number
  y: number
  flip: boolean
  title: string
  rows: { label: string; value: string; color?: string }[]
}>()
</script>

<template>
  <div
    aria-hidden="true"
    class="bg-popover text-popover-foreground pointer-events-none absolute z-10 grid w-max max-w-44 gap-1 rounded-lg border px-2.5 py-2 text-xs shadow-lg"
    :style="{
      left: `${x}px`,
      top: `${y}px`,
      transform: `translate(${flip ? 'calc(-100% - 12px)' : '12px'}, -50%)`,
    }"
  >
    <p class="font-medium wrap-anywhere">{{ title }}</p>
    <p v-for="row in rows" :key="row.label" class="grid">
      <span class="text-muted-foreground flex items-center gap-1.5">
        <span v-if="row.color" class="h-0.5 w-3" :style="{ backgroundColor: row.color }" />
        {{ row.label }}
      </span>
      <span class="font-semibold tabular-nums">{{ row.value }}</span>
    </p>
  </div>
</template>
