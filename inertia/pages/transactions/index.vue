<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ArrowLeftRight, ListFilter } from '@lucide/vue'
import { router } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import type { Data } from '@generated/data'
import { urlFor } from '~/client'
import { openNewEntry } from '~/lib/entry_form'
import type { OtherEntry } from '~/lib/entries'
import { inPeriod, monthName, setDates, type Dates, type Period } from '~/lib/months'
import AppLayout from '~/layouts/app.vue'
import Page from '~/components/page.vue'
import Money from '~/components/money.vue'
import PeriodPicker from '~/components/period_picker.vue'
import ResponsiveDialog from '~/components/responsive_dialog.vue'
import EntryDays from '~/components/transactions/entry_days.vue'
import FilterFields, { type Filters } from '~/components/transactions/filter_fields.vue'
import { Badge } from '~/components/ui/badge'
import { Button } from '~/components/ui/button'
import { Card, CardContent } from '~/components/ui/card'

defineOptions({ layout: AppLayout })

const props = defineProps<{
  entries: Data.Transaction[]
  /** Of other households, on the account of the filter */
  otherEntries: OtherEntry[]
  filters: {
    month: string | null
    /** Any first and last day, in place of a month */
    period: Period | null
    type: string | null
    accountId: number | null
    categoryId: number | null
    personId: number | null
    forWhom: 'household' | 'personal' | number | null
    search: string | null
    page: number
  }
  pagination: { page: number; lastPage: number; total: number }
  totals: { income: number; expense: number }
  hasAnyEntry: boolean
  currentMonth: string
  today: string
  /** What is shown and beside it, or this month for all time. "next" is null when it has not started. */
  dates: { period: Period; previous: Period; next: Period | null }
  accounts: Data.AccountOption[]
  categories: Data.CategoryOption[]
  people: Data.User[]
  /** Whom the list is filtered by who has left, as "people" has only members */
  formerChosen: {
    person: { id: number; name: string } | null
    for: { id: number; name: string } | null
  }
}>()

const applied = computed<Filters>(() => ({
  type: props.filters.type ?? '',
  account: String(props.filters.accountId ?? ''),
  category: String(props.filters.categoryId ?? ''),
  person: String(props.filters.personId ?? ''),
  for: String(props.filters.forWhom ?? ''),
  q: props.filters.search ?? '',
}))
const activeCount = computed(() => Object.values(applied.value).filter(Boolean).length)
const none: Filters = { type: '', account: '', category: '', person: '', for: '', q: '' }

/** Null is all time */
const shown = computed<Dates>(() => props.filters.period ?? props.filters.month)
const mode = computed(() => {
  if (props.filters.period) return 'range'
  return props.filters.month ? 'month' : 'all'
})

/** The list's address with these dates, filters and page. What is left out stays, but for the page. */
function href(change: { dates?: Dates; filters?: Filters; page?: number } = {}): string {
  const dates = change.dates === undefined ? shown.value : change.dates
  const query = new URLSearchParams()
  if (dates !== props.currentMonth) setDates(query, dates)
  for (const [key, value] of Object.entries(change.filters ?? applied.value)) {
    if (value) query.set(key, value)
  }
  if (change.page && change.page > 1) query.set('page', String(change.page))

  const path = urlFor('transactions.index')
  return query.size ? `${path}?${query}` : path
}

function apply(filters: Filters) {
  router.get(href({ filters }), {}, { preserveState: true, preserveScroll: true, replace: true })
}

/* The inline filters apply at once, the phone's only when asked to */
const draft = ref<Filters>({ ...applied.value })
watch(applied, (filters) => (draft.value = { ...filters }))
const drawerOpen = ref(false)

function openFilters() {
  draft.value = { ...applied.value }
  drawerOpen.value = true
}

function applyDraft() {
  drawerOpen.value = false
  apply(draft.value)
}

const noneThen = computed(() => {
  const { month, period } = props.filters
  if (period) return `There are no entries ${inPeriod(period)}.`
  return month ? `There are no entries in ${monthName(month)}.` : 'There are no entries.'
})

const pageLink = 'h-11 md:h-9'
</script>

<template>
  <Page title="Transactions">
    <div class="flex flex-col gap-3">
      <PeriodPicker
        :mode="mode"
        offers-all
        :month="filters.month"
        :current-month="currentMonth"
        :today="today"
        :period="dates.period"
        :previous="dates.previous"
        :next="dates.next"
        :href-for="(target) => href({ dates: target })"
      />
      <div class="flex flex-wrap items-center gap-2" :class="{ 'md:hidden': !activeCount }">
        <Button variant="outline" class="h-11 md:hidden" @click="openFilters">
          <ListFilter />
          Filters
          <Badge v-if="activeCount">{{ activeCount }}<span class="sr-only">active</span></Badge>
        </Button>
        <Button v-if="activeCount" as-child variant="ghost" class="h-11 md:h-9">
          <Link :href="href({ filters: none })">Clear filters</Link>
        </Button>
      </div>

      <FilterFields
        v-model="draft"
        id-prefix="filter"
        class="max-md:hidden"
        :accounts="accounts"
        :categories="categories"
        :people="people"
        :former-chosen="formerChosen"
        @change="apply(draft)"
      />
    </div>

    <template v-if="pagination.total">
      <dl class="grid grid-cols-2 gap-3">
        <Card class="py-3">
          <CardContent class="px-3 sm:px-4">
            <dt class="text-muted-foreground text-sm">Income</dt>
            <dd class="text-lg font-semibold wrap-anywhere">
              <Money :paisa="totals.income" class="whitespace-normal" />
            </dd>
          </CardContent>
        </Card>
        <Card class="py-3">
          <CardContent class="px-3 sm:px-4">
            <dt class="text-muted-foreground text-sm">Expense</dt>
            <dd class="text-lg font-semibold wrap-anywhere">
              <Money :paisa="totals.expense" class="whitespace-normal" />
            </dd>
          </CardContent>
        </Card>
      </dl>
      <p class="text-muted-foreground -my-3 text-sm" role="status">
        {{ pagination.total }} {{ pagination.total === 1 ? 'entry' : 'entries' }}. Transfers and
        loans are not income or expense.
        <template v-if="otherEntries.length">
          Entries of other households are part of the balance, but not of these totals.
        </template>
      </p>

      <EntryDays :entries="entries" :other-entries="otherEntries" />

      <nav
        v-if="pagination.lastPage > 1"
        aria-label="Pages"
        class="flex items-center justify-between gap-2"
      >
        <Button v-if="pagination.page > 1" as-child variant="outline" :class="pageLink">
          <Link :href="href({ page: pagination.page - 1 })">Previous</Link>
        </Button>
        <Button v-else variant="outline" :class="pageLink" disabled>Previous</Button>
        <p class="text-muted-foreground text-sm">
          Page {{ pagination.page }} of {{ pagination.lastPage }}
        </p>
        <Button
          v-if="pagination.page < pagination.lastPage"
          as-child
          variant="outline"
          :class="pageLink"
        >
          <Link :href="href({ page: pagination.page + 1 })">Next</Link>
        </Button>
        <Button v-else variant="outline" :class="pageLink" disabled>Next</Button>
      </nav>
    </template>

    <Card v-else>
      <CardContent class="flex flex-col items-center gap-3 py-8 text-center">
        <span class="bg-muted flex size-12 items-center justify-center rounded-full">
          <ArrowLeftRight class="text-muted-foreground size-6" aria-hidden="true" />
        </span>
        <template v-if="!hasAnyEntry">
          <h2 class="font-semibold">No transactions yet</h2>
          <p class="text-muted-foreground max-w-sm text-sm">
            Record what you spend, earn and move between accounts.
          </p>
          <Button class="h-11 md:h-9" @click="openNewEntry">Add your first transaction</Button>
        </template>
        <template v-else>
          <h2 class="font-semibold">Nothing found</h2>
          <p class="text-muted-foreground max-w-sm text-sm">
            {{ activeCount ? 'No entries match these filters.' : noneThen }}
          </p>
          <div class="flex flex-wrap justify-center gap-2">
            <Button v-if="activeCount" as-child variant="outline" class="h-11 md:h-9">
              <Link :href="href({ filters: none })">Clear filters</Link>
            </Button>
            <Button
              v-if="filters.month || filters.period"
              as-child
              variant="outline"
              class="h-11 md:h-9"
            >
              <Link :href="href({ dates: null })">Show all time</Link>
            </Button>
          </div>
        </template>
      </CardContent>
    </Card>

    <ResponsiveDialog v-model:open="drawerOpen" title="Filters">
      <div class="grid gap-4">
        <FilterFields
          v-model="draft"
          id-prefix="drawer-filter"
          :accounts="accounts"
          :categories="categories"
          :people="people"
          :former-chosen="formerChosen"
        />
        <div class="grid grid-cols-2 gap-2">
          <Button variant="outline" class="h-11" @click="draft = { ...none }">Reset</Button>
          <Button class="h-11" @click="applyDraft">Show entries</Button>
        </div>
      </div>
    </ResponsiveDialog>
  </Page>
</template>
