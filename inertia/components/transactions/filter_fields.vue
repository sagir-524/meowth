<script setup lang="ts">
/** The list's filters other than the month. Empty text means no filter. */
import { computed } from 'vue'
import type { Data } from '@generated/data'
import { archivedLabel, categoryLabel, categoryTree, formerLabel } from '~/lib/entries'
import { personName, useAccountNames } from '~/lib/accounts'
import FormField from '~/components/form_field.vue'
import { Input } from '~/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '~/components/ui/select'

export type Filters = {
  type: string
  account: string
  category: string
  person: string
  for: string
  q: string
}

const props = defineProps<{
  idPrefix: string
  accounts: Data.AccountOption[]
  categories: Data.CategoryOption[]
  people: Data.User[]
  formerChosen: {
    person: { id: number; name: string } | null
    for: { id: number; name: string } | null
  }
}>()
const model = defineModel<Filters>({ required: true })
/** A choice was made, or a search was entered */
const emit = defineEmits<{ change: [] }>()

const { ownerOf } = useAccountNames()

/** A select cannot hold an empty value */
const ALL = 'all'

type Option = { value: string; label: string; owner?: string }

/** The members, and whoever has left that the list is filtered by */
const peopleOptions = (former: { id: number; name: string } | null): Option[] => [
  ...props.people.map((item) => ({ value: String(item.id), label: personName(item) })),
  ...(former ? [{ value: String(former.id), label: formerLabel(former.name, true) }] : []),
]

const selects = computed<
  {
    key: 'type' | 'account' | 'category' | 'person' | 'for'
    label: string
    all: string
    options: Option[]
  }[]
>(() => [
  {
    key: 'type',
    label: 'Type',
    all: 'All types',
    options: [
      { value: 'expense', label: 'Expense' },
      { value: 'income', label: 'Income' },
      { value: 'transfer', label: 'Transfer' },
    ],
  },
  {
    key: 'account',
    label: 'Account',
    all: 'All accounts',
    options: props.accounts.map((item) => ({
      value: String(item.id),
      label: archivedLabel(item.name, item.archived),
      owner: ownerOf(item),
    })),
  },
  {
    key: 'category',
    label: 'Category',
    all: 'All categories',
    options: categoryTree(props.categories).map((item) => ({
      value: String(item.id),
      label: archivedLabel(categoryLabel(item), item.archived),
    })),
  },
  {
    key: 'person',
    label: 'Entered by',
    all: 'Anyone',
    options: peopleOptions(props.formerChosen.person),
  },
  {
    key: 'for',
    label: 'Cost for',
    all: 'Any',
    options: [
      { value: 'household', label: 'Household' },
      { value: 'personal', label: 'Personal' },
      ...peopleOptions(props.formerChosen.for),
    ],
  },
])

function set(key: keyof Filters, value: string) {
  model.value = { ...model.value, [key]: value }
}

function choose(key: keyof Filters, value: unknown) {
  set(key, value === ALL ? '' : String(value))
  emit('change')
}
</script>

<template>
  <form
    class="grid min-w-0 gap-3 md:grid-cols-2 lg:grid-cols-3"
    role="search"
    @submit.prevent="emit('change')"
  >
    <FormField
      v-for="field in selects"
      :id="`${idPrefix}-${field.key}`"
      :key="field.key"
      v-slot="{ attrs }"
      :label="field.label"
      class="min-w-0"
    >
      <Select
        :model-value="model[field.key] || ALL"
        @update:model-value="(value) => choose(field.key, value)"
      >
        <SelectTrigger
          v-bind="attrs"
          class="w-full min-w-0 data-[size=default]:h-11 md:data-[size=default]:h-9 *:data-[slot=select-value]:block *:data-[slot=select-value]:truncate"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent class="max-w-[calc(100vw-2rem)]">
          <SelectItem :value="ALL" class="min-h-11 md:min-h-8">{{ field.all }}</SelectItem>
          <SelectItem
            v-for="option in field.options"
            :key="option.value"
            :value="option.value"
            class="min-h-11 wrap-anywhere md:min-h-8"
          >
            <!-- One element, as the item lays out its children side by side -->
            <span
              >{{ option.label
              }}<span v-if="option.owner" class="text-muted-foreground">
                · {{ option.owner }}</span
              ></span
            >
          </SelectItem>
        </SelectContent>
      </Select>
    </FormField>
    <FormField :id="`${idPrefix}-q`" v-slot="{ attrs }" label="Search notes" class="min-w-0">
      <Input
        v-bind="attrs"
        :model-value="model.q"
        type="search"
        enterkeyhint="search"
        maxlength="100"
        class="h-11 md:h-9"
        @update:model-value="(value) => set('q', String(value))"
        @change="emit('change')"
      />
    </FormField>
    <!-- Lets Enter submit the search -->
    <button type="submit" class="sr-only" tabindex="-1" aria-hidden="true">Search</button>
  </form>
</template>
