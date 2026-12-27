<script setup lang="ts">
import { Head } from '@inertiajs/vue3'
import { Form, Link } from '@adonisjs/inertia/vue'
import AuthLayout from '~/layouts/auth.vue'
import FormAlert from '~/components/auth/form_alert.vue'
import { Button } from '~/components/ui/button'
import { Checkbox } from '~/components/ui/checkbox'
import { Input } from '~/components/ui/input'
import { Label } from '~/components/ui/label'

defineOptions({ layout: AuthLayout })
defineProps<{
  /** They opened the link in a mail, and come back to it after signing in */
  confirmsEmail: boolean
  /** They opened an invitation for this address, and come back to it too */
  invitedEmail: string | null
}>()
</script>

<template>
  <Head title="Sign in" />
  <div class="mb-6 text-center">
    <h1 class="text-xl font-semibold tracking-tight">Sign in</h1>
    <p v-if="confirmsEmail" class="text-muted-foreground mt-1 text-sm">
      Sign in to confirm your email address, with the password you chose when you registered.
    </p>
    <p v-else-if="invitedEmail" class="text-muted-foreground mt-1 text-sm">
      To answer the invitation, use the account of
      <strong class="text-foreground font-medium wrap-anywhere">{{ invitedEmail }}</strong>.
    </p>
    <p v-else class="text-muted-foreground mt-1 text-sm">Use your Meowth account.</p>
  </div>

  <Form v-slot="{ processing, errors }" route="session.store" :reset-on-error="['password']">
    <div class="grid gap-4">
      <FormAlert />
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
        <div class="flex items-center justify-between gap-2">
          <Label for="password">Password</Label>
          <Link
            route="password_reset.create"
            class="inline-flex min-h-11 items-center text-sm underline underline-offset-4 md:min-h-0"
          >
            Forgot your password?
          </Link>
        </div>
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

  <p class="text-muted-foreground mt-4 text-center text-sm">
    New here?
    <Link
      route="registration.create"
      class="text-foreground inline-flex min-h-11 items-center underline underline-offset-4 md:min-h-0"
    >
      Register
    </Link>
  </p>
</template>
