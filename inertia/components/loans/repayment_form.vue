<script setup lang="ts">
/** Adds or changes money paid back on a loan */
import { computed, watch } from 'vue'
import { useForm, usePage } from '@inertiajs/vue3'
import type { Data } from '@generated/data'
import { urlFor } from '~/client'
import { usableAccounts } from '~/lib/accounts'
import { formatTaka, taka } from '~/lib/money'
import DatePicker from '~/components/date_picker.vue'
import FormField from '~/components/form_field.vue'
import MoneyInput from '~/components/money_input.vue'
import AccountSelect from '~/components/transactions/account_select.vue'
import AttachmentField from '~/components/transactions/attachment_field.vue'
import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'

const props = defineProps<{
  loan: Data.Loan
  entry?: Data.Transaction
  /** The most this repayment can be, from the server */
  room: number
}>()
const emit = defineEmits<{ saved: [] }>()

const page = usePage<Data.SharedProps>()
const options = computed(() => page.props.entryForm!)

const entry = props.entry
const used = entry?.fromAccount ?? entry?.toAccount

const form = useForm({
  amount: entry ? formatTaka(entry.amount) : '',
  date: entry?.date ?? options.value.today,
  accountId: String(used?.id ?? options.value.ownCashAccountId ?? ''),
  note: entry?.note ?? '',
  attachments: [] as File[],
  removeAttachmentIds: [] as number[],
})
/** "loan" and "repayment" are errors about the thing itself */
const errors = computed(() => form.errors as Partial<Record<string, string>>)

watch(
  () => [form.attachments, form.removeAttachmentIds],
  () => form.clearErrors('attachments')
)
watch(
  () => options.value.today,
  (now, before) => {
    if (form.date === before) form.date = now
  }
)

const accounts = computed(() =>
  usableAccounts(
    [...options.value.accounts, ...(used?.archived ? [{ ...used, canSpend: false }] : [])],
    used?.id,
    form.accountId
  )
)

function fillIn() {
  form.amount = formatTaka(props.room)
  form.clearErrors('amount')
}

/**
 * A loan that was deleted or hidden while the form was open answers with a 404
 * page, which would replace the form and lose what was typed
 */
function keepOpen(response: { status: number }) {
  if (response.status !== 404) return
  form.clearErrors()
  form.setError(
    'repayment' as 'amount',
    'This loan is no longer there, or you can no longer see it. Nothing was saved.'
  )
  return false
}

function save() {
  if (form.processing) return

  form.transform(({ attachments, removeAttachmentIds, ...data }) => ({
    ...data,
    accountId: data.accountId || null,
    ...(attachments.length ? { attachments } : {}),
    ...(removeAttachmentIds.length ? { removeAttachmentIds } : {}),
  }))
  const visit = {
    preserveScroll: true,
    onSuccess: () => emit('saved'),
    onHttpException: keepOpen,
  }
  const id = props.loan.id

  if (entry) form.put(urlFor('loans.update_repayment', { id, entryId: entry.id }), visit)
  else form.post(urlFor('loans.store_repayment', { id }), visit)
}
</script>

<template>
  <form class="grid gap-4" novalidate @submit.prevent="save">
    <p v-if="errors.loan || errors.repayment" role="alert" class="text-destructive text-sm">
      {{ errors.loan || errors.repayment }}
    </p>
    <p class="text-muted-foreground text-sm">
      A repayment is not counted as income or spending.
      <template v-if="loan.predatesApp">
        This loan is from before the app, so record only repayments made since the accounts' opening
        balances were entered. Earlier ones would count twice.
      </template>
    </p>

    <div class="grid gap-2">
      <FormField id="repayment-amount" v-slot="{ attrs }" label="Amount" :error="errors.amount">
        <MoneyInput v-bind="attrs" v-model="form.amount" class="text-lg font-semibold" />
      </FormField>
      <Button
        type="button"
        variant="outline"
        class="h-auto min-h-11 justify-self-start wrap-anywhere whitespace-normal md:min-h-9"
        @click="fillIn"
      >
        Fill in the full {{ taka(room) }}
      </Button>
    </div>
    <FormField id="repayment-date" v-slot="{ attrs }" label="Date" :error="errors.date">
      <DatePicker
        v-bind="attrs"
        v-model="form.date"
        :today="options.today"
        :min="loan.date"
        :max="options.today"
      />
    </FormField>
    <FormField
      id="repayment-account"
      v-slot="{ attrs }"
      :label="loan.direction === 'lent' ? 'Received in' : 'Paid from'"
      :error="errors.accountId"
    >
      <AccountSelect v-bind="attrs" v-model="form.accountId" :accounts="accounts" />
    </FormField>
    <FormField id="repayment-note" v-slot="{ attrs }" label="Note (optional)" :error="errors.note">
      <Input
        v-bind="attrs"
        v-model="form.note"
        maxlength="500"
        autocomplete="off"
        class="h-11 md:h-9"
      />
    </FormField>

    <AttachmentField
      v-model:files="form.attachments"
      v-model:removed="form.removeAttachmentIds"
      :existing="entry?.attachments ?? []"
      :error="errors.attachments"
      :progress="
        form.processing && form.attachments.length ? (form.progress?.percentage ?? 0) : undefined
      "
    />

    <Button type="submit" class="h-11 w-full md:h-9" :disabled="form.processing">
      {{ form.processing ? 'Saving…' : 'Save' }}
    </Button>
  </form>
</template>
