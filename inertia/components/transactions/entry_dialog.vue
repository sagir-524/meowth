<script setup lang="ts">
/** The dialog or drawer that the entry form opens in. Hosted by the layout. */
import { computed, watch } from 'vue'
import { usePage } from '@inertiajs/vue3'
import ResponsiveDialog from '~/components/responsive_dialog.vue'
import EntryForm from '~/components/transactions/entry_form.vue'
import { entryDialog } from '~/lib/entry_form'

const page = usePage()
const options = computed(() => page.props.entryForm)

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
  <ResponsiveDialog
    v-model:open="entryDialog.open"
    :title="entryDialog.entry ? 'Edit transaction' : 'Add transaction'"
    @open-auto-focus="focusAmount"
  >
    <EntryForm
      v-if="options"
      :key="entryDialog.session"
      :options="options"
      :entry="entryDialog.entry"
      @done="entryDialog.open = false"
    />
  </ResponsiveDialog>
</template>
