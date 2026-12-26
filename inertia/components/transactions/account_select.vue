<script setup lang="ts">
import { archivedLabel } from '~/lib/entries'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '~/components/ui/select'

defineOptions({ inheritAttrs: false })
defineProps<{ accounts: { id: number; name: string; archived?: boolean }[] }>()

const value = defineModel<string>({ required: true })
</script>

<template>
  <Select v-model="value">
    <SelectTrigger
      v-bind="$attrs"
      class="w-full min-w-0 data-[size=default]:h-11 md:data-[size=default]:h-9 *:data-[slot=select-value]:block *:data-[slot=select-value]:truncate"
    >
      <SelectValue placeholder="Choose an account" />
    </SelectTrigger>
    <SelectContent class="max-w-(--reka-select-trigger-width)">
      <SelectItem
        v-for="account in accounts"
        :key="account.id"
        :value="String(account.id)"
        class="min-h-11 break-all md:min-h-8"
      >
        {{ archivedLabel(account.name, account.archived) }}
      </SelectItem>
    </SelectContent>
  </Select>
</template>
