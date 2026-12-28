<script setup lang="ts">
import { Head, usePage } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import AuthLayout from '~/layouts/auth.vue'
import VerificationActions from '~/components/auth/verification_actions.vue'

defineOptions({ layout: AuthLayout })

const page = usePage()
</script>

<template>
  <Head title="Confirm your email" />
  <div class="grid gap-3 text-center text-sm">
    <h1 class="text-xl font-semibold tracking-tight">Confirm your email</h1>
    <p>
      We send a link to
      <strong class="font-medium wrap-anywhere">{{ page.props.user?.email }}</strong>. Open it to
      start using Meowth.
    </p>
    <p class="text-muted-foreground">
      It can take a few minutes. If nothing arrives, look in your spam folder or ask for a new link,
      which replaces the one before. If the address is wrong, log out and register with the right
      one.
    </p>
  </div>
  <VerificationActions resend="Send a new link" />
  <p class="mt-4 text-center text-sm">
    <Link
      route="own_login.show"
      class="text-muted-foreground inline-flex min-h-11 items-center underline underline-offset-4 md:min-h-0"
    >
      Your login
    </Link>
  </p>
</template>
