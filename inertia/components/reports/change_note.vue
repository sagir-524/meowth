<script setup lang="ts">
/**
 * How an amount differs from the month before, in words and an arrow. It has no
 * colour: whether "up" is good depends on what the amount is.
 */
import { computed } from 'vue'
import { ArrowDown, ArrowUp, Minus } from '@lucide/vue'
// eslint-disable-next-line @adonisjs/no-backend-import-in-frontend
import { percentChange } from '#services/money'
import { taka } from '~/lib/money'

const props = defineProps<{
  change: { current: number; previous: number; change: number }
  /** Leave out the percentage, which means little for a figure that can be negative */
  plain?: boolean
}>()

const text = computed(() => {
  const { current, previous, change } = props.change
  if (change === 0) return 'No change'

  const words = `${change > 0 ? 'Up' : 'Down'} ${taka(Math.abs(change))}`
  if (props.plain) return words

  const percent = percentChange(current, previous)
  if (percent === null) return words
  return `${words} (${percent < 1 ? 'under 1' : percent}%)`
})
const icon = computed(() =>
  props.change.change > 0 ? ArrowUp : props.change.change < 0 ? ArrowDown : Minus
)
</script>

<template>
  <span class="inline-flex items-start gap-1">
    <component :is="icon" class="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
    <span>{{ text }}</span>
  </span>
</template>
