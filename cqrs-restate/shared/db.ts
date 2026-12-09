/**
 * Database schema + connection, plain Kysely.
 *
 * Each service owns one database. Inside that database the event store is the
 * only source of truth on the write side; the order-history service owns a
 * second, disposable schema shaped for reads.
 *
 * One typed `Database` is declared here so every process can share the types.
 * Write services only touch `events`; only the history service touches the view
 * tables.
 */
import { Kysely, PostgresDialect, type ColumnType, type Generated } from 'kysely'
import pg from 'pg'
import type { OrderLine } from './types.ts'

export interface Database {
  /** Applied migrations (see `migrations.ts`). */
  schema_migrations: {
    name: string
    applied_at: Generated<Date>
  }

  /** The event store. Append-only, one table, no outbox. */
  events: {
    sequence: Generated<number>
    event_id: string
    stream: string
    stream_type: string
    version: number
    type: string
    data: ColumnType<Record<string, unknown>, Record<string, unknown>, Record<string, unknown>>
    occurred_at: ColumnType<Date, Date | undefined, Date>
  }

  /* ---- order-history view database (query side only) ------------------ */

  /** One pre-joined row per order. The only table the history API reads. */
  order_history: {
    order_id: string
    customer_id: string
    customer_name: ColumnType<string | null, string | null | undefined, string | null>
    status: string
    total_cents: number
    item_count: number
    credit_status: ColumnType<string | null, string | null | undefined, string | null>
    stock_status: ColumnType<string | null, string | null | undefined, string | null>
    invoice_id: ColumnType<string | null, string | null | undefined, string | null>
    invoice_number: ColumnType<string | null, string | null | undefined, string | null>
    invoice_status: ColumnType<string | null, string | null | undefined, string | null>
    items: ColumnType<OrderLine[], string | undefined, string>
    created_at: ColumnType<Date | null, Date | null | undefined, Date | null>
    updated_at: ColumnType<Date | null, Date | null | undefined, Date | null>
    projected_at: Generated<Date>
  }

  /** The merged timeline behind the order detail drawer. */
  order_history_events: {
    event_id: string
    order_id: string
    topic: string
    type: string
    occurred_at: Date
    summary: string
    payload: ColumnType<Record<string, unknown>, string, string>
  }

  /** Customer dimension, fed by the `customers` events. */
  customers_view: {
    customer_id: string
    name: ColumnType<string | null, string | null | undefined, string | null>
    credit_limit_cents: ColumnType<number | null, number | null | undefined, number | null>
    updated_at: Generated<Date>
  }

  /** Item dimension, fed by the `warehouse` events. */
  items_view: {
    sku: string
    name: ColumnType<string | null, string | null | undefined, string | null>
    price_cents: ColumnType<number | null, number | null | undefined, number | null>
    available: number
    reserved: number
    updated_at: Generated<Date>
  }

  /**
   * Events already applied to the view. The write side gets exactly-once
   * delivery from Restate; this table is what makes a *replay* idempotent, which
   * matters because the items view stores deltas.
   */
  projected_events: {
    event_id: string
    projected_at: Generated<Date>
  }
}

export interface Store {
  db: Kysely<Database>
  close(): Promise<void>
}

export function connect(databaseUrl: string): Store {
  const db = new Kysely<Database>({
    dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString: databaseUrl, max: 10 }) }),
  })
  return {
    db,
    async close() {
      await db.destroy()
    },
  }
}
