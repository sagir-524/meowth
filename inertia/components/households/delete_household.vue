<script setup lang="ts">
/**
 * For the owner: deleting the household, which only one who is alone in it can. Others
 * are told what to do first, about leaving too.
 */
import { computed, ref, watch } from 'vue'
import { useForm } from '@inertiajs/vue3'
import { urlFor } from '~/client'
import { useHousehold } from '~/lib/household'
import { archivedLabel } from '~/lib/entries'
import { taka } from '~/lib/money'
import FormField from '~/components/form_field.vue'
import ResponsiveDialog from '~/components/responsive_dialog.vue'
import { Button } from '~/components/ui/button'
import { Card, CardContent } from '~/components/ui/card'
import { Input } from '~/components/ui/input'

export type Deleting = {
  /** Accounts of theirs whose balance changes. In paisa, and negative is a debt on a card */
  accounts: {
    id: number
    name: string
    type: string
    archived: boolean
    balance: number
    balanceAfter: number
  }[]
  /** Only those that they can see. The others go too, which is said without a number */
  entries: number
  files: number
}

const props = defineProps<{ deleting: Deleting | null }>()

const household = useHousehold()
const open = ref(false)

/* Kept while the dialog is open: after a refusal the page may say that it cannot be
   deleted any more, and the dialog has to stay to say why */
const last = ref(props.deleting)
watch(
  () => props.deleting,
  (value) => value && (last.value = value)
)
const shown = computed(() => props.deleting ?? last.value)

const form = useForm({ name: '' })
const errors = computed(() => form.errors as Partial<Record<'name' | 'household', string>>)

function ask() {
  form.reset()
  form.clearErrors()
  open.value = true
}

function destroy() {
  if (form.processing) return
  form.post(urlFor('households.destroy'), { preserveScroll: true })
}

function figure(paisa: number, type: string) {
  if (type !== 'card') return taka(paisa)
  return paisa > 0 ? `${taka(paisa)} overpaid` : `${taka(-paisa)} owed`
}
</script>

<template>
  <section aria-labelledby="delete">
    <h2 id="delete" class="mb-2 font-semibold">
      {{ deleting ? 'Delete this household' : 'Leaving and deleting' }}
    </h2>
    <Card class="py-0">
      <CardContent
        v-if="deleting"
        class="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
      >
        <p class="text-muted-foreground min-w-0 flex-1 basis-60 text-sm">
          You are the only member, so you cannot leave. You can delete the household, with
          everything in it.
        </p>
        <Button variant="destructive" class="ml-auto h-11 md:h-9" @click="ask">
          Delete household
        </Button>
      </CardContent>
      <CardContent v-else class="text-muted-foreground grid gap-1 px-4 py-3 text-sm">
        <p>You own this household, so you cannot leave it, and it has other members.</p>
        <p>To leave, first pass it on to one of them.</p>
        <p>To delete it, first remove all the others.</p>
      </CardContent>
    </Card>

    <ResponsiveDialog
      v-model:open="open"
      :title="`Delete &quot;${household?.name}&quot;?`"
      description="This cannot be undone."
    >
      <form v-if="shown" class="grid min-w-0 gap-4 text-sm" novalidate @submit.prevent="destroy">
        <div class="grid gap-2">
          <p>
            Entries that you can see here: {{ shown.entries }}. Files on them: {{ shown.files }}.
          </p>
          <p>
            They are deleted for good, and so is everything else in this household: loans, scheduled
            costs, categories, limits and invitations.
          </p>
        </div>

        <div v-if="shown.accounts.length" class="grid gap-2">
          <p id="delete-balances">
            Without those entries, the balance of these accounts of yours changes:
          </p>
          <ul aria-labelledby="delete-balances" class="divide-y rounded-md border">
            <li v-for="account in shown.accounts" :key="account.id" class="grid gap-0.5 px-3 py-2">
              <span class="font-medium wrap-anywhere">
                {{ archivedLabel(account.name, account.archived) }}
              </span>
              <span class="tabular-nums">
                from {{ figure(account.balance, account.type) }} to
                {{ figure(account.balanceAfter, account.type) }}
              </span>
            </li>
          </ul>
        </div>
        <p v-else>No balance of your accounts changes.</p>

        <FormField
          id="delete-name"
          v-slot="{ attrs }"
          :label="`Type the name of the household: ${household?.name}`"
          :error="errors.name"
          class="min-w-0"
        >
          <Input v-bind="attrs" v-model="form.name" autocomplete="off" class="h-11 md:h-9" />
        </FormField>

        <p v-if="errors.household" role="alert" class="text-destructive">{{ errors.household }}</p>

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
  </section>
</template>
