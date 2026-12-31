<script setup lang="ts">
/** The entries of a loan, newest first: the money that changed hands and the repayments */
import type { Data } from '@generated/data'
import { useAccountNames } from '~/lib/accounts'
import { formerLabel } from '~/lib/entries'
import { taka } from '~/lib/money'
import { longDate } from '~/lib/scheduled'
import Money from '~/components/money.vue'
import AttachmentLinks from '~/components/transactions/attachment_links.vue'
import { Button } from '~/components/ui/button'
import { Card, CardContent } from '~/components/ui/card'

const props = defineProps<{ loan: Data.Loan; entries: Data.Transaction[] }>()
/** Both are about a repayment */
defineEmits<{ edit: [entry: Data.Transaction]; delete: [entry: Data.Transaction] }>()

function entryName(entry: Data.Transaction) {
  if (entry.loan?.part === 'repayment') return 'Repayment'
  return `Money ${props.loan.direction}`
}

const { accountName } = useAccountNames()

function accountText({ fromAccount, toAccount }: Data.Transaction) {
  const account = (fromAccount ?? toAccount)!
  const name = accountName(account)
  return fromAccount ? `Paid from ${name}` : `Received in ${name}`
}

const action = 'h-11 md:h-9'
</script>

<template>
  <section aria-labelledby="entries-heading">
    <h2 id="entries-heading" class="mb-2 font-semibold">History</h2>
    <Card v-if="entries.length === 0">
      <CardContent class="text-muted-foreground text-center text-sm">
        No repayments yet.
      </CardContent>
    </Card>
    <Card v-else class="py-0">
      <ul class="divide-y">
        <li v-for="entry in entries" :key="entry.id" class="grid gap-1.5 px-4 py-3">
          <div class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            <h3 class="font-medium">{{ entryName(entry) }}</h3>
            <Money
              :paisa="entry.amount"
              class="ml-auto min-w-0 font-semibold wrap-anywhere whitespace-normal"
            />
          </div>
          <p class="text-muted-foreground text-sm wrap-anywhere">
            {{ longDate(entry.date) }} · {{ accountText(entry) }} · entered by
            {{ formerLabel(entry.createdBy, entry.createdByFormer) }}
          </p>
          <p v-if="entry.note" class="text-sm wrap-anywhere">{{ entry.note }}</p>
          <AttachmentLinks :files="entry.attachments" />
          <div
            v-if="entry.loan?.part === 'repayment' && entry.canChange"
            class="flex justify-end gap-2"
          >
            <Button
              variant="outline"
              :class="action"
              :aria-label="`Edit repayment of ${taka(entry.amount)} on ${longDate(entry.date)}`"
              @click="$emit('edit', entry)"
            >
              Edit
            </Button>
            <Button
              variant="ghost"
              class="text-destructive hover:text-destructive"
              :class="action"
              :aria-label="`Delete repayment of ${taka(entry.amount)} on ${longDate(entry.date)}`"
              @click="$emit('delete', entry)"
            >
              Delete
            </Button>
          </div>
        </li>
      </ul>
    </Card>
  </section>
</template>
