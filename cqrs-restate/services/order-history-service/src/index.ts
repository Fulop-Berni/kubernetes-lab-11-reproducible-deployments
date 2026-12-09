/**
 * Order History Service - the query side of the CQRS demo.
 *
 * It owns no domain events and exposes no commands on an order. The `HistoryFeed`
 * Virtual Object projects every event it receives into `order_history_db`, a
 * database shaped for exactly one job: answering "show me this customer's
 * orders, with all the details".
 *
 * The browser never joins two services. The view already did.
 */
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { sql, type Selectable, type SqlBool } from 'kysely'
import { connect, type Database } from '../../../shared/db.ts'
import { migrate } from '../../../shared/migrations.ts'
import { ingressCall, registerDeployment, serveRestate } from '../../../shared/restate.ts'
import { env, envInt, log, onShutdown } from '../../../shared/runtime.ts'
import { setStore } from '../../../shared/store.ts'
import { DomainError } from '../../../shared/types.ts'
import { historyFeed } from './feed.ts'
import { viewMigrations } from './migrations.ts'
import { rebuildWorkflow } from './rebuild.ts'

const PORT = envInt('PORT', 3105)
const RESTATE_PORT = envInt('RESTATE_PORT', 9084)
const SERVICE = 'cqrs-restate-order-history-service'
const DATABASE_URL = env('DATABASE_URL')

log(SERVICE, 'running migrations')
const store = connect(DATABASE_URL)
await migrate(store.db, viewMigrations)
setStore(store)

const endpoint = serveRestate([historyFeed, rebuildWorkflow], RESTATE_PORT)
registerDeployment(env('RESTATE_DEPLOYMENT_URI', `http://localhost:${RESTATE_PORT}`), SERVICE)
log(SERVICE, `restate endpoint on :${RESTATE_PORT} (projections + rebuild workflow)`)

/* ---- reads --------------------------------------------------------------- */

interface HistoryOrder {
  orderId: string
  customerId: string
  customerName: string | null
  status: string
  totalCents: number
  itemCount: number
  creditStatus: string | null
  stockStatus: string | null
  invoiceId: string | null
  invoiceNumber: string | null
  invoiceStatus: string | null
  items: unknown
  createdAt: string | null
  updatedAt: string | null
}

function toHistoryOrder(row: Selectable<Database['order_history']>): HistoryOrder {
  return {
    orderId: row.order_id,
    customerId: row.customer_id,
    customerName: row.customer_name,
    status: row.status,
    totalCents: Number(row.total_cents),
    itemCount: Number(row.item_count),
    creditStatus: row.credit_status,
    stockStatus: row.stock_status,
    invoiceId: row.invoice_id,
    invoiceNumber: row.invoice_number,
    invoiceStatus: row.invoice_status,
    items: row.items,
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : null,
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
  }
}

function toTimelineEvent(row: Selectable<Database['order_history_events']>) {
  return {
    eventId: row.event_id,
    orderId: row.order_id,
    topic: row.topic,
    type: row.type,
    occurredAt: new Date(row.occurred_at).toISOString(),
    summary: row.summary,
    payload: row.payload,
  }
}

interface Filters {
  customerId?: string
  status?: string
  q?: string
  from?: Date
  to?: Date
}

function filtered(filters: Filters) {
  let query = store.db.selectFrom('order_history')
  if (filters.customerId) query = query.where('customer_id', '=', filters.customerId)
  if (filters.status) query = query.where('status', '=', filters.status)
  if (filters.from) query = query.where('created_at', '>=', filters.from)
  if (filters.to) query = query.where('created_at', '<=', filters.to)
  if (filters.q) {
    const like = `%${filters.q.replace(/[\\%_]/g, (char) => `\\${char}`)}%`
    query = query.where(
      sql<SqlBool>`(order_id::text ilike ${like} or customer_name ilike ${like} or invoice_number ilike ${like})`,
    )
  }
  return query
}

function parseFilters(url: URL): Filters {
  const filters: Filters = {}
  const customerId = url.searchParams.get('customerId')
  const status = url.searchParams.get('status')
  const q = url.searchParams.get('q')?.trim()
  if (customerId) filters.customerId = customerId
  if (status) filters.status = status.toUpperCase()
  if (q) filters.q = q

  for (const [key, set] of [
    ['from', (date: Date) => (filters.from = date)],
    ['to', (date: Date) => (filters.to = date)],
  ] as const) {
    const raw = url.searchParams.get(key)
    if (!raw) continue
    const date = new Date(raw)
    if (Number.isNaN(date.getTime())) throw new DomainError(`${key} must be a date`)
    set(date)
  }

  return filters
}

/* ---- app ----------------------------------------------------------------- */

const app = new Hono()
app.use('*', cors())

app.onError((error, c) => {
  if (error instanceof DomainError) return c.json({ error: error.message }, error.status)
  console.error(`[${SERVICE}]`, error)
  return c.json({ error: 'internal error' }, 500)
})

app.get('/health', (c) => c.json({ status: 'ok', service: SERVICE }))

app.get('/api/orders', async (c) => {
  const filters = parseFilters(new URL(c.req.url))
  const limit = Math.min(Math.max(Number(c.req.query('limit') ?? 50) || 50, 1), 200)
  const offset = Math.max(Number(c.req.query('offset') ?? 0) || 0, 0)

  const [rows, totalRow] = await Promise.all([
    filtered(filters)
      .selectAll()
      .orderBy('created_at', 'desc')
      .orderBy('order_id')
      .limit(limit)
      .offset(offset)
      .execute(),
    filtered(filters)
      .select(sql<number>`count(*)::int`.as('total'))
      .executeTakeFirst(),
  ])

  return c.json({
    orders: rows.map(toHistoryOrder),
    total: Number(totalRow?.total ?? 0),
    limit,
    offset,
  })
})

app.get('/api/orders/:id', async (c) => {
  const orderId = c.req.param('id')

  const row = await store.db
    .selectFrom('order_history')
    .selectAll()
    .where('order_id', '=', orderId)
    .executeTakeFirst()
  if (!row) throw new DomainError(`Order ${orderId} not found`, 404)

  const events = await store.db
    .selectFrom('order_history_events')
    .selectAll()
    .where('order_id', '=', orderId)
    .orderBy('occurred_at')
    .orderBy('event_id')
    .execute()

  return c.json({ order: toHistoryOrder(row), events: events.map(toTimelineEvent) })
})

app.get('/api/items', async (c) => {
  const rows = await store.db.selectFrom('items_view').selectAll().orderBy('sku').execute()
  return c.json({
    items: rows.map((row) => ({
      sku: row.sku,
      name: row.name,
      priceCents: row.price_cents,
      available: row.available,
      reserved: row.reserved,
    })),
  })
})

app.get('/api/stats', async (c) => {
  const counts = await store.db
    .selectFrom('order_history')
    .select([
      sql<number>`count(*)::int`.as('orders'),
      sql<number>`coalesce(sum(total_cents), 0)::int`.as('gmv_cents'),
      sql<Date | null>`max(projected_at)`.as('last_projected_at'),
    ])
    .executeTakeFirst()

  const events = await store.db
    .selectFrom('order_history_events')
    .select(sql<number>`count(*)::int`.as('events'))
    .executeTakeFirst()

  return c.json({
    orders: Number(counts?.orders ?? 0),
    events: Number(events?.events ?? 0),
    gmvCents: Number(counts?.gmv_cents ?? 0),
    lastProjectedAt: counts?.last_projected_at
      ? new Date(counts.last_projected_at).toISOString()
      : null,
  })
})

/**
 * Prove the view database is disposable: the RebuildWorkflow truncates it and
 * replays the four event stores. The HTTP call waits for the workflow (seconds,
 * for a demo-sized dataset) so the UI can refresh immediately.
 */
app.post('/api/rebuild', async (c) => {
  const result = await ingressCall<{ orders: number; replayed: number }>(
    { service: 'RebuildWorkflow', key: `rebuild-${crypto.randomUUID()}`, handler: 'run' },
    {},
  )
  return c.json({ ok: true, orders: result.orders, replayed: result.replayed })
})

const server = Bun.serve({ port: PORT, fetch: app.fetch, idleTimeout: 60 })
log(SERVICE, `listening on :${PORT}`)

onShutdown(async () => {
  server.stop()
  endpoint.stop()
  await store.close()
})
