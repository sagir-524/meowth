<script setup lang="ts">
/**
 * What can still be spent, and how that figure comes about. The server does the
 * sums. The figures are the person's own, in all their households, so only the
 * savings target links to a page: the accounts and scheduled pages show those of
 * the open household, other people's included.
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

const parts = computed(() => [
  { label: 'In bank, wallets and cash', paisa: props.safe.money },
  { label: 'Scheduled costs left this month', paisa: props.safe.scheduled, minus: true },
  { label: 'Owed on cards', paisa: props.safe.cardsOwed, minus: true },
  { label: 'Savings target', paisa: props.safe.savings, minus: true, route: 'budgets.index' },
])

const row = 'flex min-h-11 flex-wrap items-center justify-between gap-x-3 text-sm md:min-h-9'
</script>

<template>
  <section aria-labelledby="safe-heading">
    <Card class="gap-4 py-4">
      <CardContent class="px-4">
        <h2 id="safe-heading" class="text-muted-foreground text-sm font-semibold">Safe to spend</h2>
        <p class="text-muted-foreground text-xs">Your own accounts, in all your households.</p>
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
            <component
              :is="part.route ? Link : 'div'"
              v-bind="part.route ? { route: part.route } : {}"
              :class="[
                row,
                part.route &&
                  'hover:bg-accent/50 focus-visible:ring-ring -mx-2 rounded-md px-2 outline-none focus-visible:ring-[3px]',
              ]"
            >
              <span
                class="text-muted-foreground"
                :class="part.route && 'underline underline-offset-4'"
              >
                {{ part.label }}
              </span>
              <span class="ml-auto font-medium">
                <template v-if="part.minus">
                  <span aria-hidden="true">− </span><span class="sr-only">minus </span>
                </template>
                <Money :paisa="part.paisa" />
              </span>
            </component>
          </li>
        </ul>
      </CardContent>
    </Card>
  </section>
</template>
