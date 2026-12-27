<script setup lang="ts">
/** Accept and decline, for the invited person. The server says how it went. */
import { ref } from 'vue'
import { router } from '@inertiajs/vue3'
import { urlFor } from '~/client'
import { Button } from '~/components/ui/button'

const props = defineProps<{ id: number; household: string }>()

const busy = ref(false)

function answer(route: 'invitation_answers.accept' | 'invitation_answers.decline') {
  router.post(
    urlFor(route, { id: props.id }),
    {},
    { onStart: () => (busy.value = true), onFinish: () => (busy.value = false) }
  )
}
</script>

<template>
  <Button
    variant="outline"
    class="h-11 md:h-9"
    :disabled="busy"
    :aria-label="`Decline: ${household}`"
    @click="answer('invitation_answers.decline')"
  >
    Decline
  </Button>
  <Button
    class="h-11 md:h-9"
    :disabled="busy"
    :aria-label="`Accept: ${household}`"
    @click="answer('invitation_answers.accept')"
  >
    Accept
  </Button>
</template>
