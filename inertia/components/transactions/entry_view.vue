<script setup lang="ts">
/**
 * All of an entry that the person can see but not change, with its files. A repayment
 * of a loan that nobody can open any more can be deleted here.
 */
import { computed } from 'vue'
import { router } from '@inertiajs/vue3'
import type { Data } from '@generated/data'
import { urlFor } from '~/client'
import { useConfirm } from '~/composables/use_confirm'
import { useAccountNames, usePersonalLabel } from '~/lib/accounts'
import { archivedLabel, categoryLabel, formerLabel } from '~/lib/entries'
import { longDate } from '~/lib/scheduled'
import Money from '~/components/money.vue'
import AttachmentLinks from '~/components/transactions/attachment_links.vue'
import ConfirmAction from '~/components/confirm_action.vue'
import { Button } from '~/components/ui/button'

const props = defineProps<{ entry: Data.Transaction }>()
const emit = defineEmits<{ done: [] }>()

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
    { label: 'Type', value: type === 'loan' ? 'Loan repayment' : types[type] },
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

const { confirmOpen, busy: deleting, confirm, visit } = useConfirm()

function remove() {
  if (deleting.value) return

  router.delete(
    urlFor('transactions.destroy', { id: props.entry.id }),
    visit({
      preserveScroll: true,
      preserveState: true,
      // A refusal comes back as a toast
      onSuccess: () => emit('done'),
      // Deleted by somebody else meanwhile, so the list is out of date
      onHttpException: (response) => {
        if (response.status !== 404) return
        emit('done')
        router.reload()
        return false
      },
    })
  )
}
</script>

<template>
  <div class="grid min-w-0 gap-4">
    <p class="bg-muted rounded-md px-3 py-2 text-sm wrap-anywhere">
      <template v-if="entry.canOnlyDelete">
        This is a repayment of a loan that nobody can open any more. You cannot change it, but if it
        is wrong, you can delete it.
      </template>
      <template v-else-if="onFormerAccount">
        This entry cannot be changed, because it is on an account of a former member.
      </template>
      <template v-else>
        You cannot change this entry, because you cannot add expenses to
        {{ inCharge.type ? `"${inCharge.name}"` : 'a private account' }}.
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

    <AttachmentLinks :files="entry.attachments" />

    <template v-if="entry.canOnlyDelete">
      <Button
        type="button"
        variant="outline"
        class="text-destructive h-11 justify-self-start md:h-9"
        :disabled="deleting"
        @click="confirm()"
      >
        Delete
      </Button>
      <ConfirmAction
        v-model:open="confirmOpen"
        title="Delete this repayment?"
        action="Delete"
        :busy="deleting"
        @confirm="remove"
        ><template #points>
          <li>The balance of "{{ inCharge.name }}" changes.</li>
          <li v-if="entry.attachments.length">Its files are deleted too.</li>
          <li>This cannot be undone.</li>
        </template></ConfirmAction
      >
    </template>
  </div>
</template>
