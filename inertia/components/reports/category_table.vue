<script setup lang="ts">
/**
 * Every category with entries in the period or the one before, with its
 * subcategories. A category opens the list of the entries behind its figure.
 */
import { computed } from 'vue'
import { Link } from '@adonisjs/inertia/vue'
import Money from '~/components/money.vue'
import ChangeNote from '~/components/reports/change_note.vue'
import { archivedLabel, categoryEntriesHref } from '~/lib/entries'
import { taka } from '~/lib/money'
import type { Period } from '~/lib/months'

type Change = { current: number; previous: number; change: number }
type Category = Change & { categoryId: number; name: string; archived: boolean }
type Parent = Category & { direct: Change; subcategories: Category[] }

const props = defineProps<{
  comparison: Change & { categories: Parent[] }
  /** Of the lists that it opens: a month, or a period */
  dates: string | Period
  /** What the amounts are compared with, such as "Feb 2026" */
  previousName: string
  caption: string
}>()

type Row = Change & {
  key: string
  name: string
  /** Missing on the row for what was entered on a parent itself */
  categoryId?: number
  child: boolean
}

const rows = computed(() =>
  props.comparison.categories.flatMap((top) => {
    const list: Row[] = [
      {
        ...top,
        key: `${top.categoryId}`,
        name: archivedLabel(top.name, top.archived),
        child: false,
      },
    ]
    if (top.subcategories.length === 0) return list

    for (const item of top.subcategories) {
      list.push({
        ...item,
        key: `${item.categoryId}`,
        name: archivedLabel(item.name, item.archived),
        child: true,
      })
    }
    if (top.direct.current || top.direct.previous) {
      list.push({
        ...top.direct,
        key: `${top.categoryId}-direct`,
        name: `Directly on ${top.name}`,
        child: true,
      })
    }
    return list
  })
)

const amountCell = 'py-2 pl-3 text-right align-top'
</script>

<template>
  <table class="w-full text-sm">
    <caption class="sr-only">
      {{
        caption
      }}
    </caption>
    <thead>
      <tr class="text-muted-foreground border-b">
        <th scope="col" class="py-2 text-left font-medium">Category</th>
        <th scope="col" :class="[amountCell, 'font-medium']">Amount</th>
        <th scope="col" :class="[amountCell, 'font-medium max-sm:hidden']">
          {{ previousName }}
        </th>
        <th scope="col" :class="[amountCell, 'font-medium max-sm:hidden']">Change</th>
      </tr>
    </thead>
    <tbody class="divide-y">
      <tr v-for="row in rows" :key="row.key">
        <th scope="row" class="text-left align-top font-normal">
          <Link
            v-if="row.categoryId"
            :href="categoryEntriesHref(row.categoryId, dates)"
            class="focus-visible:ring-ring flex min-h-11 items-start rounded-md py-2 wrap-anywhere underline underline-offset-4 outline-none focus-visible:ring-[3px] md:min-h-9"
            :class="row.child ? 'text-muted-foreground pl-4' : 'font-medium'"
          >
            {{ row.name }}
          </Link>
          <span v-else class="text-muted-foreground block py-2 pl-4 wrap-anywhere">
            {{ row.name }}
          </span>
        </th>
        <td :class="amountCell">
          <Money :paisa="row.current" :class="!row.child && 'font-medium'" />
          <span
            class="text-muted-foreground grid justify-items-end text-xs whitespace-nowrap sm:hidden"
          >
            <span>Before {{ taka(row.previous) }}</span>
            <ChangeNote :change="row" />
          </span>
        </td>
        <td :class="[amountCell, 'max-sm:hidden']"><Money :paisa="row.previous" /></td>
        <td :class="[amountCell, 'max-sm:hidden md:whitespace-nowrap']">
          <ChangeNote :change="row" />
        </td>
      </tr>
    </tbody>
    <tfoot>
      <tr class="border-t-2 font-semibold">
        <th scope="row" class="py-2 text-left align-top">Total</th>
        <td :class="amountCell">
          <Money :paisa="comparison.current" />
          <span
            class="text-muted-foreground grid justify-items-end text-xs font-normal whitespace-nowrap sm:hidden"
          >
            <span>Before {{ taka(comparison.previous) }}</span>
            <ChangeNote :change="comparison" />
          </span>
        </td>
        <td :class="[amountCell, 'max-sm:hidden']"><Money :paisa="comparison.previous" /></td>
        <td :class="[amountCell, 'max-sm:hidden md:whitespace-nowrap']">
          <ChangeNote :change="comparison" />
        </td>
      </tr>
    </tfoot>
  </table>
</template>
