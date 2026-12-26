<script setup lang="ts">
import { Link } from '@adonisjs/inertia/vue'

defineProps<{ markOnly?: boolean; labelClass?: string }>()
</script>

<template>
  <Link
    route="home"
    aria-label="Meowth home"
    class="focus-visible:ring-ring inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-md font-semibold tracking-tight outline-none focus-visible:ring-[3px]"
  >
    <!-- Same mark as public/favicon.svg -->
    <svg class="size-8 shrink-0" viewBox="0 0 32 32" aria-hidden="true">
      <rect width="32" height="32" rx="8" class="fill-primary" />
      <path
        d="M8 23V9l8 8 8-8v14"
        class="stroke-primary-foreground"
        fill="none"
        stroke-width="3.5"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
    <span v-if="!markOnly" class="text-lg" :class="labelClass">Meowth</span>
  </Link>
</template>
