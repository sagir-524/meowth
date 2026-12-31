<script setup lang="ts">
/** How much of a loan is paid back, and its details */
import { computed } from 'vue'
import type { Data } from '@generated/data'
import { formerLabel } from '~/lib/entries'
import { outstandingLabel, repaidShare } from '~/lib/loans'
import { longDate } from '~/lib/scheduled'
import Money from '~/components/money.vue'
import LoanStatus from '~/components/loans/loan_status.vue'
import { Card, CardContent } from '~/components/ui/card'

const props = defineProps<{ loan: Data.Loan; today: string }>()

const figures = computed(() => [
  { label: 'Amount', paisa: props.loan.amount },
  { label: 'Repaid', paisa: props.loan.repaid },
  { label: outstandingLabel(props.loan.direction), paisa: props.loan.outstanding },
])
</script>

<template>
  <Card class="gap-4 py-4">
    <CardContent class="grid gap-3 px-4">
      <dl class="grid gap-3 sm:grid-cols-3">
        <div v-for="figure in figures" :key="figure.label" class="min-w-0">
          <dt class="text-muted-foreground text-sm">{{ figure.label }}</dt>
          <dd class="text-lg font-semibold wrap-anywhere">
            <Money :paisa="figure.paisa" class="whitespace-normal" />
          </dd>
        </div>
      </dl>
      <div class="bg-muted h-2 overflow-hidden rounded-full" aria-hidden="true">
        <div class="bg-primary h-full rounded-full" :style="{ width: repaidShare(loan) }" />
      </div>
      <p class="text-sm font-medium">
        <LoanStatus :loan="loan" :today="today" />
      </p>
    </CardContent>
    <CardContent class="border-t px-4 pt-4">
      <dl class="grid gap-2 text-sm">
        <div class="flex flex-wrap justify-between gap-x-4">
          <dt class="text-muted-foreground">Date</dt>
          <dd>{{ longDate(loan.date) }}</dd>
        </div>
        <div class="flex flex-wrap justify-between gap-x-4">
          <dt class="text-muted-foreground">Due date</dt>
          <dd>{{ loan.dueOn ? longDate(loan.dueOn) : 'None' }}</dd>
        </div>
        <div v-if="!loan.own" class="flex flex-wrap justify-between gap-x-4">
          <dt class="text-muted-foreground">Added by</dt>
          <dd class="min-w-0 wrap-anywhere">
            {{ formerLabel(loan.createdBy, loan.createdByFormer) }}
          </dd>
        </div>
        <div v-if="loan.note" class="grid gap-0.5">
          <dt class="text-muted-foreground">Note</dt>
          <dd class="wrap-anywhere">{{ loan.note }}</dd>
        </div>
      </dl>
      <p v-if="loan.predatesApp" class="bg-muted mt-3 rounded-md px-3 py-2 text-sm">
        This loan is from before the app. The amount is what was still owed, and the accounts'
        opening balances already include it.
      </p>
    </CardContent>
  </Card>
</template>
