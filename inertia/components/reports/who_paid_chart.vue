<script setup lang="ts">
/**
 * Each member's household and personal costs paid in a month, as horizontal stacked
 * bars. Members who paid nothing have no bar; the table below has every member.
 */
import { computed, ref } from 'vue'
import { useMediaQuery } from '@vueuse/core'
import { VisAxis, VisStackedBar, VisXYContainer } from '@unovis/vue'
import { StackedBar } from '@unovis/ts'
// eslint-disable-next-line @adonisjs/no-backend-import-in-frontend
import { compactTaka } from '#services/money'
import { ChartContainer, type ChartConfig } from '~/components/ui/chart'
import ChartTooltip from '~/components/reports/chart_tooltip.vue'
import { useChartTooltip } from '~/components/reports/use_chart_tooltip'
import { taka } from '~/lib/money'

type Bar = {
  name: string
  /** Their name without the words, for someone who has left */
  former?: string
  household: number
  personal: number
  total: number
}

const props = defineProps<{
  /** In the order of the table */
  members: Bar[]
  label: string
}>()

const colors = ['var(--chart-expense)', 'var(--chart-personal)']
// No "color" here: ChartContainer would add a style element without the nonce
const config: ChartConfig = {
  household: { label: 'Household costs' },
  personal: { label: 'Personal costs' },
}

/** Unovis counts horizontal bars from the bottom. Members with nothing paid have no bar. */
const data = computed(() => props.members.filter((row) => row.total > 0).reverse())
const height = computed(() => data.value.length * 36 + 32)

const x = (_: Bar, index: number) => index
const ys = [(row: Bar) => row.household, (row: Bar) => row.personal]
const color = (_: Bar, index: number) => colors[index]
const ticks = computed(() => data.value.map((_, index) => index))

const wide = useMediaQuery('(min-width: 640px)')
function nameTick(index: number) {
  const bar = data.value[index]
  if (!bar) return ''
  // Shortened, the words for someone who has left must not be what gets lost
  const mark = bar.former ? ' (former)' : ''
  const name = bar.former ?? bar.name
  const most = (wide.value ? 24 : 15) - mark.length
  return (name.length > most ? `${name.slice(0, most - 1).trimEnd()}…` : name) + mark
}

const chart = ref<HTMLElement | null>(null)
const { tip, show, leave } = useChartTooltip<Bar>(
  chart,
  'y',
  () => props.members,
  StackedBar.selectors
)
const rows = computed(() => {
  const row = tip.value?.datum
  if (!row) return []
  return [
    { label: 'Household', value: taka(row.household), color: colors[0] },
    { label: 'Personal', value: taka(row.personal), color: colors[1] },
    { label: 'Total paid', value: taka(row.total) },
  ]
})
</script>

<template>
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
      class="aspect-auto [--vis-axis-grid-color:var(--border)]"
      :style="{ height: `${height}px` }"
    >
      <VisXYContainer :data="data" :height="height" :y-domain="[-0.5, data.length - 0.5]">
        <VisStackedBar
          orientation="horizontal"
          :x="x"
          :y="ys"
          :color="color"
          :data-step="1"
          :bar-padding="0"
          :rounded-corners="4"
        />
        <VisAxis
          type="y"
          :tick-values="ticks"
          :tick-format="nameTick"
          :tick-text-width="wide ? 180 : 110"
          :grid-line="false"
          :tick-line="false"
          :domain-line="false"
        />
        <VisAxis
          type="x"
          :tick-format="compactTaka"
          :num-ticks="wide ? 5 : 3"
          :tick-line="false"
          :tick-text-hide-overlapping="true"
        />
      </VisXYContainer>
    </ChartContainer>
    <ChartTooltip
      v-if="tip"
      :x="tip.x"
      :y="tip.y"
      :flip="tip.flip"
      :title="tip.datum.name"
      :rows="rows"
    />
  </div>
</template>
