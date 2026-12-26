<script setup lang="ts">
import { Wallet } from '@lucide/vue'
import Page from '~/components/page.vue'
import AppLayout from '~/layouts/app.vue'
import { Card, CardContent } from '~/components/ui/card'

defineOptions({ layout: AppLayout })
</script>

<template>
  <Page title="Dashboard">
    <Card>
      <CardContent class="flex flex-col items-center gap-3 py-8 text-center">
        <span class="bg-muted flex size-12 items-center justify-center rounded-full">
          <Wallet class="text-muted-foreground size-6" aria-hidden="true" />
        </span>
        <h2 class="font-semibold">Nothing to show yet</h2>
        <p class="text-muted-foreground max-w-sm text-sm">
          Balances and spending will appear here once accounts and transactions can be added.
        </p>
      </CardContent>
    </Card>
  </Page>
</template>
