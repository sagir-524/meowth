<script setup lang="ts">
import { computed, ref } from 'vue'
import { HandCoins, Plus } from '@lucide/vue'
import { router } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import type { Data } from '@generated/data'
import { urlFor } from '~/client'
import { formerLabel } from '~/lib/entries'
import { directionLabel, outstandingLabel, repaidShare } from '~/lib/loans'
import { taka } from '~/lib/money'
import { longDate } from '~/lib/scheduled'
import AppLayout from '~/layouts/app.vue'
import Page from '~/components/page.vue'
import Money from '~/components/money.vue'
import ResponsiveDialog from '~/components/responsive_dialog.vue'
import LoanForm from '~/components/loans/loan_form.vue'
import LoanStatus from '~/components/loans/loan_status.vue'
import { Button } from '~/components/ui/button'
import { Card, CardContent } from '~/components/ui/card'

defineOptions({ layout: AppLayout })

const props = defineProps<{
  loans: Data.Loan[]
  totals: { owedToUs: number; owedByUs: number }
  today: string
}>()

const groups = computed(() =>
  [
    { id: 'open', title: 'Open loans', loans: props.loans.filter((loan) => !loan.settled) },
    { id: 'settled', title: 'Settled loans', loans: props.loans.filter((loan) => loan.settled) },
  ].filter((group) => group.loans.length > 0)
)

const figures = computed(() => [
  { label: 'Owed to us', paisa: props.totals.owedToUs },
  { label: 'We owe', paisa: props.totals.owedByUs },
])

const formOpen = ref(false)
/** A new form each time */
const session = ref(0)

function openForm() {
  session.value++
  formOpen.value = true
  // The page may have been open since before midnight, or choices may be new
  router.reload({ only: ['entryForm'] })
}
</script>

<template>
  <Page title="Loans" description="Money lent and borrowed, until it is paid back.">
    <template #actions>
      <Button class="h-11 md:h-9" @click="openForm">
        <Plus />
        Add loan
      </Button>
    </template>

    <Card v-if="loans.length === 0">
      <CardContent class="flex flex-col items-center gap-3 py-8 text-center">
        <span class="bg-muted flex size-12 items-center justify-center rounded-full">
          <HandCoins class="text-muted-foreground size-6" aria-hidden="true" />
        </span>
        <h2 class="font-semibold">No loans yet</h2>
        <p class="text-muted-foreground max-w-sm text-sm">
          Record money you lend or borrow, and what has been paid back.
        </p>
        <Button class="h-11 md:h-9" @click="openForm">Add your first loan</Button>
      </CardContent>
    </Card>

    <dl v-else class="grid grid-cols-2 gap-3">
      <Card v-for="figure in figures" :key="figure.label" class="py-3">
        <CardContent class="px-3 sm:px-4">
          <dt class="text-muted-foreground text-sm">{{ figure.label }}</dt>
          <dd class="text-lg font-semibold wrap-anywhere">
            <Money :paisa="figure.paisa" class="whitespace-normal" />
          </dd>
        </CardContent>
      </Card>
    </dl>

    <section v-for="group in groups" :key="group.id" :aria-labelledby="`${group.id}-heading`">
      <h2 :id="`${group.id}-heading`" class="mb-2 font-semibold">{{ group.title }}</h2>
      <Card class="overflow-hidden py-0">
        <ul class="divide-y">
          <li v-for="loan in group.loans" :key="loan.id">
            <Link
              :href="urlFor('loans.show', { id: loan.id })"
              class="hover:bg-accent/50 focus-visible:ring-ring grid gap-2 px-4 py-3 outline-none focus-visible:ring-[3px] focus-visible:ring-inset"
            >
              <span class="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
                <span class="grid min-w-0 gap-0.5">
                  <span class="font-medium wrap-anywhere">{{ loan.person }}</span>
                  <span class="text-muted-foreground text-sm">
                    {{ directionLabel(loan.direction) }} on {{ longDate(loan.date) }}
                  </span>
                  <span v-if="!loan.own" class="text-muted-foreground text-sm wrap-anywhere">
                    Added by {{ formerLabel(loan.createdBy, loan.createdByFormer) }}
                  </span>
                </span>
                <span class="ml-auto grid min-w-0 justify-items-end text-right">
                  <Money
                    :paisa="loan.outstanding"
                    class="text-lg font-semibold wrap-anywhere whitespace-normal"
                  />
                  <span class="text-muted-foreground text-sm">
                    {{ outstandingLabel(loan.direction) }}
                  </span>
                </span>
              </span>
              <span class="text-muted-foreground text-sm wrap-anywhere">
                {{ taka(loan.repaid) }} repaid of {{ taka(loan.amount) }}
              </span>
              <span class="bg-muted block h-1.5 overflow-hidden rounded-full" aria-hidden="true">
                <span
                  class="bg-primary block h-full rounded-full"
                  :style="{ width: repaidShare(loan) }"
                />
              </span>
              <span class="text-sm font-medium">
                <LoanStatus :loan="loan" :today="today" />
              </span>
            </Link>
          </li>
        </ul>
      </Card>
    </section>

    <ResponsiveDialog v-model:open="formOpen" title="Add loan">
      <LoanForm :key="session" @saved="formOpen = false" />
    </ResponsiveDialog>
  </Page>
</template>
