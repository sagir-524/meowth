<script setup lang="ts">
/**
 * The dialog or drawer that the entry form opens in, or a view of an entry that
 * cannot be changed. Hosted by the layout.
 */
import { computed, watch } from 'vue'
import { usePage } from '@inertiajs/vue3'
import ResponsiveDialog from '~/components/responsive_dialog.vue'
import EntryChoices from '~/components/fields/entry_choices.vue'
import EntryForm from '~/components/transactions/entry_form.vue'
import EntryView from '~/components/transactions/entry_view.vue'
import { entryDialog } from '~/lib/entry_form'

const page = usePage()
/** As the entry was when it was opened. The server decides again when it is saved. */
const readOnly = computed(() => {
  const { entry } = entryDialog
  return entry !== undefined && (!entry.canChange || entry.canOnlyDelete)
})
const title = computed(() => {
  if (readOnly.value) return 'Transaction details'
  return entryDialog.entry ? 'Edit transaction' : 'Add transaction'
})

// Saving reloads the same page, so only going somewhere else closes it
watch(
  () => page.url.split('?')[0],
  () => (entryDialog.open = false)
)
</script>

<template>
  <ResponsiveDialog v-model:open="entryDialog.open" :title="title">
    <EntryView
      v-if="readOnly"
      :key="entryDialog.session"
      :entry="entryDialog.entry!"
      @done="entryDialog.open = false"
    />
    <EntryChoices
      v-else
      :key="entryDialog.session"
      v-slot="{ options, refresh }"
      focus="entry-amount"
    >
      <EntryForm
        :options="options"
        :entry="entryDialog.entry"
        @another="refresh"
        @done="entryDialog.open = false"
      />
    </EntryChoices>
  </ResponsiveDialog>
</template>
