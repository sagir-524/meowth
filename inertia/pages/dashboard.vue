<script setup lang="ts">
import { computed } from 'vue'
import { ArrowLeftRight, Wallet } from '@lucide/vue'
import { usePage } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import type { Data } from '@generated/data'
import { urlFor } from '~/client'
import { archivedLabel, categoryEntriesHref } from '~/lib/entries'
import { openNewEntry } from '~/lib/entry_form'
import { monthName } from '~/lib/months'
import AppLayout from '~/layouts/app.vue'
import Page from '~/components/page.vue'
import Money from '~/components/money.vue'
import AccountSummary from '~/components/dashboard/account_summary.vue'
import HiddenNote from '~/components/reports/hidden_note.vue'
import SafeToSpend from '~/components/dashboard/safe_to_spend.vue'
import UpcomingList from '~/components/scheduled/upcoming_list.vue'
import type { UpcomingRow } from '~/lib/scheduled'
import EntryDays from '~/components/transactions/entry_days.vue'
import { useMemberName, type Contributions } from '~/lib/contributions'
import { Button } from '~/components/ui/button'
import { Card, CardContent } from '~/components/ui/card'

defineOptions({ layout: AppLayout })

const props = defineProps<{
  accounts: Data.Account[]
  safe: {
    money: number
    scheduled: number
    cardsOwed: number
    savings: number
    result: number
  }
  coming: UpcomingRow[]
  comingMore: number
  today: string
  summary: { month: string; income: number; expense: number; net: number }
  contributions: Contributions
  hasHiddenAccounts: boolean
  topCategories: { categoryId: number; name: string; archived: boolean; total: number }[]
  entries: Data.Transaction[]
}>()

/** Everything but Safe to spend is the open household's */
const page = usePage()
const household = computed(() =>
  page.props.households?.find((item) => item.id === page.props.householdId)
)

const figures = computed(() => [
  { label: 'Income', paisa: props.summary.income },
  { label: 'Spending', paisa: props.summary.expense },
  { label: 'Net', paisa: props.summary.net },
])
const nothingThisMonth = computed(() => !props.summary.income && !props.summary.expense)

/** For the length of the bars only: the first category is the largest */
const share = (total: number) => `${(total / props.topCategories[0].total) * 100}%`

/** Who paid, but only with someone to compare with and something spent */
const memberName = useMemberName()
const whoPaid = computed(() =>
  props.contributions.members.length > 1 && props.contributions.totals.total > 0
    ? props.contributions.members
    : []
)

const textLink = 'h-11 md:h-9'
</script>

<template>
  <Page title="Dashboard">
    <Card v-if="accounts.length === 0">
      <CardContent class="flex flex-col items-center gap-3 py-8 text-center">
        <span class="bg-muted flex size-12 items-center justify-center rounded-full">
          <Wallet class="text-muted-foreground size-6" aria-hidden="true" />
        </span>
        <h2 class="font-semibold">No accounts yet</h2>
        <p class="text-muted-foreground max-w-sm text-sm">
          Add your bank accounts, mobile wallets, cash and credit cards to see what you have.
        </p>
        <Button as-child class="h-11 md:h-9">
          <Link route="accounts.index">Go to accounts</Link>
        </Button>
      </CardContent>
    </Card>

    <SafeToSpend v-else :safe="safe" />

    <p v-if="household" class="text-muted-foreground -mb-3 text-sm wrap-anywhere">
      Everything below is for the household “{{ household.name }}”.
    </p>

    <section aria-labelledby="coming-heading">
      <div class="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 id="coming-heading" class="font-semibold">Coming up</h2>
        <Button as-child variant="ghost" :class="textLink">
          <Link route="scheduled.index">See scheduled costs</Link>
        </Button>
      </div>
      <Card v-if="coming.length === 0">
        <CardContent class="text-muted-foreground text-center text-sm">
          Nothing is overdue or due in the next 7 days.
        </CardContent>
      </Card>
      <Card v-else class="gap-0 py-0">
        <UpcomingList :rows="coming" :today="today" />
        <p v-if="comingMore" class="text-muted-foreground border-t px-4 py-3 text-sm">
          And {{ comingMore }} more.
        </p>
      </Card>
    </section>

    <div class="grid items-start gap-6 lg:grid-cols-2">
      <section aria-labelledby="month-heading" class="min-w-0">
        <div class="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 id="month-heading" class="font-semibold">{{ monthName(summary.month) }}</h2>
          <Button as-child variant="ghost" :class="textLink">
            <Link route="reports.index">See reports</Link>
          </Button>
        </div>
        <Card class="gap-4 py-4">
          <CardContent class="px-4">
            <dl class="grid gap-1">
              <div
                v-for="figure in figures"
                :key="figure.label"
                class="flex flex-wrap items-baseline justify-between gap-x-3"
              >
                <dt class="text-muted-foreground text-sm">{{ figure.label }}</dt>
                <dd class="ml-auto text-lg font-semibold"><Money :paisa="figure.paisa" /></dd>
              </div>
            </dl>
            <HiddenNote v-if="hasHiddenAccounts" class="mt-2" />
          </CardContent>
          <CardContent class="border-t px-4 pt-4">
            <p v-if="nothingThisMonth" class="text-muted-foreground text-sm">
              No income or spending {{ hasHiddenAccounts ? 'that you can see' : 'entered' }} this
              month yet.
            </p>
            <p v-else-if="topCategories.length === 0" class="text-muted-foreground text-sm">
              Nothing spent this month yet.
            </p>
            <template v-else>
              <h3 class="text-muted-foreground mb-1 text-sm font-semibold">Biggest spending</h3>
              <ul>
                <li v-for="category in topCategories" :key="category.categoryId">
                  <Link
                    :href="categoryEntriesHref(category.categoryId, summary.month)"
                    class="hover:bg-accent/50 focus-visible:ring-ring -mx-2 grid min-h-11 content-center gap-1 rounded-md px-2 py-1.5 outline-none focus-visible:ring-[3px]"
                  >
                    <span class="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
                      <span class="min-w-0 wrap-anywhere">
                        {{ archivedLabel(category.name, category.archived) }}
                      </span>
                      <Money :paisa="category.total" class="ml-auto font-medium" />
                    </span>
                    <span class="bg-muted block h-1.5 rounded-full" aria-hidden="true">
                      <span
                        class="bg-chart-expense block h-full rounded-full"
                        :style="{ width: share(category.total) }"
                      />
                    </span>
                  </Link>
                </li>
              </ul>
            </template>
          </CardContent>
          <CardContent v-if="whoPaid.length" class="border-t px-4 pt-4">
            <h3 class="text-muted-foreground mb-1 text-sm font-semibold">Who paid</h3>
            <ul>
              <li
                v-for="member in whoPaid"
                :key="member.person.id"
                class="flex flex-wrap items-baseline justify-between gap-x-3 py-1 text-sm"
              >
                <span class="min-w-0 wrap-anywhere">{{ memberName(member.person) }}</span>
                <Money :paisa="member.total" class="ml-auto font-medium" />
              </li>
            </ul>
            <Link
              :href="`${urlFor('reports.index')}#who-paid`"
              class="focus-visible:ring-ring mt-1 inline-flex min-h-11 items-center rounded-md text-sm underline underline-offset-4 outline-none focus-visible:ring-[3px] md:min-h-9"
            >
              See who paid in reports
            </Link>
          </CardContent>
        </Card>
      </section>

      <section v-if="accounts.length" aria-labelledby="accounts-heading" class="min-w-0">
        <div class="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 id="accounts-heading" class="font-semibold">Accounts</h2>
          <Button as-child variant="ghost" :class="textLink">
            <Link route="accounts.index">Manage accounts</Link>
          </Button>
        </div>
        <Card class="overflow-hidden py-0">
          <ul class="divide-y">
            <AccountSummary v-for="account in accounts" :key="account.id" :account="account" />
          </ul>
        </Card>
      </section>
    </div>

    <section aria-labelledby="recent-heading" class="flex flex-col gap-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h2 id="recent-heading" class="font-semibold">Recent entries</h2>
        <Button v-if="entries.length" as-child variant="ghost" :class="textLink">
          <Link :href="`${urlFor('transactions.index')}?month=all`">All transactions</Link>
        </Button>
      </div>
      <EntryDays v-if="entries.length" :entries="entries" heading="h3" />
      <Card v-else>
        <CardContent class="flex flex-col items-center gap-3 py-8 text-center">
          <span class="bg-muted flex size-12 items-center justify-center rounded-full">
            <ArrowLeftRight class="text-muted-foreground size-6" aria-hidden="true" />
          </span>
          <h3 class="font-semibold">No transactions yet</h3>
          <p class="text-muted-foreground max-w-sm text-sm">
            Record what you spend, earn and move between accounts.
          </p>
          <Button class="h-11 md:h-9" @click="openNewEntry">Add your first transaction</Button>
        </CardContent>
      </Card>
    </section>
  </Page>
</template>
