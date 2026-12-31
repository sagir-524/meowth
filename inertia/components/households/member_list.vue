<script setup lang="ts">
/** Who belongs to the household. Its owner can pass it on to another member, or remove one. */
import { computed, ref } from 'vue'
import { router, usePage } from '@inertiajs/vue3'
import type { Data } from '@generated/data'
import { urlFor } from '~/client'
import { personName } from '~/lib/accounts'
import { useHousehold } from '~/lib/household'
import ConfirmAction from '~/components/confirm_action.vue'
import { Badge } from '~/components/ui/badge'
import { Button } from '~/components/ui/button'
import { Card } from '~/components/ui/card'

const props = defineProps<{ members: Data.User[]; ownerId: number }>()

const page = usePage()
const household = useHousehold()
const isOwner = computed(() => page.props.user?.id === props.ownerId)

/* The dialog keeps its person while it fades out, also once they are no longer listed */
const asking = ref<{ action: 'remove' | 'passOn'; person: Data.User }>()
const open = ref(false)
const busy = ref(false)

function ask(action: 'remove' | 'passOn', person: Data.User) {
  asking.value = { action, person }
  open.value = true
}

const name = computed(() => (asking.value ? personName(asking.value.person) : ''))
const removing = computed(() => asking.value?.action === 'remove')

function confirm() {
  if (busy.value) return
  const { action, person } = asking.value!
  const route = action === 'remove' ? 'household_members.remove' : 'household_members.pass_on'

  router.post(
    urlFor(route, { id: person.id }),
    {},
    {
      preserveScroll: true,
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
  <Card class="py-0">
    <ul class="divide-y">
      <li
        v-for="member in members"
        :key="member.id"
        class="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-4 py-3"
      >
        <div class="min-w-0">
          <h3 class="font-medium wrap-anywhere">
            {{ personName(member) }}
            <span v-if="member.id === page.props.user?.id" class="text-muted-foreground">
              (you)
            </span>
          </h3>
          <p v-if="member.fullName" class="text-muted-foreground text-sm wrap-anywhere">
            {{ member.email }}
          </p>
        </div>
        <Badge v-if="member.id === ownerId" variant="outline">Owner</Badge>
        <div v-else-if="isOwner" class="ml-auto flex flex-wrap justify-end gap-2">
          <Button
            variant="ghost"
            class="text-destructive hover:text-destructive h-11 md:h-9"
            :disabled="busy"
            :aria-label="`Remove ${personName(member)}`"
            @click="ask('remove', member)"
          >
            Remove
          </Button>
          <Button
            variant="outline"
            class="h-11 md:h-9"
            :disabled="busy"
            :aria-label="`Pass on to ${personName(member)}`"
            @click="ask('passOn', member)"
          >
            Pass on
          </Button>
        </div>
      </li>
    </ul>
  </Card>

  <ConfirmAction
    v-model:open="open"
    :title="
      removing
        ? `Remove ${name} from &quot;${household?.name}&quot;?`
        : `Make ${name} the owner of &quot;${household?.name}&quot;?`
    "
    :action="removing ? 'Remove' : 'Pass on'"
    :busy="busy"
    @confirm="confirm"
    ><template #points>
      <template v-if="removing">
        <li>They can no longer see this household.</li>
        <li>Expenses stay in lists and reports, with their name and the words "former member".</li>
        <li>
          Their accounts leave with them, with the same balances. Nobody here can choose or see
          those accounts, and entries made with them can no longer be changed.
        </li>
        <li>
          Income, transfers and loans on their accounts can no longer be seen, also of past months,
          except by members who recorded them or can see another account in them.
        </li>
        <li>Access to accounts that they gave or got in this household ends.</li>
        <li>
          Scheduled costs stay. Those for them become household costs, and those set to their
          accounts have no account after this, so they count in "Safe to spend" of the member who
          added them.
        </li>
        <li>To come back, they need a new invitation.</li>
      </template>
      <template v-else>
        <li>
          {{ name }} can then invite people, remove members (you too) and pass the household on.
        </li>
        <li>You stay a member, with the same access to accounts. You can leave after that.</li>
        <li>Invitations that have no answer yet become theirs.</li>
        <li>You cannot take this back. Only {{ name }} can pass the household to you again.</li>
      </template>
    </template></ConfirmAction
  >
</template>
