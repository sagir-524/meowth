import vine from '@vinejs/vine'
import type { FieldContext } from '@vinejs/vine/types'
import { MAX_AMOUNT } from '#services/ledger'
import { InvalidAmountError, parseTaka } from '#services/money'

type TakaOptions = {
  allowNegative?: boolean
  /** The largest amount, if not "MAX_AMOUNT". Gets the "meta" of the validation. */
  largest?: (meta: Record<string, any>) => number
}

const takaRule = vine.createRule((value: unknown, options: TakaOptions, field: FieldContext) => {
  // "vine.string()" has already reported anything else
  if (typeof value !== 'string') return

  try {
    const largest = options.largest?.(field.meta) ?? MAX_AMOUNT
    if (Math.abs(parseTaka(value, options)) > largest) {
      field.report('The amount is too large', 'taka', field)
    }
  } catch (error) {
    if (!(error instanceof InvalidAmountError)) throw error
    field.report(error.message, 'taka', field)
  }
})

/**
 * An amount typed in taka, such as "1,23,456.78", validated into paisa. It
 * accepts zero, and a minus sign only with "allowNegative".
 */
export const taka = (options: TakaOptions = {}) =>
  vine
    .string()
    .use(takaRule(options))
    .transform((value) => parseTaka(value, options))
