<script setup lang="ts">
/**
 * For the page of one's own login, which everyone who is signed in gets. Someone who
 * has not confirmed their address gets the plain card: all that the menus of the app
 * lead to is closed to them.
 */
import { computed } from 'vue'
import { usePage } from '@inertiajs/vue3'
import AppLayout from '~/layouts/app.vue'
import AuthLayout from '~/layouts/auth.vue'

const page = usePage()
// Not sent at all to the unconfirmed, and null without a household
const layout = computed(() => (page.props.householdId === undefined ? AuthLayout : AppLayout))
</script>

<template>
  <component :is="layout">
    <slot />
  </component>
</template>
