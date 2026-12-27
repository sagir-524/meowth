<script setup lang="ts">
import { computed, ref } from 'vue'
import { router } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import { urlFor } from '~/client'
import { monthName } from '~/lib/months'
import { taka } from '~/lib/money'
import { type BudgetCategory, type BudgetOverview } from '~/lib/budgets'
import AppLayout from '~/layouts/app.vue'
import Page from '~/components/page.vue'
import Money from '~/components/money.vue'
import MonthSwitcher from '~/components/month_switcher.vue'
import ResponsiveDialog from '~/components/responsive_dialog.vue'
import BudgetRow from '~/components/budgets/budget_row.vue'
import LimitForm from '~/components/budgets/limit_form.vue'
import SavingsForm from '~/components/budgets/savings_form.vue'
import { Button } from '~/components/ui/button'
import { Card, CardContent } from '~/components/ui/card'

defineOptions({ layout: AppLayout })

const props = defineProps<{
  month: string
  currentMonth: string
  lastMonth: string
  overview: BudgetOverview
  /** This month's usual limit of each category, by id */
  usualLimits: Record<string, number | null>
  /** The savings target from this month on, which a change starts from */
  currentTarget: number | null
  /** Whether there is an active custom expense category */
  hasCustom: boolean
}>()

const isCurrent = computed(() => props.month === props.currentMonth)

function monthHref(month: string) {
  const path = urlFor('budgets.index')
  return month === props.currentMonth ? path : `${path}?month=${month}`
}

const summary = computed(() => [
  { label: 'Limits', value: props.overview.totals.limit, hint: '' },
  { label: 'Spent within limits', value: props.overview.totals.spent, hint: '' },
  { label: 'Saved', value: props.overview.totals.saved, hint: 'Negative when over' },
  { label: 'Spent with no limit', value: props.overview.totals.unlimited, hint: '' },
])

const savingsText = computed(() => {
  const { target, difference, reached } = props.overview.savings
  if (target === null || difference === null) return ''
  if (!reached) return `${taka(-difference)} short of the target`

  return difference === 0 ? 'Target reached exactly' : `${taka(difference)} above the target`
})

const limitOpen = ref(false)
const editing = ref<BudgetCategory>()
const savingsOpen = ref(false)

const busy = ref(false)

/** The buttons of the limit form. The page closes the form when the request is done. */
function runAction(url: string, method: 'post' | 'delete') {
  router.visit(url, {
    method,
    preserveScroll: true,
    onStart: () => (busy.value = true),
    onFinish: () => (busy.value = false),
    onSuccess: () => (limitOpen.value = false),
  })
}

function openLimit(category: BudgetCategory) {
  editing.value = category
  limitOpen.value = true
}
</script>

<template>
  <Page title="Budgets">
    <div class="flex flex-col gap-2">
      <MonthSwitcher
        :month="month"
        :current-month="currentMonth"
        :last="lastMonth"
        :href-for="monthHref"
      />
      <p class="text-muted-foreground text-sm">
        Limits and savings for {{ monthName(month) }}. Transfers, card payments and loans are not
        counted.
      </p>
    </div>

    <Card class="gap-0 py-0">
      <dl class="grid divide-y sm:grid-cols-4 sm:divide-x sm:divide-y-0">
        <div
          v-for="item in summary"
          :key="item.label"
          class="flex items-baseline justify-between gap-3 px-4 py-3 sm:block"
        >
          <dt class="text-muted-foreground min-w-0 text-sm">
            {{ item.label }}
            <span v-if="item.hint" class="block text-xs">{{ item.hint }}</span>
          </dt>
          <dd class="shrink-0 font-semibold"><Money :paisa="item.value" /></dd>
        </div>
      </dl>
    </Card>

    <section aria-labelledby="savings-heading">
      <h2 id="savings-heading" class="mb-2 font-semibold">Your savings target</h2>
      <Card class="py-4">
        <CardContent class="grid gap-3 px-4">
          <p class="text-muted-foreground text-sm">
            Yours alone. It counts income and spending of your own accounts, in all your households.
          </p>
          <dl class="grid gap-3 sm:grid-cols-3">
            <div>
              <dt class="text-muted-foreground text-sm">Target</dt>
              <dd class="font-semibold">
                <Money v-if="overview.savings.target !== null" :paisa="overview.savings.target" />
                <span v-else class="text-muted-foreground font-normal">None set</span>
              </dd>
            </div>
            <div v-if="overview.savings.target !== null">
              <dt class="text-muted-foreground text-sm">Your net</dt>
              <dd class="font-semibold"><Money :paisa="overview.savings.net" /></dd>
            </div>
            <div v-if="overview.savings.target !== null">
              <dt class="text-muted-foreground text-sm">Compared with the target</dt>
              <dd class="font-semibold">{{ savingsText }}</dd>
            </div>
          </dl>
          <p v-if="!isCurrent" class="text-muted-foreground text-sm">
            Changes start {{ monthName(currentMonth) }}.
          </p>
          <div>
            <Button variant="outline" class="h-11 md:h-9" @click="savingsOpen = true">
              {{ currentTarget === null ? 'Set a savings target' : 'Change target' }}
            </Button>
          </div>
        </CardContent>
      </Card>
    </section>

    <section aria-labelledby="categories-heading">
      <h2 id="categories-heading" class="mb-2 font-semibold">Limits by category</h2>

      <Card v-if="!hasCustom" class="mb-3 py-4">
        <CardContent class="grid gap-3 px-4">
          <p class="text-sm">Add your expense categories first, then set a limit for each one.</p>
          <div>
            <Button as-child variant="outline" class="h-11 md:h-9">
              <Link :href="urlFor('categories.index')">Go to categories</Link>
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card v-if="overview.categories.length" class="gap-0 py-0">
        <p class="text-muted-foreground border-b px-4 py-3 text-sm">
          A subcategory counts toward its own limit and its parent's.
        </p>
        <ul class="divide-y">
          <template v-for="top in overview.categories" :key="top.categoryId">
            <BudgetRow :category="top" :month="month" @edit="openLimit(top)" />
            <BudgetRow
              v-for="child in top.subcategories"
              :key="child.categoryId"
              :category="child"
              :month="month"
              nested
              @edit="openLimit(child)"
            />
          </template>
        </ul>
      </Card>
    </section>

    <ResponsiveDialog
      v-model:open="limitOpen"
      :title="editing ? `Limit for ${editing.name}` : 'Limit'"
      :description="monthName(month)"
    >
      <LimitForm
        v-if="editing"
        :key="`${editing.categoryId}-${month}`"
        :category="editing"
        :month="month"
        :current-month="currentMonth"
        :usual-limit="usualLimits[editing.categoryId] ?? null"
        :busy="busy"
        @saved="limitOpen = false"
        @act="runAction"
      />
    </ResponsiveDialog>

    <ResponsiveDialog
      v-model:open="savingsOpen"
      title="Savings target"
      :description="`From ${monthName(currentMonth)}`"
    >
      <SavingsForm
        :target="currentTarget"
        :current-month="currentMonth"
        @saved="savingsOpen = false"
      />
    </ResponsiveDialog>
  </Page>
</template>
