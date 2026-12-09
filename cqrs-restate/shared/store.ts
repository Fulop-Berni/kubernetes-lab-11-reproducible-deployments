/**
 * A lazily-initialised handle on this process's database.
 *
 * Handler modules import `store()` instead of a connection, so importing a
 * module (for example the order workflow importing the Customer object to get a
 * typed client) never opens a connection as a side effect. `index.ts` calls
 * `setStore()` once, after connecting and migrating.
 */
import type { Transaction } from 'kysely'
import type { Database, Store } from './db.ts'

let current: Store | null = null

export function setStore(store: Store) {
  current = store
}

export function store(): Store {
  if (!current) throw new Error('store not initialised: call setStore() from the service entrypoint')
  return current
}

/** Run a function in one database transaction. */
export function storeTransaction<T>(fn: (trx: Transaction<Database>) => Promise<T>): Promise<T> {
  return store().db.transaction().execute(fn)
}
