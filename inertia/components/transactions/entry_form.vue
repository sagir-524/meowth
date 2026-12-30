<script setup lang="ts">
/**
 * Adds or changes an income, expense or transfer. The field names are those of
 * the ledger service, so that its errors show next to the right field.
 */
import { computed, nextTick, ref, watch } from 'vue'
import { ArrowDownUp, Trash2 } from '@lucide/vue'
import { router, useForm } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import type { Data } from '@generated/data'
import { urlFor } from '~/client'
import { formatTaka } from '~/lib/money'
import { usableAccounts } from '~/lib/accounts'
import DatePicker from '~/components/date_picker.vue'
import FormField from '~/components/form_field.vue'
import MoneyInput from '~/components/money_input.vue'
import Segmented from '~/components/segmented.vue'
import CostFor from '~/components/transactions/cost_for.vue'
import AttachmentField from '~/components/transactions/attachment_field.vue'
import AccountSelect from '~/components/transactions/account_select.vue'
import CategoryPicker from '~/components/transactions/category_picker.vue'
import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '~/components/ui/alert-dialog'

type Type = 'expense' | 'income' | 'transfer'

const props = defineProps<{
  options: NonNullable<Data.SharedProps['entryForm']>
  entry?: Data.Transaction
}>()
const emit = defineEmits<{ done: [] }>()

const types: { value: Type; label: string }[] = [
  { value: 'expense', label: 'Expense' },
  { value: 'income', label: 'Income' },
  { value: 'transfer', label: 'Transfer' },
]

const entry = props.entry
const id = (value?: number | null) => (value ? String(value) : '')
const banks = usableAccounts(props.options.accounts).filter((account) => account.type === 'bank')
/** What this entry takes its money from, or puts it in, as it was saved */
const saved = entry ? (entry.fromAccount ?? entry.toAccount)?.id : undefined
/** Someone can delete it, or take the right to see it away, while the form is open */
const GONE = 'This entry is no longer there, or you can no longer see it. Nothing was saved.'

const type = ref<Type>(entry && entry.type !== 'loan' ? entry.type : 'expense')
/** The account an expense leaves, or an income arrives in */
const accountId = ref(
  id(
    entry
      ? (entry.fromAccount ?? entry.toAccount)?.id
      : (props.options.ownCashAccountId ?? undefined)
  )
)
/* Most transfers start at the bank, so the only bank account is filled in */
const fromId = ref(id(entry ? entry.fromAccount?.id : banks.length === 1 ? banks[0].id : undefined))
const toId = ref(id(entry?.toAccount?.id))
const categoryIds = ref({ expense: '', income: '' })
if (entry?.category) categoryIds.value[entry.category.kind] = String(entry.category.id)

/** Whom an expense is for. Null is the household. */
const forWhom = ref(entry?.personalFor ? String(entry.personalFor.id) : null)

const form = useForm({
  amount: entry ? formatTaka(entry.amount) : '',
  date: entry?.date ?? props.options.today,
  note: entry?.note ?? '',
  type: '',
  fromAccountId: '',
  toAccountId: '',
  categoryId: '',
  personalForId: null as number | null,
  attachments: [] as File[],
  removeAttachmentIds: [] as number[],
})
/** "entry" is an error about the entry as a whole */
const errors = computed(() => form.errors as typeof form.errors & { entry?: string })

watch(type, () => form.clearErrors())
watch(forWhom, () => form.clearErrors('personalForId'))
watch(
  () => [form.attachments, form.removeAttachmentIds],
  () => form.clearErrors('attachments')
)
watch(
  () => props.options.today,
  (now, before) => {
    if (form.date === before) form.date = now
  }
)

/** Active accounts, and the archived ones that this entry already uses */
const accounts = computed(() => {
  const used = [entry?.fromAccount, entry?.toAccount].filter((account) => account?.archived)
  return [...props.options.accounts, ...used.map((account) => ({ ...account!, canSpend: false }))]
})
/** Those offered for "Paid from", "Received in" and "From". "To" offers them all. */
const sources = computed(() =>
  usableAccounts(accounts.value, saved, type.value === 'transfer' ? fromId.value : accountId.value)
)
/** Whether "Swap" would leave an account in "From" that cannot be */
const canSwap = computed(
  () =>
    !toId.value ||
    usableAccounts(accounts.value, saved).some((account) => String(account.id) === toId.value)
)
const categories = computed(() => {
  if (type.value === 'transfer') return []
  const used = entry?.category?.archived ? [entry.category] : []
  return [...props.options.categories, ...used].filter((item) => item.kind === type.value)
})

const paysCard = computed(
  () =>
    type.value === 'transfer' &&
    accounts.value.find((account) => String(account.id) === toId.value)?.type === 'card'
)

/** What has to be added before this type of entry can be recorded */
const missing = computed(() => {
  if (accounts.value.length === 0) {
    return { text: 'Add an account first.', route: 'accounts.index', link: 'Go to Accounts' }
  }
  if (type.value === 'transfer' && accounts.value.length < 2) {
    return {
      text: 'A transfer needs two accounts.',
      route: 'accounts.index',
      link: 'Go to Accounts',
    }
  }
  if (sources.value.length === 0) {
    return {
      text: 'There is no account you can add expenses to. Add one of your own, or ask the owner of an account to allow it.',
      route: 'accounts.index',
      link: 'Go to Accounts',
    }
  }
  if (type.value === 'transfer') return null
  return categories.value.length === 0
    ? {
        text: `There are no ${type.value} categories yet.`,
        route: 'categories.index',
        link: 'Go to Categories',
      }
    : null
})

function swap() {
  ;[fromId.value, toId.value] = [toId.value, fromId.value]
}

const addAnother = ref(false)

/**
 * An entry that was deleted or hidden while it was open answers with a 404 page,
 * which would replace the form and lose what was typed
 */
function keepOpen(response: { status: number }) {
  if (response.status !== 404) return
  form.clearErrors()
  form.setError('entry' as 'amount', GONE)
  return false
}

function save(another: boolean) {
  if (form.processing) return
  addAnother.value = another

  form.transform((data) => {
    const { amount, date, note, attachments, removeAttachmentIds } = data
    // Files make Inertia send the form as multipart, so they are only there
    // when there are some
    const details = {
      type: type.value,
      amount,
      date,
      note,
      ...(attachments.length ? { attachments } : {}),
      ...(removeAttachmentIds.length ? { removeAttachmentIds } : {}),
    }
    if (type.value === 'transfer') {
      return { ...details, fromAccountId: fromId.value, toAccountId: toId.value }
    }
    const categoryId = categoryIds.value[type.value]
    if (type.value === 'income') return { ...details, toAccountId: accountId.value, categoryId }
    // Zero is refused: "Personal" without a person must not become a household cost
    const personalForId = forWhom.value === null ? null : Number(forWhom.value)
    return { ...details, fromAccountId: accountId.value, categoryId, personalForId }
  })

  const options = {
    preserveScroll: true,
    preserveState: true,
    onHttpException: keepOpen,
    onSuccess: async () => {
      if (!another) return emit('done')
      form.amount = ''
      form.note = ''
      form.attachments = []
      categoryIds.value = { expense: '', income: '' }
      await nextTick()
      document.getElementById('entry-amount')?.focus()
    },
  }

  if (entry) form.put(urlFor('transactions.update', { id: entry.id }), options)
  else form.post(urlFor('transactions.store'), options)
}

const confirmOpen = ref(false)
const deleting = ref(false)

function remove() {
  router.delete(urlFor('transactions.destroy', { id: entry!.id }), {
    preserveScroll: true,
    preserveState: true,
    onStart: () => (deleting.value = true),
    onHttpException: keepOpen,
    // A refusal comes back as a toast, and the form stays
    onSuccess: (next) => {
      if (!next.flash.error) emit('done')
    },
    onFinish: () => {
      deleting.value = false
      confirmOpen.value = false
    },
  })
}
</script>

<template>
  <form class="grid gap-4" novalidate @submit.prevent="save(false)">
    <Segmented v-model="type" legend="Type" name="type" :options="types" />

    <p v-if="errors.entry || errors.type" role="alert" class="text-destructive text-sm">
      {{ errors.entry || errors.type }}
    </p>

    <div v-if="missing" class="flex flex-col items-start gap-3 rounded-md border p-4">
      <p class="text-sm">{{ missing.text }}</p>
      <Button as-child variant="outline" class="h-11 md:h-9">
        <Link :href="urlFor(missing.route as 'accounts.index')" @click="emit('done')">
          {{ missing.link }}
        </Link>
      </Button>
    </div>

    <template v-else>
      <FormField id="entry-amount" v-slot="{ attrs }" label="Amount" :error="errors.amount">
        <MoneyInput v-bind="attrs" v-model="form.amount" class="text-lg font-semibold" />
      </FormField>

      <template v-if="type !== 'transfer'">
        <FormField
          id="entry-category"
          v-slot="{ attrs }"
          label="Category"
          :error="errors.categoryId"
        >
          <CategoryPicker
            v-bind="attrs"
            :key="type"
            v-model="categoryIds[type]"
            :categories="categories"
          />
        </FormField>
        <FormField
          id="entry-account"
          v-slot="{ attrs }"
          :label="type === 'expense' ? 'Paid from' : 'Received in'"
          :error="type === 'expense' ? errors.fromAccountId : errors.toAccountId"
        >
          <AccountSelect v-bind="attrs" v-model="accountId" :accounts="sources" />
        </FormField>
        <CostFor
          v-if="type === 'expense'"
          v-model="forWhom"
          id-prefix="entry"
          :people="options.people"
          :saved="entry?.personalFor?.id"
          :former="entry?.personalFor?.former ? entry.personalFor : null"
          :error="errors.personalForId"
        />
      </template>

      <div v-else class="grid gap-2">
        <FormField id="entry-from" v-slot="{ attrs }" label="From" :error="errors.fromAccountId">
          <AccountSelect v-bind="attrs" v-model="fromId" :accounts="sources" />
        </FormField>
        <Button
          type="button"
          variant="outline"
          class="h-11 justify-self-center md:h-9"
          :disabled="!canSwap"
          @click="swap"
        >
          <ArrowDownUp />
          Swap
        </Button>
        <FormField id="entry-to" v-slot="{ attrs }" label="To" :error="errors.toAccountId">
          <AccountSelect v-bind="attrs" v-model="toId" :accounts="accounts" />
        </FormField>
        <p v-if="paysCard" role="status" class="bg-muted rounded-md px-3 py-2 text-sm">
          This pays the card bill. It isn't counted as spending again.
        </p>
      </div>

      <FormField id="entry-date" v-slot="{ attrs }" label="Date" :error="errors.date">
        <div class="flex flex-wrap gap-2">
          <Button
            v-for="choice in [
              { label: 'Today', date: options.today },
              { label: 'Yesterday', date: options.yesterday },
            ]"
            :key="choice.label"
            type="button"
            :variant="form.date === choice.date ? 'default' : 'outline'"
            :aria-pressed="form.date === choice.date"
            class="h-11 md:h-9"
            @click="form.date = choice.date"
          >
            {{ choice.label }}
          </Button>
          <DatePicker
            v-bind="attrs"
            v-model="form.date"
            :today="options.today"
            :max="options.today"
            class="w-auto min-w-36 flex-1"
          />
        </div>
      </FormField>

      <FormField id="entry-note" v-slot="{ attrs }" label="Note (optional)" :error="errors.note">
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
    </template>

    <!-- Stays in view while the fields scroll, above a phone's keyboard too -->
    <div
      v-if="!missing || entry"
      class="bg-background sticky -bottom-[calc(1rem+env(safe-area-inset-bottom))] -mx-4 -mb-[calc(1rem+env(safe-area-inset-bottom))] grid grid-cols-2 gap-2 border-t px-4 pt-3 pb-[calc(1rem+env(safe-area-inset-bottom))] md:-bottom-6 md:-mx-6 md:-mb-6 md:px-6 md:pb-6"
    >
      <Button v-if="!missing" type="submit" class="h-11" :disabled="form.processing || deleting">
        {{ form.processing && !addAnother ? 'Saving…' : 'Save' }}
      </Button>
      <Button
        v-if="entry"
        type="button"
        variant="outline"
        class="text-destructive hover:text-destructive h-11"
        :disabled="form.processing || deleting"
        @click="confirmOpen = true"
      >
        <Trash2 />
        Delete
      </Button>
      <Button
        v-else
        type="button"
        variant="outline"
        class="h-auto min-h-11 whitespace-normal"
        :disabled="form.processing"
        @click="save(true)"
      >
        {{ form.processing && addAnother ? 'Saving…' : 'Save and add another' }}
      </Button>
    </div>

    <AlertDialog v-model:open="confirmOpen">
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete this entry?</AlertDialogTitle>
          <AlertDialogDescription>
            It will be removed for good and balances will change. This cannot be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel class="h-11 md:h-9" :disabled="deleting">Cancel</AlertDialogCancel>
          <!-- A plain button, so that the alert stays until the server answers -->
          <Button variant="destructive" class="h-11 md:h-9" :disabled="deleting" @click="remove">
            Delete
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </form>
</template>
