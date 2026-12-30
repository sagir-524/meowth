<script setup lang="ts">
/**
 * Adds or changes a loan and the entry for when the money changed hands. The
 * field names are those of the loan service, so that its errors show next to
 * the right field.
 */
import { computed, watch } from 'vue'
import { useForm, usePage } from '@inertiajs/vue3'
import type { Data } from '@generated/data'
import { urlFor } from '~/client'
import { usableAccounts } from '~/lib/accounts'
import { formatTaka } from '~/lib/money'
import DatePicker from '~/components/date_picker.vue'
import FormField from '~/components/form_field.vue'
import MoneyInput from '~/components/money_input.vue'
import AccountSelect from '~/components/transactions/account_select.vue'
import AttachmentField from '~/components/transactions/attachment_field.vue'
import { Button } from '~/components/ui/button'
import { Checkbox } from '~/components/ui/checkbox'
import { Input } from '~/components/ui/input'
import { Label } from '~/components/ui/label'

const props = withDefaults(
  defineProps<{
    loan?: Data.Loan
    /** The loan's opening entry, which one from before the app does not have */
    opening?: Data.Transaction
    /** Whether the amount, date, direction, account and files can be changed */
    money?: boolean
  }>(),
  { loan: undefined, opening: undefined, money: true }
)
const emit = defineEmits<{ saved: [] }>()

const page = usePage<Data.SharedProps>()
const options = computed(() => page.props.entryForm!)

const loan = props.loan
const opening = props.opening
const used = opening?.fromAccount ?? opening?.toAccount
const hasRepayments = loan !== undefined && loan.repaid > 0

const form = useForm({
  direction: (loan?.direction ?? 'lent') as Data.Loan['direction'],
  person: loan?.person ?? '',
  amount: loan ? formatTaka(loan.amount) : '',
  date: loan?.date ?? options.value.today,
  dueOn: loan?.dueOn ?? '',
  note: loan?.note ?? '',
  accountId: String(used?.id ?? options.value.ownCashAccountId ?? ''),
  predatesApp: loan?.predatesApp ?? false,
  attachments: [] as File[],
  removeAttachmentIds: [] as number[],
})
/** "loan" is an error about the loan as a whole */
const errors = computed(() => form.errors as Partial<Record<string, string>>)

watch(
  () => form.predatesApp,
  () => form.clearErrors()
)
watch(
  () => [form.attachments, form.removeAttachmentIds],
  () => form.clearErrors('attachments')
)
watch(
  () => options.value.today,
  (now, before) => {
    // A date that cannot be changed stays as it was saved
    if (props.money && form.date === before) form.date = now
  }
)

/** Those the person can add expenses to, and the one that this loan already uses */
const accounts = computed(() =>
  usableAccounts(
    [...options.value.accounts, ...(used?.archived ? [{ ...used, canSpend: false }] : [])],
    used?.id,
    form.accountId
  )
)

/**
 * A loan that was deleted or hidden while the form was open answers with a 404
 * page, which would replace the form and lose what was typed
 */
function keepOpen(response: { status: number }) {
  if (response.status !== 404) return
  form.clearErrors()
  form.setError(
    'loan' as 'amount',
    'This loan is no longer there, or you can no longer see it. Nothing was saved.'
  )
  return false
}

function save() {
  if (form.processing) return

  form.transform(({ accountId, attachments, removeAttachmentIds, ...data }) => ({
    ...data,
    dueOn: data.dueOn || null,
    // Files make Inertia send the form as multipart, so they are only there
    // when there are some
    ...(data.predatesApp
      ? {}
      : {
          accountId: accountId || null,
          ...(attachments.length ? { attachments } : {}),
          ...(removeAttachmentIds.length ? { removeAttachmentIds } : {}),
        }),
  }))
  const visit = {
    preserveScroll: true,
    onSuccess: () => emit('saved'),
    onHttpException: keepOpen,
  }

  if (loan) form.put(urlFor('loans.update', { id: loan.id }), visit)
  else form.post(urlFor('loans.store'), visit)
}

const directions = [
  { value: 'lent', label: 'We lent' },
  { value: 'borrowed', label: 'We borrowed' },
] as const

const segment =
  'peer-checked:bg-background peer-checked:text-foreground peer-checked:font-semibold peer-checked:shadow-sm peer-focus-visible:ring-ring text-muted-foreground flex min-h-11 cursor-pointer items-center justify-center rounded-md text-sm peer-focus-visible:ring-[3px] peer-disabled:cursor-default peer-disabled:opacity-60 md:min-h-8'
</script>

<template>
  <form class="grid gap-4" novalidate @submit.prevent="save">
    <p v-if="errors.loan" role="alert" class="text-destructive text-sm">{{ errors.loan }}</p>

    <p v-if="!money" id="loan-money-hint" class="bg-muted rounded-md px-3 py-2 text-sm">
      Changing the amount, date, direction, account or files needs Add expenses on the loan's
      account.
    </p>

    <fieldset
      class="grid min-w-0 gap-2"
      :disabled="hasRepayments || !money"
      :aria-describedby="
        !money ? 'loan-money-hint' : hasRepayments ? 'loan-direction-hint' : undefined
      "
    >
      <legend class="sr-only">Lent or borrowed</legend>
      <div class="bg-muted grid grid-cols-2 gap-1 rounded-lg p-1">
        <label v-for="option in directions" :key="option.value">
          <input
            v-model="form.direction"
            type="radio"
            name="direction"
            :value="option.value"
            class="peer sr-only"
          />
          <span :class="segment">{{ option.label }}</span>
        </label>
      </div>
      <p
        v-if="hasRepayments && money"
        id="loan-direction-hint"
        class="text-muted-foreground text-sm"
      >
        There are repayments, so lent and borrowed cannot be swapped.
      </p>
      <p v-if="errors.direction" role="alert" class="text-destructive text-sm">
        {{ errors.direction }}
      </p>
    </fieldset>

    <div v-if="!loan" class="flex min-h-11 items-center gap-2 md:min-h-6">
      <Checkbox id="loan-predates" v-model="form.predatesApp" />
      <Label for="loan-predates" class="min-h-11 flex-1 leading-snug md:min-h-6">
        This loan is from before I used the app
      </Label>
    </div>
    <p v-if="form.predatesApp" class="bg-muted rounded-md px-3 py-2 text-sm" role="status">
      {{ loan ? 'This loan is from before the app. ' : '' }}Account balances don't change now,
      because the opening balances already include this money.
    </p>

    <FormField
      id="loan-person"
      v-slot="{ attrs }"
      :label="form.direction === 'lent' ? 'Lent to' : 'Borrowed from'"
      :error="errors.person"
    >
      <Input
        v-bind="attrs"
        v-model="form.person"
        maxlength="100"
        autocomplete="off"
        class="h-11 md:h-9"
      />
    </FormField>
    <FormField
      id="loan-amount"
      v-slot="{ attrs }"
      :label="form.predatesApp && !loan ? 'Still owed' : 'Amount'"
      :hint="
        form.predatesApp ? 'What was still owed, before any repayments you record here.' : undefined
      "
      :error="errors.amount"
    >
      <MoneyInput
        v-bind="attrs"
        v-model="form.amount"
        :disabled="!money"
        class="text-lg font-semibold"
      />
    </FormField>
    <FormField id="loan-date" v-slot="{ attrs }" label="Date of the loan" :error="errors.date">
      <DatePicker
        v-bind="attrs"
        v-model="form.date"
        :today="options.today"
        :max="options.today"
        :disabled="!money"
      />
    </FormField>
    <FormField id="loan-due" v-slot="{ attrs }" label="Due date (optional)" :error="errors.dueOn">
      <DatePicker
        v-bind="attrs"
        v-model="form.dueOn"
        :today="options.today"
        :min="form.date"
        clearable
      />
    </FormField>
    <FormField
      v-if="!form.predatesApp"
      id="loan-account"
      v-slot="{ attrs }"
      :label="form.direction === 'lent' ? 'Paid from' : 'Received in'"
      :error="errors.accountId"
    >
      <AccountSelect
        v-bind="attrs"
        v-model="form.accountId"
        :accounts="accounts"
        :disabled="!money"
      />
    </FormField>
    <FormField id="loan-note" v-slot="{ attrs }" label="Note (optional)" :error="errors.note">
      <Input
        v-bind="attrs"
        v-model="form.note"
        maxlength="500"
        autocomplete="off"
        class="h-11 md:h-9"
      />
    </FormField>

    <AttachmentField
      v-if="!form.predatesApp && money"
      v-model:files="form.attachments"
      v-model:removed="form.removeAttachmentIds"
      :existing="opening?.attachments ?? []"
      :error="errors.attachments"
      :progress="
        form.processing && form.attachments.length ? (form.progress?.percentage ?? 0) : undefined
      "
    />
    <p v-else-if="errors.attachments" role="alert" class="text-destructive text-sm">
      {{ errors.attachments }}
    </p>

    <p class="text-muted-foreground text-sm">A loan is not counted as income or spending.</p>

    <Button type="submit" class="h-11 w-full md:h-9" :disabled="form.processing">
      {{ form.processing ? 'Saving…' : 'Save' }}
    </Button>
  </form>
</template>
