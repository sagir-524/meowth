<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ChevronLeft, Paperclip, Pencil, Plus, Trash2, Users } from '@lucide/vue'
import { router, usePage } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import type { Data } from '@generated/data'
import { urlFor } from '~/client'
import { personName, usableAccounts, useAccountNames } from '~/lib/accounts'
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
import RepaymentForm from '~/components/loans/repayment_form.vue'
import SharingForm from '~/components/loans/sharing_form.vue'
import { Button } from '~/components/ui/button'
import { Card, CardContent } from '~/components/ui/card'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '~/components/ui/alert-dialog'

defineOptions({ layout: AppLayout })

const props = defineProps<{
  loan: Data.Loan
  entries: Data.Transaction[]
  /** By entry id, the most that each repayment can be changed to */
  rooms: Record<number, number>
  /** What the server would not refuse */
  may: { change: boolean; money: boolean; delete: boolean; share: boolean }
  /** Who it is shared with, and whom it can be. Null for whoever cannot manage it. */
  sharing: { everyone: boolean; people: { userId: number; manage: boolean }[] } | null
  members: Data.User[] | null
  today: string
}>()

const page = usePage()
/** A repayment needs an account to put it on */
const canRepay = computed(() => usableAccounts(page.props.entryForm?.accounts ?? []).length > 0)

const onFormerAccount = computed(() =>
  props.entries.some(({ fromAccount, toAccount }) => fromAccount?.former || toAccount?.former)
)

const opening = computed(() => props.entries.find((entry) => entry.loan?.part === 'opening'))
const hasRepayments = computed(() => props.loan.repaid > 0)

const accountOwnerId = computed(
  () => (opening.value?.fromAccount ?? opening.value?.toAccount)?.userId
)

/** Who it is shared with, in words, for those who may know */
const sharedText = computed(() => {
  if (!props.sharing) return ''
  if (props.sharing.everyone) return 'Shared with everyone'

  const names = props.sharing.people.flatMap(({ userId }) => {
    if (userId === page.props.user?.id) return ['you']
    const member = props.members?.find((item) => item.id === userId)
    return member ? [personName(member)] : []
  })
  if (!names.length) return 'Not shared with anyone'

  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]
  return `Shared with ${list}`
})

const figures = computed(() => [
  { label: 'Amount', paisa: props.loan.amount },
  { label: 'Repaid', paisa: props.loan.repaid },
  { label: outstandingLabel(props.loan.direction), paisa: props.loan.outstanding },
])

function entryName(entry: Data.Transaction) {
  if (entry.loan?.part === 'repayment') return 'Repayment'
  return `Money ${props.loan.direction}`
}

const { accountName } = useAccountNames()

function accountText({ fromAccount, toAccount }: Data.Transaction) {
  const account = (fromAccount ?? toAccount)!
  const name = accountName(account)
  return fromAccount ? `Paid from ${name}` : `Received in ${name}`
}

/* The dialogs keep what they were opened for while they fade out */
const loanOpen = ref(false)
const repaymentOpen = ref(false)
const editing = ref<Data.Transaction>()
const session = ref(0)

/** The page may have been open since before midnight, or choices may be new */
const refreshChoices = () => router.reload({ only: ['entryForm'] })

function openLoan() {
  session.value++
  loanOpen.value = true
  refreshChoices()
}

const shareOpen = ref(false)

function openSharing() {
  session.value++
  shareOpen.value = true
}

// Someone who gave up managing it has nothing left to do in the dialog
watch(
  () => props.sharing,
  (sharing) => {
    if (!sharing) shareOpen.value = false
  }
)

function openRepayment(entry?: Data.Transaction) {
  editing.value = entry
  session.value++
  repaymentOpen.value = true
  refreshChoices()
}

/** What is about to be deleted: a repayment, or else the loan */
const confirming = ref<Data.Transaction>()
const confirmOpen = ref(false)
const busy = ref(false)
/** Where focus goes back to once the alert is closed */
let opener: HTMLElement | null = null

function confirmDelete(entry?: Data.Transaction) {
  opener = document.activeElement as HTMLElement | null
  confirming.value = entry
  confirmOpen.value = true
}

function restoreFocus(event: Event) {
  event.preventDefault()
  // The button is gone once its repayment has been deleted
  const target = opener?.isConnected ? opener : document.getElementById('main')
  target?.focus()
}

function remove() {
  const id = props.loan.id
  const url = confirming.value
    ? urlFor('loans.destroy_repayment', { id, entryId: confirming.value.id })
    : urlFor('loans.destroy', { id })

  router.delete(url, {
    preserveScroll: true,
    onStart: () => (busy.value = true),
    onFinish: () => {
      busy.value = false
      confirmOpen.value = false
    },
  })
}

const action = 'h-11 md:h-9'
</script>

<template>
  <div class="flex flex-col gap-6">
    <Button as-child variant="ghost" class="-mb-4 -ml-3 self-start" :class="action">
      <Link route="loans.index">
        <ChevronLeft />
        All loans
      </Link>
    </Button>

    <Page :title="loan.person" :description="`${directionLabel(loan.direction)} money`">
      <template #actions>
        <Button v-if="!loan.settled && canRepay" :class="action" @click="openRepayment()">
          <Plus />
          Add repayment
        </Button>
        <Button v-if="may.change" variant="outline" :class="action" @click="openLoan">
          <Pencil />
          Edit loan
        </Button>
        <Button v-if="may.share" variant="outline" :class="action" @click="openSharing">
          <Users />
          Share
        </Button>
        <Button
          v-if="!hasRepayments && may.delete"
          variant="ghost"
          class="text-destructive hover:text-destructive"
          :class="action"
          @click="confirmDelete()"
        >
          <Trash2 />
          Delete loan
        </Button>
      </template>

      <p v-if="sharedText" class="text-muted-foreground -mt-3 text-sm wrap-anywhere">
        {{ sharedText }}
      </p>
      <p v-if="!may.change" class="text-muted-foreground -mt-3 text-sm">
        <template v-if="onFormerAccount">
          This loan cannot be changed, because it has an entry on an account of a former member.
        </template>
        <template v-else-if="loan.createdByFormer">
          You cannot change this loan. Someone who manages it can let you manage it.
        </template>
        <template v-else>
          You cannot change this loan. Whoever added it can let you manage it.
        </template>
      </p>
      <p v-else-if="!may.money" class="text-muted-foreground -mt-3 text-sm">
        You cannot change the money of this loan or delete it, because you cannot add expenses to
        its account.
      </p>
      <p v-else-if="hasRepayments && may.delete" class="text-muted-foreground -mt-3 text-sm">
        To delete this loan, delete its repayments first.
      </p>
      <p v-if="!loan.settled && !canRepay" class="text-muted-foreground -mt-3 text-sm">
        To record a repayment you need an account that you can add expenses to.
      </p>

      <Card class="gap-4 py-4">
        <CardContent class="grid gap-3 px-4">
          <dl class="grid gap-3 sm:grid-cols-3">
            <div v-for="figure in figures" :key="figure.label" class="min-w-0">
              <dt class="text-muted-foreground text-sm">{{ figure.label }}</dt>
              <dd class="text-lg font-semibold wrap-anywhere">
                <Money :paisa="figure.paisa" class="whitespace-normal" />
              </dd>
            </div>
          </dl>
          <div class="bg-muted h-2 overflow-hidden rounded-full" aria-hidden="true">
            <div class="bg-primary h-full rounded-full" :style="{ width: repaidShare(loan) }" />
          </div>
          <p class="text-sm font-medium">
            <LoanStatus :loan="loan" :today="today" />
          </p>
        </CardContent>
        <CardContent class="border-t px-4 pt-4">
          <dl class="grid gap-2 text-sm">
            <div class="flex flex-wrap justify-between gap-x-4">
              <dt class="text-muted-foreground">Date</dt>
              <dd>{{ longDate(loan.date) }}</dd>
            </div>
            <div class="flex flex-wrap justify-between gap-x-4">
              <dt class="text-muted-foreground">Due date</dt>
              <dd>{{ loan.dueOn ? longDate(loan.dueOn) : 'None' }}</dd>
            </div>
            <div v-if="!loan.own" class="flex flex-wrap justify-between gap-x-4">
              <dt class="text-muted-foreground">Added by</dt>
              <dd class="min-w-0 wrap-anywhere">
                {{ formerLabel(loan.createdBy, loan.createdByFormer) }}
              </dd>
            </div>
            <div v-if="loan.note" class="grid gap-0.5">
              <dt class="text-muted-foreground">Note</dt>
              <dd class="wrap-anywhere">{{ loan.note }}</dd>
            </div>
          </dl>
          <p v-if="loan.predatesApp" class="bg-muted mt-3 rounded-md px-3 py-2 text-sm">
            This loan is from before the app. The amount is what was still owed, and the accounts'
            opening balances already include it.
          </p>
        </CardContent>
      </Card>

      <section aria-labelledby="entries-heading">
        <h2 id="entries-heading" class="mb-2 font-semibold">History</h2>
        <Card v-if="entries.length === 0">
          <CardContent class="text-muted-foreground text-center text-sm">
            No repayments yet.
          </CardContent>
        </Card>
        <Card v-else class="py-0">
          <ul class="divide-y">
            <li v-for="entry in entries" :key="entry.id" class="grid gap-1.5 px-4 py-3">
              <div class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <h3 class="font-medium">{{ entryName(entry) }}</h3>
                <Money
                  :paisa="entry.amount"
                  class="ml-auto min-w-0 font-semibold wrap-anywhere whitespace-normal"
                />
              </div>
              <p class="text-muted-foreground text-sm wrap-anywhere">
                {{ longDate(entry.date) }} · {{ accountText(entry) }} · entered by
                {{ formerLabel(entry.createdBy, entry.createdByFormer) }}
              </p>
              <p v-if="entry.note" class="text-sm wrap-anywhere">{{ entry.note }}</p>
              <ul v-if="entry.attachments.length" aria-label="Attachments" class="grid min-w-0">
                <li v-for="file in entry.attachments" :key="file.id" class="min-w-0">
                  <a
                    :href="urlFor('attachments.show', { id: file.id })"
                    target="_blank"
                    rel="noopener"
                    class="focus-visible:ring-ring flex min-h-11 max-w-full items-center gap-2 rounded-sm text-sm outline-none focus-visible:ring-[3px] md:min-h-8"
                  >
                    <Paperclip class="size-4 shrink-0" aria-hidden="true" />
                    <span class="min-w-0 underline underline-offset-4 wrap-anywhere">
                      {{ file.name }}
                    </span>
                    <span class="sr-only">Opens in a new tab</span>
                  </a>
                </li>
              </ul>
              <div
                v-if="entry.loan?.part === 'repayment' && entry.canChange"
                class="flex justify-end gap-2"
              >
                <Button
                  variant="outline"
                  :class="action"
                  :aria-label="`Edit repayment of ${taka(entry.amount)} on ${longDate(entry.date)}`"
                  @click="openRepayment(entry)"
                >
                  Edit
                </Button>
                <Button
                  variant="ghost"
                  class="text-destructive hover:text-destructive"
                  :class="action"
                  :aria-label="`Delete repayment of ${taka(entry.amount)} on ${longDate(entry.date)}`"
                  @click="confirmDelete(entry)"
                >
                  Delete
                </Button>
              </div>
            </li>
          </ul>
        </Card>
      </section>
    </Page>

    <ResponsiveDialog v-model:open="loanOpen" title="Edit loan">
      <LoanForm
        :key="session"
        :loan="loan"
        :opening="opening"
        :money="may.money"
        @saved="loanOpen = false"
      />
    </ResponsiveDialog>

    <ResponsiveDialog v-model:open="shareOpen" title="Share loan" :description="loan.person">
      <SharingForm
        v-if="sharing && members"
        :key="session"
        :loan="loan"
        :sharing="sharing"
        :members="members"
        :account-owner-id="accountOwnerId"
        @saved="shareOpen = false"
      />
    </ResponsiveDialog>

    <ResponsiveDialog
      v-model:open="repaymentOpen"
      :title="editing ? 'Edit repayment' : 'Add repayment'"
      :description="loan.person"
    >
      <RepaymentForm
        :key="session"
        :loan="loan"
        :entry="editing"
        :room="editing ? rooms[editing.id] : loan.outstanding"
        @saved="repaymentOpen = false"
      />
    </ResponsiveDialog>

    <AlertDialog v-model:open="confirmOpen">
      <AlertDialogContent @close-auto-focus="restoreFocus">
        <AlertDialogHeader>
          <AlertDialogTitle class="wrap-anywhere">
            {{
              confirming
                ? `Delete the repayment of ${taka(confirming.amount)}?`
                : `Delete the loan with ${loan.person}?`
            }}
          </AlertDialogTitle>
          <AlertDialogDescription>
            <template v-if="confirming">
              The money will be owed again, the account balance will change and its files are
              removed.
            </template>
            <template v-else-if="loan.predatesApp">
              It will be removed for good. Account balances don't change.
            </template>
            <template v-else>
              It will be removed for good with its files, and the account balance will change.
            </template>
            This cannot be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel :class="action" :disabled="busy">Cancel</AlertDialogCancel>
          <!-- A plain button, so that the alert stays until the server answers -->
          <Button variant="destructive" :class="action" :disabled="busy" @click="remove">
            Delete
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>
</template>
