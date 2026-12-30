<script setup lang="ts">
/**
 * Who sees a loan and who can manage it, for those who can manage it. One save
 * for everything, which the server takes or refuses as a whole.
 */
import { computed, watch } from 'vue'
import { TriangleAlert } from '@lucide/vue'
import { useForm, usePage } from '@inertiajs/vue3'
import type { Data } from '@generated/data'
import { urlFor } from '~/client'
import { personName } from '~/lib/accounts'
import { formerLabel } from '~/lib/entries'
import { Button } from '~/components/ui/button'
import { Label } from '~/components/ui/label'
import { Switch } from '~/components/ui/switch'

const props = defineProps<{
  loan: Data.Loan
  sharing: { everyone: boolean; people: { userId: number; manage: boolean }[] }
  /** Those it can be shared with, so never the person who added it */
  members: Data.User[]
  /** Of the account the loan was made from, who can manage it whatever is chosen here */
  accountOwnerId?: number
}>()
const emit = defineEmits<{ saved: [] }>()

const page = usePage()
const isMe = (id: number) => id === page.props.user?.id

const form = useForm({
  everyone: props.sharing.everyone,
  people: props.members.map(({ id }) => {
    const given = props.sharing.people.find((item) => item.userId === id)
    return { userId: id, shared: given !== undefined, manage: given?.manage ?? false }
  }),
})
type Person = (typeof form.people)[number]

/** About the loan, a person, or else something that the form cannot cause */
const error = computed(() => Object.values(form.errors)[0])
const nameOf = (id: number) => personName(props.members.find((member) => member.id === id)!)
/** Whether there is anybody but the person looking at this and the one who added it */
const alone = computed(() => props.members.every(({ id }) => isMe(id)) && props.loan.own)

const isShared = (person: Person) => form.everyone || person.shared

function setShared(person: Person, value: boolean) {
  person.shared = value
  if (!value) person.manage = false
}

function setManage(person: Person, value: boolean) {
  person.manage = value
  // With everyone, "shared" keeps what was chosen before, for when it is turned off
  if (value && !form.everyone) person.shared = true
}

watch(
  () => form.everyone,
  (everyone) => {
    if (everyone) return
    for (const person of form.people) if (person.manage) person.shared = true
  }
)

/**
 * What to say when the person is about to take away their own access. Only those
 * who can manage it get here, so without the account they manage it by their share.
 */
function warning(person: Person) {
  if (!isMe(person.userId) || person.manage || isMe(props.accountOwnerId ?? 0)) return
  return isShared(person)
    ? 'After you save, you can no longer manage this loan.'
    : 'After you save, you can no longer manage this loan, and you may not see it.'
}

/**
 * A loan that was deleted or hidden while the form was open answers with a 404
 * page, which would replace the form and lose what was chosen
 */
function keepOpen(response: { status: number }) {
  if (response.status !== 404) return
  form.clearErrors()
  form.setError(
    'loan' as 'everyone',
    'This loan is no longer there, or you can no longer see it. Nothing was saved.'
  )
  return false
}

function save() {
  if (form.processing) return

  form.transform(({ everyone, people }) => ({
    everyone,
    people: people.map((person) => ({ ...person, shared: person.shared || person.manage })),
  }))
  form.put(urlFor('loans.update_sharing', { id: props.loan.id }), {
    preserveScroll: true,
    onSuccess: () => emit('saved'),
    onHttpException: keepOpen,
  })
}

const box = 'divide-y rounded-md border'
const row = 'relative flex min-h-14 items-center gap-3 px-3 py-2'
/** Its "after" covers the row, so that all of it can be tapped */
const label = 'leading-snug after:absolute after:inset-0'
</script>

<template>
  <form class="grid gap-4" novalidate @submit.prevent="save">
    <p v-if="error" role="alert" class="text-destructive text-sm">{{ error }}</p>

    <div class="text-muted-foreground grid gap-1 text-sm wrap-anywhere">
      <p v-if="loan.own">You added this loan, so you can always see and manage it.</p>
      <p v-else-if="loan.createdByFormer">
        {{ formerLabel(loan.createdBy, true) }} added this loan, and can see and manage it again
        after returning.
      </p>
      <p v-else>{{ loan.createdBy }} added this loan and can always see and manage it.</p>
      <template v-if="!loan.predatesApp">
        <p>People who can see the balance of an account that this loan used see it too.</p>
        <p>The owner of the account it was made from can manage it.</p>
      </template>
    </div>

    <p v-if="alone" class="text-sm">There is nobody else in the household yet.</p>

    <!-- Labels are not buttons, so a drawer would take taps on them for a swipe -->
    <div :class="box" data-reka-swipe-ignore>
      <div :class="row">
        <div class="grid min-w-0 flex-1 gap-0.5">
          <Label for="share-everyone" :class="label">Everyone</Label>
          <p id="share-everyone-hint" class="text-muted-foreground text-sm">
            All members, also people who join later.
          </p>
        </div>
        <Switch
          id="share-everyone"
          v-model="form.everyone"
          aria-describedby="share-everyone-hint"
          class="relative"
        />
      </div>
    </div>

    <fieldset v-for="person in form.people" :key="person.userId" class="min-w-0">
      <legend class="mb-1 font-semibold wrap-anywhere">
        {{ nameOf(person.userId) }}
        <span v-if="isMe(person.userId)" class="text-muted-foreground font-normal">(you)</span>
      </legend>
      <div :class="box" data-reka-swipe-ignore>
        <div :class="row">
          <div class="grid min-w-0 flex-1 gap-0.5">
            <Label :for="`share-${person.userId}-shared`" :class="label">Shared</Label>
            <p :id="`share-${person.userId}-shared-hint`" class="text-muted-foreground text-sm">
              See the whole loan with its files, and add repayments.
            </p>
          </div>
          <Switch
            :id="`share-${person.userId}-shared`"
            :model-value="isShared(person)"
            :disabled="form.everyone"
            :aria-describedby="`share-${person.userId}-shared-hint`"
            class="relative"
            @update:model-value="setShared(person, $event)"
          />
        </div>
        <div :class="row">
          <div class="grid min-w-0 flex-1 gap-0.5">
            <Label :for="`share-${person.userId}-manage`" :class="label">Manage</Label>
            <p :id="`share-${person.userId}-manage-hint`" class="text-muted-foreground text-sm">
              Edit it and change who it is shared with. Changing the money or deleting it also needs
              Add expenses on its account.
            </p>
          </div>
          <Switch
            :id="`share-${person.userId}-manage`"
            :model-value="person.manage"
            :aria-describedby="`share-${person.userId}-manage-hint`"
            class="relative"
            @update:model-value="setManage(person, $event)"
          />
        </div>
      </div>
      <p
        v-if="warning(person)"
        role="alert"
        class="bg-muted mt-2 flex gap-2 rounded-md px-3 py-2 text-sm"
      >
        <TriangleAlert class="text-destructive mt-0.5 size-4 shrink-0" aria-hidden="true" />
        {{ warning(person) }}
      </p>
    </fieldset>

    <Button type="submit" class="h-11 w-full md:h-9" :disabled="form.processing">
      {{ form.processing ? 'Saving…' : 'Save' }}
    </Button>
  </form>
</template>
