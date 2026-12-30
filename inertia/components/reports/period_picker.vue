<script setup lang="ts">
/**
 * What the reports are about: a month to step through, or any first and last day, for
 * people who count from one payday to the next. "hrefFor" gives the link to either,
 * keeping the page's other choices.
 */
import { computed, ref, watch } from 'vue'
import { ChevronLeft, ChevronRight } from '@lucide/vue'
import { parseDate } from '@internationalized/date'
import { router } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import { periodName, type Period } from '~/lib/months'
import DatePicker from '~/components/date_picker.vue'
import FormField from '~/components/form_field.vue'
import MonthSwitcher from '~/components/month_switcher.vue'
import { Button } from '~/components/ui/button'

const props = defineProps<{
  /** Null while any other period is shown */
  month: string | null
  currentMonth: string
  today: string
  period: Period
  previous: Period
  /** Null when it has not started */
  next: Period | null
  hrefFor: (dates: string | Period) => string
}>()

const modes = computed(() => [
  { label: 'Month', href: props.hrefFor(props.month ?? props.currentMonth), on: !!props.month },
  { label: 'Date range', href: props.hrefFor(props.period), on: !props.month },
])

const start = ref(props.period.start)
const end = ref(props.period.end)

/* The limits are those of app/validators/period.ts, which ignores what is outside them */
const FIRST_DAY = '1901-01-01'
const latest = computed(() =>
  start.value
    ? parseDate(start.value).add({ years: 10 }).subtract({ days: 1 }).toString()
    : undefined
)

watch(
  () => props.period,
  (period) => {
    start.value = period.start
    end.value = period.end
  }
)
watch(start, (from) => {
  if (end.value && (end.value < from || end.value > latest.value!)) end.value = ''
})

function show() {
  if (!start.value || !end.value) return
  router.get(
    props.hrefFor({ start: start.value, end: end.value }),
    {},
    { preserveState: true, preserveScroll: true }
  )
}
</script>

<template>
  <div class="flex flex-col gap-3">
    <nav
      aria-label="Month or date range"
      class="bg-muted flex w-fit max-w-full gap-1 rounded-lg p-1"
    >
      <Link
        v-for="mode in modes"
        :key="mode.label"
        :href="mode.href"
        preserve-state
        preserve-scroll
        :aria-current="mode.on ? 'true' : undefined"
        class="focus-visible:ring-ring text-muted-foreground aria-[current=true]:bg-background aria-[current=true]:text-foreground flex min-h-11 items-center rounded-md px-4 text-sm font-medium outline-none focus-visible:ring-[3px] aria-[current=true]:font-semibold aria-[current=true]:shadow-sm md:min-h-8"
      >
        {{ mode.label }}
      </Link>
    </nav>

    <MonthSwitcher
      v-if="month"
      :month="month"
      :current-month="currentMonth"
      :href-for="(target) => hrefFor(target)"
    />
    <template v-else>
      <form
        class="grid grid-cols-2 items-end gap-2 sm:flex sm:flex-wrap"
        aria-label="Date range"
        @submit.prevent="show"
      >
        <FormField id="period-from" v-slot="{ attrs }" label="From" class="min-w-0 sm:w-44">
          <DatePicker v-bind="attrs" v-model="start" :today="today" :min="FIRST_DAY" :max="today" />
        </FormField>
        <FormField id="period-to" v-slot="{ attrs }" label="To" class="min-w-0 sm:w-44">
          <DatePicker v-bind="attrs" v-model="end" :today="today" :min="start" :max="latest" />
        </FormField>
        <Button type="submit" class="h-11 max-sm:col-span-2 md:h-9" :disabled="!start || !end">
          Show
        </Button>
      </form>

      <div class="flex flex-wrap items-center gap-2">
        <div class="flex items-center gap-1">
          <Button as-child variant="outline" class="size-11 md:size-9">
            <Link :href="hrefFor(previous)" preserve-state aria-label="Previous period">
              <ChevronLeft />
            </Link>
          </Button>
          <h2 class="min-w-32 text-center font-semibold" aria-live="polite">
            {{ periodName(period) }}
          </h2>
          <Button v-if="next" as-child variant="outline" class="size-11 md:size-9">
            <Link :href="hrefFor(next)" preserve-state aria-label="Next period">
              <ChevronRight />
            </Link>
          </Button>
          <Button
            v-else
            variant="outline"
            class="size-11 md:size-9"
            aria-label="Next period"
            disabled
          >
            <ChevronRight />
          </Button>
        </div>
        <Button as-child variant="ghost" class="h-11 md:h-9">
          <Link :href="hrefFor(currentMonth)">This month</Link>
        </Button>
      </div>
    </template>
  </div>
</template>
