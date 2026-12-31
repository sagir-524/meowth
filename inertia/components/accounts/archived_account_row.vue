<script setup lang="ts">
/** One archived account, which can be restored, or deleted if nothing was ever on it */
import { Link } from '@adonisjs/inertia/vue'
import type { Data } from '@generated/data'
import { accountTypes, rightsText } from '~/lib/accounts'
import { entriesHref } from '~/lib/entries'
import Money from '~/components/money.vue'
import { Button } from '~/components/ui/button'

defineProps<{
  account: Data.Account
  ownerName: string
  own: boolean
  /** Whether its owner can give others access to it */
  shareable: boolean
  busy: boolean
}>()
defineEmits<{ access: []; restore: []; remove: [] }>()
</script>

<template>
  <li class="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
    <div class="min-w-0">
      <h3 class="font-medium break-words">{{ account.name }}</h3>
      <p class="text-muted-foreground text-sm">
        {{ ownerName }} · {{ accountTypes.find((item) => item.type === account.type)!.label }} ·
        <Money v-if="account.balance !== null" :paisa="account.balance" />
        <template v-else>Private</template>
      </p>
      <p v-if="!own && rightsText(account)" class="text-muted-foreground text-sm">
        {{ rightsText(account) }}
      </p>
    </div>
    <div class="ml-auto flex flex-wrap justify-end gap-2">
      <!-- Only the owner knows whether there are any -->
      <Button v-if="account.hasEntries !== false" as-child variant="ghost" class="h-11 md:h-9">
        <Link
          :href="entriesHref(account.id)"
          :aria-label="`View entries of ${account.name}, ${ownerName}`"
        >
          View entries
        </Link>
      </Button>
      <Button
        v-if="shareable"
        variant="outline"
        class="h-11 md:h-9"
        :aria-label="`Access to ${account.name}`"
        @click="$emit('access')"
      >
        Access
      </Button>
      <Button
        v-if="account.access.manage"
        variant="outline"
        class="h-11 md:h-9"
        :disabled="busy"
        :aria-label="`Restore ${account.name}`"
        @click="$emit('restore')"
      >
        Restore
      </Button>
      <Button
        v-if="own && account.hasEntries === false"
        variant="ghost"
        class="text-destructive hover:text-destructive h-11 md:h-9"
        :aria-label="`Delete ${account.name}`"
        @click="$emit('remove')"
      >
        Delete
      </Button>
    </div>
  </li>
</template>
