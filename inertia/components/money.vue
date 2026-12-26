<script setup lang="ts">
/** An amount in paisa, such as "৳1,23,456.00", in digits that line up. */
import { taka } from '~/lib/money'

defineProps<{ paisa: number }>()
</script>

<template>
  <span class="whitespace-nowrap tabular-nums">{{ taka(paisa) }}</span>
</template>
