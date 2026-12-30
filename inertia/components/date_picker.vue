<script setup lang="ts">
/**
 * A date to choose from a calendar, as "YYYY-MM-DD" text, or "" for none. Goes
 * in a FormField, with its `attrs`. The server checks the date again, as "min"
 * or "max" can change after it was chosen.
 *
 * "today" is the server's, in Asia/Dhaka. The calendar takes the browser's for
 * its mark, so there is no mark while the two are not the same day.
 */
import { computed, ref } from 'vue'
import { CalendarIcon } from '@lucide/vue'
import { getLocalTimeZone, parseDate, today as todayIn } from '@internationalized/date'
import type { DateValue } from 'reka-ui'
import { createYearRange } from 'reka-ui/date'
import { longDate } from '~/lib/scheduled'
import { cn } from '~/lib/utils'
import { Button } from '~/components/ui/button'
import { Calendar } from '~/components/ui/calendar'
import { Popover, PopoverContent, PopoverTrigger } from '~/components/ui/popover'

defineOptions({ inheritAttrs: false })
const props = defineProps<{
  id: string
  today: string
  min?: string
  max?: string
  /** Whether it can be emptied again */
  clearable?: boolean
  disabled?: boolean
  ariaDescribedby?: string
  class?: string
}>()

const value = defineModel<string>({ required: true })
const open = ref(false)

const parse = (date?: string) => (date ? parseDate(date) : undefined)
const selected = computed(() => parse(value.value))
const min = computed(() => parse(props.min))
const max = computed(() => parse(props.max))

/** The month to open at, which has a day that can be chosen */
const start = computed(() => {
  const date = selected.value ?? parseDate(props.today)
  if (min.value && date.compare(min.value) < 0) return min.value
  if (max.value && date.compare(max.value) > 0) return max.value
  return date
})
const years = computed(() =>
  createYearRange({
    start: min.value ?? start.value.subtract({ years: 20 }),
    end: max.value ?? start.value.add({ years: 10 }),
  })
)
const todayAllowed = computed(
  () => (!props.min || props.today >= props.min) && (!props.max || props.today <= props.max)
)
const marksToday = computed(
  () => open.value && todayIn(getLocalTimeZone()).toString() === props.today
)

function choose(date: string) {
  value.value = date
  open.value = false
}

/** Choosing the selected day again gives undefined, which keeps it */
function pick(date?: DateValue) {
  if (date) choose(date.toString())
  else open.value = false
}

/** So that the arrow keys work at once. The calendar's own "initialFocus" comes too early. */
function focusDay(event: Event) {
  const calendar = event.target as HTMLElement
  calendar.querySelector<HTMLElement>('[data-slot=calendar-cell-trigger][tabindex="0"]')?.focus()
}
</script>

<template>
  <Popover v-model:open="open">
    <PopoverTrigger as-child>
      <!-- The label is the button's name, so the date is in its description -->
      <Button
        v-bind="$attrs"
        :id="id"
        type="button"
        variant="outline"
        :disabled="disabled"
        :aria-describedby="[`${id}-value`, ariaDescribedby].filter(Boolean).join(' ')"
        :class="
          cn(
            'h-11 w-full min-w-0 justify-between px-3 font-normal md:h-9',
            !value && 'text-muted-foreground',
            props.class
          )
        "
      >
        <span :id="`${id}-value`" class="truncate">
          {{ value ? longDate(value) : 'Choose a date' }}
        </span>
        <CalendarIcon class="text-muted-foreground" />
      </Button>
    </PopoverTrigger>
    <PopoverContent
      align="start"
      class="max-h-(--reka-popover-content-available-height) w-auto overflow-y-auto p-0"
      :collision-padding="8"
      aria-label="Choose a date"
      @open-auto-focus.prevent="focusDay"
    >
      <Calendar
        :model-value="selected"
        :default-placeholder="start"
        :min-value="min"
        :max-value="max"
        :year-range="years"
        layout="month-and-year"
        :class="
          cn(
            '**:data-[slot=calendar-cell-trigger]:size-11 md:**:data-[slot=calendar-cell-trigger]:size-8',
            '**:data-[slot=calendar-head-cell]:w-11 md:**:data-[slot=calendar-head-cell]:w-8',
            !marksToday &&
              '[&_[data-today]:not([data-selected]):not(:hover)]:bg-transparent! [&_[data-today]:not([data-selected])]:text-inherit!'
          )
        "
        @update:model-value="pick"
      />
      <div v-if="todayAllowed || (clearable && value)" class="flex gap-2 border-t p-2">
        <Button
          v-if="todayAllowed"
          type="button"
          variant="ghost"
          class="h-11 flex-1 md:h-8"
          @click="choose(today)"
        >
          Today
        </Button>
        <Button
          v-if="clearable && value"
          type="button"
          variant="ghost"
          class="h-11 flex-1 md:h-8"
          @click="choose('')"
        >
          Clear
        </Button>
      </div>
    </PopoverContent>
  </Popover>
</template>
