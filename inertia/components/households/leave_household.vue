<script setup lang="ts">
/** For a member who is not the owner: leaving the household, and what comes of it */
import { ref } from 'vue'
import { router } from '@inertiajs/vue3'
import { urlFor } from '~/client'
import { useHousehold } from '~/lib/household'
import ConfirmAction from '~/components/confirm_action.vue'
import { Button } from '~/components/ui/button'
import { Card, CardContent } from '~/components/ui/card'

defineProps<{
  leaving: {
    /** Open loans of theirs that nobody who stays can see */
    hiddenLoans: number
    /** Whether an unpaid scheduled cost is set to an account of theirs */
    hasScheduledCosts: boolean
  }
}>()

const household = useHousehold()
const open = ref(false)
const busy = ref(false)

function leave() {
  if (busy.value) return

  router.post(
    urlFor('household_members.leave'),
    {},
    {
      onStart: () => (busy.value = true),
      onFinish: () => {
        busy.value = false
        open.value = false
      },
    }
  )
}
</script>

<template>
  <section aria-labelledby="leave">
    <h2 id="leave" class="mb-2 font-semibold">Leave this household</h2>
    <Card class="py-0">
      <CardContent class="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <p class="text-muted-foreground min-w-0 flex-1 basis-60 text-sm">
          You will no longer see it. Expenses that you entered stay.
        </p>
        <Button variant="destructive" class="ml-auto h-11 md:h-9" @click="open = true">
          Leave household
        </Button>
      </CardContent>
    </Card>

    <ConfirmAction
      v-model:open="open"
      :title="`Leave &quot;${household?.name}&quot;?`"
      action="Leave"
      :busy="busy"
      @confirm="leave"
      ><template #points>
        <li>You will no longer see this household.</li>
        <li>
          Expenses stay in its lists and reports, with your name and the words "former member".
        </li>
        <li>
          Your accounts leave with you, with the same balances. The others cannot choose or see
          them.
        </li>
        <li>
          They can no longer see income, transfers and loans on your accounts, also of past months,
          unless they recorded them or can see another account in them.
        </li>
        <li>Access to accounts that you gave or got in this household ends.</li>
        <li>Scheduled costs that were for you become household costs.</li>
        <li v-if="leaving.hasScheduledCosts">
          Scheduled costs that are set to your accounts stay, with no account. They then count in
          "Safe to spend" of the member who added them.
        </li>
        <li v-if="leaving.hiddenLoans">
          {{
            leaving.hiddenLoans === 1
              ? '1 open loan that you added will be hidden, as nobody who stays can see it. It shows again if you come back.'
              : `${leaving.hiddenLoans} open loans that you added will be hidden, as nobody who stays can see them. They show again if you come back.`
          }}
        </li>
        <li>To come back, you need a new invitation.</li>
      </template></ConfirmAction
    >
  </section>
</template>
