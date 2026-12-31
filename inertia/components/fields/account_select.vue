<script setup lang="ts">
import { useAccountNames, type NamedAccount } from '~/lib/accounts'
import { archivedLabel } from '~/lib/entries'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '~/components/ui/select'

defineOptions({ inheritAttrs: false })
defineProps<{ accounts: (NamedAccount & { id: number })[] }>()

const value = defineModel<string>({ required: true })
const { ownerOf } = useAccountNames()
</script>

<template>
  <p v-if="accounts.length === 0" v-bind="$attrs" class="rounded-md border px-3 py-2 text-sm">
    There is no account you can add expenses to. Add one of your own, or ask the owner of an account
    to allow it.
  </p>
  <Select v-else v-model="value">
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
        class="min-h-11 wrap-anywhere md:min-h-8"
      >
        <!-- One element, as the item lays out its children side by side -->
        <span
          >{{ archivedLabel(account.name, account.archived)
          }}<span v-if="ownerOf(account)" class="text-muted-foreground">
            · {{ ownerOf(account) }}</span
          ></span
        >
      </SelectItem>
    </SelectContent>
  </Select>
</template>
