<script setup lang="ts">
/**
 * A field for an amount in taka, submitted as typed text. Validate it on the
 * server with the "taka()" rule. Attributes such as `id`, `name` and `aria-*`
 * go to the input.
 *
 * Phone number pads have no minus key, so `allowNegative` adds a button that
 * switches the sign.
 */
import { Input } from '~/components/ui/input'
import { Button } from '~/components/ui/button'

defineOptions({ inheritAttrs: false })
defineProps<{ allowNegative?: boolean }>()

const value = defineModel<string>({ default: '' })

function toggleSign() {
  value.value = value.value.startsWith('-') ? value.value.slice(1) : `-${value.value}`
}
</script>

<template>
  <div class="flex gap-2">
    <div class="relative min-w-0 flex-1">
      <span
        class="text-muted-foreground pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm"
        aria-hidden="true"
      >
        ৳
      </span>
      <Input
        v-bind="$attrs"
        :model-value="value"
        type="text"
        inputmode="decimal"
        autocomplete="off"
        class="h-11 pl-7 tabular-nums md:h-9"
        @update:model-value="(next) => (value = String(next))"
      />
    </div>
    <Button
      v-if="allowNegative"
      type="button"
      variant="outline"
      class="size-11 md:size-9"
      aria-label="Minus amount"
      :aria-pressed="value.startsWith('-')"
      @click="toggleSign"
    >
      ±
    </Button>
  </div>
</template>
