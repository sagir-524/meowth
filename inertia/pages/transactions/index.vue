<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ArrowLeftRight, ChevronLeft, ChevronRight, ListFilter } from '@lucide/vue'
import { router, usePage } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import type { Data } from '@generated/data'
import { urlFor } from '~/client'
import { openEditEntry, openNewEntry } from '~/lib/entry_form'
import AppLayout from '~/layouts/app.vue'
import Page from '~/components/page.vue'
import Money from '~/components/money.vue'
import ResponsiveDialog from '~/components/responsive_dialog.vue'
import EntryRow from '~/components/transactions/entry_row.vue'
import FilterFields, { type Filters } from '~/components/transactions/filter_fields.vue'
import { Badge } from '~/components/ui/badge'
import { Button } from '~/components/ui/button'
import { Card, CardContent } from '~/components/ui/card'

defineOptions({ layout: AppLayout })

const props = defineProps<{
  entries: Data.Transaction[]
  filters: {
    month: string | null
    type: string | null
    accountId: number | null
    categoryId: number | null
    personId: number | null
    search: string | null
    page: number
  }
  pagination: { page: number; lastPage: number; total: number }
  totals: { income: number; expense: number }
  hasAnyEntry: boolean
  currentMonth: string
  accounts: Data.AccountOption[]
  categories: Data.CategoryOption[]
  people: Data.User[]
}>()

const page = usePage()

const applied = computed<Filters>(() => ({
  type: props.filters.type ?? '',
  account: String(props.filters.accountId ?? ''),
  category: String(props.filters.categoryId ?? ''),
  person: String(props.filters.personId ?? ''),
  q: props.filters.search ?? '',
}))
const activeCount = computed(() => Object.values(applied.value).filter(Boolean).length)
const none: Filters = { type: '', account: '', category: '', person: '', q: '' }

/** The list's address for a month (null is all time), filters and page */
function href(change: { month?: string | null; filters?: Filters; page?: number } = {}): string {
  const month = change.month === undefined ? props.filters.month : change.month
  const query = new URLSearchParams()
  if (month !== props.currentMonth) query.set('month', month ?? 'all')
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

function shift(month: string, by: number) {
  const [year, number] = month.split('-').map(Number)
  return new Date(Date.UTC(year, number - 1 + by, 1)).toISOString().slice(0, 7)
}

const format = (date: string, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('en-GB', { ...options, timeZone: 'UTC' }).format(new Date(date))

const monthLabel = computed(() =>
  props.filters.month
    ? format(`${props.filters.month}-01`, { month: 'long', year: 'numeric' })
    : 'All time'
)

function dayLabel(date: string) {
  if (date === page.props.entryForm?.today) return 'Today'
  if (date === page.props.entryForm?.yesterday) return 'Yesterday'
  return format(date, { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' })
}

const days = computed(() => {
  const groups: { date: string; entries: Data.Transaction[] }[] = []
  for (const entry of props.entries) {
    const last = groups.at(-1)
    if (last?.date === entry.date) last.entries.push(entry)
    else groups.push({ date: entry.date, entries: [entry] })
  }
  return groups
})

const pageLink = 'h-11 md:h-9'
</script>

<template>
  <Page title="Transactions">
    <div class="flex flex-col gap-3">
      <div class="flex flex-wrap items-center gap-2">
        <div class="flex items-center gap-1">
          <Button v-if="filters.month" as-child variant="outline" class="size-11 md:size-9">
            <Link :href="href({ month: shift(filters.month, -1) })" aria-label="Previous month">
              <ChevronLeft />
            </Link>
          </Button>
          <h2 class="min-w-32 text-center font-semibold" aria-live="polite">{{ monthLabel }}</h2>
          <Button v-if="filters.month" as-child variant="outline" class="size-11 md:size-9">
            <Link :href="href({ month: shift(filters.month, 1) })" aria-label="Next month">
              <ChevronRight />
            </Link>
          </Button>
        </div>
        <Button as-child variant="ghost" class="h-11 md:h-9">
          <Link :href="href({ month: filters.month ? null : currentMonth })">
            {{ filters.month ? 'All time' : 'This month' }}
          </Link>
        </Button>
        <Button variant="outline" class="ml-auto h-11 md:hidden" @click="openFilters">
          <ListFilter />
          Filters
          <Badge v-if="activeCount">{{ activeCount }}<span class="sr-only">active</span></Badge>
        </Button>
        <Button v-if="activeCount" as-child variant="ghost" class="h-11 md:ml-auto md:h-9">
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
        {{ pagination.total }} {{ pagination.total === 1 ? 'entry' : 'entries' }}. Transfers are not
        income or expense.
      </p>

      <section v-for="day in days" :key="day.date" :aria-labelledby="`day-${day.date}`">
        <h2 :id="`day-${day.date}`" class="text-muted-foreground mb-2 text-sm font-semibold">
          {{ dayLabel(day.date) }}
        </h2>
        <Card class="overflow-hidden py-0">
          <ul class="divide-y">
            <EntryRow
              v-for="entry in day.entries"
              :key="entry.id"
              :entry="entry"
              @edit="openEditEntry(entry)"
            />
          </ul>
        </Card>
      </section>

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
            {{
              activeCount
                ? 'No entries match these filters.'
                : `There are no entries in ${monthLabel}.`
            }}
          </p>
          <div class="flex flex-wrap justify-center gap-2">
            <Button v-if="activeCount" as-child variant="outline" class="h-11 md:h-9">
              <Link :href="href({ filters: none })">Clear filters</Link>
            </Button>
            <Button v-if="filters.month" as-child variant="outline" class="h-11 md:h-9">
              <Link :href="href({ month: null })">Show all time</Link>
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
        />
        <div class="grid grid-cols-2 gap-2">
          <Button variant="outline" class="h-11" @click="draft = { ...none }">Reset</Button>
          <Button class="h-11" @click="applyDraft">Show entries</Button>
        </div>
      </div>
    </ResponsiveDialog>
  </Page>
</template>
