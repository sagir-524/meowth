<script setup lang="ts">
/** What someone can do who has not confirmed their email address */
import { Form } from '@adonisjs/inertia/vue'
import FormAlert from '~/components/auth/form_alert.vue'
import { Button } from '~/components/ui/button'

defineProps<{ resend?: string }>()
</script>

<template>
  <div class="mt-6 grid gap-3">
    <FormAlert />
    <Form v-if="resend" v-slot="{ processing }" route="email_verification.resend">
      <Button type="submit" class="h-11 w-full md:h-9" :disabled="processing">
        {{ processing ? 'One moment…' : resend }}
      </Button>
    </Form>
    <Form v-slot="{ processing }" route="session.destroy">
      <Button type="submit" variant="outline" class="h-11 w-full md:h-9" :disabled="processing">
        Log out
      </Button>
    </Form>
  </div>
</template>
