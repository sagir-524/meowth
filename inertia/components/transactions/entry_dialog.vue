<script setup lang="ts">
/**
 * The dialog or drawer that the entry form opens in, or a view of an entry that
 * cannot be changed. Hosted by the layout.
 */
import { computed, watch } from 'vue'
import { usePage } from '@inertiajs/vue3'
import ResponsiveDialog from '~/components/responsive_dialog.vue'
import EntryForm from '~/components/transactions/entry_form.vue'
import EntryView from '~/components/transactions/entry_view.vue'
import { entryDialog } from '~/lib/entry_form'

const page = usePage()
const options = computed(() => page.props.entryForm)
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

function focusAmount(event: Event) {
  const amount = document.getElementById('entry-amount')
  if (!amount) return
  event.preventDefault()
  amount.focus()
}
</script>

<template>
  <ResponsiveDialog v-model:open="entryDialog.open" :title="title" @open-auto-focus="focusAmount">
    <EntryView
      v-if="readOnly"
      :key="entryDialog.session"
      :entry="entryDialog.entry!"
      @done="entryDialog.open = false"
    />
    <EntryForm
      v-else-if="options"
      :key="entryDialog.session"
      :options="options"
      :entry="entryDialog.entry"
      @done="entryDialog.open = false"
    />
  </ResponsiveDialog>
</template>
