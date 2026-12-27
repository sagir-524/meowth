<script setup lang="ts">
/** Invites an address. When it is invited already, it offers to send the mail again. */
import { computed, ref } from 'vue'
import { Form } from '@adonisjs/inertia/vue'
import type { Data } from '@generated/data'
import FormAlert from '~/components/auth/form_alert.vue'
import FormField from '~/components/form_field.vue'
import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'

const props = defineProps<{ invitations: Data.Invitation[] }>()
defineEmits<{ saved: []; resend: [invitation: Data.Invitation] }>()

const email = ref('')
const waiting = computed(() => {
  const typed = email.value.trim().toLowerCase()
  return props.invitations.find((one) => one.status === 'open' && one.email === typed)
})
</script>

<template>
  <Form
    v-slot="{ errors, processing }"
    route="invitations.store"
    class="grid gap-4"
    @success="$emit('saved')"
  >
    <FormAlert />
    <FormField
      id="invite-email"
      v-slot="{ attrs }"
      label="Email"
      hint="They get a mail with a link. Without it, they can answer in the app, once they have an account with this address."
      :error="errors.email"
    >
      <Input
        v-bind="attrs"
        v-model="email"
        name="email"
        type="email"
        autocomplete="off"
        class="h-11 md:h-9"
      />
    </FormField>
    <Button
      v-if="errors.email && waiting"
      type="button"
      variant="outline"
      class="h-11 w-full md:h-9"
      :disabled="processing"
      @click="$emit('resend', waiting)"
    >
      Send the mail again
    </Button>
    <Button type="submit" class="h-11 w-full md:h-9" :disabled="processing">
      {{ processing ? 'One moment…' : 'Invite' }}
    </Button>
  </Form>
</template>
