<script setup lang="ts">
/**
 * One entry of the list. Tapping it opens it for changes, or its loan. A repayment of a
 * loan that is not theirs to see opens nothing, unless they can delete it.
 */
import { computed } from 'vue'
import { ArrowDownLeft, ArrowLeftRight, ArrowUpRight, HandCoins, Paperclip } from '@lucide/vue'
import { Link } from '@adonisjs/inertia/vue'
import type { Data } from '@generated/data'
import { urlFor } from '~/client'
import { useAccountNames, usePersonalLabel } from '~/lib/accounts'
import { archivedLabel, categoryLabel, formerLabel } from '~/lib/entries'
import { loanEntryTitle } from '~/lib/loans'
import { taka } from '~/lib/money'

const props = defineProps<{ entry: Data.Transaction }>()
const emit = defineEmits<{ edit: [] }>()

const kinds = {
  expense: { label: 'Expense', icon: ArrowUpRight, sign: '−', amount: '' },
  income: {
    label: 'Income',
    icon: ArrowDownLeft,
    sign: '+',
    amount: 'text-emerald-700 dark:text-emerald-400',
  },
  transfer: { label: 'Transfer', icon: ArrowLeftRight, sign: '', amount: 'text-muted-foreground' },
  loan: { label: 'Loan', icon: HandCoins, sign: '', amount: '' },
}

const isPrivateLoan = computed(() => props.entry.type === 'loan' && !props.entry.loan)
const isClosed = computed(() => isPrivateLoan.value && !props.entry.canOnlyDelete)
/** What the row is, and what belongs to that */
const row = computed(() => {
  if (props.entry.loan) {
    return { is: Link, attrs: { href: urlFor('loans.show', { id: props.entry.loan.id }) } }
  }
  return isClosed.value
    ? { is: 'div', attrs: {} }
    : { is: 'button', attrs: { type: 'button', onClick: () => emit('edit') } }
})

const kind = computed(() => kinds[props.entry.type])
const { accountName } = useAccountNames()
const name = (account: Data.Transaction['fromAccount']) => (account ? accountName(account) : '')

const personalLabel = usePersonalLabel()

const title = computed(() => {
  const { category, fromAccount, toAccount, loan } = props.entry
  if (loan) return loanEntryTitle(loan)
  // Whoever sees the money being lent also sees the loan
  if (isPrivateLoan.value) return 'Loan repayment'
  if (category) return archivedLabel(categoryLabel(category), category.archived)
  if (fromAccount && toAccount) return `${name(fromAccount)} → ${name(toAccount)}`
  return kind.value.label
})

const details = computed(() => {
  const { type, fromAccount, toAccount, createdBy, createdByFormer } = props.entry
  const account = type === 'transfer' ? 'Transfer' : name(fromAccount ?? toAccount)
  return `${account} · ${formerLabel(createdBy, createdByFormer)}`
})
</script>

<template>
  <li>
    <component
      :is="row.is"
      v-bind="row.attrs"
      :class="{ 'hover:bg-accent/50': !isClosed }"
      class="focus-visible:ring-ring flex min-h-14 w-full items-start gap-3 px-3 py-3 text-left outline-none focus-visible:ring-[3px] focus-visible:ring-inset sm:px-4"
    >
      <span class="bg-muted flex size-8 shrink-0 items-center justify-center rounded-full">
        <component :is="kind.icon" class="size-4" aria-hidden="true" />
      </span>
      <span class="grid min-w-0 flex-1 gap-0.5">
        <span class="sr-only">{{ kind.label }}:</span>
        <span class="font-medium wrap-anywhere">{{ title }}</span>
        <span class="text-muted-foreground text-sm wrap-anywhere">
          {{ details }}
          <span v-if="entry.attachments.length" class="ml-1 inline-flex items-center gap-0.5">
            <Paperclip class="size-3.5" aria-hidden="true" />
            <span aria-hidden="true">{{ entry.attachments.length }}</span>
            <span class="sr-only">
              , {{ entry.attachments.length }}
              {{ entry.attachments.length === 1 ? 'attachment' : 'attachments' }}
            </span>
          </span>
        </span>
        <span v-if="entry.personalFor" class="text-muted-foreground text-sm wrap-anywhere">
          {{ personalLabel(entry.personalFor) }}
        </span>
        <span v-if="entry.note" class="line-clamp-2 text-sm wrap-anywhere">{{ entry.note }}</span>
      </span>
      <span class="shrink-0 font-semibold whitespace-nowrap tabular-nums" :class="kind.amount">
        {{ kind.sign }}{{ taka(entry.amount) }}
      </span>
    </component>
  </li>
</template>
