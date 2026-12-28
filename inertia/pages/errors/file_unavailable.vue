<script setup lang="ts">
import { Head } from '@inertiajs/vue3'
import AuthLayout from '~/layouts/auth.vue'
import { Button } from '~/components/ui/button'

defineOptions({ layout: AuthLayout })

const reload = () => window.location.reload()
</script>

<template>
  <Head title="File not available" />
  <div class="flex flex-col gap-3 text-center">
    <p class="text-muted-foreground text-sm">Error 503</p>
    <h1 class="text-xl font-semibold tracking-tight">Files cannot be opened right now</h1>
    <p class="text-muted-foreground text-sm">
      The place where attached files are kept does not answer. The rest of Meowth works. Wait a
      moment, then try again.
    </p>
    <Button class="mt-2 h-11 md:h-9" @click="reload">Try again</Button>
  </div>
</template>
