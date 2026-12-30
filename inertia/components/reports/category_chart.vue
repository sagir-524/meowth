<script setup lang="ts">
/** The categories of a month or period as horizontal bars. The table below has the details. */
import { computed, ref } from 'vue'
import { useMediaQuery } from '@vueuse/core'
import { VisAxis, VisGroupedBar, VisXYContainer } from '@unovis/vue'
// eslint-disable-next-line @adonisjs/no-backend-import-in-frontend
import { compactTaka } from '#services/money'
import { ChartContainer, type ChartConfig } from '~/components/ui/chart'
import ChartTooltip from '~/components/reports/chart_tooltip.vue'
import { useChartTooltip } from '~/components/reports/use_chart_tooltip'
import { taka } from '~/lib/money'

type Bar = { name: string; current: number; previous: number }

const props = defineProps<{
  /** Largest first */
  categories: Bar[]
  kind: 'income' | 'expense'
  /** What the two amounts are of, such as "Mar 2026" and "Feb 2026" */
  currentName: string
  previousName: string
  label: string
}>()

const color = computed(() => `var(--chart-${props.kind})`)
// No "color" here: ChartContainer would add a style element without the nonce
const config: ChartConfig = { current: { label: 'Amount' } }

/* Unovis counts horizontal bars from the bottom */
const data = computed(() => [...props.categories].reverse())
const height = computed(() => data.value.length * 36 + 32)

const x = (_: Bar, index: number) => index
const y = (row: Bar) => row.current
const ticks = computed(() => data.value.map((_, index) => index))

const wide = useMediaQuery('(min-width: 640px)')
function nameTick(index: number) {
  const name = data.value[index]?.name ?? ''
  const most = wide.value ? 24 : 13
  return name.length > most ? `${name.slice(0, most - 1).trimEnd()}…` : name
}

const chart = ref<HTMLElement | null>(null)
const { tip, show, leave } = useChartTooltip<Bar>(chart, 'y', () => props.categories)
const rows = computed(() => {
  const row = tip.value?.datum
  if (!row) return []
  return [
    { label: props.currentName, value: taka(row.current), color: color.value },
    { label: props.previousName, value: taka(row.previous) },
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
        <VisGroupedBar
          orientation="horizontal"
          :x="x"
          :y="y"
          :color="color"
          :data-step="1"
          :group-width="20"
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
