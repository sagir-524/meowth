<script setup lang="ts">
import { computed, ref } from 'vue'
import { Form } from '@adonisjs/inertia/vue'
import type { Data } from '@generated/data'
import { InvalidAmountError, parseTaka, taka } from '~/lib/money'
import Money from '~/components/money.vue'
import FormField from '~/components/form_field.vue'
import MoneyInput from '~/components/money_input.vue'
import { Button } from '~/components/ui/button'

const props = defineProps<{ account: Data.Account }>()
defineEmits<{ saved: [] }>()

const counted = ref('')
/** Never null here: only people who see the balance can count */
const expected = props.account.balance ?? 0

/** What saving would record, or nothing while the text is not an amount */
const preview = computed(() => {
  let difference: number
  try {
    difference = parseTaka(counted.value) - expected
  } catch (error) {
    if (error instanceof InvalidAmountError) return ''
    throw error
  }

  if (difference === 0) return 'This matches. Nothing will be recorded.'
  return difference < 0
    ? `${taka(-difference)} is missing. It will be recorded as spending under Unrecorded cash.`
    : `${taka(difference)} extra. It will be recorded as income under Unrecorded cash.`
})
</script>

<template>
  <Form
    v-slot="{ errors, processing }"
    route="accounts.count"
    :params="{ id: account.id }"
    :options="{ preserveScroll: true }"
    class="grid gap-4"
    @success="$emit('saved')"
  >
    <dl class="bg-muted flex justify-between gap-3 rounded-md px-3 py-2 text-sm">
      <dt>Expected balance</dt>
      <dd class="font-semibold"><Money :paisa="expected" /></dd>
    </dl>

    <FormField
      id="countedAmount"
      v-slot="{ attrs }"
      label="Amount counted"
      :error="errors.countedAmount"
    >
      <MoneyInput v-bind="attrs" v-model="counted" name="countedAmount" />
    </FormField>

    <p class="min-h-10 text-sm" aria-live="polite">{{ preview }}</p>

    <Button type="submit" class="h-11 w-full md:h-9" :disabled="processing">
      {{ processing ? 'Saving…' : 'Save count' }}
    </Button>
  </Form>
</template>
