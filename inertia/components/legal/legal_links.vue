<script setup lang="ts">
/**
 * The terms and privacy pages, in a new tab, so that what someone has typed
 * into a form stays.
 */
import { urlFor } from '~/client'
</script>

<template>
  <nav aria-label="Legal" class="flex flex-wrap justify-center gap-x-4 text-sm">
    <a
      v-for="link in [
        { route: 'legal.terms' as const, label: 'Terms' },
        { route: 'legal.privacy' as const, label: 'Privacy' },
      ]"
      :key="link.route"
      :href="urlFor(link.route)"
      target="_blank"
      rel="noopener"
      class="text-muted-foreground hover:text-foreground focus-visible:ring-ring inline-flex min-h-11 min-w-11 items-center justify-center rounded-md underline underline-offset-4 outline-none focus-visible:ring-[3px]"
    >
      {{ link.label }}<span class="sr-only"> (opens in a new tab)</span>
    </a>
  </nav>
</template>
