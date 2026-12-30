<script setup lang="ts">
/**
 * Adds or changes a scheduled cost. The field names are those of the service,
 * so that its errors show next to the right field.
 */
import { computed, ref, watch } from 'vue'
import { Trash2 } from '@lucide/vue'
import { useForm, usePage } from '@inertiajs/vue3'
import type { Data } from '@generated/data'
import { urlFor } from '~/client'
import { formatTaka } from '~/lib/money'
import { usableAccounts } from '~/lib/accounts'
import { frequencies, type Frequency } from '~/lib/scheduled'
import DatePicker from '~/components/date_picker.vue'
import FormField from '~/components/form_field.vue'
import MoneyInput from '~/components/money_input.vue'
import AccountSelect from '~/components/transactions/account_select.vue'
import CategoryPicker from '~/components/transactions/category_picker.vue'
import CostFor from '~/components/transactions/cost_for.vue'
import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '~/components/ui/select'

const props = defineProps<{ item?: Data.ScheduledItem }>()
const emit = defineEmits<{ saved: []; remove: [] }>()

const page = usePage<Data.SharedProps>()
const options = computed(() => page.props.entryForm!)

const item = props.item
/** Not an account id, as the list cannot have an empty value */
const NONE = 0

/**
 * Those the person can add expenses to, and the one that this cost already has,
 * which it can keep
 */
const usable = computed(() =>
  usableAccounts(
    [
      ...options.value.accounts,
      ...(item?.account?.archived ? [{ ...item.account, canSpend: false }] : []),
    ],
    item?.account?.id,
    form.accountId
  )
)
const accounts = computed(() => [{ id: NONE, name: 'No usual account' }, ...usable.value])
const categories = computed(() => [
  ...options.value.categories.filter((category) => category.kind === 'expense'),
  ...(item?.category.archived ? [item.category] : []),
])

/** Whom the cost is for. Null is the household. */
const forWhom = ref(item?.personalFor ? String(item.personalFor.id) : null)

const form = useForm({
  name: item?.name ?? '',
  amount: item ? formatTaka(item.amount) : '',
  categoryId: item ? String(item.category.id) : '',
  accountId: String(item?.account?.id ?? NONE),
  frequency: (item?.frequency ?? 'monthly') as Frequency,
  nextDueOn: item ? (item.nextDueOn ?? '') : options.value.today,
  note: item?.note ?? '',
  personalForId: null as number | null,
})
const errors = computed(() => form.errors as Partial<Record<string, string>>)
watch(forWhom, () => form.clearErrors('personalForId'))

/** A one-off that was paid has no next date */
const paid = item !== undefined && item.nextDueOn === null

const repeats: Record<Frequency, string> = {
  once: 'It is due one time only.',
  weekly: 'It is due every week, on the same weekday as the date.',
  monthly:
    'It is due every month on the same day. A cost on the 31st falls on the last day of shorter months.',
  yearly: 'It is due every year on the same date. 29 February falls on 28 February in other years.',
}

function save() {
  if (form.processing) return

  form.transform((data) => ({
    ...data,
    accountId: data.accountId === String(NONE) ? null : data.accountId,
    nextDueOn: data.nextDueOn || null,
    // Zero is refused: "Personal" without a person must not become a household cost
    personalForId: forWhom.value === null ? null : Number(forWhom.value),
  }))
  const visit = { preserveScroll: true, onSuccess: () => emit('saved') }

  if (item) form.put(urlFor('scheduled.update', { id: item.id }), visit)
  else form.post(urlFor('scheduled.store'), visit)
}
</script>

<template>
  <form class="grid gap-4" novalidate @submit.prevent="save">
    <p v-if="errors.item" role="alert" class="text-destructive text-sm">{{ errors.item }}</p>

    <FormField id="cost-name" v-slot="{ attrs }" label="Name" :error="errors.name">
      <Input
        v-bind="attrs"
        v-model="form.name"
        maxlength="100"
        autocomplete="off"
        class="h-11 md:h-9"
      />
    </FormField>
    <FormField
      id="cost-amount"
      v-slot="{ attrs }"
      label="Amount"
      hint="If the bill varies, you can change the amount when you pay it."
      :error="errors.amount"
    >
      <MoneyInput v-bind="attrs" v-model="form.amount" />
    </FormField>
    <FormField id="cost-category" v-slot="{ attrs }" label="Category" :error="errors.categoryId">
      <CategoryPicker v-bind="attrs" v-model="form.categoryId" :categories="categories" />
    </FormField>
    <FormField
      id="cost-account"
      v-slot="{ attrs }"
      label="Usually paid from"
      :hint="
        usable.length
          ? undefined
          : 'You cannot add expenses to any account, so none can be chosen here.'
      "
      :error="errors.accountId"
    >
      <AccountSelect v-bind="attrs" v-model="form.accountId" :accounts="accounts" />
    </FormField>
    <CostFor
      v-model="forWhom"
      id-prefix="cost"
      :people="options.people"
      :saved="item?.personalFor?.id"
      :error="errors.personalForId"
    />
    <FormField
      id="cost-frequency"
      v-slot="{ attrs }"
      label="How often"
      :hint="repeats[form.frequency]"
      :error="errors.frequency"
    >
      <Select v-model="form.frequency">
        <SelectTrigger
          v-bind="attrs"
          class="w-full data-[size=default]:h-11 md:data-[size=default]:h-9"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem
            v-for="option in frequencies"
            :key="option.value"
            :value="option.value"
            class="min-h-11 md:min-h-8"
          >
            {{ option.label }}
          </SelectItem>
        </SelectContent>
      </Select>
    </FormField>
    <FormField
      id="cost-due"
      v-slot="{ attrs }"
      label="Next due date"
      :hint="paid ? 'It is paid. Leave this empty to keep it so.' : undefined"
      :error="errors.nextDueOn"
    >
      <DatePicker
        v-bind="attrs"
        v-model="form.nextDueOn"
        :today="options.today"
        :clearable="paid"
      />
    </FormField>
    <FormField id="cost-note" v-slot="{ attrs }" label="Note (optional)" :error="errors.note">
      <Input
        v-bind="attrs"
        v-model="form.note"
        maxlength="500"
        autocomplete="off"
        class="h-11 md:h-9"
      />
    </FormField>

    <div class="grid gap-2" :class="item ? 'grid-cols-2' : ''">
      <Button type="submit" class="h-11 md:h-9" :disabled="form.processing">
        {{ form.processing ? 'Saving…' : 'Save' }}
      </Button>
      <Button
        v-if="item"
        type="button"
        variant="outline"
        class="text-destructive hover:text-destructive h-11 md:h-9"
        :disabled="form.processing"
        @click="emit('remove')"
      >
        <Trash2 />
        Delete
      </Button>
    </div>
  </form>
</template>
