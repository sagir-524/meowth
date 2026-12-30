<script setup lang="ts">
import { computed, watch } from 'vue'
import { router } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import { urlFor } from '~/client'
import {
  alertBody,
  alertsReceived,
  alertTitle,
  isInvitation,
  unreadCount,
  type AlertMessage,
} from '~/lib/alerts'
import { lastDay, STATUS } from '~/lib/invitations'
import AppLayout from '~/layouts/app.vue'
import Page from '~/components/page.vue'
import InvitationButtons from '~/components/households/invitation_buttons.vue'
import PushCard from '~/components/notifications/push_card.vue'
import { Badge } from '~/components/ui/badge'
import { Button } from '~/components/ui/button'
import { Card, CardContent } from '~/components/ui/card'

defineOptions({ layout: AppLayout })

const props = defineProps<{
  notifications: {
    alert: AlertMessage
    createdAt: string
    read: boolean
    /** How an invitation to this person stands now. Null for all others. */
    invitation: { status: keyof typeof STATUS; expiresAt: string } | null
  }[]
  pagination: { page: number; lastPage: number; total: number }
}>()

const items = computed(() =>
  props.notifications.map((item) => ({ ...item, link: linkOf(item.alert) }))
)

watch(alertsReceived, () =>
  router.reload({ only: ['notifications', 'pagination', 'unreadNotifications'] })
)

const when = new Intl.DateTimeFormat('en-GB', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Asia/Dhaka',
})

/** What a notification leads to, unless that no longer exists */
function linkOf(alert: AlertMessage) {
  if (alert.kind === 'limit' && alert.categoryId) return 'View entries'
  if (alert.kind === 'cost_due' && alert.scheduledItemId) return 'View scheduled costs'
  if (alert.kind === 'card_due' && alert.accountId) return 'View accounts'
  if (alert.kind === 'loan_shared' || alert.kind === 'loan_repaid') return 'View loan'
  // One that this person got has its own buttons, or its status
  if (isInvitation(alert) && alert.kind !== 'invited') return 'View household'
  return null
}

/** Not a link, because it may have to open another household first. The server knows where to. */
function open(id: number) {
  router.post(urlFor('notifications.open', { id }))
}

function pageHref(page: number) {
  const path = urlFor('notifications.index')
  return page === 1 ? path : `${path}?page=${page}`
}

function markRead(id: number) {
  router.post(urlFor('notifications.mark_read', { id }), {}, { preserveScroll: true })
}

function markAllRead() {
  router.post(urlFor('notifications.mark_all_read'), {}, { preserveScroll: true })
}

const action = 'h-11 md:h-9'
</script>

<template>
  <Page
    title="Notifications"
    description="Limits that were reached, payments that are due, loans, and invitations."
  >
    <template v-if="pagination.total" #actions>
      <Button variant="outline" :class="action" :disabled="!unreadCount" @click="markAllRead">
        Mark all as read
      </Button>
    </template>

    <PushCard />

    <Card v-if="!pagination.total">
      <CardContent class="text-muted-foreground text-center text-sm">
        No notifications yet. One appears here when an expense reaches a limit, a scheduled cost or
        card payment is due, a loan is shared with you or repaid, or someone invites you to a
        household.
      </CardContent>
    </Card>

    <ul v-else class="flex flex-col gap-3">
      <li v-for="{ alert, link, createdAt, read, invitation } in items" :key="alert.id">
        <Card class="py-4" :class="read ? '' : 'border-l-primary border-l-4'">
          <CardContent class="flex flex-col gap-2 px-4">
            <div class="flex flex-wrap items-center gap-2">
              <h2 class="min-w-0 wrap-anywhere" :class="read ? 'font-medium' : 'font-semibold'">
                {{ alertTitle(alert) }}
              </h2>
              <Badge v-if="!read">Unread</Badge>
              <Badge v-if="invitation && invitation.status !== 'open'" variant="outline">
                {{ STATUS[invitation.status] }}
              </Badge>
            </div>
            <p class="text-sm wrap-anywhere">
              {{ alertBody(alert) }}
              <template v-if="invitation?.status === 'open'">
                If you do not know who this is, do not accept.
              </template>
            </p>
            <p class="text-muted-foreground text-xs">
              <time :datetime="createdAt">{{ when.format(new Date(createdAt)) }}</time>
              <template v-if="invitation?.status === 'open'">
                · Can be answered until {{ lastDay(invitation) }}
              </template>
            </p>
            <div v-if="link || !read || invitation?.status === 'open'" class="flex flex-wrap gap-2">
              <InvitationButtons
                v-if="isInvitation(alert) && alert.invitationId && invitation?.status === 'open'"
                :id="alert.invitationId"
                :household="alert.household"
              />
              <Button v-if="link" variant="outline" :class="action" @click="open(alert.id)">
                {{ link }}<span class="sr-only">: {{ alertTitle(alert) }}</span>
              </Button>
              <Button v-if="!read" variant="ghost" :class="action" @click="markRead(alert.id)">
                Mark as read<span class="sr-only">: {{ alertTitle(alert) }}</span>
              </Button>
            </div>
          </CardContent>
        </Card>
      </li>
    </ul>

    <nav
      v-if="props.pagination.lastPage > 1"
      aria-label="Pages"
      class="flex items-center justify-between gap-2"
    >
      <Button v-if="pagination.page > 1" as-child variant="outline" :class="action">
        <Link :href="pageHref(pagination.page - 1)">Previous</Link>
      </Button>
      <Button v-else variant="outline" :class="action" disabled>Previous</Button>
      <p class="text-muted-foreground text-sm">
        Page {{ pagination.page }} of {{ pagination.lastPage }}
      </p>
      <Button
        v-if="pagination.page < pagination.lastPage"
        as-child
        variant="outline"
        :class="action"
      >
        <Link :href="pageHref(pagination.page + 1)">Next</Link>
      </Button>
      <Button v-else variant="outline" :class="action" disabled>Next</Button>
    </nav>
  </Page>
</template>
