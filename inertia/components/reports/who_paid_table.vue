<script setup lang="ts">
/**
 * Who paid what in the month or period, with every member. "Spent on them" opens the list of
 * the personal costs that were for that person.
 */
import { Link } from '@adonisjs/inertia/vue'
import Money from '~/components/money.vue'
import { personalForHref } from '~/lib/entries'
import { useMemberName, type Contributions } from '~/lib/contributions'
import { taka } from '~/lib/money'
import type { Period } from '~/lib/months'

defineProps<{
  contributions: Contributions
  /** Of the lists that it opens: a month, or a period */
  dates: string | Period
  caption: string
}>()

const memberName = useMemberName()
const cell = 'py-2 pl-3 text-right align-top'
</script>

<template>
  <table class="w-full text-sm max-sm:table-fixed">
    <caption class="sr-only">
      {{
        caption
      }}
    </caption>
    <thead>
      <tr class="text-muted-foreground border-b">
        <th scope="col" class="py-2 text-left font-medium">Member</th>
        <th scope="col" :class="[cell, 'font-medium max-sm:hidden']">Household</th>
        <th scope="col" :class="[cell, 'font-medium max-sm:hidden']">Personal</th>
        <th scope="col" :class="[cell, 'font-medium max-sm:w-[46%]']">Total paid</th>
        <th scope="col" :class="[cell, 'font-medium']">Spent on them</th>
      </tr>
    </thead>
    <tbody class="divide-y">
      <tr v-for="member in contributions.members" :key="member.person.id">
        <th scope="row" class="py-2 text-left align-top font-normal wrap-break-word">
          {{ memberName(member.person) }}
        </th>
        <td :class="[cell, 'max-sm:hidden']"><Money :paisa="member.household" /></td>
        <td :class="[cell, 'max-sm:hidden']"><Money :paisa="member.personal" /></td>
        <td :class="cell">
          <Money :paisa="member.total" class="font-medium" />
          <span class="text-muted-foreground grid justify-items-end text-xs sm:hidden">
            <span>Household {{ taka(member.household) }}</span>
            <span>Personal {{ taka(member.personal) }}</span>
          </span>
        </td>
        <td :class="cell">
          <!-- Its "after" makes it easier to tap without moving the amount out of line -->
          <Link
            v-if="member.spentOnThem > 0"
            :href="personalForHref(member.person.id, dates)"
            class="focus-visible:ring-ring relative inline-block rounded-sm underline underline-offset-4 outline-none after:absolute after:-inset-x-2 after:-inset-y-3 focus-visible:ring-[3px]"
          >
            <Money :paisa="member.spentOnThem" />
            <span class="sr-only">personal costs for {{ memberName(member.person) }}</span>
          </Link>
          <Money v-else :paisa="0" />
        </td>
      </tr>
    </tbody>
    <tfoot>
      <tr class="border-t-2 font-semibold">
        <th scope="row" class="py-2 text-left align-top">Total</th>
        <td :class="[cell, 'max-sm:hidden']"><Money :paisa="contributions.totals.household" /></td>
        <td :class="[cell, 'max-sm:hidden']"><Money :paisa="contributions.totals.personal" /></td>
        <td :class="cell">
          <Money :paisa="contributions.totals.total" />
          <span class="text-muted-foreground grid justify-items-end text-xs font-normal sm:hidden">
            <span>Household {{ taka(contributions.totals.household) }}</span>
            <span>Personal {{ taka(contributions.totals.personal) }}</span>
          </span>
        </td>
        <td :class="cell"><Money :paisa="contributions.totals.spentOnThem" /></td>
      </tr>
    </tfoot>
  </table>
</template>
