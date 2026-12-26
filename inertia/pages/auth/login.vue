<script setup lang="ts">
import { computed } from 'vue'
import { Head, usePage } from '@inertiajs/vue3'
import { Form } from '@adonisjs/inertia/vue'
import AuthLayout from '~/layouts/auth.vue'
import { Button } from '~/components/ui/button'
import { Checkbox } from '~/components/ui/checkbox'
import { Input } from '~/components/ui/input'
import { Label } from '~/components/ui/label'

defineOptions({ layout: AuthLayout })

/** An error about the whole attempt, not one of the fields */
const page = usePage()
const formError = computed(() => page.props.errors.form)
</script>

<template>
  <Head title="Sign in" />
  <div class="mb-6 text-center">
    <h1 class="text-xl font-semibold tracking-tight">Sign in</h1>
    <p class="text-muted-foreground mt-1 text-sm">Use your household account.</p>
  </div>

  <Form v-slot="{ processing, errors }" route="session.store" :reset-on-error="['password']">
    <div class="grid gap-4">
      <p
        v-if="formError"
        role="alert"
        class="border-destructive/50 text-destructive rounded-md border px-3 py-2 text-sm"
      >
        {{ formError }}
      </p>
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

      <div class="flex min-h-11 items-center gap-2 md:min-h-6">
        <Checkbox id="remember" name="remember" />
        <Label for="remember" class="min-h-11 flex-1 md:min-h-6">Remember me</Label>
      </div>

      <Button type="submit" class="mt-1 h-11 w-full md:h-9" :disabled="processing">
        {{ processing ? 'One moment…' : 'Sign in' }}
      </Button>
    </div>
  </Form>
</template>
