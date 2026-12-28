<script setup lang="ts">
/**
 * The files of an entry: those it has, which can be marked for removal, and
 * those chosen to be added. Nothing changes until the entry is saved.
 */
import { computed, onBeforeUnmount, ref, useTemplateRef, watch } from 'vue'
import { Camera, File as FileIcon, Image, Paperclip, Undo2, X } from '@lucide/vue'
import { useMediaQuery } from '@vueuse/core'
import type { Data } from '@generated/data'
import { urlFor } from '~/client'
import { ACCEPT, attachmentMessages, fileSize, MAX_ATTACHMENTS, refusal } from '~/lib/attachments'
import { Button } from '~/components/ui/button'

const props = defineProps<{
  existing: Data.Transaction['attachments']
  /** The server's message */
  error?: string
  /** Percent sent, while the files are being uploaded */
  progress?: number
}>()
const files = defineModel<File[]>('files', { required: true })
const removed = defineModel<number[]>('removed', { required: true })

const isPhone = useMediaQuery('(pointer: coarse), (max-width: 767px)')
const camera = useTemplateRef('camera')
const chooser = useTemplateRef('chooser')
const problems = useTemplateRef('problems')

/** Why files that were just chosen were not taken */
const refused = ref<string[]>([])

const kept = computed(() => props.existing.length - removed.value.length)
const count = computed(() => kept.value + files.value.length)

function add(event: Event) {
  const input = event.target as HTMLInputElement
  const chosen = [...(input.files ?? [])]
  // So that the same file can be chosen again
  input.value = ''

  const messages: string[] = []
  const accepted: File[] = []
  for (const file of chosen) {
    const wrong =
      refusal(file) ??
      (count.value + accepted.length >= MAX_ATTACHMENTS
        ? attachmentMessages.tooMany(file.name)
        : null)
    if (wrong) messages.push(wrong)
    else accepted.push(file)
  }

  refused.value = messages
  if (accepted.length) files.value = [...files.value, ...accepted]
}

/* The button that had focus goes away, so focus moves to one that stays */
const focusChooser = () => (chooser.value?.parentElement?.lastElementChild as HTMLElement)?.focus()

function discard(file: File) {
  refused.value = []
  files.value = files.value.filter((item) => item !== file)
  focusChooser()
}

function toggle(attachment: Data.Transaction['attachments'][number]) {
  const marked = removed.value.includes(attachment.id)
  if (marked && count.value >= MAX_ATTACHMENTS) {
    refused.value = [attachmentMessages.tooMany(attachment.name)]
    return
  }
  refused.value = []
  removed.value = marked
    ? removed.value.filter((id) => id !== attachment.id)
    : [...removed.value, attachment.id]
}

/* Thumbnails of chosen images. Some, such as HEIC, the browser cannot draw. */
const previews = new Map<File, string>()
const broken = ref(new Set<File>())

function preview(file: File) {
  if (!file.type.startsWith('image/') || broken.value.has(file)) return null
  if (!previews.has(file)) previews.set(file, URL.createObjectURL(file))
  return previews.get(file)!
}

function release(keep: File[]) {
  for (const [file, url] of previews) {
    if (keep.includes(file)) continue
    URL.revokeObjectURL(url)
    previews.delete(file)
  }
}

watch(files, (now) => release(now))
onBeforeUnmount(() => release([]))

/*
 * To the middle, as the buttons of the form stay over its last lines. Also after
 * another try, which can end with the same message
 */
watch(
  () => [props.error, refused.value, props.progress === undefined],
  () => problems.value?.scrollIntoView({ block: 'center' }),
  { flush: 'post' }
)

const row = 'flex min-h-14 items-center gap-3 py-1 pr-1 pl-3'
const thumb = 'bg-muted flex size-10 shrink-0 items-center justify-center rounded-md'
</script>

<template>
  <div
    role="group"
    class="grid min-w-0 gap-2"
    aria-labelledby="entry-attachments-label"
    :aria-describedby="
      error ? 'entry-attachments-hint entry-attachments-error' : 'entry-attachments-hint'
    "
  >
    <p id="entry-attachments-label" class="text-sm leading-none font-medium">
      Attachments (optional)
    </p>
    <p id="entry-attachments-hint" class="text-muted-foreground text-sm">
      Photos, PDF, Word, Excel or PowerPoint. Up to {{ MAX_ATTACHMENTS }} files, 10 MB each.
    </p>

    <ul
      v-if="existing.length || files.length"
      class="grid min-w-0 grid-cols-[minmax(0,1fr)] divide-y rounded-md border"
      data-reka-swipe-ignore
    >
      <li v-for="attachment in existing" :key="attachment.id" :class="row">
        <span :class="thumb">
          <Image v-if="attachment.type.startsWith('image/')" class="size-4" aria-hidden="true" />
          <FileIcon v-else class="size-4" aria-hidden="true" />
        </span>
        <a
          :href="urlFor('attachments.show', { id: attachment.id })"
          target="_blank"
          rel="noopener"
          :title="attachment.name"
          class="focus-visible:ring-ring grid min-h-11 min-w-0 flex-1 content-center rounded-sm text-sm outline-none focus-visible:ring-[3px]"
        >
          <span
            class="truncate underline underline-offset-4"
            :class="{ 'text-muted-foreground line-through': removed.includes(attachment.id) }"
          >
            {{ attachment.name }}
          </span>
          <span class="text-muted-foreground">
            {{
              removed.includes(attachment.id)
                ? 'Will be removed when you save'
                : fileSize(attachment.size)
            }}
          </span>
          <span class="sr-only">Opens in a new tab</span>
        </a>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          class="size-11 shrink-0 md:size-9"
          :aria-label="`${removed.includes(attachment.id) ? 'Keep' : 'Remove'} ${attachment.name}`"
          @click="toggle(attachment)"
        >
          <Undo2 v-if="removed.includes(attachment.id)" />
          <X v-else />
        </Button>
      </li>

      <li v-for="(file, index) in files" :key="`${index}-${file.name}`" :class="row">
        <img
          v-if="preview(file)"
          :src="preview(file)!"
          alt=""
          class="size-10 shrink-0 rounded-md object-cover"
          @error="broken.add(file)"
        />
        <span v-else :class="thumb">
          <FileIcon class="size-4" aria-hidden="true" />
        </span>
        <span class="grid min-w-0 flex-1 text-sm">
          <span class="truncate" :title="file.name">{{ file.name }}</span>
          <span class="text-muted-foreground">{{ fileSize(file.size) }}, not saved yet</span>
        </span>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          class="size-11 shrink-0 md:size-9"
          :aria-label="`Remove ${file.name}`"
          @click="discard(file)"
        >
          <X />
        </Button>
      </li>
    </ul>

    <p class="sr-only" role="status">
      {{ files.length ? `${files.length} ${files.length === 1 ? 'file' : 'files'} to add` : '' }}
    </p>

    <div class="flex flex-wrap gap-2">
      <input ref="camera" type="file" accept="image/*" capture="environment" hidden @change="add" />
      <input ref="chooser" type="file" :accept="ACCEPT" multiple hidden @change="add" />
      <Button
        v-if="isPhone"
        type="button"
        variant="outline"
        class="h-11 flex-1"
        @click="camera?.click()"
      >
        <Camera />
        Take photo
      </Button>
      <Button
        type="button"
        variant="outline"
        class="h-11 flex-1 md:h-9 md:flex-none"
        @click="chooser?.click()"
      >
        <Paperclip />
        Choose files
      </Button>
    </div>

    <div
      v-if="refused.length || error"
      ref="problems"
      role="alert"
      class="text-destructive grid gap-1 text-sm"
    >
      <p v-if="error" id="entry-attachments-error" class="wrap-anywhere">{{ error }}</p>
      <p v-for="message in refused" :key="message" class="wrap-anywhere">{{ message }}</p>
    </div>

    <div v-if="progress !== undefined" class="grid gap-1">
      <div
        role="progressbar"
        aria-label="Upload"
        :aria-valuenow="progress"
        aria-valuemin="0"
        aria-valuemax="100"
        class="bg-muted h-2 overflow-hidden rounded-full"
      >
        <div class="bg-primary h-full transition-[width]" :style="{ width: `${progress}%` }" />
      </div>
      <p class="text-muted-foreground text-sm">
        {{ progress < 100 ? `Uploading… ${progress}%` : 'Saving…' }}
      </p>
    </div>
  </div>
</template>
