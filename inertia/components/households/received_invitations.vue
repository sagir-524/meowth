<script setup lang="ts">
/** The invitations of the person themselves, to answer. Nothing if there are none. */
import type { Data } from '@generated/data'
import { lastDay } from '~/lib/invitations'
import InvitationButtons from '~/components/households/invitation_buttons.vue'
import { Card } from '~/components/ui/card'

defineProps<{ invitations: Data.ReceivedInvitation[] }>()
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
            <InvitationButtons :id="invitation.id" :household="invitation.household" />
          </div>
        </li>
      </ul>
    </Card>
  </section>
</template>
