<script setup lang="ts">
/** The two accounts of a transfer in the entry form, which can be swapped */
import { computed } from 'vue'
import { ArrowDownUp } from '@lucide/vue'
import type { Data } from '@generated/data'
import { usableAccounts } from '~/lib/accounts'
import FormField from '~/components/form_field.vue'
import AccountSelect from '~/components/fields/account_select.vue'
import { Button } from '~/components/ui/button'

const props = defineProps<{
  /** All of them, for "To" */
  accounts: NonNullable<Data.SharedProps['entryForm']>['accounts']
  /** Those that money can leave, for "From" */
  sources: NonNullable<Data.SharedProps['entryForm']>['accounts']
  /** The account that money left as the entry was saved, which can stay there */
  saved?: number
  fromError?: string
  toError?: string
}>()
const from = defineModel<string>('from', { required: true })
const to = defineModel<string>('to', { required: true })

/** Whether "Swap" would leave an account in "From" that cannot be */
const canSwap = computed(
  () =>
    !to.value ||
    usableAccounts(props.accounts, props.saved).some((account) => String(account.id) === to.value)
)

const paysCard = computed(
  () => props.accounts.find((account) => String(account.id) === to.value)?.type === 'card'
)

function swap() {
  ;[from.value, to.value] = [to.value, from.value]
}
</script>

<template>
  <div class="grid gap-2">
    <FormField id="entry-from" v-slot="{ attrs }" label="From" :error="fromError">
      <AccountSelect v-bind="attrs" v-model="from" :accounts="sources" />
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
    <FormField id="entry-to" v-slot="{ attrs }" label="To" :error="toError">
      <AccountSelect v-bind="attrs" v-model="to" :accounts="accounts" />
    </FormField>
    <p v-if="paysCard" role="status" class="bg-muted rounded-md px-3 py-2 text-sm">
      This pays the card bill. It isn't counted as spending again.
    </p>
  </div>
</template>
