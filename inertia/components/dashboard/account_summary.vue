<script setup lang="ts">
/** One account on the dashboard: what is in it, or owed on it */
import { computed } from 'vue'
import { TriangleAlert } from '@lucide/vue'
import type { Data } from '@generated/data'
import { Link } from '@adonisjs/inertia/vue'
import Money from '~/components/money.vue'
import { accountTypes, useAccountNames } from '~/lib/accounts'
import { entriesHref } from '~/lib/entries'
import { taka } from '~/lib/money'

const props = defineProps<{ account: Data.Account }>()

const { ownerOf } = useAccountNames()
const type = computed(() => accountTypes.find((item) => item.type === props.account.type)!)
const overLimit = computed(() =>
  props.account.card ? Math.max(0, -props.account.card.available) : 0
)
</script>

<template>
  <li>
    <Link
      :href="entriesHref(account.id)"
      class="hover:bg-accent/50 focus-visible:ring-ring flex min-h-14 items-start gap-3 px-4 py-3 outline-none focus-visible:ring-[3px] focus-visible:ring-inset"
    >
      <component :is="type.icon" class="mt-1 size-4 shrink-0" aria-hidden="true" />
      <span class="grid min-w-0 flex-1 gap-0.5">
        <span class="flex flex-wrap items-baseline justify-between gap-x-3">
          <span class="min-w-0 font-medium wrap-anywhere">
            {{ account.name
            }}<span v-if="ownerOf(account)" class="text-muted-foreground font-normal">
              · {{ ownerOf(account) }}</span
            ><span class="sr-only">, {{ type.label }}</span>
          </span>
          <span v-if="account.balance === null" class="text-muted-foreground ml-auto">
            Private
          </span>
          <span v-else-if="account.card" class="ml-auto">
            <span class="text-muted-foreground text-xs">
              {{ account.card.overpaid ? 'Overpaid' : 'Owed' }}{{ ' ' }}
            </span>
            <Money :paisa="account.card.overpaid || account.card.owed" class="font-semibold" />
          </span>
          <Money v-else :paisa="account.balance" class="ml-auto font-semibold" />
        </span>
        <span v-if="account.card" class="text-muted-foreground text-sm">
          Available {{ taka(Math.max(0, account.card.available)) }}
        </span>
        <span v-if="overLimit" class="text-destructive flex items-center gap-1 text-sm font-medium">
          <TriangleAlert class="size-4 shrink-0" aria-hidden="true" />
          Over limit by {{ taka(overLimit) }}
        </span>
      </span>
    </Link>
  </li>
</template>
