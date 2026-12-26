<script setup lang="ts">
/**
 * Adds a category, or changes the one given. Only top-level categories of the
 * same kind can be parents, so the parent list is filtered to match.
 */
import { computed, ref, watch } from 'vue'
import { Form } from '@adonisjs/inertia/vue'
import type { Data } from '@generated/data'
import FormField from '~/components/form_field.vue'
import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '~/components/ui/select'

const props = defineProps<{
  category?: Data.Category
  categories: Data.Category[]
  /** For a new category: the kind to start with */
  kind?: 'income' | 'expense'
  /** For a new subcategory: its parent */
  parentId?: number
  /** Whether the category can be deleted, as far as the list knows */
  deletable?: boolean
}>()
defineEmits<{ saved: []; archive: []; remove: [] }>()

/** The select's value for "no parent". An empty value cannot be picked. */
const NONE = 'none'

/** The route's types only know the fields of the first validator, and this form has more. */
const allErrors = (errors: object) => errors as Partial<Record<string, string>>

const isEdit = Boolean(props.category)
const kindLabels = { expense: 'Expense', income: 'Income' } as const

const kind = ref<'income' | 'expense'>(props.category?.kind ?? props.kind ?? 'expense')
const parent = ref(String(props.category?.parentId ?? props.parentId ?? NONE))

/** A category with subcategories must stay at the top, so it gets no parent choices */
const parentOptions = computed(() => {
  if (props.category?.hasChildren) return []

  return props.categories.filter(
    (item) =>
      !item.archived &&
      !item.builtIn &&
      item.parentId === null &&
      item.kind === kind.value &&
      item.id !== props.category?.id
  )
})

watch(kind, () => {
  if (!parentOptions.value.some((item) => String(item.id) === parent.value)) parent.value = NONE
})

const control = 'h-11 md:h-9'
const trigger = 'w-full data-[size=default]:h-11 md:data-[size=default]:h-9'
const item = 'min-h-11 md:min-h-8'
</script>

<template>
  <Form
    v-slot="{ errors, processing }"
    :route="isEdit ? 'categories.update' : 'categories.store'"
    :params="isEdit ? { id: category!.id } : undefined"
    :options="{ preserveScroll: true }"
    class="grid gap-4"
    @success="$emit('saved')"
  >
    <p v-if="allErrors(errors).category" role="alert" class="text-destructive text-sm">
      {{ allErrors(errors).category }}
    </p>

    <FormField
      v-if="!isEdit"
      id="kind"
      v-slot="{ attrs }"
      label="Kind"
      :error="allErrors(errors).kind"
    >
      <input type="hidden" name="kind" :value="kind" />
      <Select v-model="kind">
        <SelectTrigger v-bind="attrs" :class="trigger"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="expense" :class="item">Expense</SelectItem>
          <SelectItem value="income" :class="item">Income</SelectItem>
        </SelectContent>
      </Select>
    </FormField>
    <p v-else class="text-muted-foreground text-sm">Kind: {{ kindLabels[category!.kind] }}</p>

    <FormField id="name" v-slot="{ attrs }" label="Name" :error="allErrors(errors).name">
      <Input
        v-bind="attrs"
        name="name"
        :default-value="category?.name"
        maxlength="100"
        autocomplete="off"
        :class="control"
      />
    </FormField>

    <FormField
      id="parentId"
      v-slot="{ attrs }"
      label="Parent"
      :hint="
        category?.hasChildren
          ? 'This category has subcategories, so it stays at the top.'
          : 'Leave on None for a main category.'
      "
      :error="allErrors(errors).parentId"
    >
      <input type="hidden" name="parentId" :value="parent === NONE ? '' : parent" />
      <Select v-model="parent">
        <SelectTrigger v-bind="attrs" :class="trigger"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem :value="NONE" :class="item">None</SelectItem>
          <SelectItem
            v-for="option in parentOptions"
            :key="option.id"
            :value="String(option.id)"
            :class="item"
          >
            {{ option.name }}
          </SelectItem>
        </SelectContent>
      </Select>
    </FormField>

    <Button type="submit" class="h-11 w-full md:h-9" :disabled="processing">
      {{ processing ? 'Saving…' : isEdit ? 'Save' : parentId ? 'Add subcategory' : 'Add category' }}
    </Button>

    <div v-if="isEdit" class="grid gap-2 border-t pt-4">
      <Button type="button" variant="outline" class="h-11 md:h-9" @click="$emit('archive')">
        Archive category
      </Button>
      <Button
        v-if="deletable"
        type="button"
        variant="ghost"
        class="text-destructive hover:text-destructive h-11 md:h-9"
        @click="$emit('remove')"
      >
        Delete category
      </Button>
    </div>
  </Form>
</template>
