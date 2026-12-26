import pg from 'pg'

/**
 * How PostgreSQL values become JavaScript values, for models, the query
 * builder and raw queries alike. Used by config/database.ts.
 *
 * - bigint (money, COUNT) and numeric (SUM of a bigint) become numbers, and
 *   throw when a number could not hold them exactly. By default they are
 *   strings, so that adding two amounts would join them.
 * - date stays "YYYY-MM-DD". By default it is a Date at local midnight, which
 *   can turn into another day in another time zone.
 */
const parsers: Record<number, (value: string) => unknown> = {
  [pg.types.builtins.INT8]: parseSafeInteger,
  [pg.types.builtins.NUMERIC]: parseSafeInteger,
  [pg.types.builtins.DATE]: (value) => value,
}

export const pgTypes = {
  getTypeParser(oid: number, format: 'text' | 'binary' = 'text') {
    return (format === 'text' && parsers[oid]) || pg.types.getTypeParser(oid, format)
  },
}

export function parseSafeInteger(value: string): number {
  const number = Number(value)

  if (!/^-?\d+$/.test(value) || !Number.isSafeInteger(number)) {
    throw new RangeError(
      `The database value "${value}" is not a safe integer. Cast fractions, such as AVG, to float8 or text in the query`
    )
  }

  return number
}
