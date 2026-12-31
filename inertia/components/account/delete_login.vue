<script setup lang="ts">
/**
 * What comes of deleting one's own login, and the deleting, which asks for the
 * password. The counts are only of what the person can see, so nothing here may add
 * them up or hint at more.
 */
import { computed, nextTick, ref, useTemplateRef } from 'vue'
import { router, useForm, usePage } from '@inertiajs/vue3'
import type { BeforeDeletingLogin } from '#services/workflows/login_deletion_service'
import { urlFor } from '~/client'
import FormField from '~/components/form_field.vue'
import ResponsiveDialog from '~/components/responsive_dialog.vue'
import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'

const props = defineProps<{ deleting: BeforeDeletingLogin }>()

const page = usePage()
const blocked = computed(() => props.deleting.blockedBy.length > 0)
/** The households of someone who has not confirmed their address cannot be opened */
const canOpen = computed(() => page.props.householdId !== undefined)

const opening = ref(false)

/** "/household" shows the open household only, so that one is opened first */
function openHousehold(id: number) {
  if (opening.value) return
  if (page.props.householdId === id) return router.visit(urlFor('households.show'))

  router.post(
    urlFor('households.open', { id }),
    {},
    {
      onStart: () => (opening.value = true),
      onFinish: () => (opening.value = false),
      // Not if it was refused, as then another household is still open
      onSuccess: (next) => {
        if (next.props.householdId === id) router.visit(urlFor('households.show'))
      },
    }
  )
}

const open = ref(false)
const form = useForm({ password: '' })
const errors = computed(
  () => form.errors as Partial<Record<'password' | 'household' | 'form' | 'expired', string>>
)
const field = useTemplateRef<{ $el: HTMLInputElement }>('field')

function ask() {
  form.reset()
  form.clearErrors()
  open.value = true
}

function destroy() {
  if (form.processing) return

  form.post(urlFor('own_login.destroy'), {
    preserveScroll: true,
    onError: async () => {
      form.reset('password')
      await nextTick()
      field.value?.$el.focus()
    },
  })
}

const hiddenLoans = (count: number) =>
  count === 1
    ? '1 open loan that you added will not be seen by anyone any more, as nobody who stays can see it.'
    : `${count} open loans that you added will not be seen by anyone any more, as nobody who stays can see them.`
</script>

<template>
  <div class="grid gap-4 text-sm">
    <div v-if="blocked" class="grid gap-3">
      <p>
        You cannot delete your login while you own a household that has other members. Open each one
        below, then pass it on to a member or remove all the members.
      </p>
      <ul class="divide-y rounded-md border">
        <li
          v-for="{ id, name } in deleting.blockedBy"
          :key="id"
          class="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
        >
          <span class="min-w-0 font-medium wrap-anywhere">{{ name }}</span>
          <Button
            v-if="canOpen"
            variant="outline"
            class="ml-auto h-11 md:h-9"
            :disabled="opening"
            :aria-label="`Open ${name}`"
            @click="openHousehold(id)"
          >
            Open
          </Button>
        </li>
      </ul>
    </div>

    <template v-else>
      <div v-if="deleting.deletes.length" class="grid gap-2">
        <p id="deletes">
          You are the only member of these households. They are deleted, with everything in them:
        </p>
        <ul aria-labelledby="deletes" class="divide-y rounded-md border">
          <li
            v-for="household in deleting.deletes"
            :key="household.id"
            class="grid gap-0.5 px-3 py-2"
          >
            <span class="font-medium wrap-anywhere">{{ household.name }}</span>
            <span>
              Entries that you can see here: {{ household.entries }}. Files on them:
              {{ household.files }}.
            </span>
          </li>
        </ul>
        <p>
          They are deleted for good, and so is everything else in them: loans, scheduled costs,
          categories, limits and invitations.
        </p>
      </div>

      <div v-if="deleting.leaves.length" class="grid gap-2">
        <p id="leaves">
          You leave these households. What others can see stays there, with the name "Deleted
          person".
        </p>
        <ul aria-labelledby="leaves" class="divide-y rounded-md border">
          <li
            v-for="household in deleting.leaves"
            :key="household.id"
            class="grid gap-0.5 px-3 py-2"
          >
            <span class="font-medium wrap-anywhere">{{ household.name }}</span>
            <span>Entries that only you can see, which are deleted: {{ household.entries }}.</span>
            <span v-if="household.hasScheduledCosts">
              Scheduled costs that are set to your accounts stay, with no account. They then count
              in "Safe to spend" of the member who added them.
            </span>
            <span v-if="household.hiddenLoans">{{ hiddenLoans(household.hiddenLoans) }}</span>
          </li>
        </ul>
      </div>

      <ul class="grid list-disc gap-1.5 pl-5">
        <li>You are signed out on all devices.</li>
        <li>Your accounts, your savings target and your notifications are removed.</li>
        <li>Entries that only you could see in households you have left are deleted too.</li>
        <li class="font-medium">This cannot be undone.</li>
      </ul>

      <Button variant="destructive" class="h-11 justify-self-start md:h-9" @click="ask">
        Delete my login
      </Button>
    </template>

    <ResponsiveDialog
      v-model:open="open"
      title="Delete your login?"
      description="This cannot be undone."
    >
      <form class="grid min-w-0 gap-4 text-sm" novalidate @submit.prevent="destroy">
        <p v-if="errors.form" role="alert" class="text-destructive">{{ errors.form }}</p>
        <p v-if="errors.expired" role="alert" class="text-destructive">{{ errors.expired }}</p>
        <p v-if="errors.household" role="alert" class="text-destructive wrap-anywhere">
          {{ errors.household }}
        </p>

        <FormField
          id="delete-password"
          v-slot="{ attrs }"
          label="Your password"
          :error="errors.password"
        >
          <Input
            v-bind="attrs"
            ref="field"
            v-model="form.password"
            type="password"
            autocomplete="current-password"
            class="h-11 md:h-9"
          />
        </FormField>

        <div class="grid grid-cols-2 gap-2">
          <Button
            type="button"
            variant="outline"
            class="h-11 md:h-9"
            :disabled="form.processing"
            @click="open = false"
          >
            Cancel
          </Button>
          <Button
            type="submit"
            variant="destructive"
            class="h-11 md:h-9"
            :disabled="form.processing"
          >
            Delete
          </Button>
        </div>
      </form>
    </ResponsiveDialog>
  </div>
</template>
