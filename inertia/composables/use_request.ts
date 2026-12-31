import { ref } from 'vue'
import type { VisitHelperOptions } from '@inertiajs/core'

/**
 * Whether a request of a button is on its way, for its "disabled". Put the options of
 * the "router" call through "visit":
 *
 * router.post(url, {}, visit({ preserveScroll: true }))
 */
export function useRequest() {
  const busy = ref(false)

  const visit = (options: Pick<VisitHelperOptions, Used> = {}) => ({
    ...options,
    onStart: () => {
      busy.value = true
    },
    onFinish: () => {
      busy.value = false
    },
  })

  return { busy, visit }
}

/** "onStart" and "onFinish" are taken */
type Used = 'preserveScroll' | 'preserveState' | 'onSuccess' | 'onHttpException'
