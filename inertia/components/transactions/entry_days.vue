<script setup lang="ts">
/** Entries under a heading for each day. Takes them newest first. */
import { computed } from 'vue'
import { usePage } from '@inertiajs/vue3'
import type { Data } from '@generated/data'
import { openEditEntry } from '~/lib/entry_form'
import { formatDate } from '~/lib/months'
import EntryRow from '~/components/transactions/entry_row.vue'
import { Card } from '~/components/ui/card'

const props = withDefaults(defineProps<{ entries: Data.Transaction[]; heading?: 'h2' | 'h3' }>(), {
  heading: 'h2',
})

const page = usePage()

function dayLabel(date: string) {
  if (date === page.props.entryForm?.today) return 'Today'
  if (date === page.props.entryForm?.yesterday) return 'Yesterday'
  return formatDate(date, { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' })
}

const days = computed(() => {
  const groups: { date: string; entries: Data.Transaction[] }[] = []
  for (const entry of props.entries) {
    const last = groups.at(-1)
    if (last?.date === entry.date) last.entries.push(entry)
    else groups.push({ date: entry.date, entries: [entry] })
  }
  return groups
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
      </ul>
    </Card>
  </section>
</template>
