import { nextTick, ref, shallowRef, watch, type Ref } from 'vue'
import { useRequest } from '~/composables/use_request'

/**
 * A question before something that is hard to take back, for "ConfirmAction". "confirm"
 * asks it about something, which stays in "confirming" while the dialog fades out. The
 * request that follows takes its options from "visit", and closes the dialog at its end.
 *
 * Give it the "open" of a form that can ask too. The form then closes first, and
 * "opener" is the button to give focus back to: the one that opened the form.
 */
export function useConfirm<T = never>(formOpen?: Ref<boolean>) {
  const confirmOpen = ref(false)
  const confirming = shallowRef<T>()
  const opener = shallowRef<HTMLElement | null>(null)
  const { busy, visit: request } = useRequest()

  const rememberOpener = () => {
    opener.value = document.activeElement as HTMLElement | null
  }
  if (formOpen) watch(formOpen, (isOpen) => isOpen && rememberOpener(), { flush: 'sync' })

  async function confirm(about?: T) {
    confirming.value = about
    if (formOpen) {
      if (!formOpen.value) rememberOpener()
      formOpen.value = false
      // Lets the form give focus back first, so that the question returns it there too,
      // and gives the question its opener before it opens
      await nextTick()
    }
    confirmOpen.value = true
  }

  const visit = (options?: Parameters<typeof request>[0]) => {
    const { onFinish, ...rest } = request(options)
    return {
      ...rest,
      onFinish: () => {
        onFinish()
        confirmOpen.value = false
      },
    }
  }

  return { confirmOpen, confirming, opener, busy, confirm, visit }
}
