<script setup lang="ts">
/**
 * An entry of another household on the account of the list. It is there because it is
 * part of the balance. Nothing more is known about it, so it opens nothing.
 */
import { computed } from 'vue'
import { ArrowDownLeft, ArrowUpRight } from '@lucide/vue'
import type { OtherEntry } from '~/lib/entries'
import { taka } from '~/lib/money'

const props = defineProps<{ entry: OtherEntry }>()

const kind = computed(() =>
  props.entry.direction === 'in'
    ? { label: 'Money in', icon: ArrowDownLeft, sign: '+' }
    : { label: 'Money out', icon: ArrowUpRight, sign: '−' }
)
</script>

<template>
  <li class="flex min-h-14 items-start gap-3 px-3 py-3 sm:px-4">
    <span class="bg-muted flex size-8 shrink-0 items-center justify-center rounded-full">
      <component :is="kind.icon" class="size-4" aria-hidden="true" />
    </span>
    <span class="grid min-w-0 flex-1 gap-0.5">
      <span class="font-medium">Other household</span>
      <span class="text-muted-foreground text-sm wrap-anywhere">
        {{ kind.label }}<template v-if="entry.household"> · {{ entry.household }}</template>
      </span>
    </span>
    <span class="text-muted-foreground shrink-0 font-semibold whitespace-nowrap tabular-nums">
      {{ kind.sign }}{{ taka(entry.amount) }}
    </span>
  </li>
</template>
