<script setup lang="ts">
/**
 * Entries under a heading for each day. Takes them newest first, and so those of other
 * households, which come last within a day.
 */
import { computed } from 'vue'
import { usePage } from '@inertiajs/vue3'
import type { Data } from '@generated/data'
import { openEditEntry } from '~/lib/entry_form'
import { formatDate } from '~/lib/months'
import type { OtherEntry } from '~/lib/entries'
import EntryRow from '~/components/transactions/entry_row.vue'
import OtherEntryRow from '~/components/transactions/other_entry_row.vue'
import { Card } from '~/components/ui/card'

const props = withDefaults(
  defineProps<{
    entries: Data.Transaction[]
    otherEntries?: OtherEntry[]
    heading?: 'h2' | 'h3'
  }>(),
  { heading: 'h2', otherEntries: () => [] }
)

const page = usePage()

function dayLabel(date: string) {
  if (date === page.props.entryForm?.today) return 'Today'
  if (date === page.props.entryForm?.yesterday) return 'Yesterday'
  return formatDate(date, { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' })
}

const days = computed(() => {
  const dates = [...props.entries, ...props.otherEntries].map((entry) => entry.date)

  return [...new Set(dates)]
    .sort((a, b) => b.localeCompare(a))
    .map((date) => ({
      date,
      entries: props.entries.filter((entry) => entry.date === date),
      others: props.otherEntries.filter((entry) => entry.date === date),
    }))
})
</script>

<template>
  <section v-for="day in days" :key="day.date" :aria-labelledby="`day-${day.date}`">
    <component
      :is="heading"
      :id="`day-${day.date}`"
      class="text-muted-foreground mb-2 text-sm font-semibold"
    >
      {{ dayLabel(day.date) }}
    </component>
    <Card class="overflow-hidden py-0">
      <ul class="divide-y">
        <EntryRow
          v-for="entry in day.entries"
          :key="entry.id"
          :entry="entry"
          @edit="openEditEntry(entry)"
        />
        <!-- They have no id, which the server keeps to itself -->
        <OtherEntryRow
          v-for="(entry, index) in day.others"
          :key="`other-${index}`"
          :entry="entry"
        />
      </ul>
    </Card>
  </section>
</template>
