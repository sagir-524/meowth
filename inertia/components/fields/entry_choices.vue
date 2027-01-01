<script setup lang="ts">
/**
 * Gives a form in a dialog what it offers: accounts, categories, people and today. They
 * are asked for each time the dialog opens, so they are never older than that, and the
 * form is there once they are. Put it around the form, with the key of the form.
 */
import { nextTick, onMounted, onUnmounted, ref, shallowRef, useTemplateRef } from 'vue'
import { router, usePage } from '@inertiajs/vue3'
import type { EntryFormOptions } from '#services/ledger/entry_options_service'
import { urlFor } from '~/client'
import { Button } from '~/components/ui/button'
import { Skeleton } from '~/components/ui/skeleton'

const props = defineProps<{
  /** The id of the field to start in, instead of the first one */
  focus?: string
}>()

const page = usePage()
const options = shallowRef<EntryFormOptions>()
const failed = ref(false)
const root = useTemplateRef('root')
let request: AbortController | undefined

/** Not a page visit, which would also load the page behind the form again */
async function load() {
  request?.abort()
  const mine = (request = new AbortController())
  failed.value = false
  const isFirst = !options.value
  try {
    const response = await fetch(urlFor('entry_form.show'), {
      headers: {
        'Accept': 'application/json',
        'X-Household-Id': String(page.props.householdId),
      },
      signal: mine.signal,
    })
    // Signed out, or in no household any more. The page itself leads to where that is solved
    if (response.redirected || [401, 403].includes(response.status)) router.reload()
    if (response.redirected || !response.ok) throw new Error(`It answered ${response.status}`)

    const answer: EntryFormOptions = await response.json()
    if (mine.signal.aborted) return
    options.value = answer
    if (isFirst) await startInForm()
  } catch {
    // A form that is there goes on with what it has
    if (!mine.signal.aborted) failed.value = true
  }
}

/** The dialog chose what to focus before the form was there */
async function startInForm() {
  await nextTick()
  const field = props.focus && document.getElementById(props.focus)
  if (field) return field.focus()
  // On a phone this could bring up the keyboard, over a form not seen yet
  if (!window.matchMedia('(min-width: 768px)').matches) return
  root.value?.querySelector<HTMLElement>('input, textarea, button, a[href]')?.focus()
}

onMounted(load)
// What was refused may be no choice any more, or the day has changed
const stopListening = router.on('error', () => void load())
onUnmounted(() => {
  stopListening()
  request?.abort()
})
</script>

<template>
  <!-- No box of its own, so that a form is laid out as if it were in the dialog itself -->
  <div ref="root" class="contents">
    <slot v-if="options" :options="options" :refresh="load" />
    <div v-else-if="failed" role="alert" class="flex flex-col items-start gap-3">
      <p class="text-sm">The form could not be loaded. Check your connection and try again.</p>
      <Button variant="outline" class="h-11 md:h-9" @click="load">Try again</Button>
    </div>
    <div v-else role="status" class="grid gap-4">
      <span class="sr-only">Loading the form</span>
      <Skeleton v-for="row in 5" :key="row" class="h-11 w-full md:h-9" />
    </div>
  </div>
</template>
