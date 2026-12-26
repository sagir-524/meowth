<script setup lang="ts">
/**
 * The savings target from this month on. Earlier months keep the target they
 * had, so the form says when a change starts. "target" is the target that a
 * change starts from, which is this month's, whichever month is viewed.
 */
import { ref } from 'vue'
import { router } from '@inertiajs/vue3'
import { Form } from '@adonisjs/inertia/vue'
import { urlFor } from '~/client'
import { formatTaka } from '~/lib/money'
import { monthName } from '~/lib/months'
import FormField from '~/components/form_field.vue'
import MoneyInput from '~/components/money_input.vue'
import { Button } from '~/components/ui/button'

const props = defineProps<{ target: number | null; currentMonth: string }>()
const emit = defineEmits<{ saved: [] }>()

const allErrors = (errors: object) => errors as Partial<Record<string, string>>

const amount = ref(props.target === null ? '' : formatTaka(props.target))
const busy = ref(false)

function remove() {
  router.delete(urlFor('budgets.remove_savings'), {
    preserveScroll: true,
    onStart: () => (busy.value = true),
    onFinish: () => (busy.value = false),
    onSuccess: () => emit('saved'),
  })
}
</script>

<template>
  <div class="grid gap-5">
    <Form
      v-slot="{ errors, processing }"
      route="budgets.update_savings"
      :options="{ preserveScroll: true }"
      class="grid gap-4"
      @success="emit('saved')"
    >
      <FormField
        id="savings-amount"
        v-slot="{ attrs }"
        label="Save each month, in taka"
        :hint="`It starts in ${monthName(currentMonth)}. Earlier months keep the target they had.`"
        :error="allErrors(errors).amount"
      >
        <MoneyInput v-bind="attrs" v-model="amount" name="amount" />
      </FormField>
      <Button type="submit" class="h-11 w-full md:h-9" :disabled="processing">
        {{ processing ? 'Saving…' : 'Save target' }}
      </Button>
    </Form>

    <div v-if="target !== null" class="grid gap-2 border-t pt-4">
      <Button
        type="button"
        variant="ghost"
        class="text-destructive hover:text-destructive h-11 md:h-9"
        :disabled="busy"
        @click="remove"
      >
        Remove the savings target
      </Button>
    </div>
  </div>
</template>
