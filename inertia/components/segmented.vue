<script setup lang="ts" generic="T extends string">
/** A few choices side by side, of which one is picked. Arrow keys move between them. */
defineProps<{
  /** Names the group for screen readers */
  legend: string
  /** Of the radio buttons, so it must differ between groups on a page */
  name: string
  options: readonly { value: T; label: string }[]
  disabled?: boolean
}>()
const model = defineModel<T>({ required: true })
</script>

<template>
  <fieldset
    class="bg-muted grid auto-cols-fr grid-flow-col gap-1 rounded-lg p-1"
    :disabled="disabled"
  >
    <legend class="sr-only">{{ legend }}</legend>
    <label v-for="option in options" :key="option.value">
      <input v-model="model" type="radio" :name="name" :value="option.value" class="peer sr-only" />
      <span
        class="peer-checked:bg-background peer-checked:text-foreground peer-checked:font-semibold peer-checked:shadow-sm peer-focus-visible:ring-ring text-muted-foreground flex min-h-11 cursor-pointer items-center justify-center rounded-md text-sm peer-focus-visible:ring-[3px] peer-disabled:cursor-default peer-disabled:opacity-60 md:min-h-8"
      >
        {{ option.label }}
      </span>
    </label>
  </fieldset>
</template>
