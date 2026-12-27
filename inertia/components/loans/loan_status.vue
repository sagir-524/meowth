<script setup lang="ts">
/** Whether a loan is settled or when it is due, by icon and words */
import { CircleCheck, TriangleAlert } from '@lucide/vue'
import type { Data } from '@generated/data'
import { isOverdue } from '~/lib/loans'
import { dueText } from '~/lib/scheduled'

defineProps<{ loan: Data.Loan; today: string }>()
</script>

<template>
  <span v-if="loan.settled" class="inline-flex items-center gap-1.5">
    <CircleCheck class="size-4 shrink-0" aria-hidden="true" />
    Settled
  </span>
  <span
    v-else-if="isOverdue(loan, today)"
    class="text-destructive inline-flex items-center gap-1.5"
  >
    <TriangleAlert class="size-4 shrink-0" aria-hidden="true" />
    {{ dueText(loan.dueOn!, today) }}
  </span>
  <span v-else>{{ loan.dueOn ? dueText(loan.dueOn, today) : 'No due date' }}</span>
</template>
