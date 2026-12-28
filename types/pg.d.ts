/**
 * "pg" ships without types. Only the parts used by app/services/pg_types.ts and
 * tests/suite_env.ts are declared here.
 */
declare module 'pg' {
  const pg: {
    types: {
      builtins: Record<'INT8' | 'NUMERIC' | 'DATE', number>
      getTypeParser(oid: number, format?: 'text' | 'binary'): (value: any) => any
    }
    Client: new (config: {
      host: string
      port: number
      user: string
      password: string
      database: string
    }) => {
      connect(): Promise<void>
      query(sql: string, values?: unknown[]): Promise<{ rowCount: number | null }>
      escapeIdentifier(value: string): string
      end(): Promise<void>
    }
  }
  export default pg
}
