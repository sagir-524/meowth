<script setup lang="ts">
/** Income against spending, month by month, with the same figures as a table */
import { computed, ref } from 'vue'
import { ChevronRight } from '@lucide/vue'
import { VisAxis, VisGroupedBar, VisXYContainer } from '@unovis/vue'
// Written to run in the browser too, like the other money rules
// eslint-disable-next-line @adonisjs/no-backend-import-in-frontend
import { compactTaka } from '#services/money'
import Money from '~/components/money.vue'
import { ChartContainer, type ChartConfig } from '~/components/ui/chart'
import ChartTooltip from '~/components/reports/chart_tooltip.vue'
import { useChartTooltip } from '~/components/reports/use_chart_tooltip'
import { taka } from '~/lib/money'
import { formatDate, monthName } from '~/lib/months'

type Month = { month: string; income: number; expense: number; net: number }

const props = defineProps<{ series: Month[] }>()

// No "color" here: ChartContainer would add a style element without the nonce
const config = {
  income: { label: 'Income' },
  expense: { label: 'Spending' },
} satisfies ChartConfig
const colors = ['var(--chart-income)', 'var(--chart-expense)']

const x = (_: Month, index: number) => index
const y = [(row: Month) => row.income, (row: Month) => row.expense]
const color = (_: Month, index: number) => colors[index]
const ticks = computed(() => props.series.map((_, index) => index))
const monthTick = (index: number) => {
  const row = props.series[index]
  return row ? formatDate(`${row.month}-01`, { month: 'short' }) : ''
}

const empty = computed(() => props.series.every((row) => !row.income && !row.expense))
const label = computed(
  () =>
    `Bar chart of income and spending each month from ${monthName(props.series[0].month)} to ${monthName(props.series.at(-1)!.month)}. The figures are in the table below.`
)

const chart = ref<HTMLElement | null>(null)
const { tip, show, leave } = useChartTooltip<Month>(chart, 'x', () => props.series)

const rows = computed(() => {
  const row = tip.value?.datum
  if (!row) return []
  return [
    { label: 'Income', value: taka(row.income), color: colors[0] },
    { label: 'Spending', value: taka(row.expense), color: colors[1] },
    { label: 'Net', value: taka(row.net) },
  ]
})
</script>

<template>
  <p v-if="empty" class="text-muted-foreground text-sm">
    No income or spending was entered in these 12 months.
  </p>
  <template v-else>
    <ul class="flex gap-4 text-sm" aria-hidden="true">
      <li
        v-for="(item, index) in Object.values(config)"
        :key="item.label"
        class="flex items-center gap-1.5"
      >
        <span class="size-2.5 rounded-xs" :style="{ backgroundColor: colors[index] }" />
        {{ item.label }}
      </li>
    </ul>
    <div
      ref="chart"
      role="img"
      :aria-label="label"
      class="relative touch-pan-y"
      @pointermove="show"
      @pointerdown="show"
      @pointerleave="leave"
    >
      <ChartContainer
        :config="config"
        class="aspect-auto h-64 [--vis-axis-grid-color:var(--border)]"
      >
        <VisXYContainer :data="series" :height="256" :x-domain="[-0.5, series.length - 0.5]">
          <VisGroupedBar
            :x="x"
            :y="y"
            :color="color"
            :data-step="1"
            :group-padding="0.25"
            :group-max-width="50"
            :bar-padding="0.1"
            :rounded-corners="4"
          />
          <VisAxis
            type="x"
            :tick-values="ticks"
            :tick-format="monthTick"
            :grid-line="false"
            :tick-line="false"
            :tick-text-hide-overlapping="true"
          />
          <VisAxis
            type="y"
            :tick-format="compactTaka"
            :num-ticks="4"
            :domain-line="false"
            :tick-line="false"
          />
        </VisXYContainer>
      </ChartContainer>
      <ChartTooltip
        v-if="tip"
        :x="tip.x"
        :y="tip.y"
        :flip="tip.flip"
        :title="monthName(tip.datum.month)"
        :rows="rows"
      />
    </div>

    <details class="group">
      <summary
        class="focus-visible:ring-ring flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-md text-sm font-medium outline-none focus-visible:ring-[3px] md:min-h-9 [&::-webkit-details-marker]:hidden"
      >
        <ChevronRight class="size-4 transition-transform group-open:rotate-90" aria-hidden="true" />
        Show as a table
      </summary>
      <table class="w-full text-sm">
        <caption class="sr-only">
          Income, spending and net each month
        </caption>
        <thead class="max-sm:sr-only">
          <tr class="text-muted-foreground border-b text-right">
            <th scope="col" class="py-2 text-left font-medium">Month</th>
            <th scope="col" class="py-2 pl-3 font-medium">Income</th>
            <th scope="col" class="py-2 pl-3 font-medium">Spending</th>
            <th scope="col" class="py-2 pl-3 font-medium">Net</th>
          </tr>
        </thead>
        <tbody class="divide-y">
          <!-- On phones each month is a block, with the column names beside the amounts -->
          <tr v-for="row in series" :key="row.month" class="max-sm:block max-sm:py-2">
            <th scope="row" class="py-2 text-left font-medium max-sm:block max-sm:py-0">
              {{ monthName(row.month, 'short') }}
            </th>
            <td
              v-for="(amount, name) in {
                Income: row.income,
                Spending: row.expense,
                Net: row.net,
              }"
              :key="name"
              class="py-2 pl-3 text-right max-sm:flex max-sm:justify-between max-sm:gap-3 max-sm:py-0 max-sm:pl-0"
            >
              <span class="text-muted-foreground sm:hidden" aria-hidden="true">{{ name }}</span>
              <Money :paisa="amount" />
            </td>
          </tr>
        </tbody>
      </table>
    </details>
  </template>
</template>
