import { HttpContext } from '@adonisjs/core/http'
import db from '@adonisjs/lucid/services/db'

/**
 * Loads a page, and gives the SQL of each query that the server needed to answer. What
 * else this process does meanwhile, such as work left from a test before, is not in it.
 */
export async function queriesOf(load: () => Promise<unknown>): Promise<string[]> {
  const queries: string[] = []
  const add = ({ sql }: { sql: string }) => {
    const ctx = HttpContext.get()
    if (ctx && !ctx.response.response.writableEnded) queries.push(sql)
  }
  const client = db.connection().getReadClient()
  client.on('query', add)
  try {
    await load()
  } finally {
    client.off('query', add)
  }

  return queries
}
