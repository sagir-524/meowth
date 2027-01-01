<script setup lang="ts">
/**
 * Whether an expense is the household's or one person's, and whose. Null is a
 * household cost, and empty text a personal one with nobody chosen. It is left
 * out in a household of one, unless the cost is personal already.
 */
import { computed } from 'vue'
import { usePage } from '@inertiajs/vue3'
import type { Data } from '@generated/data'
import type { EntryFormOptions } from '#services/ledger/entry_options_service'
import { formerLabel } from '~/lib/entries'
import FormField from '~/components/form_field.vue'
import Segmented from '~/components/segmented.vue'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '~/components/ui/select'

const props = defineProps<{
  idPrefix: string
  people: EntryFormOptions['people']
  /** The one the saved cost is for, to keep the choice for it in a household of one */
  saved?: number | null
  /** Whom the saved cost is for, if they have left: they can stay, but not be chosen anew */
  former?: { id: number; name: string } | null
  error?: string
}>()
const model = defineModel<string | null>({ required: true })

const page = usePage<Data.SharedProps>()

const choices = [
  { value: 'household', label: 'Household' },
  { value: 'personal', label: 'Personal' },
] as const

const choice = computed({
  get: () => (model.value === null ? 'household' : 'personal'),
  set(value) {
    // The person themselves come first, and are preselected
    model.value = value === 'household' ? null : String(props.people[0]?.id ?? '')
  },
})
const choosable = computed(() =>
  props.former
    ? [...props.people, { id: props.former.id, name: formerLabel(props.former.name, true) }]
    : props.people
)
/** Anyone else who is no longer in the household cannot stay chosen */
const chosen = computed(() =>
  choosable.value.some((person) => String(person.id) === model.value) ? model.value! : ''
)
const shown = computed(() => props.people.length > 1 || !!props.saved || model.value !== null)
</script>

<template>
  <div v-if="shown" class="grid min-w-0 gap-4">
    <Segmented
      v-model="choice"
      legend="Cost for"
      :name="`${idPrefix}-cost-for`"
      :options="choices"
    />
    <FormField
      v-if="model !== null"
      :id="`${idPrefix}-for`"
      v-slot="{ attrs }"
      label="For whom"
      :error="error"
      class="min-w-0"
    >
      <Select :model-value="chosen" @update:model-value="(value) => (model = String(value))">
        <SelectTrigger
          v-bind="attrs"
          aria-required="true"
          class="w-full min-w-0 data-[size=default]:h-11 md:data-[size=default]:h-9 *:data-[slot=select-value]:block *:data-[slot=select-value]:truncate"
        >
          <SelectValue placeholder="Choose a person" />
        </SelectTrigger>
        <SelectContent class="max-w-[calc(100vw-2rem)]">
          <SelectItem
            v-for="person in choosable"
            :key="person.id"
            :value="String(person.id)"
            class="min-h-11 wrap-anywhere md:min-h-8"
          >
            {{ person.id === page.props.user?.id ? 'You' : person.name }}
          </SelectItem>
        </SelectContent>
      </Select>
    </FormField>
    <p v-else-if="error" role="alert" class="text-destructive text-sm">{{ error }}</p>
  </div>
</template>
