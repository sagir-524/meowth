<script setup lang="ts">
/**
 * Asks before something that changes who is in the household. The dialog stays until
 * the server answers, then focus returns to the button that opened it, or to the page
 * if that is gone. The words go into the slot.
 */
import { watch } from 'vue'
import { Button } from '~/components/ui/button'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '~/components/ui/alert-dialog'

defineProps<{ title: string; action: string; busy: boolean }>()
defineEmits<{ confirm: [] }>()

const open = defineModel<boolean>('open', { required: true })

let opener: HTMLElement | null = null
watch(
  open,
  (value) => {
    if (value) opener = document.activeElement as HTMLElement | null
  },
  { flush: 'sync' }
)

function restoreFocus(event: Event) {
  event.preventDefault()
  const target = opener?.isConnected ? opener : document.getElementById('main')
  target?.focus()
}
</script>

<template>
  <AlertDialog v-model:open="open">
    <AlertDialogContent class="max-h-[90dvh] overflow-y-auto" @close-auto-focus="restoreFocus">
      <AlertDialogHeader>
        <AlertDialogTitle class="wrap-anywhere">{{ title }}</AlertDialogTitle>
        <AlertDialogDescription as="div" class="text-left wrap-anywhere">
          <ul class="grid list-disc gap-1.5 pl-5">
            <slot />
          </ul>
        </AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel class="h-11 md:h-9" :disabled="busy">Cancel</AlertDialogCancel>
        <!-- A plain button, so that the dialog stays until the server answers -->
        <Button
          variant="destructive"
          class="h-11 md:h-9"
          :disabled="busy"
          @click="$emit('confirm')"
        >
          {{ action }}
        </Button>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
</template>
