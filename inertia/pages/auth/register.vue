<script setup lang="ts">
import { ref } from 'vue'
import { Head } from '@inertiajs/vue3'
import { Form, Link } from '@adonisjs/inertia/vue'
import { urlFor } from '~/client'
import AuthLayout from '~/layouts/auth.vue'
import FormAlert from '~/components/auth/form_alert.vue'
import FormField from '~/components/form_field.vue'
import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'

defineOptions({ layout: AuthLayout })
defineProps<{
  /** They opened an invitation for this address, whose link confirms it */
  invitedEmail: string | null
}>()

/**
 * Makes the password fields anew, and so empty, after an error. "reset-on-error"
 * is not enough: a field that gets an error is drawn again, with its old value.
 */
const attempt = ref(0)
</script>

<template>
  <Head title="Register" />
  <div class="mb-6 text-center">
    <h1 class="text-xl font-semibold tracking-tight">Register</h1>
    <p v-if="invitedEmail" class="text-muted-foreground mt-1 text-sm">
      To answer the invitation, keep the address that it was sent to.
    </p>
    <p v-else class="text-muted-foreground mt-1 text-sm">
      You then get a mail to confirm that the address is yours.
    </p>
  </div>

  <Form v-slot="{ processing, errors }" route="registration.store" @error="attempt++">
    <div class="grid gap-4">
      <FormAlert />
      <FormField id="full-name" v-slot="{ attrs }" label="Full name" :error="errors.fullName">
        <Input
          v-bind="attrs"
          name="fullName"
          maxlength="255"
          autocomplete="name"
          class="h-11 md:h-9"
        />
      </FormField>
      <FormField id="email" v-slot="{ attrs }" label="Email" :error="errors.email">
        <Input
          v-bind="attrs"
          name="email"
          type="email"
          :default-value="invitedEmail ?? undefined"
          autocomplete="username"
          class="h-11 md:h-9"
        />
      </FormField>
      <FormField
        id="password"
        :key="`password-${attempt}`"
        v-slot="{ attrs }"
        label="Password"
        hint="8 to 32 characters"
        :error="errors.password"
      >
        <Input
          v-bind="attrs"
          name="password"
          type="password"
          autocomplete="new-password"
          class="h-11 md:h-9"
        />
      </FormField>
      <FormField
        id="password-confirmation"
        :key="`password-confirmation-${attempt}`"
        v-slot="{ attrs }"
        label="Password again"
        :error="errors.passwordConfirmation"
      >
        <Input
          v-bind="attrs"
          name="passwordConfirmation"
          type="password"
          autocomplete="new-password"
          class="h-11 md:h-9"
        />
      </FormField>

      <!-- New tabs, so that what was typed stays -->
      <p class="text-muted-foreground text-center text-sm">
        By registering you accept the
        <a
          :href="urlFor('legal.terms')"
          target="_blank"
          rel="noopener"
          class="text-foreground underline underline-offset-4"
          >terms<span class="sr-only"> (opens in a new tab)</span></a
        >
        and confirm that you have read the
        <a
          :href="urlFor('legal.privacy')"
          target="_blank"
          rel="noopener"
          class="text-foreground underline underline-offset-4"
          >privacy page<span class="sr-only"> (opens in a new tab)</span></a
        >.
      </p>

      <Button type="submit" class="mt-1 h-11 w-full md:h-9" :disabled="processing">
        {{ processing ? 'One moment…' : 'Register' }}
      </Button>
    </div>
  </Form>

  <p class="text-muted-foreground mt-4 text-center text-sm">
    Have an account?
    <Link
      route="session.create"
      class="text-foreground inline-flex min-h-11 items-center underline underline-offset-4 md:min-h-0"
    >
      Sign in
    </Link>
  </p>
</template>
