<script setup lang="ts">
import { computed } from 'vue'
import { Link } from '@adonisjs/inertia/vue'
import { urlFor } from '~/client'
import { inPeriod, monthName, periodName, shiftMonth, type Period } from '~/lib/months'
import AppLayout from '~/layouts/app.vue'
import Page from '~/components/page.vue'
import Money from '~/components/money.vue'
import CategoryChart from '~/components/reports/category_chart.vue'
import CategoryTable from '~/components/reports/category_table.vue'
import ChangeNote from '~/components/reports/change_note.vue'
import HiddenNote from '~/components/reports/hidden_note.vue'
import MonthsChart from '~/components/reports/months_chart.vue'
import PeriodPicker from '~/components/reports/period_picker.vue'
import WhoPaidChart from '~/components/reports/who_paid_chart.vue'
import WhoPaidTable from '~/components/reports/who_paid_table.vue'
import { Card, CardContent } from '~/components/ui/card'
import { useMemberName, type Contributions } from '~/lib/contributions'

defineOptions({ layout: AppLayout })

type Kind = 'income' | 'expense'
type Change = { current: number; previous: number; change: number }
type Category = Change & { categoryId: number; name: string; archived: boolean }

const props = defineProps<{
  /** Null when "period" was chosen by its first and last day */
  month: string | null
  currentMonth: string
  today: string
  period: Period
  previous: Period
  next: Period | null
  series: { month: string; income: number; expense: number; net: number }[]
  totals: { income: Change; expense: Change; net: Change }
  comparison: Change & {
    kind: Kind
    categories: (Category & { direct: Change; subcategories: Category[] })[]
  }
  hasHiddenAccounts: boolean
  contributions: Contributions
}>()

/** What is shown: a month, or a period */
const dates = computed(() => props.month ?? props.period)

function href(target = dates.value, kind: Kind = props.comparison.kind) {
  const query = new URLSearchParams()
  if (typeof target !== 'string') {
    query.set('from', target.start)
    query.set('to', target.end)
  } else if (target !== props.currentMonth) query.set('month', target)
  if (kind !== 'expense') query.set('kind', kind)

  const path = urlFor('reports.index')
  return query.size ? `${path}?${query}` : path
}

const currentName = computed(() =>
  props.month ? monthName(props.month, 'short') : periodName(props.period)
)
const previousName = computed(() =>
  props.month ? monthName(shiftMonth(props.month, -1), 'short') : periodName(props.previous)
)
/** For sentences: "in March 2026", or "from 28 Feb 2026 to 27 Mar 2026" */
const when = computed(() => (props.month ? `in ${monthName(props.month)}` : inPeriod(props.period)))
const before = computed(() => (props.month ? 'the month before' : 'the period before'))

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

/** Categories with nothing in this time have no bar, but stay in the table */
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
      <PeriodPicker
        :month="month"
        :current-month="currentMonth"
        :today="today"
        :period="period"
        :previous="previous"
        :next="next"
        :href-for="(target) => href(target)"
      />
      <p class="text-muted-foreground text-sm">
        Transfers, card payments and loans are not counted.
        <template v-if="month === currentMonth">
          This month is still going, and is compared with the whole of
          {{ monthName(shiftMonth(month, -1)) }}.
        </template>
        <template v-else-if="!month && period.end > today">
          This period is still going, and is compared with the whole of {{ previousName }}.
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
              {{ previousName }}:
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
            :href="href(dates, item.kind)"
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
            No {{ noun.toLowerCase() }} entered {{ when }} or in {{ before }}.
          </p>
          <template v-else>
            <CategoryChart
              v-if="bars.length"
              :categories="bars"
              :kind="comparison.kind"
              :current-name="currentName"
              :previous-name="previousName"
              :label="`Bar chart of ${noun.toLowerCase()} by category ${when}. The figures are in the table below.`"
            />
            <p v-else class="text-muted-foreground text-sm">
              No {{ noun.toLowerCase() }} entered {{ when }}.
            </p>
            <CategoryTable
              :comparison="comparison"
              :dates="dates"
              :previous-name="previousName"
              :caption="`${noun} by category ${when} and in ${before}`"
            />
          </template>
        </CardContent>
      </Card>
    </section>

    <section v-if="showWhoPaid" id="who-paid" aria-labelledby="who-paid-heading">
      <h2 id="who-paid-heading" class="mb-2 font-semibold">Who paid {{ when }}</h2>
      <Card class="py-4">
        <CardContent class="grid grid-cols-1 gap-4 px-3 sm:px-4">
          <p class="text-muted-foreground text-sm">
            A cost counts for the owner of the account that paid it, whoever entered it. Spent on
            them is personal costs that were for that person, whoever paid.
          </p>
          <p v-if="contributions.totals.total === 0" class="text-muted-foreground text-sm">
            Nothing was spent {{ when }}.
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
              :label="`Bar chart of who paid ${when}, household and personal costs. The figures are in the table below.`"
            />
            <WhoPaidTable
              :contributions="contributions"
              :dates="dates"
              :caption="`Who paid ${when}`"
            />
          </template>
        </CardContent>
      </Card>
    </section>
  </Page>
</template>
