<script setup lang="ts">
/**
 * What can still be spent, and how that figure comes about. The server does the
 * sums.
 */
import { computed } from 'vue'
import { Link } from '@adonisjs/inertia/vue'
import Money from '~/components/money.vue'
import { Card, CardContent } from '~/components/ui/card'

const props = defineProps<{
  safe: {
    money: number
    scheduled: number
    cardsOwed: number
    savings: number
    result: number
  }
}>()

const parts = computed(
  () =>
    [
      { label: 'In bank, wallets and cash', paisa: props.safe.money, route: 'accounts.index' },
      {
        label: 'Scheduled costs left this month',
        paisa: props.safe.scheduled,
        route: 'scheduled.index',
        minus: true,
      },
      { label: 'Owed on cards', paisa: props.safe.cardsOwed, route: 'accounts.index', minus: true },
      { label: 'Savings target', paisa: props.safe.savings, route: 'budgets.index', minus: true },
    ] as const
)
</script>

<template>
  <section aria-labelledby="safe-heading">
    <Card class="gap-4 py-4">
      <CardContent class="px-4">
        <h2 id="safe-heading" class="text-muted-foreground text-sm font-semibold">Safe to spend</h2>
        <p class="text-3xl font-bold md:text-4xl" :class="safe.result < 0 && 'text-destructive'">
          <Money :paisa="safe.result" class="whitespace-normal wrap-anywhere" />
        </p>
        <p v-if="safe.result < 0" class="text-destructive mt-1 text-sm font-medium">
          More is already spoken for than you have.
        </p>
      </CardContent>
      <CardContent class="border-t px-4 pt-2">
        <ul>
          <li v-for="part in parts" :key="part.label">
            <Link
              :route="part.route"
              class="hover:bg-accent/50 focus-visible:ring-ring -mx-2 flex min-h-11 flex-wrap items-center justify-between gap-x-3 rounded-md px-2 text-sm outline-none focus-visible:ring-[3px] md:min-h-9"
            >
              <span class="text-muted-foreground">{{ part.label }}</span>
              <span class="ml-auto font-medium">
                <template v-if="'minus' in part">
                  <span aria-hidden="true">− </span><span class="sr-only">minus </span>
                </template>
                <Money :paisa="part.paisa" />
              </span>
            </Link>
          </li>
        </ul>
      </CardContent>
    </Card>
  </section>
</template>
