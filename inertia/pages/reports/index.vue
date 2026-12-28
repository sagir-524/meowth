<script setup lang="ts">
import { computed } from 'vue'
import { Link } from '@adonisjs/inertia/vue'
import { urlFor } from '~/client'
import { monthName } from '~/lib/months'
import AppLayout from '~/layouts/app.vue'
import Page from '~/components/page.vue'
import Money from '~/components/money.vue'
import MonthSwitcher from '~/components/month_switcher.vue'
import CategoryChart from '~/components/reports/category_chart.vue'
import CategoryTable from '~/components/reports/category_table.vue'
import ChangeNote from '~/components/reports/change_note.vue'
import HiddenNote from '~/components/reports/hidden_note.vue'
import MonthsChart from '~/components/reports/months_chart.vue'
import WhoPaidChart from '~/components/reports/who_paid_chart.vue'
import WhoPaidTable from '~/components/reports/who_paid_table.vue'
import { Card, CardContent } from '~/components/ui/card'
import { useMemberName, type Contributions } from '~/lib/contributions'

defineOptions({ layout: AppLayout })

type Kind = 'income' | 'expense'
type Change = { current: number; previous: number; change: number }
type Category = Change & { categoryId: number; name: string; archived: boolean }

const props = defineProps<{
  month: string
  currentMonth: string
  series: { month: string; income: number; expense: number; net: number }[]
  totals: { income: Change; expense: Change; net: Change }
  comparison: Change & {
    month: string
    previousMonth: string
    kind: Kind
    categories: (Category & { direct: Change; subcategories: Category[] })[]
  }
  hasHiddenAccounts: boolean
  contributions: Contributions
}>()

function href(month = props.month, kind: Kind = props.comparison.kind) {
  const query = new URLSearchParams()
  if (month !== props.currentMonth) query.set('month', month)
  if (kind !== 'expense') query.set('kind', kind)

  const path = urlFor('reports.index')
  return query.size ? `${path}?${query}` : path
}

const figures = computed(() => [
  { label: 'Income', change: props.totals.income, plain: false },
  { label: 'Spending', change: props.totals.expense, plain: false },
  { label: 'Net', change: props.totals.net, plain: true },
])

const kinds = [
  { kind: 'expense', label: 'Spending' },
  { kind: 'income', label: 'Income' },
] as const
const noun = computed(() => (props.comparison.kind === 'income' ? 'Income' : 'Spending'))

/** Categories with nothing this month have no bar, but stay in the table */
const bars = computed(() =>
  props.comparison.categories
    .filter((category) => category.current > 0)
    .map(({ name, archived, current, previous }) => ({
      name: archived ? `${name} (archived)` : name,
      current,
      previous,
    }))
)

const memberName = useMemberName()
/** One member has nobody to compare with, so the section is left out */
const showWhoPaid = computed(() => props.contributions.members.length > 1)
const whoPaidBars = computed(() =>
  props.contributions.members.map((member) => ({
    name: memberName(member.person),
    former: member.person.former ? member.person.name : undefined,
    household: member.household,
    personal: member.personal,
    total: member.total,
  }))
)
</script>

<template>
  <Page title="Reports">
    <div class="flex flex-col gap-2">
      <MonthSwitcher
        :month="month"
        :current-month="currentMonth"
        :href-for="(target) => href(target)"
      />
      <p class="text-muted-foreground text-sm">
        Transfers, card payments and loans are not counted.
        <template v-if="month === currentMonth">
          This month is still going, and is compared with the whole of
          {{ monthName(comparison.previousMonth) }}.
        </template>
      </p>
      <HiddenNote v-if="hasHiddenAccounts" />
    </div>

    <dl class="grid gap-3 lg:grid-cols-3">
      <Card v-for="figure in figures" :key="figure.label" class="py-4">
        <CardContent class="px-4">
          <dt class="text-muted-foreground text-sm">{{ figure.label }}</dt>
          <dd>
            <Money :paisa="figure.change.current" class="block text-2xl font-semibold" />
            <span class="text-muted-foreground block text-sm">
              {{ monthName(comparison.previousMonth, 'short') }}:
              <Money :paisa="figure.change.previous" />
            </span>
            <ChangeNote :change="figure.change" :plain="figure.plain" class="text-sm" />
          </dd>
        </CardContent>
      </Card>
    </dl>

    <section aria-labelledby="months-heading">
      <h2 id="months-heading" class="mb-2 font-semibold">Income and spending, 12 months</h2>
      <Card class="py-4">
        <CardContent class="grid grid-cols-1 gap-3 px-3 sm:px-4">
          <MonthsChart :series="series" />
        </CardContent>
      </Card>
    </section>

    <section aria-labelledby="categories-heading">
      <div class="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 id="categories-heading" class="font-semibold">{{ noun }} by category</h2>
        <nav aria-label="Spending or income" class="bg-muted flex gap-1 rounded-lg p-1">
          <Link
            v-for="item in kinds"
            :key="item.kind"
            :href="href(month, item.kind)"
            preserve-scroll
            :aria-current="comparison.kind === item.kind ? 'true' : undefined"
            class="focus-visible:ring-ring text-muted-foreground aria-[current=true]:bg-background aria-[current=true]:text-foreground flex min-h-11 items-center rounded-md px-4 text-sm font-medium outline-none focus-visible:ring-[3px] aria-[current=true]:font-semibold aria-[current=true]:shadow-sm md:min-h-8"
          >
            {{ item.label }}
          </Link>
        </nav>
      </div>
      <Card class="py-4">
        <CardContent class="grid grid-cols-1 gap-4 px-3 sm:px-4">
          <p v-if="comparison.categories.length === 0" class="text-muted-foreground text-sm">
            No {{ noun.toLowerCase() }} entered in {{ monthName(month) }} or the month before.
          </p>
          <template v-else>
            <CategoryChart
              v-if="bars.length"
              :categories="bars"
              :kind="comparison.kind"
              :month="month"
              :previous-month="comparison.previousMonth"
              :label="`Bar chart of ${noun.toLowerCase()} by category in ${monthName(month)}. The figures are in the table below.`"
            />
            <p v-else class="text-muted-foreground text-sm">
              No {{ noun.toLowerCase() }} entered in {{ monthName(month) }}.
            </p>
            <CategoryTable
              :comparison="comparison"
              :caption="`${noun} by category in ${monthName(month)} and the month before`"
            />
          </template>
        </CardContent>
      </Card>
    </section>

    <section v-if="showWhoPaid" id="who-paid" aria-labelledby="who-paid-heading">
      <h2 id="who-paid-heading" class="mb-2 font-semibold">Who paid in {{ monthName(month) }}</h2>
      <Card class="py-4">
        <CardContent class="grid grid-cols-1 gap-4 px-3 sm:px-4">
          <p class="text-muted-foreground text-sm">
            A cost counts for the owner of the account that paid it, whoever entered it. Spent on
            them is personal costs that were for that person, whoever paid.
          </p>
          <p v-if="contributions.totals.total === 0" class="text-muted-foreground text-sm">
            Nothing was spent in {{ monthName(month) }}.
          </p>
          <template v-else>
            <div class="flex flex-wrap gap-x-4 gap-y-1 text-sm">
              <span class="flex items-center gap-1.5">
                <span class="bg-chart-expense size-3 rounded-sm" />
                Household costs
              </span>
              <span class="flex items-center gap-1.5">
                <span class="bg-chart-personal size-3 rounded-sm" />
                Personal costs
              </span>
            </div>
            <WhoPaidChart
              :members="whoPaidBars"
              :label="`Bar chart of who paid in ${monthName(month)}, household and personal costs. The figures are in the table below.`"
            />
            <WhoPaidTable
              :contributions="contributions"
              :caption="`Who paid in ${monthName(month)}`"
            />
          </template>
        </CardContent>
      </Card>
    </section>
  </Page>
</template>
