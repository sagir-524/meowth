const UNITS = { mb: 1024 ** 2, gb: 1024 ** 3 }

/**
 * Bytes of a size with its unit, such as "500mb" or "20gb", or null for any other
 * text. A number alone is refused, as nobody can tell what it counts.
 */
export function parseFileSize(text: string): number | null {
  const [, number, unit] = text.trim().match(/^(\d+(?:\.\d+)?) ?(mb|gb)$/i) ?? []
  if (!number) return null

  const bytes = Math.round(Number(number) * UNITS[unit.toLowerCase() as keyof typeof UNITS])
  return Number.isSafeInteger(bytes) ? bytes : null
}
