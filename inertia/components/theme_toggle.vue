<script setup lang="ts">
import { computed } from 'vue'
import { themeOptions, useTheme } from '~/composables/use_theme'
import ThemeMenuItems from '~/components/theme_menu_items.vue'
import { Button } from '~/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '~/components/ui/dropdown-menu'

const { preference } = useTheme()
const current = computed(() => themeOptions.find((option) => option.value === preference.value)!)
</script>

<template>
  <DropdownMenu>
    <DropdownMenuTrigger as-child>
      <Button
        variant="outline"
        size="icon"
        class="size-11 md:size-9"
        :aria-label="`Theme: ${current.label}`"
        :title="`Theme: ${current.label}`"
      >
        <component :is="current.icon" />
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end">
      <ThemeMenuItems />
    </DropdownMenuContent>
  </DropdownMenu>
</template>
