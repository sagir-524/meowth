<script setup lang="ts">
import { watch } from 'vue'
import { usePage } from '@inertiajs/vue3'
import { toast } from 'vue-sonner'
import { useTheme } from '~/composables/use_theme'
import { Toaster } from '~/components/ui/sonner'

const page = usePage()
const { preference } = useTheme()

watch(
  () => page.url,
  () => toast.dismiss()
)

watch(
  () => page.flash,
  (flash) => {
    if (flash.error) toast.error(flash.error, { id: 'flash' })
    if (flash.success) toast.success(flash.success, { id: 'flash' })
    // Its own toast, so that it does not replace the success message
    if (flash.warning) toast.warning(flash.warning, { id: 'warning', duration: 10_000 })
  },
  { immediate: true }
)
</script>

<template>
  <Toaster
    position="top-center"
    :theme="preference"
    :mobile-offset="{ top: 'calc(env(safe-area-inset-top) + 16px)' }"
  />
</template>
