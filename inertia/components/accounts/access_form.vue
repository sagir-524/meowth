<script setup lang="ts">
/**
 * What each other member of the open household may do with one's own account.
 * One save for all of them, which the server takes or refuses as a whole.
 */
import { computed } from 'vue'
import { useForm } from '@inertiajs/vue3'
import type { Data } from '@generated/data'
import { urlFor } from '~/client'
import { personName } from '~/lib/accounts'
import { Button } from '~/components/ui/button'
import { Label } from '~/components/ui/label'
import { Switch } from '~/components/ui/switch'

const props = defineProps<{ account: Data.Account; people: Data.User[] }>()
const emit = defineEmits<{ saved: [] }>()

const rights = [
  {
    key: 'view',
    label: 'See balance',
    hint: 'What is in it or owed on it, and its income, transfers and loans.',
  },
  {
    key: 'spend',
    label: 'Add expenses',
    hint: 'Record expenses and income on it, and move or lend money from it.',
  },
  {
    key: 'manage',
    label: 'Manage',
    hint: 'Edit, archive and restore it. Counting cash also needs See balance.',
  },
] as const

const form = useForm({
  people: props.people.map(({ id }) => {
    const given = props.account.given?.find((item) => item.userId === id)
    return {
      userId: id,
      view: given?.view ?? false,
      spend: given?.spend ?? false,
      manage: given?.manage ?? false,
    }
  }),
})
/** About the account, a person, or else something that the form cannot cause */
const error = computed(() => Object.values(form.errors)[0])
const nameOf = (id: number) => personName(props.people.find((person) => person.id === id)!)

function save() {
  if (form.processing) return

  form.put(urlFor('accounts.update_access', { id: props.account.id }), {
    preserveScroll: true,
    onSuccess: () => emit('saved'),
  })
}
</script>

<template>
  <form class="grid gap-4" novalidate @submit.prevent="save">
    <p v-if="error" role="alert" class="text-destructive text-sm">{{ error }}</p>

    <fieldset v-for="person in form.people" :key="person.userId" class="min-w-0">
      <legend class="mb-1 font-semibold wrap-anywhere">{{ nameOf(person.userId) }}</legend>
      <!-- Labels are not buttons, so a drawer would take taps on them for a swipe -->
      <div class="divide-y rounded-md border" data-reka-swipe-ignore>
        <div
          v-for="right in rights"
          :key="right.key"
          class="relative flex min-h-14 items-center gap-3 px-3 py-2"
        >
          <div class="grid min-w-0 flex-1 gap-0.5">
            <!-- Its "after" covers the row, so that all of it can be tapped -->
            <Label
              :for="`access-${person.userId}-${right.key}`"
              class="leading-snug after:absolute after:inset-0"
            >
              {{ right.label }}
            </Label>
            <p
              :id="`access-${person.userId}-${right.key}-hint`"
              class="text-muted-foreground text-sm"
            >
              {{ right.hint }}
            </p>
          </div>
          <Switch
            :id="`access-${person.userId}-${right.key}`"
            v-model="person[right.key]"
            :aria-describedby="`access-${person.userId}-${right.key}-hint`"
            class="relative"
          />
        </div>
      </div>
    </fieldset>

    <Button type="submit" class="h-11 w-full md:h-9" :disabled="form.processing">
      {{ form.processing ? 'Saving…' : 'Save' }}
    </Button>
  </form>
</template>
