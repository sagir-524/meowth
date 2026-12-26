<script setup lang="ts">
/**
 * One category's limit for a month: its name, what was spent, the limit and
 * what is left, with a progress bar. The status is also written out, so colour
 * is not the only sign of being over.
 */
import { computed } from 'vue'
import { Link } from '@adonisjs/inertia/vue'
import { categoryEntriesHref, archivedLabel } from '~/lib/entries'
import { limitStatus, usedPercent, type BudgetCategory } from '~/lib/budgets'
import { monthName } from '~/lib/months'
import { taka } from '~/lib/money'
import Money from '~/components/money.vue'
import { Badge } from '~/components/ui/badge'
import { Button } from '~/components/ui/button'

const props = defineProps<{ category: BudgetCategory; month: string; nested?: boolean }>()
defineEmits<{ edit: [] }>()

const label = computed(() => archivedLabel(props.category.name, props.category.archived))
const hasLimit = computed(() => props.category.limit !== null)
const short = computed(() => monthName(props.month, 'short'))
const percent = computed(() =>
  props.category.limit === null ? 0 : usedPercent(props.category.spent, props.category.limit)
)
const status = computed(() =>
  props.category.saved === null ? '' : limitStatus(props.category.saved)
)
const over = computed(() => (props.category.saved ?? 0) < 0)

const noLimit = computed(() =>
  props.category.source === 'override' ? `No limit in ${short.value}` : 'No limit'
)
</script>

<template>
  <li class="grid gap-2 px-4 py-3" :class="nested ? 'pl-8 sm:pl-12' : ''">
    <div class="flex items-start justify-between gap-3">
      <div class="min-w-0 flex-1">
        <Link
          :href="categoryEntriesHref(category.categoryId, month)"
          class="focus-visible:ring-ring rounded-sm font-medium break-words underline-offset-4 outline-none hover:underline focus-visible:ring-[3px]"
          :class="nested ? 'text-sm' : ''"
        >
          {{ label }}
        </Link>
        <p class="text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
          <span>Spent <Money :paisa="category.spent" /></span>
          <span v-if="hasLimit">Limit <Money :paisa="category.limit!" /></span>
          <span v-else>{{ noLimit }}</span>
          <Badge v-if="hasLimit && category.source === 'override'" variant="outline"
            >Only {{ short }}</Badge
          >
        </p>
      </div>
      <Button
        v-if="!category.archived"
        variant="outline"
        class="h-11 shrink-0 md:h-9"
        :aria-label="`${hasLimit || category.source ? 'Change' : 'Set'} limit for ${category.name}`"
        @click="$emit('edit')"
      >
        {{ hasLimit || category.source ? 'Change limit' : 'Set a limit' }}
      </Button>
    </div>

    <template v-if="hasLimit">
      <div
        role="progressbar"
        aria-valuemin="0"
        aria-valuemax="100"
        :aria-valuenow="percent"
        :aria-valuetext="`${taka(category.spent)} spent of ${taka(category.limit!)}. ${status}`"
        :aria-label="`Limit for ${category.name}`"
        class="bg-muted h-2.5 w-full overflow-hidden rounded-full"
      >
        <div
          class="h-full rounded-full"
          :class="over ? 'bg-destructive' : 'bg-primary'"
          :style="{ width: `${percent}%` }"
        />
      </div>
      <p class="text-sm font-medium" :class="over ? 'text-destructive' : ''">{{ status }}</p>
    </template>
  </li>
</template>
