<script setup lang="ts">
/**
 * Where the link in the mail leads. Only the buttons answer, so that programs
 * which open the links in mails do not.
 */
import { computed } from 'vue'
import { Head, usePage } from '@inertiajs/vue3'
import { Form, Link } from '@adonisjs/inertia/vue'
import type { Data } from '@generated/data'
import AuthLayout from '~/layouts/auth.vue'
import { lastDay } from '~/lib/invitations'
import { Button } from '~/components/ui/button'

defineOptions({ layout: AuthLayout })

type Closed = 'expired' | 'cancelled' | 'accepted' | 'declined' | 'answered' | 'unknown'

const props = defineProps<{
  state: 'guest' | 'ready' | 'someone_else' | Closed
  invitation: Data.ReceivedInvitation | null
  invitedEmail: string | null
}>()

const CLOSED: Record<Closed, { title: string; text: string }> = {
  expired: {
    title: 'This invitation is too old',
    text: 'It was not answered in time. Ask whoever invited you to send it again.',
  },
  cancelled: {
    title: 'This invitation was cancelled',
    text: 'Whoever invited you took it back. If that was a mistake, ask them to invite you again.',
  },
  accepted: {
    title: 'You accepted this invitation',
    text: 'You find the household in the menu that has the names of your households.',
  },
  declined: {
    title: 'You declined this invitation',
    text: 'If you changed your mind, ask to be invited again.',
  },
  answered: {
    title: 'This invitation was answered already',
    text: 'If that was you, sign in with the address that it was sent to.',
  },
  unknown: {
    title: 'This link does not work',
    text: 'A newer mail may have replaced it, or a part of it is missing. Use the link in the newest mail, or ask to be invited again.',
  },
}

const page = usePage()
const closed = computed(() => CLOSED[props.state as Closed])
const button = 'h-11 w-full md:h-9'
</script>

<template>
  <Head title="Invitation" />
  <div class="grid gap-3 text-center text-sm">
    <template v-if="invitation">
      <h1 class="text-xl font-semibold tracking-tight wrap-anywhere">
        Join "{{ invitation.household }}"?
      </h1>
      <p class="wrap-anywhere">
        <strong class="font-medium">{{ invitation.inviter }}</strong>
        ({{ invitation.inviterEmail }}) invites you to share this household in Meowth, a budgeting
        app.
      </p>
      <p class="text-muted-foreground wrap-anywhere">
        For {{ invitation.email }}, until {{ lastDay(invitation) }}. If you do not know who this is,
        do not accept.
      </p>
    </template>

    <template v-else-if="state === 'someone_else'">
      <h1 class="text-xl font-semibold tracking-tight">This invitation is for another account</h1>
      <p>
        It was sent to
        <strong class="font-medium wrap-anywhere">{{ invitedEmail }}</strong>, and you are signed in
        as <strong class="font-medium wrap-anywhere">{{ page.props.user?.email }}</strong>.
      </p>
      <p class="text-muted-foreground">
        To answer it, log out. Then sign in or register with the address that it was sent to.
      </p>
    </template>

    <template v-else>
      <h1 class="text-xl font-semibold tracking-tight">{{ closed.title }}</h1>
      <p>{{ closed.text }}</p>
    </template>
  </div>

  <div class="mt-6 grid gap-3">
    <template v-if="state === 'ready' && invitation">
      <Form
        v-slot="{ processing }"
        route="invitation_answers.accept"
        :params="{ id: invitation.id }"
      >
        <Button type="submit" :class="button" :disabled="processing">
          {{ processing ? 'One moment…' : 'Accept' }}
        </Button>
      </Form>
      <Form
        v-slot="{ processing }"
        route="invitation_answers.decline"
        :params="{ id: invitation.id }"
      >
        <Button type="submit" variant="outline" :class="button" :disabled="processing">
          Decline
        </Button>
      </Form>
    </template>

    <template v-else-if="state === 'guest'">
      <Button as-child :class="button">
        <Link route="session.create">Sign in to answer</Link>
      </Button>
      <Button as-child variant="outline" :class="button">
        <Link route="registration.create">Register</Link>
      </Button>
    </template>

    <Form v-else-if="state === 'someone_else'" v-slot="{ processing }" route="session.destroy">
      <Button type="submit" :class="button" :disabled="processing">Log out</Button>
    </Form>

    <Button v-else as-child variant="outline" :class="button">
      <Link v-if="page.props.user" route="dashboard">Go to Meowth</Link>
      <Link v-else route="session.create">Sign in</Link>
    </Button>
  </div>
</template>
