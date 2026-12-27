<script setup lang="ts">
/** The invitations of the person themselves, to answer. Nothing if there are none. */
import { ref } from 'vue'
import { router } from '@inertiajs/vue3'
import type { Data } from '@generated/data'
import { urlFor } from '~/client'
import { lastDay } from '~/lib/invitations'
import { Button } from '~/components/ui/button'
import { Card } from '~/components/ui/card'

defineProps<{ invitations: Data.ReceivedInvitation[] }>()

const busy = ref(false)

function answer(route: 'invitation_answers.accept' | 'invitation_answers.decline', id: number) {
  router.post(
    urlFor(route, { id }),
    {},
    { onStart: () => (busy.value = true), onFinish: () => (busy.value = false) }
  )
}
</script>

<template>
  <section v-if="invitations.length" aria-labelledby="received-invitations">
    <h2 id="received-invitations" class="mb-2 font-semibold">You are invited</h2>
    <Card class="py-0">
      <ul class="divide-y">
        <li
          v-for="invitation in invitations"
          :key="invitation.id"
          class="flex flex-wrap items-center justify-between gap-3 px-4 py-4"
        >
          <div class="min-w-0">
            <h3 class="font-medium wrap-anywhere">{{ invitation.household }}</h3>
            <p class="text-muted-foreground text-sm wrap-anywhere">
              From {{ invitation.inviter }} ({{ invitation.inviterEmail }}), until
              {{ lastDay(invitation) }}
            </p>
          </div>
          <div class="ml-auto flex gap-2">
            <Button
              variant="outline"
              class="h-11 md:h-9"
              :disabled="busy"
              :aria-label="`Decline: ${invitation.household}`"
              @click="answer('invitation_answers.decline', invitation.id)"
            >
              Decline
            </Button>
            <Button
              class="h-11 md:h-9"
              :disabled="busy"
              :aria-label="`Accept: ${invitation.household}`"
              @click="answer('invitation_answers.accept', invitation.id)"
            >
              Accept
            </Button>
          </div>
        </li>
      </ul>
    </Card>
  </section>
</template>
