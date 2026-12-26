<script setup lang="ts">
import { Head } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import AuthLayout from '~/layouts/auth.vue'
import { Button } from '~/components/ui/button'

defineOptions({ layout: AuthLayout })
</script>

<template>
  <Head title="Something went wrong" />
  <div class="flex flex-col gap-3 text-center">
    <p class="text-muted-foreground text-sm">Error 500</p>
    <h1 class="text-xl font-semibold tracking-tight">Something went wrong</h1>
    <p class="text-muted-foreground text-sm">
      The server could not finish that. Wait a moment, then try again.
    </p>
    <Button as-child class="mt-2 h-11 md:h-9">
      <Link route="home">Go to Meowth</Link>
    </Button>
  </div>
</template>
