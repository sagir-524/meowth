<script setup lang="ts">
/**
 * The way to the notification list, with the number of unread ones.
 * `expanded` shows the word beside the bell from 1024 px up.
 */
import { computed } from 'vue'
import { Bell } from '@lucide/vue'
import NavLink from '~/components/nav_link.vue'
import { unreadCount } from '~/lib/alerts'

defineProps<{ expanded?: boolean }>()

const count = computed(() => (unreadCount.value > 99 ? '99+' : unreadCount.value))
const label = computed(() =>
  unreadCount.value ? `Notifications, ${count.value} unread` : 'Notifications'
)
</script>

<template>
  <NavLink
    route="notifications.index"
    class="text-muted-foreground hover:bg-sidebar-accent hover:text-foreground focus-visible:ring-ring aria-[current=page]:bg-primary/10 aria-[current=page]:text-foreground flex min-h-11 min-w-11 items-center justify-center gap-3 rounded-md text-sm outline-none focus-visible:ring-[3px] aria-[current=page]:font-semibold"
    :class="expanded ? 'w-full lg:justify-start lg:px-3' : ''"
    :aria-label="label"
  >
    <span class="relative">
      <Bell class="size-5 lg:size-4" :class="expanded ? '' : 'lg:size-5'" aria-hidden="true" />
      <span
        v-if="unreadCount"
        class="bg-primary text-primary-foreground absolute -top-2 left-2.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] leading-none font-semibold"
        aria-hidden="true"
      >
        {{ count }}
      </span>
    </span>
    <span v-if="expanded" class="hidden lg:inline">Notifications</span>
  </NavLink>
</template>
