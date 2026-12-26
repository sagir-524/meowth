<script setup lang="ts">
import { Head } from '@inertiajs/vue3'
import { Form, Link } from '@adonisjs/inertia/vue'
import AuthLayout from '~/layouts/auth.vue'
import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'
import { Label } from '~/components/ui/label'

defineOptions({ layout: AuthLayout })
</script>

<template>
  <Head title="Sign in" />
  <div class="mb-6 text-center">
    <h1 class="text-xl font-semibold tracking-tight">Sign in</h1>
    <p class="text-muted-foreground mt-1 text-sm">Use your household account.</p>
  </div>

  <Form v-slot="{ processing, errors }" route="session.store">
    <div class="grid gap-4">
      <div class="grid gap-2">
        <Label for="email">Email</Label>
        <Input
          id="email"
          name="email"
          type="email"
          class="h-11 md:h-9"
          autocomplete="username"
          :aria-invalid="errors.email ? 'true' : 'false'"
          :aria-describedby="errors.email ? 'email-error' : undefined"
        />
        <p v-if="errors.email" id="email-error" class="text-destructive text-sm">
          {{ errors.email }}
        </p>
      </div>
      <div class="grid gap-2">
        <Label for="password">Password</Label>
        <Input
          id="password"
          name="password"
          type="password"
          class="h-11 md:h-9"
          autocomplete="current-password"
          :aria-invalid="errors.password ? 'true' : 'false'"
          :aria-describedby="errors.password ? 'password-error' : undefined"
        />
        <p v-if="errors.password" id="password-error" class="text-destructive text-sm">
          {{ errors.password }}
        </p>
      </div>

      <Button type="submit" class="mt-1 h-11 w-full md:h-9" :disabled="processing">
        {{ processing ? 'One moment…' : 'Sign in' }}
      </Button>
    </div>
  </Form>

  <p class="text-muted-foreground mt-4 text-center text-sm">
    New here?
    <Link
      route="new_account.create"
      class="text-foreground focus-visible:ring-ring inline-flex min-h-11 items-center rounded-sm underline underline-offset-4 outline-none focus-visible:ring-[3px] md:min-h-0"
    >
      Create an account
    </Link>
  </p>
</template>
