<script setup lang="ts">
/** Records the expense for one due date of a scheduled cost */
import { computed, watch } from 'vue'
import { useForm, usePage } from '@inertiajs/vue3'
import type { Data } from '@generated/data'
import { urlFor } from '~/client'
import { formatTaka } from '~/lib/money'
import { usableAccounts, usePersonalLabel } from '~/lib/accounts'
import { longDate } from '~/lib/scheduled'
import FormField from '~/components/form_field.vue'
import MoneyInput from '~/components/money_input.vue'
import AccountSelect from '~/components/transactions/account_select.vue'
import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'

const props = defineProps<{ item: Data.ScheduledItem; dueOn: string }>()
const emit = defineEmits<{ saved: [] }>()

const page = usePage<Data.SharedProps>()
const options = computed(() => page.props.entryForm!)

const personalLabel = usePersonalLabel()
/** Who it is for, which is not asked again. A household of one need not be told its own. */
const forWhom = computed(
  () =>
    personalLabel(props.item.personalFor) ?? (options.value.people.length > 1 ? 'Household' : null)
)

/** The usual account if the person can pay from it, otherwise their own cash */
const usual = usableAccounts(options.value.accounts).find(
  (account) => account.id === props.item.account?.id
)
const form = useForm({
  amount: formatTaka(props.item.amount),
  date: options.value.today,
  fromAccountId: String(usual?.id ?? options.value.ownCashAccountId ?? ''),
})
/** With the chosen one, should the right to it be taken away while the form is open */
const accounts = computed(() => usableAccounts(options.value.accounts, form.fromAccountId))
const errors = computed(() => form.errors as Partial<Record<string, string>>)

watch(
  () => options.value.today,
  (now, before) => {
    if (form.date === before) form.date = now
  }
)

function pay() {
  if (form.processing) return

  form
    .transform((data) => ({ ...data, dueOn: props.dueOn }))
    .post(urlFor('scheduled.pay', { id: props.item.id }), {
      preserveScroll: true,
      onSuccess: () => emit('saved'),
    })
}
</script>

<template>
  <form class="grid gap-4" novalidate @submit.prevent="pay">
    <p
      v-if="errors.item || errors.dueOn || errors.personalForId"
      role="alert"
      class="text-destructive text-sm"
    >
      {{ errors.item || errors.dueOn || errors.personalForId }}
    </p>
    <p class="text-muted-foreground text-sm">
      This adds an expense for the date due on {{ longDate(dueOn) }}. To undo it, delete that
      expense in Transactions.
    </p>
    <p v-if="forWhom" class="text-sm wrap-anywhere">
      <span class="text-muted-foreground">Cost for:</span> {{ forWhom }}
    </p>

    <FormField id="pay-amount" v-slot="{ attrs }" label="Amount paid" :error="errors.amount">
      <MoneyInput v-bind="attrs" v-model="form.amount" class="text-lg font-semibold" />
    </FormField>
    <FormField id="pay-date" v-slot="{ attrs }" label="Date paid" :error="errors.date">
      <Input
        v-bind="attrs"
        v-model="form.date"
        type="date"
        :max="options.today"
        class="h-11 md:h-9"
      />
    </FormField>
    <FormField id="pay-account" v-slot="{ attrs }" label="Paid from" :error="errors.fromAccountId">
      <AccountSelect v-bind="attrs" v-model="form.fromAccountId" :accounts="accounts" />
    </FormField>

    <Button type="submit" class="h-11 w-full md:h-9" :disabled="form.processing">
      {{ form.processing ? 'Saving…' : 'Mark as paid' }}
    </Button>
  </form>
</template>
