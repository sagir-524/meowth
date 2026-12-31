<script setup lang="ts">
/**
 * A category is picked from a list under the field, which typing narrows.
 * Subcategories are listed under their parent, and both can be chosen.
 */
import { computed, nextTick, ref, useTemplateRef } from 'vue'
import { useEventListener } from '@vueuse/core'
import { Check, ChevronDown } from '@lucide/vue'
import { Input } from '~/components/ui/input'
import { archivedLabel, categoryLabel, categoryTree } from '~/lib/entries'

defineOptions({ inheritAttrs: false })
const props = defineProps<{
  id: string
  categories: { id: number; name: string; parentId: number | null; archived?: boolean }[]
}>()

const value = defineModel<string>({ required: true })

const open = ref(false)
const query = ref('')
const active = ref(0)
const list = useTemplateRef<HTMLElement>('list')

const tree = computed(() => categoryTree(props.categories))
const selected = computed(() => {
  const item = tree.value.find((option) => String(option.id) === value.value)
  return item ? archivedLabel(categoryLabel(item), item.archived) : ''
})

const needle = computed(() => query.value.trim().toLowerCase())
const matches = (name: string) => name.toLowerCase().includes(needle.value)

/** A parent stays in the list while one of its subcategories matches */
const shown = computed(() =>
  tree.value.filter(
    (item) =>
      matches(item.name) ||
      (item.parentName !== null && matches(item.parentName)) ||
      tree.value.some((child) => child.parentId === item.id && matches(child.name))
  )
)

const root = useTemplateRef<HTMLElement>('root')

/** Shows as much of the list as fits, and always the field being typed in */
function keepInView() {
  list.value?.scrollIntoView({ block: 'nearest' })
  root.value?.querySelector('input')?.scrollIntoView({ block: 'nearest' })
}

async function reveal() {
  await nextTick()
  list.value?.querySelector('[data-active]')?.scrollIntoView({ block: 'nearest' })
  keepInView()
}

// A phone's keyboard appears after the field has focus
useEventListener(typeof window === 'undefined' ? null : window.visualViewport, 'resize', () => {
  if (open.value) requestAnimationFrame(keepInView)
})

async function show() {
  if (open.value) return
  open.value = true
  query.value = ''
  active.value = Math.max(
    0,
    shown.value.findIndex((item) => String(item.id) === value.value)
  )
  await reveal()
}

function search(text: string | number) {
  query.value = String(text)
  open.value = true
  active.value = Math.max(
    0,
    shown.value.findIndex((item) => matches(item.name))
  )
  reveal()
}

function choose(id: number) {
  value.value = String(id)
  open.value = false
  query.value = ''
}

/** A tap also puts the phone's keyboard away */
function tap(id: number) {
  choose(id)
  ;(document.activeElement as HTMLElement | null)?.blur()
}

function keydown(event: KeyboardEvent) {
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    if (!open.value) return show()
    const step = event.key === 'ArrowDown' ? 1 : -1
    active.value = (active.value + step + shown.value.length) % (shown.value.length || 1)
    reveal()
  } else if (event.key === 'Enter' && open.value) {
    event.preventDefault()
    const item = shown.value[active.value]
    if (item) choose(item.id)
  } else if (event.key === 'Escape' && open.value) {
    // Closes the list only, not the whole form
    event.preventDefault()
    event.stopPropagation()
    open.value = false
  }
}

function leave(event: FocusEvent) {
  const inside = (event.currentTarget as HTMLElement).contains(event.relatedTarget as Node)
  if (!inside) open.value = false
}
</script>

<template>
  <div ref="root" class="min-w-0" @focusout="leave">
    <div class="relative">
      <Input
        v-bind="$attrs"
        :id="id"
        role="combobox"
        aria-autocomplete="list"
        :aria-expanded="open"
        :aria-controls="`${id}-list`"
        :aria-activedescendant="open && shown[active] ? `${id}-${shown[active].id}` : undefined"
        autocomplete="off"
        enterkeyhint="done"
        class="h-11 scroll-mt-2 truncate pr-9 md:h-9"
        :model-value="open ? query : selected"
        :placeholder="(open && selected) || 'Type to search'"
        @update:model-value="search"
        @focus="show"
        @click="show"
        @keydown="keydown"
      />
      <ChevronDown
        class="text-muted-foreground pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2"
        aria-hidden="true"
      />
    </div>

    <ul
      v-show="open"
      :id="`${id}-list`"
      ref="list"
      role="listbox"
      aria-label="Categories"
      tabindex="-1"
      data-reka-swipe-ignore
      class="bg-popover mt-1 max-h-[min(14rem,35dvh)] scroll-mb-24 overflow-y-auto overscroll-contain rounded-md border p-1"
    >
      <li v-if="shown.length === 0" class="text-muted-foreground px-3 py-2 text-sm">
        No category matches
      </li>
      <li
        v-for="(item, index) in shown"
        :id="`${id}-${item.id}`"
        :key="item.id"
        role="option"
        :aria-selected="String(item.id) === value"
        :data-active="index === active ? '' : undefined"
        :aria-label="archivedLabel(categoryLabel(item), item.archived)"
        class="data-active:bg-accent flex min-h-11 cursor-pointer items-center justify-between gap-2 rounded-sm px-3 text-sm md:min-h-8"
        :class="item.parentName ? 'pl-7' : 'font-medium'"
        @pointerdown.prevent
        @click="tap(item.id)"
      >
        <span class="min-w-0 break-words">{{ archivedLabel(item.name, item.archived) }}</span>
        <Check v-if="String(item.id) === value" class="size-4 shrink-0" aria-hidden="true" />
      </li>
    </ul>
  </div>
</template>
