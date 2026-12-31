const UNIQUE_VIOLATION = '23505'

/** Whether PostgreSQL refused a row because of this unique constraint */
export function isConflict(error: unknown, constraint: string): boolean {
  const { code, constraint: refusedBy } = error as { code?: string; constraint?: string }

  return code === UNIQUE_VIOLATION && refusedBy === constraint
}
