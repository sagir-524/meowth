<script setup lang="ts">
/** Notifications on this device, for when the app is closed: on, off, or why not */
import { computed, ref } from 'vue'
import { router, usePage } from '@inertiajs/vue3'
import { toast } from 'vue-sonner'
import { urlFor } from '~/client'
import {
  isAppleMobile,
  PushRefused,
  turnPushOff,
  turnPushOn,
  usePushStatus,
  type PushStatus,
} from '~/lib/push'
import { Badge } from '~/components/ui/badge'
import { Button } from '~/components/ui/button'
import { Card, CardContent } from '~/components/ui/card'

const page = usePage()
const status = usePushStatus()
const busy = ref(false)

const texts: Record<PushStatus, string> = {
  'on': 'Limit alerts, reminders and loan news reach this device even when Meowth is closed.',
  'off': 'Get limit alerts, reminders and loan news on this device even when Meowth is closed.',
  'blocked': isAppleMobile
    ? 'Blocked on this device. Open the Settings app, choose Notifications, then Meowth, and allow them.'
    : 'Blocked in this browser. Open the site settings from the icon beside the address, allow notifications, then reload this page.',
  'unsupported': 'This browser does not support them. Try an up-to-date Chrome, Edge or Firefox.',
  'home-screen':
    'On an iPhone or iPad, add Meowth to the Home Screen first: in Safari tap Share, then Add to Home Screen. Open Meowth from there and come back to this page. It needs iOS 16.4 or later.',
  'insecure': 'They only work when the address of Meowth starts with https.',
  'not-set-up':
    'They are not set up on the server yet. Alerts and reminders still appear here and on open screens.',
}

const label = computed(() => {
  if (status.value === 'on') return 'On'
  return status.value === 'blocked' ? 'Blocked' : 'Off'
})

async function turnOn() {
  busy.value = true
  try {
    if (await turnPushOn(page.props.push!.key!)) toast.success('Notifications are on')
  } catch (error) {
    toast.error(
      error instanceof PushRefused
        ? error.message
        : 'Notifications could not be turned on. Try again later'
    )
  } finally {
    busy.value = false
  }
}

async function turnOff() {
  busy.value = true
  try {
    await turnPushOff()
    toast.success('Notifications are off on this device')
  } catch {
    toast.error('Notifications could not be turned off. Try again')
  } finally {
    busy.value = false
  }
}

function sendTest() {
  router.post(
    urlFor('push.test'),
    {},
    {
      preserveScroll: true,
      onStart: () => (busy.value = true),
      onFinish: () => (busy.value = false),
    }
  )
}

const action = 'h-11 md:h-9'
</script>

<template>
  <Card class="py-4">
    <CardContent class="flex flex-col gap-3 px-4 md:flex-row md:items-center md:justify-between">
      <div class="min-w-0">
        <div class="flex flex-wrap items-center gap-2">
          <h2 class="font-medium">Notifications on this device</h2>
          <Badge :variant="status === 'on' ? 'default' : 'secondary'">{{ label }}</Badge>
        </div>
        <p class="text-muted-foreground mt-1 text-sm">{{ texts[status] }}</p>
      </div>
      <div v-if="status === 'on'" class="flex shrink-0 flex-wrap gap-2">
        <Button variant="outline" :class="action" :disabled="busy" @click="sendTest">
          Send a test
        </Button>
        <Button variant="ghost" :class="action" :disabled="busy" @click="turnOff">Turn off</Button>
      </div>
      <Button
        v-else-if="status === 'off'"
        class="shrink-0"
        :class="action"
        :disabled="busy"
        @click="turnOn"
      >
        {{ busy ? 'Turning on…' : 'Turn on' }}
      </Button>
    </CardContent>
  </Card>
</template>
