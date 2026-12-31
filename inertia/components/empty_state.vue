<script setup lang="ts">
/** What a page shows in place of a list that has nothing in it yet, with what to do about it */
import type { Component } from 'vue'
import { Card, CardContent } from '~/components/ui/card'

withDefaults(
  defineProps<{
    icon: Component
    title: string
    /** Of the title: "h3" inside a section that has a heading */
    heading?: 'h2' | 'h3'
  }>(),
  { heading: 'h2' }
)
</script>

<template>
  <Card>
    <CardContent class="flex flex-col items-center gap-3 py-8 text-center">
      <span class="bg-muted flex size-12 items-center justify-center rounded-full">
        <component :is="icon" class="text-muted-foreground size-6" aria-hidden="true" />
      </span>
      <component :is="heading" class="font-semibold">{{ title }}</component>
      <p class="text-muted-foreground max-w-sm text-sm"><slot /></p>
      <slot name="action" />
    </CardContent>
  </Card>
</template>
