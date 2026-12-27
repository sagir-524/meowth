<script setup lang="ts">
/**
 * A dialog from 768 px up and a drawer from the bottom on phones, for forms.
 * The slot's content scrolls when it is taller than the screen, and the drawer
 * stays above the on-screen keyboard. When it closes, focus returns to whatever
 * had it before, or to the page if that is gone.
 *
 * "openAutoFocus" can be prevented to focus something other than the first
 * control.
 */
import { ref, watch } from 'vue'
import { X } from '@lucide/vue'
import { useEventListener, useMediaQuery } from '@vueuse/core'
import { Button } from '~/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '~/components/ui/dialog'
import {
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
} from '~/components/ui/drawer'

defineProps<{ title: string; description?: string }>()
defineEmits<{ openAutoFocus: [event: Event] }>()

const open = defineModel<boolean>('open', { required: true })

const isWide = useMediaQuery('(min-width: 768px)')
/** Fixed while open, so that turning a phone does not empty the form */
const asDialog = ref(isWide.value)
let opener: HTMLElement | null = null

watch(
  open,
  (value) => {
    if (!value) return
    asDialog.value = isWide.value
    opener = document.activeElement as HTMLElement | null
  },
  { flush: 'sync' }
)

function restoreFocus(event: Event) {
  if (!opener) return
  event.preventDefault()
  const target = opener.isConnected ? opener : document.getElementById('main')
  target?.focus()
}

/**
 * The keyboard of a phone covers the bottom of the page without making it
 * shorter, so the drawer is moved up by what the keyboard covers.
 */
const aboveKeyboard = ref<Record<string, string>>()
const viewport = typeof window === 'undefined' ? null : window.visualViewport

function fitToViewport() {
  const covered = window.innerHeight - viewport!.height - viewport!.offsetTop
  // Small differences come from the browser's own bars
  aboveKeyboard.value =
    covered > 80 ? { 'bottom': `${covered}px`, '--visible': `${viewport!.height}px` } : undefined
}

useEventListener(viewport, ['resize', 'scroll'], fitToViewport)
</script>

<template>
  <Dialog v-if="asDialog" v-model:open="open">
    <DialogContent
      class="flex max-h-[90dvh] flex-col gap-4 p-0"
      :aria-describedby="description ? undefined : ''"
      @open-auto-focus="$emit('openAutoFocus', $event)"
      @close-auto-focus="restoreFocus"
    >
      <div class="grid min-w-0 gap-1.5 px-6 pt-6 pr-12 wrap-anywhere">
        <DialogTitle class="text-lg leading-tight font-semibold">{{ title }}</DialogTitle>
        <DialogDescription v-if="description" class="text-muted-foreground text-sm">
          {{ description }}
        </DialogDescription>
      </div>
      <div class="min-h-0 overflow-y-auto px-6 pt-1 pb-6">
        <slot />
      </div>
    </DialogContent>
  </Dialog>

  <Drawer v-else v-model:open="open">
    <DrawerContent
      class="max-h-[min(92dvh,var(--visible,92dvh))]!"
      :style="aboveKeyboard"
      :aria-describedby="description ? undefined : ''"
      @open-auto-focus="$emit('openAutoFocus', $event)"
      @close-auto-focus="restoreFocus"
    >
      <div class="flex items-start justify-between gap-2 py-2 pr-2 pl-4">
        <div class="grid min-w-0 gap-1.5 pt-2.5 wrap-anywhere">
          <DrawerTitle class="leading-tight">{{ title }}</DrawerTitle>
          <DrawerDescription v-if="description">{{ description }}</DrawerDescription>
        </div>
        <DrawerClose as-child>
          <Button variant="ghost" size="icon" class="size-11" aria-label="Close">
            <X />
          </Button>
        </DrawerClose>
      </div>
      <div
        class="min-h-0 overflow-y-auto overscroll-contain px-4 pt-1 pb-[calc(1rem+env(safe-area-inset-bottom))]"
      >
        <slot />
      </div>
    </DrawerContent>
  </Drawer>
</template>
