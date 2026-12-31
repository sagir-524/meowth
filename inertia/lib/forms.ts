/**
 * What the forms for entries, loans and scheduled costs share. Each form keeps its own
 * fields and how it is sent.
 */
import { computed, watch } from 'vue'
import type { Progress } from '@inertiajs/core'

type Files = { attachments: File[]; removeAttachmentIds: number[] }

/**
 * For "onHttpException". What was deleted or hidden while the form was open answers with
 * a 404 page, which would replace the form and lose what was typed. This keeps the form,
 * and puts the message at "field", an error about the thing as a whole.
 */
export function keepOpenWhenGone<Field extends string>(
  form: { clearErrors(): unknown; setError(field: Field, message: string): unknown },
  field: string,
  what: 'entry' | 'loan'
) {
  return (response: { status: number }) => {
    if (response.status !== 404) return
    form.clearErrors()
    form.setError(
      field as Field,
      `This ${what} is no longer there, or you can no longer see it. Nothing was saved.`
    )
    return false
  }
}

/**
 * Moves a date that is still today's on when the day changes while the form is open.
 * "canChange" is for a form whose date can be fixed.
 */
export function followToday(
  form: { date: string },
  today: () => string,
  canChange: () => boolean = () => true
) {
  watch(today, (now, before) => {
    if (canChange() && form.date === before) form.date = now
  })
}

/**
 * For a form with "AttachmentField": its error goes once other files are chosen.
 * "progress" is for the field, in percent while files are being sent.
 */
export function useFormFiles(
  form: Files & {
    processing: boolean
    progress: Progress | null
    clearErrors(field: 'attachments'): unknown
  }
) {
  watch(
    () => [form.attachments, form.removeAttachmentIds],
    () => form.clearErrors('attachments')
  )
  const progress = computed(() =>
    form.processing && form.attachments.length ? (form.progress?.percentage ?? 0) : undefined
  )

  return { progress }
}

/**
 * What to send of the files. Files make Inertia send the form as multipart, so they are
 * only there when there are some.
 */
export const changedFiles = ({ attachments, removeAttachmentIds }: Files) => ({
  ...(attachments.length ? { attachments } : {}),
  ...(removeAttachmentIds.length ? { removeAttachmentIds } : {}),
})
