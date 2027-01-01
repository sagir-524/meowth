import type { LucidRow } from '@adonisjs/lucid/types/model'

/**
 * For setting the relations of rows from one query for each table. "preload" takes one
 * for each relation, also if several are of the same table.
 */

/**
 * The rows with these ids, each asked for once. No query if there are none. A row that
 * was just saved has undefined for what it was not given.
 */
export async function byId<Row extends { id: number }>(
  ids: (number | null | undefined)[],
  find: (ids: number[]) => PromiseLike<Row[]>
): Promise<Map<number, Row>> {
  const wanted = [...new Set(ids.flatMap((id) => id ?? []))]
  const rows = wanted.length ? await find(wanted) : []

  return new Map(rows.map((row) => [row.id, row]))
}

/** Sets a relation as "preload" does, null if there is no such row */
export function relate<Row extends LucidRow>(
  row: LucidRow,
  relation: string,
  rows: Map<number, Row>,
  id: number | null
) {
  row.$setRelated(relation as never, ((id && rows.get(id)) || null) as never)
}
