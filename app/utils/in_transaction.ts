import db from '@adonisjs/lucid/services/db'
import type { QueryClientContract, TransactionClientContract } from '@adonisjs/lucid/types/database'

/**
 * Pass "client" to make the write part of a larger transaction. It has to use
 * the default isolation level, and its locks last until it ends.
 */
export type WriteOptions = { client?: TransactionClientContract }

/** Pass "client" to read what its transaction has written */
export type ReadOptions = { client?: QueryClientContract }

/** Writes in the given transaction, without a savepoint, or else in one of its own */
export function inTransaction<T>(
  { client }: WriteOptions,
  write: (client: TransactionClientContract) => Promise<T>
): Promise<T> {
  return client ? write(client) : db.transaction(write)
}
