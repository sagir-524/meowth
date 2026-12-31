/** The largest value of an id column in PostgreSQL ("integer") */
const MAX_ID = 2_147_483_647

/**
 * Whether a value fits an id column. Others would be a database error, which
 * also ends the transaction around it.
 */
export function isId(id: unknown): id is number {
  return Number.isInteger(id) && Number(id) > 0 && Number(id) <= MAX_ID
}

/** For a query: an id that does not fit the column becomes 0, which finds nothing */
export function safeId(id: unknown): number {
  return isId(id) ? id : 0
}
