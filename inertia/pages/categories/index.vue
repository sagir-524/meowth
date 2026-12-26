<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { ChevronRight, Plus, Tags } from '@lucide/vue'
import { router } from '@inertiajs/vue3'
import type { Data } from '@generated/data'
import { urlFor } from '~/client'
import AppLayout from '~/layouts/app.vue'
import Page from '~/components/page.vue'
import ResponsiveDialog from '~/components/responsive_dialog.vue'
import CategoryRow from '~/components/categories/category_row.vue'
import CategoryForm from '~/components/categories/category_form.vue'
import { Badge } from '~/components/ui/badge'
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

const props = defineProps<{ categories: Data.Category[] }>()

type Kind = 'expense' | 'income'
const kinds: { kind: Kind; label: string }[] = [
  { kind: 'expense', label: 'Expense' },
  { kind: 'income', label: 'Income' },
]

const active = computed(() => props.categories.filter((category) => !category.archived))
const archived = computed(() => props.categories.filter((category) => category.archived))
const hasCustom = computed(() => props.categories.some((category) => !category.builtIn))

/** Main categories of a kind, each with its active subcategories */
function sectionOf(kind: Kind) {
  const parents = active.value.filter((category) => category.kind === kind && !category.parentId)
  return parents.map((parent) => ({
    parent,
    children: active.value.filter((category) => category.parentId === parent.id),
  }))
}

/** Built-in categories cannot be changed, and entries or subcategories block a delete */
function deletable(category: Data.Category) {
  return !category.builtIn && !category.hasEntries && !category.hasChildren
}

/* The dialogs keep the category they were opened for while they fade out */
const formOpen = ref(false)
const editing = ref<Data.Category>()
const newKind = ref<Kind>('expense')
const newParent = ref<number>()

/** Where focus goes back to once the dialogs are closed */
let opener: HTMLElement | null = null

function openForm(options: { category?: Data.Category; kind?: Kind; parentId?: number } = {}) {
  opener = document.activeElement as HTMLElement | null
  editing.value = options.category
  newKind.value = options.kind ?? 'expense'
  newParent.value = options.parentId
  formOpen.value = true
}

const confirmOpen = ref(false)
const confirming = ref<{ action: 'archive' | 'delete'; category: Data.Category }>()
const busy = ref(false)

async function confirm(action: 'archive' | 'delete', category: Data.Category) {
  confirming.value = { action, category }
  // From the form, the opener is the button that opened the form
  if (!formOpen.value) opener = document.activeElement as HTMLElement | null
  formOpen.value = false
  // Lets the form give focus back first, so that the alert returns it there too
  await nextTick()
  confirmOpen.value = true
}

function restoreFocus(event: Event) {
  event.preventDefault()
  // The button is gone once its category has been archived or deleted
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

function runConfirmed() {
  const { action, category } = confirming.value!
  const route = action === 'archive' ? 'categories.archive' : 'categories.destroy'
  if (action === 'archive') {
    router.post(urlFor(route, { id: category.id }), {}, visit)
  } else {
    router.delete(urlFor(route, { id: category.id }), visit)
  }
}

function restore(category: Data.Category) {
  router.post(urlFor('categories.restore', { id: category.id }), {}, visit)
}

function addStarter() {
  router.post(urlFor('categories.starter'), {}, visit)
}
</script>

<template>
  <Page title="Categories">
    <template #actions>
      <Button class="h-11 md:h-9" :disabled="busy" @click="openForm()">
        <Plus />
        Add category
      </Button>
    </template>

    <Card v-if="!hasCustom">
      <CardContent class="flex flex-col gap-4 py-6">
        <div class="flex items-start gap-3">
          <span class="bg-muted flex size-10 shrink-0 items-center justify-center rounded-full">
            <Tags class="text-muted-foreground size-5" aria-hidden="true" />
          </span>
          <div class="min-w-0">
            <h2 class="font-semibold">Start with common categories?</h2>
            <p class="text-muted-foreground mt-1 text-sm">
              Adds common expense and income categories for a household, with subcategories for
              food, housing and utilities. You can change or remove them later.
            </p>
          </div>
        </div>
        <div class="flex flex-col gap-2 sm:flex-row sm:justify-end">
          <Button variant="outline" class="h-11 md:h-9" :disabled="busy" @click="openForm()">
            Make my own
          </Button>
          <Button class="h-11 md:h-9" :disabled="busy" @click="addStarter">
            {{ busy ? 'Adding…' : 'Add starter categories' }}
          </Button>
        </div>
      </CardContent>
    </Card>

    <section v-for="section in kinds" :key="section.kind" :aria-labelledby="`kind-${section.kind}`">
      <h2 :id="`kind-${section.kind}`" class="mb-2 font-semibold">{{ section.label }}</h2>
      <Card class="py-0">
        <ul v-if="sectionOf(section.kind).length" class="divide-y">
          <li v-for="{ parent, children } in sectionOf(section.kind)" :key="parent.id" class="px-4">
            <CategoryRow
              :category="parent"
              :can-add-child="!parent.builtIn"
              @edit="openForm({ category: parent })"
              @add-child="openForm({ kind: section.kind, parentId: parent.id })"
            />
            <ul v-if="children.length" class="border-muted-foreground/30 mb-1 ml-2 border-l">
              <li v-for="child in children" :key="child.id">
                <CategoryRow :category="child" nested @edit="openForm({ category: child })" />
              </li>
            </ul>
          </li>
        </ul>
        <CardContent v-else class="text-muted-foreground py-4 text-sm">
          No {{ section.label.toLowerCase() }} categories yet.
        </CardContent>
      </Card>
    </section>

    <details v-if="archived.length" class="group">
      <summary
        class="focus-visible:ring-ring flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-md font-semibold outline-none focus-visible:ring-[3px] [&::-webkit-details-marker]:hidden"
      >
        <ChevronRight class="size-4 transition-transform group-open:rotate-90" aria-hidden="true" />
        Archived categories ({{ archived.length }})
      </summary>
      <Card class="mt-2 py-0">
        <ul class="divide-y">
          <li
            v-for="category in archived"
            :key="category.id"
            class="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
          >
            <div class="flex min-w-0 flex-wrap items-center gap-2">
              <h3 class="font-medium break-words">{{ category.name }}</h3>
              <Badge variant="outline">{{
                category.kind === 'income' ? 'Income' : 'Expense'
              }}</Badge>
              <p v-if="category.parentName" class="text-muted-foreground text-sm break-words">
                under {{ category.parentName }}
              </p>
            </div>
            <div class="ml-auto flex gap-2">
              <Button
                variant="outline"
                class="h-11 md:h-9"
                :disabled="busy"
                :aria-label="`Restore ${category.name}`"
                @click="restore(category)"
              >
                Restore
              </Button>
              <Button
                v-if="deletable(category)"
                variant="ghost"
                class="text-destructive hover:text-destructive h-11 md:h-9"
                :disabled="busy"
                :aria-label="`Delete ${category.name}`"
                @click="confirm('delete', category)"
              >
                Delete
              </Button>
            </div>
          </li>
        </ul>
      </Card>
    </details>

    <ResponsiveDialog
      v-model:open="formOpen"
      :title="editing ? 'Edit category' : newParent ? 'Add subcategory' : 'Add category'"
    >
      <CategoryForm
        :key="editing?.id ?? `new-${newKind}-${newParent ?? 'top'}`"
        :category="editing"
        :categories="categories"
        :kind="newKind"
        :parent-id="newParent"
        :deletable="editing ? deletable(editing) : false"
        @saved="formOpen = false"
        @archive="confirm('archive', editing!)"
        @remove="confirm('delete', editing!)"
      />
    </ResponsiveDialog>

    <AlertDialog v-model:open="confirmOpen">
      <AlertDialogContent v-if="confirming" @close-auto-focus="restoreFocus">
        <AlertDialogHeader>
          <AlertDialogTitle class="break-words">
            {{ confirming.action === 'archive' ? 'Archive' : 'Delete' }}
            "{{ confirming.category.name }}"?
          </AlertDialogTitle>
          <AlertDialogDescription>
            <template v-if="confirming.action === 'archive'">
              It will be hidden from new entries. You can restore it later.
              <template v-if="confirming.category.activeChildren">
                Its {{ confirming.category.activeChildren }}
                {{ confirming.category.activeChildren === 1 ? 'subcategory' : 'subcategories' }}
                will be archived with it.
              </template>
            </template>
            <template v-else>It will be removed for good. This cannot be undone.</template>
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
