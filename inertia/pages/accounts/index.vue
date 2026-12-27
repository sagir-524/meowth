<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { ChevronRight, Plus, Wallet } from '@lucide/vue'
import { router, usePage } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import type { Data } from '@generated/data'
import { urlFor } from '~/client'
import { accountTypes, personName, rightsText } from '~/lib/accounts'
import { entriesHref } from '~/lib/entries'
import AppLayout from '~/layouts/app.vue'
import Page from '~/components/page.vue'
import Money from '~/components/money.vue'
import ResponsiveDialog from '~/components/responsive_dialog.vue'
import AccountRow from '~/components/accounts/account_row.vue'
import AccountForm from '~/components/accounts/account_form.vue'
import AccessForm from '~/components/accounts/access_form.vue'
import CountCashForm from '~/components/accounts/count_cash_form.vue'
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

const props = defineProps<{
  accounts: Data.Account[]
  people: Data.User[]
  /** Of the accounts whose balance they can see */
  totals: { money: number; cardsOwed: number }
  /** How many active accounts are not in the totals */
  hiddenAccounts: number
}>()

const active = computed(() => props.accounts.filter((account) => !account.archived))
const archived = computed(() => props.accounts.filter((account) => account.archived))
const groups = computed(() =>
  accountTypes
    .map((item) => ({
      ...item,
      accounts: active.value.filter((account) => account.type === item.type),
    }))
    .filter((group) => group.accounts.length > 0)
)

function ownerName(account: Data.Account) {
  return personName(props.people.find((person) => person.id === account.userId)!)
}

/** The server checks every right again */
const page = usePage()
const isOwn = (account: Data.Account) => account.userId === page.props.user?.id
const others = computed(() => props.people.filter((person) => person.id !== page.props.user?.id))
const householdName = computed(
  () => page.props.households?.find((item) => item.id === page.props.householdId)?.name ?? ''
)

/* The dialogs keep the account they were opened for while they fade out */
const formOpen = ref(false)
const editing = ref<Data.Account>()
const countOpen = ref(false)
const counting = ref<Data.Account>()
const accessOpen = ref(false)
const sharing = ref<Data.Account>()
/** A new form each time, with what is saved now */
const accessSession = ref(0)

/** Where focus goes back to once the dialogs are closed */
let opener: HTMLElement | null = null

function openForm(account?: Data.Account) {
  opener = document.activeElement as HTMLElement | null
  editing.value = account
  formOpen.value = true
}

function openCount(account: Data.Account) {
  counting.value = account
  countOpen.value = true
}

function openAccess(account: Data.Account) {
  sharing.value = account
  accessSession.value++
  accessOpen.value = true
}

const confirmOpen = ref(false)
const confirming = ref<{ action: 'archive' | 'delete'; account: Data.Account }>()
const busy = ref(false)

async function confirm(action: 'archive' | 'delete', account: Data.Account) {
  confirming.value = { action, account }
  // From the form, the opener is the button that opened the form
  if (!formOpen.value) opener = document.activeElement as HTMLElement | null
  formOpen.value = false
  // Lets the form give focus back first, so that the alert returns it there too
  await nextTick()
  confirmOpen.value = true
}

function restoreFocus(event: Event) {
  event.preventDefault()
  // The button is gone once its account has been archived or deleted
  const target = opener?.isConnected ? opener : document.getElementById('main')
  target?.focus()
}

const visit = {
  preserveScroll: true,
  onStart: () => (busy.value = true),
  onFinish: () => {
    busy.value = false
    confirmOpen.value = false
  },
}

function archive(account: Data.Account) {
  router.post(urlFor('accounts.archive', { id: account.id }), {}, visit)
}

function remove(account: Data.Account) {
  router.delete(urlFor('accounts.destroy', { id: account.id }), visit)
}

function restore(account: Data.Account) {
  router.post(urlFor('accounts.restore', { id: account.id }), {}, visit)
}

function runConfirmed() {
  const { action, account } = confirming.value!
  if (action === 'archive') archive(account)
  else remove(account)
}
</script>

<template>
  <Page title="Accounts">
    <template #actions>
      <Button class="h-11 md:h-9" @click="openForm()">
        <Plus />
        Add account
      </Button>
    </template>

    <p v-if="!others.length && accounts.some(isOwn)" class="text-muted-foreground text-sm">
      Only you are in {{ householdName }}. To let someone use your accounts, first get them into the
      household on the
      <Link
        route="households.show"
        class="text-foreground inline-flex min-h-11 items-center underline underline-offset-4 md:min-h-0"
        >Household page</Link
      >.
    </p>

    <Card v-if="active.length === 0">
      <CardContent class="flex flex-col items-center gap-3 py-8 text-center">
        <span class="bg-muted flex size-12 items-center justify-center rounded-full">
          <Wallet class="text-muted-foreground size-6" aria-hidden="true" />
        </span>
        <h2 class="font-semibold">No accounts yet</h2>
        <p class="text-muted-foreground max-w-sm text-sm">
          Add your bank accounts, mobile wallets, cash and credit cards to see what you have.
        </p>
        <Button class="h-11 md:h-9" @click="openForm()">Add your first account</Button>
      </CardContent>
    </Card>

    <template v-else>
      <dl class="grid gap-3 sm:grid-cols-2">
        <Card class="py-4">
          <CardContent class="px-4">
            <dt class="text-muted-foreground text-sm">In bank, wallets and cash</dt>
            <dd class="text-2xl font-semibold"><Money :paisa="totals.money" /></dd>
          </CardContent>
        </Card>
        <Card class="py-4">
          <CardContent class="px-4">
            <dt class="text-muted-foreground text-sm">Owed on cards</dt>
            <dd class="text-2xl font-semibold"><Money :paisa="totals.cardsOwed" /></dd>
          </CardContent>
        </Card>
      </dl>
      <p v-if="hiddenAccounts" class="text-muted-foreground -mt-3 text-sm">
        {{
          hiddenAccounts === 1
            ? '1 account is private and not in these totals.'
            : `${hiddenAccounts} accounts are private and not in these totals.`
        }}
      </p>

      <section v-for="group in groups" :key="group.type" :aria-labelledby="`group-${group.type}`">
        <h2 :id="`group-${group.type}`" class="mb-2 flex items-center gap-2 font-semibold">
          <component :is="group.icon" class="size-4" aria-hidden="true" />
          {{ group.group }}
        </h2>
        <Card class="py-0">
          <ul class="divide-y">
            <AccountRow
              v-for="account in group.accounts"
              :key="account.id"
              :account="account"
              :owner-name="ownerName(account)"
              :own="isOwn(account)"
              :shareable="isOwn(account) && others.length > 0"
              @access="openAccess(account)"
              @edit="openForm(account)"
              @count="openCount(account)"
            />
          </ul>
        </Card>
      </section>
    </template>

    <details v-if="archived.length" class="group">
      <summary
        class="focus-visible:ring-ring flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-md font-semibold outline-none focus-visible:ring-[3px] [&::-webkit-details-marker]:hidden"
      >
        <ChevronRight class="size-4 transition-transform group-open:rotate-90" aria-hidden="true" />
        Archived accounts ({{ archived.length }})
      </summary>
      <Card class="mt-2 py-0">
        <ul class="divide-y">
          <li
            v-for="account in archived"
            :key="account.id"
            class="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
          >
            <div class="min-w-0">
              <h3 class="font-medium break-words">{{ account.name }}</h3>
              <p class="text-muted-foreground text-sm">
                {{ ownerName(account) }} ·
                {{ accountTypes.find((item) => item.type === account.type)!.label }} ·
                <Money v-if="account.balance !== null" :paisa="account.balance" />
                <template v-else>Private</template>
              </p>
              <p
                v-if="!isOwn(account) && rightsText(account)"
                class="text-muted-foreground text-sm"
              >
                {{ rightsText(account) }}
              </p>
            </div>
            <div class="ml-auto flex flex-wrap justify-end gap-2">
              <!-- Only the owner knows whether there are any -->
              <Button
                v-if="account.hasEntries !== false"
                as-child
                variant="ghost"
                class="h-11 md:h-9"
              >
                <Link
                  :href="entriesHref(account.id)"
                  :aria-label="`View entries of ${account.name}, ${ownerName(account)}`"
                >
                  View entries
                </Link>
              </Button>
              <Button
                v-if="isOwn(account) && others.length"
                variant="outline"
                class="h-11 md:h-9"
                :aria-label="`Access to ${account.name}`"
                @click="openAccess(account)"
              >
                Access
              </Button>
              <Button
                v-if="account.access.manage"
                variant="outline"
                class="h-11 md:h-9"
                :disabled="busy"
                :aria-label="`Restore ${account.name}`"
                @click="restore(account)"
              >
                Restore
              </Button>
              <Button
                v-if="isOwn(account) && account.hasEntries === false"
                variant="ghost"
                class="text-destructive hover:text-destructive h-11 md:h-9"
                :aria-label="`Delete ${account.name}`"
                @click="confirm('delete', account)"
              >
                Delete
              </Button>
            </div>
          </li>
        </ul>
      </Card>
    </details>

    <ResponsiveDialog v-model:open="formOpen" :title="editing ? 'Edit account' : 'Add account'">
      <AccountForm
        :key="editing?.id ?? 'new'"
        :account="editing"
        @saved="formOpen = false"
        @archive="confirm('archive', editing!)"
        @remove="confirm('delete', editing!)"
      />
    </ResponsiveDialog>

    <ResponsiveDialog
      v-model:open="accessOpen"
      :title="`Who can use ${sharing?.name ?? ''}`"
      :description="`This applies only in ${householdName}. Everyone here already sees all expenses on the account.`"
    >
      <AccessForm
        v-if="sharing"
        :key="accessSession"
        :account="sharing"
        :people="others"
        @saved="accessOpen = false"
      />
    </ResponsiveDialog>

    <ResponsiveDialog v-model:open="countOpen" title="Count cash" :description="counting?.name">
      <CountCashForm
        v-if="counting"
        :key="counting.id"
        :account="counting"
        @saved="countOpen = false"
      />
    </ResponsiveDialog>

    <AlertDialog v-model:open="confirmOpen">
      <AlertDialogContent v-if="confirming" @close-auto-focus="restoreFocus">
        <AlertDialogHeader>
          <AlertDialogTitle class="break-words">
            {{ confirming.action === 'archive' ? 'Archive' : 'Delete' }}
            "{{ confirming.account.name }}"?
          </AlertDialogTitle>
          <AlertDialogDescription>
            {{
              confirming.action === 'archive'
                ? 'It will be hidden from new entries. You can restore it later.'
                : 'It will be removed for good. This cannot be undone.'
            }}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel class="h-11 md:h-9" :disabled="busy">Cancel</AlertDialogCancel>
          <!-- A plain button, so that the alert stays until the server answers -->
          <Button
            class="h-11 md:h-9"
            :variant="confirming.action === 'delete' ? 'destructive' : 'default'"
            :disabled="busy"
            @click="runConfirmed"
          >
            {{ confirming.action === 'archive' ? 'Archive' : 'Delete' }}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </Page>
</template>
