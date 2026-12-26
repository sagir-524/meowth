<script setup lang="ts">
/**
 * Sets a category's limit for the month being viewed, or from this month on
 * (the usual limit). Past months can only get their own limit, because a usual
 * limit always starts this month. The buttons below remove or reset limits.
 */
import { computed, ref, watch } from 'vue'
import { Form, Link } from '@adonisjs/inertia/vue'
import { urlFor } from '~/client'
import { formatTaka } from '~/lib/money'
import { monthName } from '~/lib/months'
import type { BudgetCategory } from '~/lib/budgets'
import FormField from '~/components/form_field.vue'
import MoneyInput from '~/components/money_input.vue'
import { Button } from '~/components/ui/button'

const props = defineProps<{
  category: BudgetCategory
  month: string
  currentMonth: string
  /** This month's usual limit, which is what a new usual limit starts from */
  usualLimit: number | null
  /** A button's request is running */
  busy: boolean
}>()
const emit = defineEmits<{ saved: []; act: [url: string, method: 'post' | 'delete'] }>()

/**
 * The route's types only know the fields of the first validator, and this form
 * has more.
 */
const allErrors = (errors: object) => errors as Partial<Record<string, string>>

/** Past months have no usual limit to change */
const canUsual = computed(() => props.month >= props.currentMonth)
const viewed = computed(() => monthName(props.month))
const now = computed(() => monthName(props.currentMonth))
const showActions = computed(
  () =>
    (props.usualLimit !== null && canUsual.value) ||
    props.category.limit !== null ||
    props.category.source === 'override'
)
const isFuture = computed(() => props.month > props.currentMonth)

const hasAmount = (limit: number | null) => (limit === null ? '' : formatTaka(limit))

/** An override is opened on its own month, so that its amount is the one shown */
const overridden = props.category.source === 'override'
const scope = ref<'every' | 'month'>(canUsual.value && !overridden ? 'every' : 'month')
const amount = ref(hasAmount(scope.value === 'every' ? props.usualLimit : props.category.limit))

// Each choice starts from its own current limit
watch(scope, (next) => {
  amount.value = hasAmount(next === 'every' ? props.usualLimit : props.category.limit)
})

const choice =
  'focus-within:ring-ring flex min-h-11 items-start gap-3 rounded-md border p-3 focus-within:ring-[3px] md:min-h-9'
const usualUrl = computed(() =>
  urlFor('budgets.remove_usual_limit', { id: props.category.categoryId })
)
const monthUrl = computed(() =>
  urlFor('budgets.no_limit_this_month', { id: props.category.categoryId, month: props.month })
)
const resetUrl = computed(() =>
  urlFor('budgets.use_usual_limit', { id: props.category.categoryId, month: props.month })
)

/** No limit or back to the usual one, sent as a button so the form is not sent */
function act(url: string, method: 'post' | 'delete') {
  emit('act', url, method)
}
</script>

<template>
  <div class="grid gap-5">
    <Form
      v-slot="{ errors, processing }"
      route="budgets.update_limit"
      :params="{ id: category.categoryId }"
      :options="{ preserveScroll: true }"
      class="grid gap-4"
      @success="emit('saved')"
    >
      <p
        v-if="allErrors(errors).categoryId || allErrors(errors).month || allErrors(errors).scope"
        role="alert"
        class="text-destructive text-sm"
      >
        {{ allErrors(errors).categoryId || allErrors(errors).month || allErrors(errors).scope }}
      </p>

      <input type="hidden" name="month" :value="month" />

      <fieldset v-if="canUsual" class="grid gap-2">
        <legend class="mb-2 text-sm font-medium">Which months does this limit cover?</legend>
        <label :class="choice">
          <input
            v-model="scope"
            type="radio"
            name="scope"
            value="every"
            class="accent-primary mt-1 size-4"
          />
          <span class="grid gap-0.5">
            <span class="font-medium">Every month from {{ now }}</span>
            <span class="text-muted-foreground text-sm">
              <template v-if="isFuture">
                It starts now, in {{ now }}, so {{ viewed }} uses it too unless it has its own
                limit.
              </template>
              <template v-else>
                It starts this month. Earlier months keep the limit they had.
              </template>
              <template v-if="overridden"> {{ viewed }} keeps its own limit. </template>
            </span>
          </span>
        </label>
        <label :class="choice">
          <input
            v-model="scope"
            type="radio"
            name="scope"
            value="month"
            class="accent-primary mt-1 size-4"
          />
          <span class="grid gap-0.5">
            <span class="font-medium">Only {{ viewed }}</span>
            <span class="text-muted-foreground text-sm">Other months keep their limits.</span>
          </span>
        </label>
      </fieldset>
      <template v-else>
        <input type="hidden" name="scope" value="month" />
        <p class="text-muted-foreground text-sm">
          A usual limit always starts {{ now }}, so {{ viewed }} can only get its own limit here. To
          change the usual limit, go to
          <Link
            :href="urlFor('budgets.index')"
            class="focus-visible:ring-ring rounded-sm underline underline-offset-4 outline-none focus-visible:ring-[3px]"
          >
            this month </Link
          >.
        </p>
      </template>

      <FormField
        id="limit-amount"
        v-slot="{ attrs }"
        label="Limit in taka"
        hint="For example 5,000 or 1,250.50."
        :error="allErrors(errors).amount"
      >
        <MoneyInput v-bind="attrs" v-model="amount" name="amount" />
      </FormField>

      <Button type="submit" class="h-11 w-full md:h-9" :disabled="processing">
        {{ processing ? 'Saving…' : 'Save limit' }}
      </Button>
    </Form>

    <div v-if="showActions" class="grid gap-2 border-t pt-4">
      <Button
        v-if="usualLimit !== null && canUsual"
        type="button"
        variant="outline"
        class="h-11 md:h-9"
        :disabled="busy"
        @click="act(usualUrl, 'delete')"
      >
        No usual limit from {{ now }}
      </Button>
      <Button
        v-if="category.limit !== null"
        type="button"
        variant="outline"
        class="h-11 md:h-9"
        :disabled="busy"
        @click="act(monthUrl, 'post')"
      >
        No limit in {{ viewed }}
      </Button>
      <Button
        v-if="category.source === 'override'"
        type="button"
        variant="ghost"
        class="h-11 md:h-9"
        :disabled="busy"
        @click="act(resetUrl, 'delete')"
      >
        Use the usual limit in {{ viewed }}
      </Button>
    </div>
  </div>
</template>
