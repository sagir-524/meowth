<script setup lang="ts">
/**
 * A page of text for anyone, signed in or not: the terms and the privacy page.
 */
import { Link } from '@adonisjs/inertia/vue'
import Logo from '~/components/logo.vue'
import FlashToasts from '~/components/flash_toasts.vue'
import ThemeToggle from '~/components/theme_toggle.vue'
import LegalLinks from '~/components/legal/legal_links.vue'
</script>

<template>
  <div
    class="flex min-h-dvh flex-col pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)]"
  >
    <header class="mx-auto flex w-full max-w-2xl items-center justify-between gap-3 px-4 py-3">
      <Logo />
      <ThemeToggle />
    </header>
    <main class="mx-auto w-full max-w-2xl flex-1 px-4 pt-4 pb-10">
      <slot />
    </main>
    <footer class="mx-auto flex w-full max-w-2xl flex-col items-center px-4 pb-6">
      <Link
        route="home"
        class="focus-visible:ring-ring inline-flex min-h-11 items-center rounded-md text-sm underline underline-offset-4 outline-none focus-visible:ring-[3px]"
      >
        Back to Meowth
      </Link>
      <LegalLinks />
    </footer>
  </div>
  <FlashToasts />
</template>
