<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { CalendarClock, Plus } from '@lucide/vue'
import { router } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import type { Data } from '@generated/data'
import { urlFor } from '~/client'
import { useAccountNames, usePersonalLabel } from '~/lib/accounts'
import { archivedLabel, categoryLabel } from '~/lib/entries'
import { dueText, frequencyLabel, type UpcomingRow } from '~/lib/scheduled'
import AppLayout from '~/layouts/app.vue'
import Page from '~/components/page.vue'
import Money from '~/components/money.vue'
import ResponsiveDialog from '~/components/responsive_dialog.vue'
import ItemForm from '~/components/scheduled/item_form.vue'
import PayForm from '~/components/scheduled/pay_form.vue'
import UpcomingList from '~/components/scheduled/upcoming_list.vue'
import { Button } from '~/components/ui/button'
import { Card, CardContent } from '~/components/ui/card'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '~/components/ui/alert-dialog'

defineOptions({ layout: AppLayout })

const { accountName } = useAccountNames()
const personalLabel = usePersonalLabel()

const props = defineProps<{
  items: Data.ScheduledItem[]
  upcoming: UpcomingRow[]
  days: number
  today: string
}>()

const groups = computed(() =>
  [
    { id: 'all', title: 'All scheduled costs', items: props.items.filter((one) => one.nextDueOn) },
    {
      id: 'paid',
      title: 'Paid one-off costs',
      items: props.items.filter((one) => !one.nextDueOn),
    },
  ].filter((group) => group.items.length > 0)
)

/* The dialogs keep what they were opened for while they fade out */
const formOpen = ref(false)
const editing = ref<Data.ScheduledItem>()
const payOpen = ref(false)
const paying = ref<{ item: Data.ScheduledItem; dueOn: string }>()

/** Where focus goes back to once the alert is closed */
let opener: HTMLElement | null = null

/** The page may have been open since before midnight, or choices may be new */
const refreshChoices = () => router.reload({ only: ['entryForm'] })

function openForm(item?: Data.ScheduledItem) {
  opener = document.activeElement as HTMLElement | null
  editing.value = item
  formOpen.value = true
  refreshChoices()
}

function openPay(itemId: number, dueOn: string) {
  paying.value = { item: props.items.find((one) => one.id === itemId)!, dueOn }
  payOpen.value = true
  refreshChoices()
}

const confirmOpen = ref(false)
const confirming = ref<Data.ScheduledItem>()
const busy = ref(false)

async function confirmDelete(item: Data.ScheduledItem) {
  confirming.value = item
  // From the form, the opener is the button that opened the form
  if (!formOpen.value) opener = document.activeElement as HTMLElement | null
  formOpen.value = false
  // Lets the form give focus back first, so that the alert returns it there too
  await nextTick()
  confirmOpen.value = true
}

function restoreFocus(event: Event) {
  event.preventDefault()
  // The button is gone once its cost has been deleted
  const target = opener?.isConnected ? opener : document.getElementById('main')
  target?.focus()
}

function remove() {
  router.delete(urlFor('scheduled.destroy', { id: confirming.value!.id }), {
    preserveScroll: true,
    onStart: () => (busy.value = true),
    onFinish: () => {
      busy.value = false
      confirmOpen.value = false
    },
  })
}

const action = 'h-11 md:h-9'
</script>

<template>
  <Page title="Scheduled" description="Rent, bills and subscriptions, and what is due soon.">
    <template #actions>
      <Button :class="action" @click="openForm()">
        <Plus />
        Add scheduled cost
      </Button>
    </template>

    <Card v-if="items.length === 0">
      <CardContent class="flex flex-col items-center gap-3 py-8 text-center">
        <span class="bg-muted flex size-12 items-center justify-center rounded-full">
          <CalendarClock class="text-muted-foreground size-6" aria-hidden="true" />
        </span>
        <h2 class="font-semibold">No scheduled costs yet</h2>
        <p class="text-muted-foreground max-w-sm text-sm">
          Add rent, bills and subscriptions to see them before they are due.
        </p>
        <Button :class="action" @click="openForm()">Add your first scheduled cost</Button>
      </CardContent>
    </Card>

    <section v-if="items.length || upcoming.length" aria-labelledby="upcoming-heading">
      <h2 id="upcoming-heading" class="mb-2 font-semibold">Upcoming</h2>
      <Card v-if="upcoming.length === 0">
        <CardContent class="text-muted-foreground text-center text-sm">
          Nothing is overdue or due in the next {{ days }} days.
        </CardContent>
      </Card>
      <Card v-else class="py-0">
        <UpcomingList v-slot="{ row }" :rows="upcoming" :today="today">
          <div class="flex flex-wrap items-center justify-end gap-2">
            <template v-if="row.kind === 'card'">
              <p class="text-muted-foreground mr-auto text-sm">
                Pay it with a transfer to the card.
              </p>
              <Button as-child variant="outline" :class="action">
                <Link route="accounts.index" :aria-label="`View accounts for ${row.name}`">
                  View accounts
                </Link>
              </Button>
            </template>
            <Button
              v-else-if="row.payable"
              variant="outline"
              :class="action"
              :aria-label="`Mark as paid: ${row.name}, ${dueText(row.dueOn, today)}`"
              @click="openPay(row.itemId, row.dueOn)"
            >
              Mark as paid
            </Button>
            <p v-else class="text-muted-foreground text-sm">Pay the earlier date first.</p>
          </div>
        </UpcomingList>
      </Card>
    </section>

    <section v-for="group in groups" :key="group.id" :aria-labelledby="`${group.id}-heading`">
      <h2 :id="`${group.id}-heading`" class="mb-2 font-semibold">{{ group.title }}</h2>
      <Card class="py-0">
        <ul class="divide-y">
          <li v-for="item in group.items" :key="item.id" class="flex flex-col gap-2 px-4 py-3">
            <div class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <h3 class="min-w-0 font-medium wrap-anywhere">{{ item.name }}</h3>
              <Money :paisa="item.amount" class="ml-auto font-semibold" />
            </div>
            <p class="text-muted-foreground text-sm wrap-anywhere">
              {{ archivedLabel(categoryLabel(item.category), item.category.archived) }} ·
              {{ item.account ? accountName(item.account) : 'No usual account' }}
              · {{ frequencyLabel(item.frequency) }}
            </p>
            <p v-if="item.personalFor" class="text-muted-foreground text-sm wrap-anywhere">
              {{ personalLabel(item.personalFor) }}
            </p>
            <p v-if="item.note" class="text-muted-foreground text-sm wrap-anywhere">
              {{ item.note }}
            </p>
            <div class="flex flex-wrap items-center justify-between gap-2">
              <p class="text-sm font-medium">
                {{ item.nextDueOn ? dueText(item.nextDueOn, today) : 'Paid' }}
              </p>
              <div class="ml-auto flex gap-2">
                <Button
                  variant="outline"
                  :class="action"
                  :aria-label="`Edit ${item.name}`"
                  @click="openForm(item)"
                >
                  Edit
                </Button>
                <Button
                  variant="ghost"
                  class="text-destructive hover:text-destructive"
                  :class="action"
                  :aria-label="`Delete ${item.name}`"
                  @click="confirmDelete(item)"
                >
                  Delete
                </Button>
              </div>
            </div>
          </li>
        </ul>
      </Card>
    </section>

    <ResponsiveDialog
      v-model:open="formOpen"
      :title="editing ? 'Edit scheduled cost' : 'Add scheduled cost'"
    >
      <ItemForm
        :key="editing?.id ?? 'new'"
        :item="editing"
        @saved="formOpen = false"
        @remove="confirmDelete(editing!)"
      />
    </ResponsiveDialog>

    <ResponsiveDialog v-model:open="payOpen" title="Mark as paid" :description="paying?.item.name">
      <PayForm
        v-if="paying"
        :key="`${paying.item.id}-${paying.dueOn}`"
        :item="paying.item"
        :due-on="paying.dueOn"
        @saved="payOpen = false"
      />
    </ResponsiveDialog>

    <AlertDialog v-model:open="confirmOpen">
      <AlertDialogContent v-if="confirming" @close-auto-focus="restoreFocus">
        <AlertDialogHeader>
          <AlertDialogTitle class="wrap-anywhere">Delete "{{ confirming.name }}"?</AlertDialogTitle>
          <AlertDialogDescription>
            It will no longer be due. Expenses already recorded for it stay. This cannot be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel :class="action" :disabled="busy">Cancel</AlertDialogCancel>
          <!-- A plain button, so that the alert stays until the server answers -->
          <Button variant="destructive" :class="action" :disabled="busy" @click="remove">
            Delete
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </Page>
</template>
