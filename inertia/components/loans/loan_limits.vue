<script setup lang="ts">
/** Why the person cannot do something with a loan, and what would let them */
import type { Data } from '@generated/data'

defineProps<{
  loan: Data.Loan
  /** What the server would not refuse */
  may: { change: boolean; money: boolean; delete: boolean }
  /** An entry of it is on an account of someone who has left */
  onFormerAccount: boolean
  /** Whether they have an account to put a repayment on */
  canRepay: boolean
}>()
</script>

<template>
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
    You cannot change the money of this loan or delete it, because you cannot add expenses to its
    account.
  </p>
  <p v-else-if="loan.repaid > 0 && may.delete" class="text-muted-foreground -mt-3 text-sm">
    To delete this loan, delete its repayments first.
  </p>
  <p v-if="!loan.settled && !canRepay" class="text-muted-foreground -mt-3 text-sm">
    To record a repayment you need an account that you can add expenses to.
  </p>
</template>
