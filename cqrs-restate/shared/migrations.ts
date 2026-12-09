/**
 * Migrations, ~60 lines: a table that records what ran, an advisory lock so two
 * replicas cannot race, and a retry loop for "Postgres is still starting".
 *
 * The write services only need `eventStoreMigrations`. The history service has
 * no event store at all: it runs `viewMigrations` instead.
 *
 * The whole run is retried, not just each migration: a managed Postgres
 * (CloudNativePG) answers DNS before it accepts connections, so even creating
 * `schema_migrations` can fail during a rollout.
 */
import { sql, type Kysely } from 'kysely'
import type { Database } from './db.ts'
import { sleep } from './runtime.ts'

export interface Migration {
  name: string
  up(db: Kysely<Database>): Promise<void>
}

export const eventStoreMigrations: Migration[] = [
  {
    name: '001_event_store',
    async up(db) {
      await db.schema
        .createTable('events')
        .addColumn('sequence', 'serial', (col) => col.primaryKey())
        .addColumn('event_id', 'uuid', (col) => col.notNull().unique())
        .addColumn('stream', 'text', (col) => col.notNull())
        .addColumn('stream_type', 'text', (col) => col.notNull())
        .addColumn('version', 'integer', (col) => col.notNull())
        .addColumn('type', 'text', (col) => col.notNull())
        .addColumn('data', 'jsonb', (col) => col.notNull())
        .addColumn('occurred_at', 'timestamptz(6)', (col) => col.notNull().defaultTo(sql`now()`))
        .execute()

      // Two writers can never claim the same version of the same aggregate.
      await sql`create unique index events_stream_version on events (stream, version)`.execute(db)
      // Reads by aggregate and global order are the only access patterns.
      await sql`create index events_stream on events (stream, version)`.execute(db)
    },
  },
]

export async function migrate(db: Kysely<Database>, migrations: Migration[], attempts = 60) {
  for (let attempt = 1; ; attempt++) {
    try {
      await db.schema
        .createTable('schema_migrations')
        .ifNotExists()
        .addColumn('name', 'text', (col) => col.primaryKey())
        .addColumn('applied_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
        .execute()

      for (const migration of migrations) {
        await db.transaction().execute(async (trx) => {
          await sql`select pg_advisory_xact_lock(hashtext('cqrs_restate_migrations'))`.execute(trx)
          const applied = await trx
            .selectFrom('schema_migrations')
            .select('name')
            .where('name', '=', migration.name)
            .executeTakeFirst()
          if (applied) return

          await migration.up(trx)
          await trx.insertInto('schema_migrations').values({ name: migration.name }).execute()
        })
      }
      return
    } catch (error) {
      if (attempt >= attempts) throw error
      console.log(`[migrate] database not ready (attempt ${attempt}/${attempts}), retrying...`)
      await sleep(2000)
    }
  }
}
