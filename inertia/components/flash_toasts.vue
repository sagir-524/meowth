<script setup lang="ts">
import { onMounted, watch } from 'vue'
import { usePage } from '@inertiajs/vue3'
import { toast } from 'vue-sonner'
import { useTheme } from '~/composables/use_theme'
import { Toaster } from '~/components/ui/sonner'

const page = usePage()
const { preference } = useTheme()

// Only these leave with their page: an alert may arrive during a visit.
// Each has its own id, or a late dismissal would take the next one with it.
let shown: string[] = []
let count = 0

function flashId() {
  const id = `flash-${++count}`
  shown.push(id)
  return id
}

watch(
  () => page.url,
  () => {
    shown.forEach((id) => toast.dismiss(id))
    shown = []
  }
)

// Not before: the Toaster below misses what comes until it is there, which is the
// message of a page that has another layout than the one before
onMounted(() => {
  watch(
    () => page.flash,
    (flash) => {
      // A new message replaces the ones before it
      if (flash.error || flash.success || flash.warning) {
        shown.forEach((id) => toast.dismiss(id))
        shown = []
      }
      if (flash.error) toast.error(flash.error, { id: flashId() })
      if (flash.success) toast.success(flash.success, { id: flashId() })
      // Its own toast, so that it does not replace the success message
      if (flash.warning) toast.warning(flash.warning, { id: flashId(), duration: 10_000 })
    },
    { immediate: true }
  )
})
</script>

<template>
  <Toaster
    position="top-center"
    expand
    :theme="preference"
    :mobile-offset="{ top: 'calc(env(safe-area-inset-top) + 16px)' }"
  />
</template>
