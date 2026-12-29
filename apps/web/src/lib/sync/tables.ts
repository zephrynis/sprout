/** The rows as the API sent them, in memory. */
import { type AnyRow, type Entity, type Rows, forEntities } from './rows'

export function createTables() {
  const tables = forEntities(() => new Map<string, AnyRow>())
  return {
    get: <E extends Entity>(entity: E, id: string) => tables[entity].get(id) as Rows[E] | undefined,
    all: <E extends Entity>(entity: E) => tables[entity].values() as MapIterator<Rows[E]>,
    write(entity: Entity, rows: AnyRow[], deleted: string[]) {
      for (const id of deleted) tables[entity].delete(id)
      for (const row of rows) tables[entity].set(row.id, row)
    },
  }
}
