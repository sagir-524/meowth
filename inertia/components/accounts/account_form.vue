<script setup lang="ts">
/** Adds an account, or changes the one given. The type cannot be changed. */
import { computed, ref } from 'vue'
import { Form } from '@adonisjs/inertia/vue'
import type { Data } from '@generated/data'
import { formatTaka, taka } from '~/lib/money'
import { accountTypes, personName, type AccountType } from '~/lib/accounts'
import FormField from '~/components/form_field.vue'
import MoneyInput from '~/components/money_input.vue'
import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '~/components/ui/select'

const props = defineProps<{ account?: Data.Account; people: Data.User[] }>()
defineEmits<{ saved: []; archive: []; remove: [] }>()

/**
 * The route's types only know the fields of the first validator, and this form
 * has more.
 */
const allErrors = (errors: object) => errors as Partial<Record<string, string>>

const NOBODY = 'nobody'
const account = props.account

const type = ref<AccountType>(account?.type ?? 'bank')
const owner = ref(account?.userId ? String(account.userId) : NOBODY)
const openingBalance = ref(formatTaka(account?.openingBalance ?? 0))
/** A card paid beyond its debt before the first entry */
const overpaidOpening = account?.type === 'card' && account.openingBalance > 0
const amountOwed = ref(
  account && !overpaidOpening ? formatTaka(Math.abs(account.openingBalance)) : ''
)
const creditLimit = ref(
  typeof account?.creditLimit === 'number' ? formatTaka(account.creditLimit) : ''
)

const typeLabel = computed(() => accountTypes.find((item) => item.type === type.value)!.label)
const owedHint = overpaidOpening
  ? `This card started ${taka(account!.openingBalance)} overpaid. Leave empty to keep that.`
  : 'What was owed before the first entry here. Enter 0 if nothing.'

const control = 'h-11 md:h-9'
const trigger = 'w-full data-[size=default]:h-11 md:data-[size=default]:h-9'
const item = 'min-h-11 md:min-h-8'
</script>

<template>
  <Form
    v-slot="{ errors, processing }"
    :route="account ? 'accounts.update' : 'accounts.store'"
    :params="account ? { id: account.id } : undefined"
    :options="{ preserveScroll: true }"
    class="grid gap-4"
    @success="$emit('saved')"
  >
    <p v-if="allErrors(errors).account" role="alert" class="text-destructive text-sm">
      {{ allErrors(errors).account }}
    </p>

    <FormField
      v-if="!account"
      id="type"
      v-slot="{ attrs }"
      label="Type"
      :error="allErrors(errors).type"
    >
      <input type="hidden" name="type" :value="type" />
      <Select v-model="type">
        <SelectTrigger v-bind="attrs" :class="trigger"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem
            v-for="option in accountTypes"
            :key="option.type"
            :value="option.type"
            :class="item"
          >
            {{ option.label }}
          </SelectItem>
        </SelectContent>
      </Select>
    </FormField>
    <p v-else class="text-muted-foreground text-sm">Type: {{ typeLabel }}</p>

    <FormField id="name" v-slot="{ attrs }" label="Name" :error="allErrors(errors).name">
      <Input
        v-bind="attrs"
        name="name"
        :default-value="account?.name"
        maxlength="100"
        autocomplete="off"
        :class="control"
      />
    </FormField>

    <FormField
      v-if="type === 'cash'"
      id="userId"
      v-slot="{ attrs }"
      label="Whose cash (optional)"
      :error="allErrors(errors).userId"
    >
      <input type="hidden" name="userId" :value="owner === NOBODY ? '' : owner" />
      <Select v-model="owner">
        <SelectTrigger v-bind="attrs" :class="trigger"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem :value="NOBODY" :class="item">No one</SelectItem>
          <SelectItem
            v-for="person in people"
            :key="person.id"
            :value="String(person.id)"
            :class="item"
          >
            {{ personName(person) }}
          </SelectItem>
        </SelectContent>
      </Select>
    </FormField>

    <template v-if="type === 'card'">
      <FormField
        id="amountOwed"
        v-slot="{ attrs }"
        label="Amount already owed"
        :hint="owedHint"
        :error="allErrors(errors).amountOwed"
      >
        <MoneyInput v-bind="attrs" v-model="amountOwed" name="amountOwed" />
      </FormField>
      <FormField
        id="creditLimit"
        v-slot="{ attrs }"
        label="Credit limit"
        :error="allErrors(errors).creditLimit"
      >
        <MoneyInput v-bind="attrs" v-model="creditLimit" name="creditLimit" />
      </FormField>
      <div class="grid grid-cols-2 items-start gap-3">
        <FormField
          id="statementDay"
          v-slot="{ attrs }"
          label="Statement day"
          :error="allErrors(errors).statementDay"
        >
          <Input
            v-bind="attrs"
            name="statementDay"
            inputmode="numeric"
            placeholder="1 to 31"
            :default-value="account?.statementDay ?? undefined"
            :class="control"
          />
        </FormField>
        <FormField id="dueDay" v-slot="{ attrs }" label="Due day" :error="allErrors(errors).dueDay">
          <Input
            v-bind="attrs"
            name="dueDay"
            inputmode="numeric"
            placeholder="1 to 31"
            :default-value="account?.dueDay ?? undefined"
            :class="control"
          />
        </FormField>
      </div>
    </template>

    <FormField
      v-else
      id="openingBalance"
      v-slot="{ attrs }"
      label="Opening balance"
      hint="What was in it before the first entry here."
      :error="allErrors(errors).openingBalance"
    >
      <MoneyInput v-bind="attrs" v-model="openingBalance" name="openingBalance" allow-negative />
    </FormField>

    <Button type="submit" class="h-11 w-full md:h-9" :disabled="processing">
      {{ processing ? 'Saving…' : account ? 'Save' : 'Add account' }}
    </Button>

    <div v-if="account" class="grid gap-2 border-t pt-4">
      <Button type="button" variant="outline" class="h-11 md:h-9" @click="$emit('archive')">
        Archive account
      </Button>
      <Button
        v-if="!account.hasEntries"
        type="button"
        variant="ghost"
        class="text-destructive hover:text-destructive h-11 md:h-9"
        @click="$emit('remove')"
      >
        Delete account
      </Button>
      <p v-else class="text-muted-foreground text-sm">
        It has entries, so it can be archived but not deleted.
      </p>
    </div>
  </Form>
</template>
