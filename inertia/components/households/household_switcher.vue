<script setup lang="ts">
/**
 * The open household, with a menu to open or create another. Nothing is shown to
 * someone without one. `rail` puts the icon above the name below 1024 px.
 */
import { ref, useTemplateRef } from 'vue'
import { ChevronsUpDown, Plus, UsersRound } from '@lucide/vue'
import { router, usePage } from '@inertiajs/vue3'
import { urlFor } from '~/client'
import { useHousehold } from '~/lib/household'
import ResponsiveDialog from '~/components/responsive_dialog.vue'
import HouseholdForm from '~/components/households/household_form.vue'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '~/components/ui/dropdown-menu'

defineProps<{ rail?: boolean }>()

const page = usePage()
const household = useHousehold()

const trigger = useTemplateRef('trigger')
const creating = ref(false)
let createNext = false

function open(id: number) {
  if (id !== household.value?.id) router.post(urlFor('households.open', { id }))
}

/** The dialog gives the focus back to whatever has it as it opens, so the button gets it first */
function onMenuClosed(event: Event) {
  if (!createNext) return
  createNext = false
  event.preventDefault()
  trigger.value?.$el.focus()
  creating.value = true
}
</script>

<template>
  <DropdownMenu v-if="household">
    <DropdownMenuTrigger
      ref="trigger"
      class="text-muted-foreground hover:bg-sidebar-accent hover:text-foreground focus-visible:ring-ring flex min-h-11 min-w-0 items-center justify-center gap-1.5 rounded-md px-2 text-sm outline-none focus-visible:ring-[3px]"
      :class="
        rail
          ? 'w-full shrink-0 max-lg:flex-col max-lg:gap-1 max-lg:px-1 max-lg:py-1 max-lg:text-xs lg:min-h-9 lg:justify-start lg:px-3'
          : ''
      "
      :aria-label="`Household: ${household.name}`"
    >
      <UsersRound v-if="rail" class="size-5 shrink-0 lg:size-4" aria-hidden="true" />
      <span class="max-w-full min-w-0 truncate" :class="rail ? 'lg:flex-1 lg:text-left' : ''">
        {{ household.name }}
      </span>
      <ChevronsUpDown
        class="size-3.5 shrink-0"
        :class="rail ? 'max-lg:hidden' : ''"
        aria-hidden="true"
      />
    </DropdownMenuTrigger>
    <DropdownMenuContent
      :align="rail ? 'start' : 'end'"
      class="w-60 max-w-[calc(100vw-2rem)]"
      @close-auto-focus="onMenuClosed"
    >
      <DropdownMenuLabel class="text-muted-foreground text-xs">Household</DropdownMenuLabel>
      <DropdownMenuRadioGroup
        :model-value="String(household.id)"
        @update:model-value="(value) => open(Number(value))"
      >
        <DropdownMenuRadioItem
          v-for="{ id, name } in page.props.households"
          :key="id"
          :value="String(id)"
          class="min-h-11 md:min-h-0"
        >
          <span class="min-w-0 wrap-anywhere">{{ name }}</span>
        </DropdownMenuRadioItem>
      </DropdownMenuRadioGroup>
      <DropdownMenuSeparator />
      <DropdownMenuItem class="min-h-11 md:min-h-0" @select="createNext = true">
        <Plus />
        Create another household
      </DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>

  <ResponsiveDialog
    v-model:open="creating"
    title="Create a household"
    description="It starts empty. Your own accounts can be used in it too."
  >
    <HouseholdForm @saved="creating = false" />
  </ResponsiveDialog>
</template>
