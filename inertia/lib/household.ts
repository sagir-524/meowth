/**
 * The household a page shows (`householdId`). It can differ from the one that is
 * open now, when another was opened in another tab or on another device. So
 * everything sent says which household its page is of, and the server refuses
 * changes from any other (see app/middleware/household_middleware.ts).
 */

import { computed, watch } from 'vue'
import { http, router, usePage } from '@inertiajs/vue3'
import { entryDialog } from '~/lib/entry_form'

/** Started once, by the app. Covers the router, useForm and Form. */
export function sendPageHousehold() {
  const page = usePage()

  http.onRequest((config) => {
    const id = page.props?.householdId
    if (id) config.headers = { ...config.headers, 'X-Household-Id': String(id) }

    return config
  })
}

export function useHousehold() {
  const page = usePage()

  return computed(() => page.props.households?.find(({ id }) => id === page.props.householdId))
}

/**
 * Started once, by the signed-in layout. When a page of another household
 * arrives, nothing of the one before may come back: not from the browser's
 * history, a prefetched page, or the entry form.
 */
export function useHouseholdChange() {
  const page = usePage()

  watch(
    () => page.props.householdId,
    (_, before) => {
      if (!before) return

      router.clearHistory()
      entryDialog.open = false
      entryDialog.entry = undefined
    }
  )
}
