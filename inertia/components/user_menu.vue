<script setup lang="ts">
/**
 * The signed-in person's menu: who they are, the theme choice and log out.
 * `expanded` shows the name beside the initials from 1024 px up.
 */
import { computed } from 'vue'
import { FileText, LogOut, ShieldCheck, UserRound } from '@lucide/vue'
import { router, usePage } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import { urlFor } from '~/client'
import { forgetPush } from '~/lib/push'
import ThemeMenuItems from '~/components/theme_menu_items.vue'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '~/components/ui/dropdown-menu'

defineProps<{ expanded?: boolean }>()

const page = usePage()
const user = computed(() => page.props.user)

function logOut() {
  // The server stops push by itself, so logging out does not wait for this
  forgetPush().catch(() => {})
  router.post(urlFor('session.destroy'))
}
</script>

<template>
  <DropdownMenu v-if="user">
    <DropdownMenuTrigger
      class="hover:bg-sidebar-accent focus-visible:ring-ring flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-md outline-none focus-visible:ring-[3px]"
      :class="expanded ? 'lg:w-full lg:justify-start lg:px-2' : ''"
      aria-label="Account menu"
    >
      <span
        class="bg-primary text-primary-foreground flex size-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold"
        aria-hidden="true"
      >
        {{ user.initials }}
      </span>
      <span v-if="expanded" class="hidden min-w-0 truncate text-sm font-medium lg:block">
        {{ user.fullName || user.email }}
      </span>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" class="w-60 max-w-[calc(100vw-2rem)]">
      <DropdownMenuLabel class="font-normal">
        <span v-if="user.fullName" class="block truncate font-medium">{{ user.fullName }}</span>
        <span class="text-muted-foreground block truncate text-xs">{{ user.email }}</span>
      </DropdownMenuLabel>
      <DropdownMenuItem as-child class="min-h-11 md:min-h-0">
        <Link route="own_login.show">
          <UserRound />
          Your login
        </Link>
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuLabel class="text-muted-foreground text-xs">Theme</DropdownMenuLabel>
      <ThemeMenuItems />
      <DropdownMenuSeparator />
      <!-- New tabs, so that the page behind stays as it was -->
      <DropdownMenuItem as-child class="min-h-11 md:min-h-0">
        <a :href="urlFor('legal.terms')" target="_blank" rel="noopener">
          <FileText />
          Terms<span class="sr-only"> (opens in a new tab)</span>
        </a>
      </DropdownMenuItem>
      <DropdownMenuItem as-child class="min-h-11 md:min-h-0">
        <a :href="urlFor('legal.privacy')" target="_blank" rel="noopener">
          <ShieldCheck />
          Privacy<span class="sr-only"> (opens in a new tab)</span>
        </a>
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem class="min-h-11 md:min-h-0" @select="logOut">
        <LogOut />
        Log out
      </DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>
</template>
