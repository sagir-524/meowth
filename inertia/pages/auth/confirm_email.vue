<script setup lang="ts">
/**
 * Where the link in the mail leads. Only the button confirms the address, so
 * that programs which open the links in mails do not use it up.
 */
import { Head, usePage } from '@inertiajs/vue3'
import { Form } from '@adonisjs/inertia/vue'
import AuthLayout from '~/layouts/auth.vue'
import VerificationActions from '~/components/auth/verification_actions.vue'
import { Button } from '~/components/ui/button'

defineOptions({ layout: AuthLayout })
defineProps<{ state: 'ready' | 'invalid' | 'someone_else' }>()

const page = usePage()
</script>

<template>
  <Head title="Confirm your email" />
  <div class="grid gap-3 text-center text-sm">
    <template v-if="state === 'ready'">
      <h1 class="text-xl font-semibold tracking-tight">Confirm your email</h1>
      <p>
        Is
        <strong class="font-medium wrap-anywhere">{{ page.props.user?.email }}</strong>
        your address?
      </p>
      <Form v-slot="{ processing }" route="email_verification.verify" class="mt-3">
        <Button type="submit" class="h-11 w-full md:h-9" :disabled="processing">
          {{ processing ? 'One moment…' : 'Confirm my address' }}
        </Button>
      </Form>
    </template>

    <template v-else-if="state === 'someone_else'">
      <h1 class="text-xl font-semibold tracking-tight">This link is for another account</h1>
      <p>
        You are signed in as
        <strong class="font-medium wrap-anywhere">{{ page.props.user?.email }}</strong>. To use the
        link, log out and sign in with the account that it was sent for.
      </p>
      <p class="text-muted-foreground">
        If you did not register that account, do not use the link. You can ignore the mail.
      </p>
    </template>

    <template v-else>
      <h1 class="text-xl font-semibold tracking-tight">This link does not work any more</h1>
      <p>
        It may be too old, used already, or replaced by a newer one. We can send a new link to
        <strong class="font-medium wrap-anywhere">{{ page.props.user?.email }}</strong>.
      </p>
    </template>
  </div>
  <VerificationActions v-if="state === 'invalid'" resend="Send a new link" />
  <VerificationActions v-else-if="state === 'someone_else'" />
</template>
