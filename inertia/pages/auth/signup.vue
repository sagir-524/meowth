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
  <Head title="Create account" />
  <div class="mb-6 text-center">
    <h1 class="text-xl font-semibold tracking-tight">Create account</h1>
    <p class="text-muted-foreground mt-1 text-sm">Add a household member.</p>
  </div>

  <Form v-slot="{ processing, errors }" route="new_account.store">
    <div class="grid gap-4">
      <div class="grid gap-2">
        <Label for="fullName">Full name</Label>
        <Input
          id="fullName"
          name="fullName"
          type="text"
          class="h-11 md:h-9"
          autocomplete="name"
          :aria-invalid="errors.fullName ? 'true' : 'false'"
          :aria-describedby="errors.fullName ? 'fullName-error' : undefined"
        />
        <p v-if="errors.fullName" id="fullName-error" class="text-destructive text-sm">
          {{ errors.fullName }}
        </p>
      </div>
      <div class="grid gap-2">
        <Label for="email">Email</Label>
        <Input
          id="email"
          name="email"
          type="email"
          class="h-11 md:h-9"
          autocomplete="email"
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
          autocomplete="new-password"
          :aria-invalid="errors.password ? 'true' : 'false'"
          :aria-describedby="errors.password ? 'password-error' : undefined"
        />
        <p v-if="errors.password" id="password-error" class="text-destructive text-sm">
          {{ errors.password }}
        </p>
      </div>
      <div class="grid gap-2">
        <Label for="passwordConfirmation">Confirm password</Label>
        <Input
          id="passwordConfirmation"
          name="passwordConfirmation"
          type="password"
          class="h-11 md:h-9"
          autocomplete="new-password"
          :aria-invalid="errors.passwordConfirmation ? 'true' : 'false'"
          :aria-describedby="errors.passwordConfirmation ? 'passwordConfirmation-error' : undefined"
        />
        <p
          v-if="errors.passwordConfirmation"
          id="passwordConfirmation-error"
          class="text-destructive text-sm"
        >
          {{ errors.passwordConfirmation }}
        </p>
      </div>

      <Button type="submit" class="mt-1 h-11 w-full md:h-9" :disabled="processing">
        {{ processing ? 'One moment…' : 'Create account' }}
      </Button>
    </div>
  </Form>

  <p class="text-muted-foreground mt-4 text-center text-sm">
    Already have an account?
    <Link
      route="session.create"
      class="text-foreground focus-visible:ring-ring inline-flex min-h-11 items-center rounded-sm underline underline-offset-4 outline-none focus-visible:ring-[3px] md:min-h-0"
    >
      Sign in
    </Link>
  </p>
</template>
