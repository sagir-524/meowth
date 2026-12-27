<script setup lang="ts">
/** Where the link in the mail leads */
import { ref } from 'vue'
import { Head, usePage } from '@inertiajs/vue3'
import { Form, Link } from '@adonisjs/inertia/vue'
import AuthLayout from '~/layouts/auth.vue'
import FormAlert from '~/components/auth/form_alert.vue'
import FormField from '~/components/form_field.vue'
import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'

defineOptions({ layout: AuthLayout })
defineProps<{
  /** Whose password the link sets, or null if it does not work */
  email: string | null
}>()

const page = usePage()

/** Makes the password fields anew, and so empty, after an error (see register.vue) */
const attempt = ref(0)
</script>

<template>
  <Head title="Set a new password" />

  <template v-if="email">
    <div class="mb-6 text-center">
      <h1 class="text-xl font-semibold tracking-tight">Set a new password</h1>
      <p class="text-muted-foreground mt-1 text-sm">
        For
        <strong class="text-foreground font-medium wrap-anywhere">{{ email }}</strong>. All devices
        that are signed in to it are signed out.
      </p>
      <p
        v-if="page.props.user && page.props.user.email !== email"
        class="text-muted-foreground mt-2 text-sm"
      >
        You are signed in as
        <span class="wrap-anywhere">{{ page.props.user.email }}</span>, which stays as it is.
      </p>
    </div>

    <Form v-slot="{ processing, errors }" route="password_reset.update" @error="attempt++">
      <div class="grid gap-4">
        <FormAlert />
        <!-- So that password managers save the new password for the right account -->
        <input
          type="email"
          autocomplete="username"
          :value="email"
          readonly
          tabindex="-1"
          aria-hidden="true"
          class="sr-only"
        />
        <FormField
          id="password"
          :key="`password-${attempt}`"
          v-slot="{ attrs }"
          label="New password"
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
          label="New password again"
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

        <Button type="submit" class="mt-1 h-11 w-full md:h-9" :disabled="processing">
          {{ processing ? 'One moment…' : 'Set the password' }}
        </Button>
      </div>
    </Form>
  </template>

  <div v-else class="grid gap-3 text-center text-sm">
    <h1 class="text-xl font-semibold tracking-tight">This link does not work any more</h1>
    <p>It may be too old, used already, or replaced by a newer one. You can ask for a new one.</p>
    <Button as-child class="mt-3 h-11 w-full md:h-9">
      <Link route="password_reset.create">Ask for a new link</Link>
    </Button>
  </div>
</template>
