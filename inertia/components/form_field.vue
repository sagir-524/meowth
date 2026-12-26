<script setup lang="ts">
/**
 * A label, a control, an optional hint and the field's error. Bind the slot's
 * `attrs` to the control, so that it is labelled and described.
 */
import { computed } from 'vue'
import { Label } from '~/components/ui/label'

const props = defineProps<{ id: string; label: string; error?: string; hint?: string }>()

const attrs = computed(() => ({
  'id': props.id,
  'aria-invalid': props.error ? ('true' as const) : ('false' as const),
  'aria-describedby':
    [props.hint && `${props.id}-hint`, props.error && `${props.id}-error`]
      .filter(Boolean)
      .join(' ') || undefined,
}))
</script>

<template>
  <div class="grid gap-2">
    <Label :for="id">{{ label }}</Label>
    <slot :attrs="attrs" />
    <p v-if="hint" :id="`${id}-hint`" class="text-muted-foreground text-sm">{{ hint }}</p>
    <p v-if="error" :id="`${id}-error`" role="alert" class="text-destructive text-sm">
      {{ error }}
    </p>
  </div>
</template>
