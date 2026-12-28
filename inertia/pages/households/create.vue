<script setup lang="ts">
import { watch } from 'vue'
import { router } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import type { Data } from '@generated/data'
import { alertsReceived } from '~/lib/alerts'
import { useHousehold } from '~/lib/household'
import AppLayout from '~/layouts/app.vue'
import Page from '~/components/page.vue'
import HouseholdForm from '~/components/households/household_form.vue'
import ReceivedInvitations from '~/components/households/received_invitations.vue'
import { Card, CardContent } from '~/components/ui/card'

defineOptions({ layout: AppLayout })
defineProps<{ invitations: Data.ReceivedInvitation[] }>()

const household = useHousehold()

watch(alertsReceived, () => router.reload({ only: ['invitations', 'unreadNotifications'] }))
</script>

<template>
  <Page
    title="Create a household"
    description="A household is where you keep a budget, alone or with others. You can belong to several, and use your own accounts in all of them."
  >
    <ReceivedInvitations :invitations="invitations" />
    <Card class="w-full max-w-md">
      <CardContent><HouseholdForm /></CardContent>
    </Card>
    <Link
      v-if="!household"
      route="own_login.show"
      class="inline-flex min-h-11 items-center self-start text-sm underline underline-offset-4 md:min-h-0"
    >
      Your login
    </Link>
  </Page>
</template>
