<script setup lang="ts">
/**
 * Scheduled costs and card bills that are to be paid. The slot holds what can
 * be done about a row.
 */
import { CreditCard, TriangleAlert } from '@lucide/vue'
import { useAccountNames, usePersonalLabel } from '~/lib/accounts'
import Money from '~/components/money.vue'
import { dueText, longDate, type UpcomingRow } from '~/lib/scheduled'
import { taka } from '~/lib/money'

const props = defineProps<{ rows: UpcomingRow[]; today: string }>()
defineSlots<{ default?(props: { row: UpcomingRow }): unknown }>()

const { ownerOf } = useAccountNames()
const personalLabel = usePersonalLabel()

const isOverdue = (row: UpcomingRow) =>
  row.kind === 'card' ? row.overdueSince !== null : row.dueOn < props.today

/** A card whose bill and missed date differ says both */
function status(row: UpcomingRow) {
  if (row.kind === 'card' && row.overdueSince === row.dueOn) {
    return dueText(row.overdueSince, props.today)
  }
  const due = dueText(row.dueOn, props.today)
  if (row.kind === 'cost' || !row.overdueSince) return due

  return `${due}. ${taka(row.overdueAmount)} of it is overdue since ${longDate(row.overdueSince)}`
}
</script>

<template>
  <ul class="divide-y">
    <li
      v-for="row in rows"
      :key="row.kind === 'cost' ? `cost-${row.itemId}-${row.dueOn}` : `card-${row.accountId}`"
      class="flex flex-col gap-2 px-4 py-3"
    >
      <div class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 class="min-w-0 font-medium wrap-anywhere">
          {{ row.name }}
          <span v-if="row.kind === 'card'" class="text-muted-foreground font-normal">
            card bill{{ ownerOf(row) ? ` · ${ownerOf(row)}` : '' }}
          </span>
        </h3>
        <Money :paisa="row.amount" class="ml-auto font-semibold" />
      </div>
      <p
        v-if="row.kind === 'cost' && row.personalFor"
        class="text-muted-foreground text-sm wrap-anywhere"
      >
        {{ personalLabel(row.personalFor) }}
      </p>
      <p
        class="flex items-start gap-1.5 text-sm"
        :class="isOverdue(row) ? 'text-destructive font-medium' : 'text-muted-foreground'"
      >
        <TriangleAlert v-if="isOverdue(row)" class="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <CreditCard
          v-else-if="row.kind === 'card'"
          class="mt-0.5 size-4 shrink-0"
          aria-hidden="true"
        />
        <span>
          {{ status(row) }}
          <template v-if="row.kind === 'card' && !row.final">
            · Statement not closed yet, so this can grow
          </template>
        </span>
      </p>
      <slot :row="row" />
    </li>
  </ul>
</template>
