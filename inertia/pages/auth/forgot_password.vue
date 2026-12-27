<script setup lang="ts">
import { Head, usePage } from '@inertiajs/vue3'
import { Form, Link } from '@adonisjs/inertia/vue'
import AuthLayout from '~/layouts/auth.vue'
import FormAlert from '~/components/auth/form_alert.vue'
import FormField from '~/components/form_field.vue'
import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'

defineOptions({ layout: AuthLayout })
defineProps<{
  /** A link was just asked for */
  sent: boolean
}>()

const page = usePage()
</script>

<template>
  <Head title="Forgot your password" />
  <div class="mb-6 text-center">
    <h1 class="text-xl font-semibold tracking-tight">Forgot your password?</h1>
    <p class="text-muted-foreground mt-1 text-sm">
      Enter your email address, and we send you a link to set a new one.
    </p>
  </div>

  <div v-if="sent" role="status" class="mb-4 rounded-md border px-3 py-2 text-sm">
    <p>If an account uses this address, we have sent it a link. It works for 1 hour.</p>
    <p class="text-muted-foreground mt-1">
      It can take a few minutes. If nothing arrives, look in your spam folder or send it again.
    </p>
  </div>

  <Form v-slot="{ processing, errors }" route="password_reset.store">
    <div class="grid gap-4">
      <FormAlert />
      <FormField id="email" v-slot="{ attrs }" label="Email" :error="errors.email">
        <Input v-bind="attrs" name="email" type="email" autocomplete="email" class="h-11 md:h-9" />
      </FormField>

      <Button type="submit" class="mt-1 h-11 w-full md:h-9" :disabled="processing">
        {{ processing ? 'One moment…' : 'Send the link' }}
      </Button>
    </div>
  </Form>

  <p class="text-muted-foreground mt-4 text-center text-sm">
    <Link
      :route="page.props.user ? 'home' : 'session.create'"
      class="text-foreground inline-flex min-h-11 items-center underline underline-offset-4 md:min-h-0"
    >
      {{ page.props.user ? 'Back to Meowth' : 'Back to sign in' }}
    </Link>
  </p>
</template>
