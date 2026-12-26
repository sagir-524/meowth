/**
 * "pg" ships without types. Only the part used by app/services/pg_types.ts is
 * declared here.
 */
declare module 'pg' {
  const pg: {
    types: {
      builtins: Record<'INT8' | 'NUMERIC' | 'DATE', number>
      getTypeParser(oid: number, format?: 'text' | 'binary'): (value: any) => any
    }
  }
  export default pg
}
