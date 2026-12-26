<script setup lang="ts">
/**
 * The light, dark and system choices, for use inside a `DropdownMenuContent`.
 */
import { themeOptions, useTheme, type ThemePreference } from '~/composables/use_theme'
import { DropdownMenuRadioGroup, DropdownMenuRadioItem } from '~/components/ui/dropdown-menu'

const { preference, setPreference } = useTheme()
</script>

<template>
  <DropdownMenuRadioGroup
    :model-value="preference"
    @update:model-value="(value) => setPreference(value as ThemePreference)"
  >
    <DropdownMenuRadioItem
      v-for="option in themeOptions"
      :key="option.value"
      :value="option.value"
      class="min-h-11 md:min-h-0"
    >
      <component :is="option.icon" />
      {{ option.label }}
    </DropdownMenuRadioItem>
  </DropdownMenuRadioGroup>
</template>
