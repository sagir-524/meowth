<script setup lang="ts">
/**
 * Asks before something that is hard to take back. The dialog stays until the server
 * answers, then focus returns to the button that opened it, or to the page if that is
 * gone. A form that closes at the same time gives focus back itself.
 *
 * The words go into the slot, or as "li" into "points" if there are several.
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

const props = withDefaults(
  defineProps<{
    title: string
    /** What the button says that does it */
    action: string
    cancel?: string
    variant?: 'destructive' | 'default'
    busy: boolean
    /**
     * The button to give focus back to, if it is not the one that has it when this
     * opens, as when a form closes first
     */
    opener?: HTMLElement | null
  }>(),
  { cancel: 'Cancel', variant: 'destructive', opener: null }
)
defineEmits<{ confirm: [] }>()

const open = defineModel<boolean>('open', { required: true })

let returnTo: HTMLElement | null = null
watch(
  open,
  (value) => {
    if (value) returnTo = props.opener ?? (document.activeElement as HTMLElement | null)
  },
  // It can be created open
  { flush: 'sync', immediate: true }
)

function restoreFocus(event: Event) {
  event.preventDefault()
  // Asked from a form that closes with it: the form gives focus back itself, and its
  // button is about to go
  if (returnTo?.closest('[role=dialog][data-state=closed]')) return

  const target = returnTo?.isConnected ? returnTo : document.getElementById('main')
  target?.focus()
}
</script>

<template>
  <AlertDialog v-model:open="open">
    <AlertDialogContent class="max-h-[90dvh] overflow-y-auto" @close-auto-focus="restoreFocus">
      <AlertDialogHeader>
        <AlertDialogTitle class="wrap-anywhere">{{ title }}</AlertDialogTitle>
        <AlertDialogDescription v-if="$slots.points" as="div" class="text-left wrap-anywhere">
          <ul class="grid list-disc gap-1.5 pl-5">
            <slot name="points" />
          </ul>
        </AlertDialogDescription>
        <AlertDialogDescription v-else class="wrap-anywhere"><slot /></AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel class="h-11 md:h-9" :disabled="busy">{{ cancel }}</AlertDialogCancel>
        <!-- A plain button, so that the dialog stays until the server answers -->
        <Button :variant="variant" class="h-11 md:h-9" :disabled="busy" @click="$emit('confirm')">
          {{ action }}
        </Button>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
</template>
