<script setup lang="ts">
import AppLayout from '~/layouts/app.vue'
import Page from '~/components/page.vue'
import HouseholdForm from '~/components/households/household_form.vue'
import { Card, CardContent } from '~/components/ui/card'

defineOptions({ layout: AppLayout })
</script>

<template>
  <Page
    title="Create a household"
    description="A household is where you keep a budget, alone or with others. You can belong to several, and use your own accounts in all of them."
  >
    <Card class="w-full max-w-md">
      <CardContent><HouseholdForm /></CardContent>
    </Card>
  </Page>
</template>
