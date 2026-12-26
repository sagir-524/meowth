<script setup lang="ts">
/**
 * Steps through months with previous and next buttons, and a link back to this
 * month. "hrefFor" gives the link to a month, keeping the page's other choices.
 * The next button is disabled from "last" on.
 */
import { ChevronLeft, ChevronRight } from '@lucide/vue'
import { Link } from '@adonisjs/inertia/vue'
import { monthName, shiftMonth } from '~/lib/months'
import { Button } from '~/components/ui/button'

const props = defineProps<{
  month: string
  currentMonth: string
  /** The latest month that can be shown. Defaults to this month. */
  last?: string
  hrefFor: (month: string) => string
}>()

const latest = () => props.last ?? props.currentMonth
</script>

<template>
  <div class="flex flex-wrap items-center gap-2">
    <div class="flex items-center gap-1">
      <Button as-child variant="outline" class="size-11 md:size-9">
        <Link :href="hrefFor(shiftMonth(month, -1))" aria-label="Previous month">
          <ChevronLeft />
        </Link>
      </Button>
      <h2 class="min-w-32 text-center font-semibold" aria-live="polite">
        {{ monthName(month) }}
      </h2>
      <Button v-if="month < latest()" as-child variant="outline" class="size-11 md:size-9">
        <Link :href="hrefFor(shiftMonth(month, 1))" aria-label="Next month">
          <ChevronRight />
        </Link>
      </Button>
      <Button v-else variant="outline" class="size-11 md:size-9" aria-label="Next month" disabled>
        <ChevronRight />
      </Button>
    </div>
    <Button v-if="month !== currentMonth" as-child variant="ghost" class="h-11 md:h-9">
      <Link :href="hrefFor(currentMonth)">This month</Link>
    </Button>
  </div>
</template>
