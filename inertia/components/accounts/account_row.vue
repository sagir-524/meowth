<script setup lang="ts">
/**
 * One account that is in use: what is in it, or owed on it, whose it is, and
 * the actions that the person's rights on it allow.
 */
import { computed } from 'vue'
import { TriangleAlert } from '@lucide/vue'
import type { Data } from '@generated/data'
import { Link } from '@adonisjs/inertia/vue'
import Money from '~/components/money.vue'
import { Button } from '~/components/ui/button'
import { taka } from '~/lib/money'
import { entriesHref } from '~/lib/entries'
import { rightsText } from '~/lib/accounts'

const props = defineProps<{
  account: Data.Account
  ownerName: string
  own: boolean
  /** Whether its owner can give others access to it */
  shareable: boolean
}>()
defineEmits<{ edit: []; count: []; access: [] }>()

const overLimit = computed(() =>
  props.account.card ? Math.max(0, -props.account.card.available) : 0
)
</script>

<template>
  <li class="flex flex-col gap-3 px-4 py-4">
    <div class="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
      <div class="min-w-0">
        <h3 class="font-medium break-words">{{ account.name }}</h3>
        <p class="text-muted-foreground text-sm">{{ ownerName }}</p>
        <p v-if="!own && rightsText(account)" class="text-muted-foreground text-sm">
          {{ rightsText(account) }}
        </p>
      </div>
      <p v-if="account.balance === null" class="text-muted-foreground ml-auto">Private</p>
      <p v-else-if="account.card" class="ml-auto text-right">
        <span class="text-muted-foreground block text-xs">
          {{ account.card.overpaid ? 'Overpaid' : 'Owed' }}
        </span>
        <Money :paisa="account.card.overpaid || account.card.owed" class="text-lg font-semibold" />
      </p>
      <Money v-else :paisa="account.balance" class="ml-auto text-lg font-semibold" />
    </div>

    <template v-if="account.card">
      <p
        v-if="overLimit"
        class="text-destructive border-destructive/50 flex items-center gap-2 rounded-md border px-3 py-2 text-sm font-medium"
      >
        <TriangleAlert class="size-4 shrink-0" aria-hidden="true" />
        Over limit by {{ taka(overLimit) }}
      </p>
      <dl class="grid grid-cols-2 gap-x-4 gap-y-2 text-sm lg:grid-cols-4">
        <div>
          <dt class="text-muted-foreground text-xs">Available</dt>
          <dd><Money :paisa="Math.max(0, account.card.available)" /></dd>
        </div>
        <div>
          <dt class="text-muted-foreground text-xs">Credit limit</dt>
          <dd><Money :paisa="account.creditLimit!" /></dd>
        </div>
        <div>
          <dt class="text-muted-foreground text-xs">Statement day</dt>
          <dd class="tabular-nums">{{ account.statementDay }}</dd>
        </div>
        <div>
          <dt class="text-muted-foreground text-xs">Due day</dt>
          <dd class="tabular-nums">{{ account.dueDay }}</dd>
        </div>
      </dl>
    </template>

    <div class="flex flex-wrap justify-end gap-2">
      <Button as-child variant="ghost" class="h-11 md:h-9">
        <Link
          :href="entriesHref(account.id)"
          :aria-label="`View entries of ${account.name}, ${ownerName}`"
        >
          View entries
        </Link>
      </Button>
      <Button
        v-if="shareable"
        variant="outline"
        class="h-11 md:h-9"
        :aria-label="`Access to ${account.name}`"
        @click="$emit('access')"
      >
        Access
      </Button>
      <Button
        v-if="account.type === 'cash' && account.access.manage && account.access.view"
        variant="outline"
        class="h-11 md:h-9"
        :aria-label="`Count cash: ${account.name}`"
        @click="$emit('count')"
      >
        Count cash
      </Button>
      <Button
        v-if="account.access.manage"
        variant="outline"
        class="h-11 md:h-9"
        :aria-label="`Edit ${account.name}`"
        @click="$emit('edit')"
      >
        Edit
      </Button>
    </div>
  </li>
</template>
