<script setup lang="ts">
/** One category: its name, a "Built-in" badge and its actions. Subcategories are indented. */
import { Plus } from '@lucide/vue'
import type { Data } from '@generated/data'
import { Badge } from '~/components/ui/badge'
import { Button } from '~/components/ui/button'

defineProps<{ category: Data.Category; nested?: boolean; canAddChild?: boolean }>()
defineEmits<{ edit: []; addChild: [] }>()
</script>

<template>
  <div
    class="flex min-h-11 flex-wrap items-center justify-between gap-x-3 gap-y-1 py-1.5"
    :class="nested ? 'pl-4 sm:pl-8' : ''"
  >
    <div class="flex min-w-0 flex-wrap items-center gap-2">
      <span class="min-w-0 break-words" :class="nested ? 'text-sm' : 'font-medium'">
        {{ category.name }}
      </span>
      <Badge v-if="category.builtIn" variant="secondary">Built-in</Badge>
    </div>
    <div v-if="!category.builtIn" class="ml-auto flex shrink-0 gap-1">
      <Button
        v-if="canAddChild"
        variant="ghost"
        size="sm"
        class="size-11 md:h-8 md:w-auto"
        :aria-label="`Add subcategory under ${category.name}`"
        @click="$emit('addChild')"
      >
        <Plus class="md:hidden" aria-hidden="true" />
        <span class="hidden md:inline">Add subcategory</span>
      </Button>
      <Button
        variant="outline"
        size="sm"
        class="h-11 md:h-8"
        :aria-label="`Edit ${category.name}`"
        @click="$emit('edit')"
      >
        Edit
      </Button>
    </div>
  </div>
</template>
