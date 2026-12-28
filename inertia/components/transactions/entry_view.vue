<script setup lang="ts">
/** All of an entry that the person can see but not change, with its files */
import { computed } from 'vue'
import { Paperclip } from '@lucide/vue'
import type { Data } from '@generated/data'
import { urlFor } from '~/client'
import { useAccountNames, usePersonalLabel } from '~/lib/accounts'
import { archivedLabel, categoryLabel, formerLabel } from '~/lib/entries'
import { longDate } from '~/lib/scheduled'
import Money from '~/components/money.vue'

const props = defineProps<{ entry: Data.Transaction }>()

const { accountName } = useAccountNames()

const personalLabel = usePersonalLabel()

const types = { expense: 'Expense', income: 'Income', transfer: 'Transfer', loan: 'Loan' }

/** The account that "Add expenses" is needed on: the money leaves it, or else arrives */
const inCharge = computed(() => (props.entry.fromAccount ?? props.entry.toAccount)!)

/** An entry on an account of someone who has left cannot be changed by anyone here */
const onFormerAccount = computed(() =>
  [props.entry.fromAccount, props.entry.toAccount].some((account) => account?.former)
)

const details = computed(() => {
  const { type, category, fromAccount, toAccount, date, note, personalFor } = props.entry
  const { createdBy, createdByFormer } = props.entry

  return [
    { label: 'Type', value: types[type] },
    category && {
      label: 'Category',
      value: archivedLabel(categoryLabel(category), category.archived),
    },
    fromAccount && {
      label: type === 'expense' ? 'Paid from' : 'From',
      value: accountName(fromAccount),
    },
    toAccount && { label: type === 'income' ? 'Received in' : 'To', value: accountName(toAccount) },
    personalFor && { label: 'Cost for', value: personalLabel(personalFor)! },
    { label: 'Date', value: longDate(date) },
    note ? { label: 'Note', value: note } : null,
    { label: 'Entered by', value: formerLabel(createdBy, createdByFormer) },
  ].filter((row) => row !== null)
})
</script>

<template>
  <div class="grid min-w-0 gap-4">
    <p class="bg-muted rounded-md px-3 py-2 text-sm wrap-anywhere">
      <template v-if="onFormerAccount">
        This entry cannot be changed, because it is on an account of a former member.
      </template>
      <template v-else>
        You cannot change this entry, because you cannot add expenses to "{{ inCharge.name }}".
      </template>
    </p>

    <p class="text-2xl font-semibold wrap-anywhere">
      <Money :paisa="entry.amount" class="whitespace-normal" />
    </p>

    <dl class="grid gap-2 text-sm">
      <div v-for="row in details" :key="row.label" class="flex flex-wrap justify-between gap-x-4">
        <dt class="text-muted-foreground">{{ row.label }}</dt>
        <dd class="min-w-0 wrap-anywhere">{{ row.value }}</dd>
      </div>
    </dl>

    <ul v-if="entry.attachments.length" aria-label="Attachments" class="grid min-w-0">
      <li v-for="file in entry.attachments" :key="file.id" class="min-w-0">
        <a
          :href="urlFor('attachments.show', { id: file.id })"
          target="_blank"
          rel="noopener"
          class="focus-visible:ring-ring flex min-h-11 max-w-full items-center gap-2 rounded-sm text-sm outline-none focus-visible:ring-[3px] md:min-h-8"
        >
          <Paperclip class="size-4 shrink-0" aria-hidden="true" />
          <span class="min-w-0 underline underline-offset-4 wrap-anywhere">{{ file.name }}</span>
          <span class="sr-only">Opens in a new tab</span>
        </a>
      </li>
    </ul>
  </div>
</template>
