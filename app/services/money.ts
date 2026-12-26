/**
 * Money is whole paisa in a safe integer. This file is also used in the
 * browser, so it must not import server code.
 */

const PLAIN = /^\d+$/
// The last three digits, then groups of two: 1,23,45,678
const GROUPED = /^[1-9]\d?(?:,\d{2})*,\d{3}$/

/**
 * Thrown for text that is not an amount. The message can be shown to people.
 */
export class InvalidAmountError extends Error {
  name = 'InvalidAmountError'
}

/**
 * Turns taka text into paisa: "1,23,456.7" gives 12345670.
 *
 * Entries always have positive amounts, so a minus sign is refused unless
 * "allowNegative" is set, as for the opening balance of a card.
 */
export function parseTaka(text: string, options: { allowNegative?: boolean } = {}): number {
  const trimmed = text.trim()
  if (!trimmed) {
    throw new InvalidAmountError('Enter an amount')
  }

  const negative = trimmed.startsWith('-')
  if (negative && !options.allowNegative) {
    throw new InvalidAmountError('The amount cannot be negative')
  }

  const [whole, fraction, ...rest] = (negative ? trimmed.slice(1) : trimmed).split('.')
  const validFraction = fraction === undefined || PLAIN.test(fraction)
  if (rest.length > 0 || !validFraction || !(PLAIN.test(whole) || GROUPED.test(whole))) {
    throw new InvalidAmountError('Enter an amount such as 1,23,456.78')
  }
  if (fraction && fraction.length > 2) {
    throw new InvalidAmountError('The amount can have at most 2 decimal places')
  }

  const paisa = BigInt(whole.replaceAll(',', '') + (fraction ?? '').padEnd(2, '0'))
  if (paisa > Number.MAX_SAFE_INTEGER) {
    throw new InvalidAmountError('The amount is too large')
  }

  // Not "-0" for zero
  return negative && paisa > 0n ? -Number(paisa) : Number(paisa)
}

/**
 * Turns paisa into taka text: 12345670 gives "1,23,456.70". There is no
 * currency symbol, and "parseTaka" reads the result back.
 */
export function formatTaka(paisa: number): string {
  if (!Number.isSafeInteger(paisa)) {
    throw new RangeError(`${paisa} is not a whole number of paisa`)
  }

  const digits = String(Math.abs(paisa)).padStart(3, '0')
  const whole = digits.slice(0, -2)
  const grouped = whole.slice(0, -3).replace(/\B(?=(?:\d{2})+$)/g, ',')

  return [
    paisa < 0 ? '-' : '',
    grouped ? `${grouped},` : '',
    whole.slice(-3),
    '.',
    digits.slice(-2),
  ].join('')
}
