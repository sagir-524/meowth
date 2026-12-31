<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ChevronLeft, Pencil, Plus, Trash2, Users } from '@lucide/vue'
import { router, usePage } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import type { Data } from '@generated/data'
import { urlFor } from '~/client'
import { useConfirm } from '~/composables/use_confirm'
import { usableAccounts } from '~/lib/accounts'
import { directionLabel, sharedWith } from '~/lib/loans'
import { taka } from '~/lib/money'
import AppLayout from '~/layouts/app.vue'
import Page from '~/components/page.vue'
import ResponsiveDialog from '~/components/responsive_dialog.vue'
import LoanHistory from '~/components/loans/loan_history.vue'
import LoanForm from '~/components/loans/loan_form.vue'
import LoanLimits from '~/components/loans/loan_limits.vue'
import LoanSummary from '~/components/loans/loan_summary.vue'
import RepaymentForm from '~/components/loans/repayment_form.vue'
import SharingForm from '~/components/loans/sharing_form.vue'
import ConfirmAction from '~/components/confirm_action.vue'
import { Button } from '~/components/ui/button'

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

/** For those who may know */
const sharedText = computed(() =>
  props.sharing ? sharedWith(props.sharing, props.members ?? [], page.props.user?.id) : ''
)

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
const { confirmOpen, confirming, busy, confirm, visit } = useConfirm<Data.Transaction>()

function remove() {
  const id = props.loan.id
  const url = confirming.value
    ? urlFor('loans.destroy_repayment', { id, entryId: confirming.value.id })
    : urlFor('loans.destroy', { id })

  router.delete(url, visit({ preserveScroll: true }))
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
          @click="confirm()"
        >
          <Trash2 />
          Delete loan
        </Button>
      </template>

      <p v-if="sharedText" class="text-muted-foreground -mt-3 text-sm wrap-anywhere">
        {{ sharedText }}
      </p>
      <LoanLimits
        :loan="loan"
        :may="may"
        :on-former-account="onFormerAccount"
        :can-repay="canRepay"
      />
      <LoanSummary :loan="loan" :today="today" />

      <LoanHistory :loan="loan" :entries="entries" @edit="openRepayment" @delete="confirm" />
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

    <ConfirmAction
      v-model:open="confirmOpen"
      :title="
        confirming
          ? `Delete the repayment of ${taka(confirming.amount)}?`
          : `Delete the loan with ${loan.person}?`
      "
      action="Delete"
      :busy="busy"
      @confirm="remove"
    >
      <template v-if="confirming">
        The money will be owed again, the account balance will change and its files are removed.
      </template>
      <template v-else-if="loan.predatesApp">
        It will be removed for good. Account balances don't change.
      </template>
      <template v-else>
        It will be removed for good with its files, and the account balance will change.
      </template>
      This cannot be undone.
    </ConfirmAction>
  </div>
</template>
