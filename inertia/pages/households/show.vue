<script setup lang="ts">
/** Who belongs to the open household and, for its owner, who is invited */
import { computed, ref, watch } from 'vue'
import { UserPlus } from '@lucide/vue'
import { router, usePage } from '@inertiajs/vue3'
import type { Data } from '@generated/data'
import { urlFor } from '~/client'
import { alertsReceived } from '~/lib/alerts'
import { useHousehold } from '~/lib/household'
import { lastDay, STATUS } from '~/lib/invitations'
import AppLayout from '~/layouts/app.vue'
import Page from '~/components/page.vue'
import ResponsiveDialog from '~/components/responsive_dialog.vue'
import DeleteHousehold, { type Deleting } from '~/components/households/delete_household.vue'
import LeaveHousehold from '~/components/households/leave_household.vue'
import MemberList from '~/components/households/member_list.vue'
import InviteForm from '~/components/households/invite_form.vue'
import ReceivedInvitations from '~/components/households/received_invitations.vue'
import { Badge } from '~/components/ui/badge'
import { Button } from '~/components/ui/button'
import { Card, CardContent } from '~/components/ui/card'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '~/components/ui/alert-dialog'

defineOptions({ layout: AppLayout })

defineProps<{
  members: Data.User[]
  ownerId: number
  /** What the person should know before leaving. Null for the owner, who cannot leave */
  leaving: {
    /** Open loans of theirs that nobody who stays can see */
    hiddenLoans: number
    /** Whether an unpaid scheduled cost is set to an account of theirs */
    hasScheduledCosts: boolean
  } | null
  /** What goes if they delete it. Null for everyone but an owner who is alone in it */
  deleting: Deleting | null
  /** Null for everyone but the owner, who is also the only one that can invite */
  invitations: Data.Invitation[] | null
  received: Data.ReceivedInvitation[]
  /** In percent, rounded to tens. Only the owner gets it */
  storageShare?: number
}>()

const page = usePage()
const household = useHousehold()
const description = computed(() => `The people who share the budget of "${household.value?.name}".`)

const isUnanswered = ({ status }: Data.Invitation) => status === 'open' || status === 'expired'

// An answer, or an invitation of their own, may have come in, and the owner or the
// members may have changed. Someone who was removed meanwhile gets their other
// household, so the household is asked for too.
watch(alertsReceived, () =>
  router.reload({
    only: [
      ...['householdId', 'households', 'members', 'ownerId', 'leaving', 'deleting'],
      ...['invitations', 'received', 'storageShare', 'unreadNotifications'],
    ],
  })
)

const inviting = ref(false)
watch(
  () => page.props.householdId,
  () => {
    inviting.value = false
    confirmOpen.value = false
  }
)
const busy = ref(false)
const visit = {
  preserveScroll: true,
  onStart: () => (busy.value = true),
  onFinish: () => {
    busy.value = false
    confirmOpen.value = false
  },
}

function resend({ id }: Data.Invitation) {
  inviting.value = false
  router.post(urlFor('invitations.resend', { id }), {}, visit)
}

/* The dialog keeps its invitation while it fades out */
const confirmOpen = ref(false)
const cancelling = ref<Data.Invitation>()
let opener: HTMLElement | null = null

function confirmCancel(invitation: Data.Invitation) {
  opener = document.activeElement as HTMLElement | null
  cancelling.value = invitation
  confirmOpen.value = true
}

function cancel() {
  router.post(urlFor('invitations.cancel', { id: cancelling.value!.id }), {}, visit)
}

function restoreFocus(event: Event) {
  event.preventDefault()
  // The button is gone once the invitation was cancelled
  const target = opener?.isConnected ? opener : document.getElementById('main')
  target?.focus()
}
</script>

<template>
  <Page title="Household" :description="description">
    <template v-if="invitations" #actions>
      <Button class="h-11 md:h-9" :disabled="busy" @click="inviting = true">
        <UserPlus />
        Invite someone
      </Button>
    </template>

    <ReceivedInvitations :invitations="received" />

    <section aria-labelledby="members">
      <h2 id="members" class="mb-2 font-semibold">Members</h2>
      <MemberList :key="page.props.householdId!" :members="members" :owner-id="ownerId" />
      <p v-if="!invitations" class="text-muted-foreground mt-2 text-sm">
        Only the owner can invite others.
      </p>
    </section>

    <section v-if="invitations" aria-labelledby="invitations">
      <h2 id="invitations" class="mb-2 font-semibold">Invitations</h2>
      <Card class="py-0">
        <ul v-if="invitations.length" class="divide-y">
          <li
            v-for="invitation in invitations"
            :key="invitation.id"
            class="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
          >
            <div class="min-w-0">
              <h3 class="font-medium wrap-anywhere">{{ invitation.email }}</h3>
              <div class="mt-1 flex flex-wrap items-center gap-2">
                <Badge :variant="invitation.status === 'open' ? 'secondary' : 'outline'">
                  {{ STATUS[invitation.status] }}
                </Badge>
                <span v-if="invitation.status === 'open'" class="text-muted-foreground text-sm">
                  until {{ lastDay(invitation) }}
                </span>
              </div>
            </div>
            <div v-if="isUnanswered(invitation)" class="ml-auto flex gap-2">
              <Button
                variant="ghost"
                class="h-11 md:h-9"
                :disabled="busy"
                :aria-label="`Cancel the invitation of ${invitation.email}`"
                @click="confirmCancel(invitation)"
              >
                Cancel
              </Button>
              <Button
                variant="outline"
                class="h-11 md:h-9"
                :disabled="busy"
                :aria-label="`Send the mail to ${invitation.email} again`"
                @click="resend(invitation)"
              >
                Send again
              </Button>
            </div>
          </li>
        </ul>
        <CardContent v-else class="text-muted-foreground py-4 text-sm">
          Nobody has been invited yet.
        </CardContent>
      </Card>
    </section>

    <section v-if="invitations && storageShare !== undefined" aria-labelledby="files">
      <h2 id="files" class="mb-2 font-semibold">Attached files</h2>
      <Card class="py-0">
        <CardContent class="px-4 py-3 text-sm">
          <p>{{ storageShare ? `About ${storageShare}%` : 'Less than 10%' }} of 500 MB used</p>
          <p class="text-muted-foreground mt-1">
            Once it is full, files have to be deleted before new ones can be added.
          </p>
        </CardContent>
      </Card>
    </section>

    <!-- Leaving is for members. What the owner can do, and why not, is under the second -->
    <LeaveHousehold v-if="leaving" :key="`leave-${page.props.householdId}`" :leaving="leaving" />
    <DeleteHousehold
      v-if="page.props.user?.id === ownerId"
      :key="`delete-${page.props.householdId}`"
      :deleting="deleting"
    />

    <template v-if="invitations">
      <ResponsiveDialog
        v-model:open="inviting"
        title="Invite someone"
        description="Whoever accepts sees all expenses, limits and scheduled costs of this household, and which accounts there are. Balances, income, transfers and loans stay private, unless the owner of the account shares them."
      >
        <InviteForm :invitations="invitations" @saved="inviting = false" @resend="resend" />
      </ResponsiveDialog>

      <AlertDialog v-model:open="confirmOpen">
        <AlertDialogContent v-if="cancelling" @close-auto-focus="restoreFocus">
          <AlertDialogHeader>
            <AlertDialogTitle class="wrap-anywhere">
              Cancel the invitation of {{ cancelling.email }}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              The link in the mail stops working. You can invite them again later.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel class="h-11 md:h-9" :disabled="busy">Keep it</AlertDialogCancel>
            <!-- A plain button, so that the dialog stays until the server answers -->
            <Button variant="destructive" class="h-11 md:h-9" :disabled="busy" @click="cancel">
              Cancel invitation
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </template>
  </Page>
</template>
