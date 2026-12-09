/**
 * The view database.
 *
 * There is no `events` table here: this service projects other services' events
 * into tables shaped for the queries the UI runs. All of it is disposable -
 * `POST /api/rebuild` truncates it and replays every event store.
 *
 * `projected_events` is the one piece of bookkeeping the view needs, because the
 * items view stores deltas: it makes a replay (or a late duplicate `record`
 * call) a no-op instead of a double decrement.
 */
import { sql, type Kysely } from 'kysely'
import type { Database } from '../../../shared/db.ts'
import type { Migration } from '../../../shared/migrations.ts'

export const viewMigrations: Migration[] = [
  {
    name: '001_view',
    async up(db: Kysely<Database>) {
      await db.schema
        .createTable('order_history')
        .addColumn('order_id', 'uuid', (col) => col.primaryKey())
        .addColumn('customer_id', 'uuid', (col) => col.notNull())
        .addColumn('customer_name', 'text')
        .addColumn('status', 'text', (col) => col.notNull().defaultTo('UNKNOWN'))
        .addColumn('total_cents', 'integer', (col) => col.notNull().defaultTo(0))
        .addColumn('item_count', 'integer', (col) => col.notNull().defaultTo(0))
        .addColumn('credit_status', 'text')
        .addColumn('stock_status', 'text')
        .addColumn('invoice_id', 'uuid')
        .addColumn('invoice_number', 'text')
        .addColumn('invoice_status', 'text')
        .addColumn('items', 'jsonb', (col) => col.notNull().defaultTo(sql`'[]'::jsonb`))
        .addColumn('created_at', 'timestamptz')
        .addColumn('updated_at', 'timestamptz')
        .addColumn('projected_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
        .execute()

      await sql`create index order_history_customer_created on order_history (customer_id, created_at desc nulls last)`.execute(db)
      await sql`create index order_history_status on order_history (status)`.execute(db)
      await sql`create index order_history_updated on order_history (updated_at desc nulls last)`.execute(db)

      await db.schema
        .createTable('order_history_events')
        .addColumn('event_id', 'uuid', (col) => col.primaryKey())
        .addColumn('order_id', 'uuid', (col) => col.notNull())
        .addColumn('topic', 'text', (col) => col.notNull())
        .addColumn('type', 'text', (col) => col.notNull())
        .addColumn('occurred_at', 'timestamptz', (col) => col.notNull())
        .addColumn('summary', 'text', (col) => col.notNull())
        .addColumn('payload', 'jsonb', (col) => col.notNull())
        .execute()

      await sql`create index order_history_events_order on order_history_events (order_id, occurred_at)`.execute(db)

      await db.schema
        .createTable('customers_view')
        .addColumn('customer_id', 'uuid', (col) => col.primaryKey())
        .addColumn('name', 'text')
        .addColumn('credit_limit_cents', 'integer')
        .addColumn('updated_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
        .execute()

      await db.schema
        .createTable('items_view')
        .addColumn('sku', 'text', (col) => col.primaryKey())
        .addColumn('name', 'text')
        .addColumn('price_cents', 'integer')
        .addColumn('available', 'integer', (col) => col.notNull().defaultTo(0))
        .addColumn('reserved', 'integer', (col) => col.notNull().defaultTo(0))
        .addColumn('updated_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
        .execute()

      await db.schema
        .createTable('projected_events')
        .addColumn('event_id', 'uuid', (col) => col.primaryKey())
        .addColumn('projected_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
        .execute()
    },
  },
]
