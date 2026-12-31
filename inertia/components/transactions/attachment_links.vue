<script setup lang="ts">
/** The files of an entry, to open. Nothing if it has none. */
import { Paperclip } from '@lucide/vue'
import type { Data } from '@generated/data'
import { urlFor } from '~/client'

defineProps<{ files: Data.Transaction['attachments'] }>()
</script>

<template>
  <ul v-if="files.length" aria-label="Attachments" class="grid min-w-0">
    <li v-for="file in files" :key="file.id" class="min-w-0">
      <a
        :href="urlFor('attachments.show', { id: file.id })"
        target="_blank"
        rel="noopener"
        class="focus-visible:ring-ring flex min-h-11 max-w-full items-center gap-2 rounded-sm text-sm outline-none focus-visible:ring-[3px] md:min-h-8"
      >
        <Paperclip class="size-4 shrink-0" aria-hidden="true" />
        <span class="min-w-0 underline underline-offset-4 wrap-anywhere">{{ file.name }}</span>
        <span class="sr-only">Opens in a new tab</span>
      </a>
    </li>
  </ul>
</template>
