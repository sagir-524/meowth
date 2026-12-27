<script setup lang="ts">
import { watch } from 'vue'
import { router } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import { urlFor } from '~/client'
import { alertBody, alertsReceived, alertTitle, unreadCount, type AlertMessage } from '~/lib/alerts'
import AppLayout from '~/layouts/app.vue'
import Page from '~/components/page.vue'
import PushCard from '~/components/notifications/push_card.vue'
import { Badge } from '~/components/ui/badge'
import { Button } from '~/components/ui/button'
import { Card, CardContent } from '~/components/ui/card'

defineOptions({ layout: AppLayout })

const props = defineProps<{
  notifications: (AlertMessage & { createdAt: string; read: boolean })[]
  pagination: { page: number; lastPage: number; total: number }
}>()

watch(alertsReceived, () => router.reload({ only: ['notifications', 'pagination'] }))

const when = new Intl.DateTimeFormat('en-GB', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Asia/Dhaka',
})

function entriesHref(alert: AlertMessage) {
  return `${urlFor('transactions.index')}?category=${alert.categoryId}&month=${alert.month}`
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
  <Page title="Notifications" description="Expenses that reached a limit.">
    <template v-if="pagination.total" #actions>
      <Button variant="outline" :class="action" :disabled="!unreadCount" @click="markAllRead">
        Mark all as read
      </Button>
    </template>

    <PushCard />

    <Card v-if="!pagination.total">
      <CardContent class="text-muted-foreground text-center text-sm">
        No notifications yet. One appears here when an expense reaches a limit.
      </CardContent>
    </Card>

    <ul v-else class="flex flex-col gap-3">
      <li v-for="alert in notifications" :key="alert.id">
        <Card class="py-4" :class="alert.read ? '' : 'border-l-primary border-l-4'">
          <CardContent class="flex flex-col gap-2 px-4">
            <div class="flex flex-wrap items-center gap-2">
              <h2
                class="min-w-0 wrap-anywhere"
                :class="alert.read ? 'font-medium' : 'font-semibold'"
              >
                {{ alertTitle(alert) }}
              </h2>
              <Badge v-if="!alert.read">Unread</Badge>
            </div>
            <p class="text-sm wrap-anywhere">{{ alertBody(alert) }}</p>
            <p class="text-muted-foreground text-xs">
              <time :datetime="alert.createdAt">{{ when.format(new Date(alert.createdAt)) }}</time>
            </p>
            <div v-if="alert.categoryId || !alert.read" class="flex flex-wrap gap-2">
              <Button v-if="alert.categoryId" as-child variant="outline" :class="action">
                <Link :href="entriesHref(alert)">
                  View entries<span class="sr-only"> for {{ alert.categoryName }}</span>
                </Link>
              </Button>
              <Button
                v-if="!alert.read"
                variant="ghost"
                :class="action"
                @click="markRead(alert.id)"
              >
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
