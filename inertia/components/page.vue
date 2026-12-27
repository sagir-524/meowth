<script setup lang="ts">
/**
 * The frame for an app page: sets the document title and renders the page
 * heading, an optional description and optional actions (buttons, links)
 * passed through the `actions` slot. Pass `hide-title` to only set the
 * document title.
 */
import { Head } from '@inertiajs/vue3'

withDefaults(defineProps<{ title: string; hideTitle?: boolean; description?: string }>(), {
  hideTitle: false,
  description: undefined,
})
</script>

<template>
  <div class="flex flex-col gap-6">
    <Head :title="title" />
    <header
      v-if="!hideTitle || description || $slots.actions"
      class="flex flex-wrap items-start justify-between gap-3"
    >
      <div class="min-w-0">
        <h1 v-if="!hideTitle" class="text-2xl font-semibold tracking-tight wrap-anywhere">
          {{ title }}
        </h1>
        <p v-if="description" class="text-muted-foreground mt-1 text-sm">{{ description }}</p>
      </div>
      <div v-if="$slots.actions" class="flex flex-wrap gap-2">
        <slot name="actions" />
      </div>
    </header>
    <slot />
  </div>
</template>
