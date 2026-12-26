/**
 * The entry form is hosted once, in the app layout. These open it from anywhere.
 */
import { shallowReactive } from 'vue'
import { router } from '@inertiajs/vue3'
import type { Data } from '@generated/data'

export const entryDialog = shallowReactive<{
  open: boolean
  /** The entry being changed, or nothing for a new one */
  entry: Data.Transaction | undefined
  /** Changes every time the form is opened, so that it starts afresh */
  session: number
}>({ open: false, entry: undefined, session: 0 })

export function openNewEntry() {
  show(undefined)
}

export function openEditEntry(entry: Data.Transaction) {
  show(entry)
}

function show(entry: Data.Transaction | undefined) {
  entryDialog.entry = entry
  entryDialog.session++
  entryDialog.open = true
  // The page may have been open since before midnight
  router.reload({ only: ['entryForm'] })
}
