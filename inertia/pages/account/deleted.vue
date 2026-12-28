<script setup lang="ts">
/** Where someone gets to who has deleted their login. They are signed out by now. */
import { Head } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import AuthLayout from '~/layouts/auth.vue'
import { Button } from '~/components/ui/button'

defineOptions({ layout: AuthLayout })
</script>

<template>
  <Head title="Login deleted" />
  <div class="grid gap-3 text-center text-sm">
    <h1 class="text-xl font-semibold tracking-tight">Your login is deleted</h1>
    <p>You are signed out on all devices. Your address can be used to register again.</p>
    <Button as-child variant="outline" class="mt-3 h-11 w-full md:h-9">
      <Link route="session.create">Go to the sign-in page</Link>
    </Button>
  </div>
</template>
