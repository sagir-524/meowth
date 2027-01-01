import db from '@adonisjs/lucid/services/db'

/** Runs something, and gives the SQL of each query that it or the server sent meanwhile */
export async function queriesOf(run: () => Promise<unknown>): Promise<string[]> {
  const queries: string[] = []
  const add = ({ sql }: { sql: string }) => void queries.push(sql)
  const client = db.connection().getReadClient()
  client.on('query', add)
  try {
    await run()
  } finally {
    client.off('query', add)
  }

  return queries
}
