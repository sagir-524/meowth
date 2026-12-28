<script setup lang="ts">
/**
 * A centred card, used for signing in and for the error pages.
 */
import Logo from '~/components/logo.vue'
import FlashToasts from '~/components/flash_toasts.vue'
import ThemeToggle from '~/components/theme_toggle.vue'
import LegalLinks from '~/components/legal/legal_links.vue'
import { Card, CardContent } from '~/components/ui/card'
</script>

<template>
  <div
    class="bg-muted/40 dark:bg-background flex min-h-dvh flex-col pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)]"
  >
    <div class="flex justify-end p-3">
      <ThemeToggle />
    </div>
    <main class="flex flex-1 flex-col items-center justify-center gap-6 px-4 pb-8">
      <Logo />
      <Card class="w-full max-w-sm">
        <CardContent>
          <slot />
        </CardContent>
      </Card>
    </main>
    <footer class="px-4 pb-4">
      <LegalLinks />
    </footer>
  </div>
  <FlashToasts />
</template>
