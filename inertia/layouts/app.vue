<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Ellipsis, Plus } from '@lucide/vue'
import { usePage } from '@inertiajs/vue3'
import { urlFor } from '~/client'
import { addAction, navItems, type NavItem } from '~/lib/navigation'
import Logo from '~/components/logo.vue'
import FlashToasts from '~/components/flash_toasts.vue'
import NavLink from '~/components/nav_link.vue'
import EntryDialog from '~/components/transactions/entry_dialog.vue'
import HouseholdSwitcher from '~/components/households/household_switcher.vue'
import UserMenu from '~/components/user_menu.vue'
import NotificationBell from '~/components/notification_bell.vue'
import { useHousehold, useHouseholdChange } from '~/lib/household'
import { useLiveAlerts } from '~/lib/alerts'
import { usePushDevice } from '~/lib/push'
import { Button } from '~/components/ui/button'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '~/components/ui/sheet'

/** Every area is about a household, so someone without one only gets the shell */
const household = useHousehold()
const items = computed(() => (household.value ? navItems : []))
const add = computed(() => (household.value ? addAction : null))

/**
 * The bottom bar has five slots. "Add" takes the centre one and "More" takes
 * one when the areas do not all fit.
 */
const capacity = computed(() => (add.value ? 4 : 5))
const visible = computed(() =>
  items.value.length > capacity.value ? items.value.slice(0, capacity.value - 1) : items.value
)
const overflow = computed(() => items.value.slice(visible.value.length))

/**
 * With an "Add" button the other slots are split into two equal halves, which
 * keeps it in the centre however many areas there are.
 */
const half = computed(() => {
  const slotCount = visible.value.length + (overflow.value.length ? 1 : 0)
  return add.value ? Math.ceil(slotCount / 2) : slotCount
})
const leftItems = computed(() => visible.value.slice(0, half.value))
const rightItems = computed(() => visible.value.slice(half.value))

/** Without an "Add" button the groups dissolve, so all slots share the width. */
const slotGroup = computed(() => (add.value ? 'flex min-w-0 flex-1' : 'contents'))

useHouseholdChange()
useLiveAlerts()
usePushDevice()

const page = usePage()
const moreOpen = ref(false)
watch(
  () => page.url,
  () => (moreOpen.value = false)
)

const isOverflowActive = computed(() => {
  const path = page.url.split('?')[0]
  return overflow.value.some((item: NavItem) => {
    const href = (urlFor as (route: string) => string)(item.route)
    return path === href || path.startsWith(`${href}/`)
  })
})

const sideLink =
  'text-muted-foreground hover:bg-sidebar-accent hover:text-foreground focus-visible:ring-ring aria-[current=page]:bg-primary/10 aria-[current=page]:text-foreground flex min-h-14 flex-col items-center justify-center gap-1 rounded-md px-1 text-center text-xs outline-none focus-visible:ring-[3px] aria-[current=page]:font-semibold lg:min-h-10 lg:flex-row lg:justify-start lg:gap-3 lg:px-3 lg:text-sm'

const tab =
  'group text-muted-foreground focus-visible:ring-ring aria-[current=page]:text-foreground flex min-h-14 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-md text-xs outline-none max-[399px]:text-[11px] max-[399px]:tracking-tight max-[359px]:text-[10px] focus-visible:ring-[3px] focus-visible:ring-inset aria-[current=page]:font-semibold'

const tabIcon =
  'group-aria-[current=page]:bg-primary/10 flex h-7 w-12 items-center justify-center rounded-full'
</script>

<template>
  <a
    href="#main"
    class="bg-background focus:ring-ring sr-only z-50 rounded-md border px-4 py-2 text-sm focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:ring-[3px]"
  >
    Skip to content
  </a>

  <!-- Tablet rail from 768 px, full sidebar from 1024 px -->
  <aside
    class="bg-sidebar border-sidebar-border fixed inset-y-0 left-0 z-30 hidden w-[calc(6rem+env(safe-area-inset-left))] flex-col gap-4 border-r py-4 pr-3 pl-[calc(0.75rem+env(safe-area-inset-left))] md:flex lg:w-[calc(15rem+env(safe-area-inset-left))]"
  >
    <div class="flex justify-center lg:justify-start lg:px-1">
      <Logo label-class="hidden lg:inline" />
    </div>

    <HouseholdSwitcher rail />

    <Button v-if="add" class="h-11 w-full" :aria-label="add.label" @click="add.onSelect()">
      <Plus />
      <span class="hidden lg:inline">{{ add.label }}</span>
    </Button>

    <nav
      v-if="items.length"
      aria-label="Main"
      class="-m-1 flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto p-1"
    >
      <NavLink v-for="item in items" :key="item.route" :route="item.route" :class="sideLink">
        <component :is="item.icon" class="size-5 shrink-0 lg:size-4" aria-hidden="true" />
        {{ item.label }}
      </NavLink>
    </nav>

    <div class="mt-auto flex flex-col items-center gap-1">
      <NotificationBell expanded />
      <UserMenu expanded />
    </div>
  </aside>

  <div
    class="md:pl-[calc(6rem+env(safe-area-inset-left))] lg:pl-[calc(15rem+env(safe-area-inset-left))]"
  >
    <header
      class="bg-background/95 sticky top-0 z-20 border-b pt-[env(safe-area-inset-top)] backdrop-blur md:hidden"
    >
      <div
        class="flex h-14 items-center justify-between gap-2 pr-[calc(0.75rem+env(safe-area-inset-right))] pl-[calc(0.75rem+env(safe-area-inset-left))]"
      >
        <Logo class="shrink-0" />
        <div class="flex min-w-0 items-center gap-1">
          <HouseholdSwitcher />
          <NotificationBell />
          <UserMenu />
        </div>
      </div>
    </header>

    <main
      id="main"
      tabindex="-1"
      class="mx-auto w-full max-w-5xl pt-6 pr-[calc(1rem+env(safe-area-inset-right))] pb-[calc(6rem+env(safe-area-inset-bottom))] pl-[calc(1rem+env(safe-area-inset-left))] outline-none md:pt-8 md:pr-[calc(1.5rem+env(safe-area-inset-right))] md:pb-8 md:pl-6 lg:px-8"
    >
      <slot />
    </main>
  </div>

  <!-- Phone bottom bar -->
  <nav
    v-if="items.length"
    aria-label="Main"
    class="bg-background fixed inset-x-0 bottom-0 z-30 border-t pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] md:hidden"
  >
    <div class="flex h-16 items-center px-1">
      <div :class="slotGroup">
        <NavLink v-for="item in leftItems" :key="item.route" :route="item.route" :class="tab">
          <span :class="tabIcon">
            <component :is="item.icon" class="size-5" aria-hidden="true" />
          </span>
          <span class="max-w-full truncate">{{ item.label }}</span>
        </NavLink>
      </div>

      <div v-if="add" class="flex w-1/5 shrink-0 justify-center">
        <Button
          class="ring-background -mt-6 size-14 rounded-full shadow-lg ring-4"
          :aria-label="add.label"
          @click="add.onSelect()"
        >
          <Plus class="size-6" />
        </Button>
      </div>

      <div :class="slotGroup">
        <NavLink v-for="item in rightItems" :key="item.route" :route="item.route" :class="tab">
          <span :class="tabIcon">
            <component :is="item.icon" class="size-5" aria-hidden="true" />
          </span>
          <span class="max-w-full truncate">{{ item.label }}</span>
        </NavLink>

        <Sheet v-if="overflow.length" v-model:open="moreOpen">
          <SheetTrigger :class="[tab, isOverflowActive && 'text-foreground font-semibold']">
            <span :class="[tabIcon, isOverflowActive && 'bg-primary/10']">
              <Ellipsis class="size-5" aria-hidden="true" />
            </span>
            More
          </SheetTrigger>
          <SheetContent
            side="bottom"
            class="max-h-[85dvh] gap-0 rounded-t-xl pb-[env(safe-area-inset-bottom)] [&>button]:top-2 [&>button]:right-2 [&>button]:flex [&>button]:size-11 [&>button]:items-center [&>button]:justify-center"
          >
            <SheetHeader>
              <SheetTitle>More</SheetTitle>
              <SheetDescription class="sr-only">Other areas of the app</SheetDescription>
            </SheetHeader>
            <nav aria-label="More" class="grid gap-1 overflow-y-auto px-3 pb-4">
              <NavLink
                v-for="item in overflow"
                :key="item.route"
                :route="item.route"
                class="hover:bg-accent focus-visible:ring-ring aria-[current=page]:bg-primary/10 flex min-h-12 items-center gap-3 rounded-md px-3 outline-none focus-visible:ring-[3px] aria-[current=page]:font-semibold"
              >
                <component :is="item.icon" class="size-5" aria-hidden="true" />
                {{ item.label }}
              </NavLink>
            </nav>
          </SheetContent>
        </Sheet>
      </div>
    </div>
  </nav>

  <EntryDialog />
  <FlashToasts />
</template>
