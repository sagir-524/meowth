<script setup lang="ts">
import type { Data } from '@generated/data'
import AppLayout from '~/layouts/app.vue'
import Page from '~/components/page.vue'
import HouseholdForm from '~/components/households/household_form.vue'
import ReceivedInvitations from '~/components/households/received_invitations.vue'
import { Card, CardContent } from '~/components/ui/card'

defineOptions({ layout: AppLayout })
defineProps<{ invitations: Data.ReceivedInvitation[] }>()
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
  </Page>
</template>
