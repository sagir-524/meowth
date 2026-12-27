<script setup lang="ts">
/** An error about a whole form, not one of its fields. Goes above them. */
import { computed } from 'vue'
import { usePage } from '@inertiajs/vue3'

const page = usePage()
const message = computed(() => page.props.errors.form)
</script>

<template>
  <p
    v-if="message"
    role="alert"
    class="border-destructive/50 text-destructive rounded-md border px-3 py-2 text-sm"
  >
    {{ message }}
  </p>
</template>
