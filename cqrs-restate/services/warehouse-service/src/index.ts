/**
 * Warehouse Service.
 *
 * Owns `warehouse_db`: the item catalogue and one reservation per order. Stock
 * commands go through the single `Warehouse` Virtual Object; reads fold the
 * local event store.
 */
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { z } from 'zod'
import { connect } from '../../../shared/db.ts'
import { loadEvents, loadStream } from '../../../shared/eventstore.ts'
import { eventStoreMigrations, migrate } from '../../../shared/migrations.ts'
import { ingressCall, registerDeployment, serveRestate } from '../../../shared/restate.ts'
import { env, envInt, log, onShutdown, retryInBackground } from '../../../shared/runtime.ts'
import { setStore } from '../../../shared/store.ts'
import { DomainError } from '../../../shared/types.ts'
import { emptyWarehouse, fold, type WarehouseState } from './warehouse.ts'
import { WAREHOUSE_KEY, WAREHOUSE_STREAM, warehouseObject } from './warehouse-object.ts'

const PORT = envInt('PORT', 3103)
const RESTATE_PORT = envInt('RESTATE_PORT', 9082)
const SERVICE = 'cqrs-restate-warehouse-service'
const DATABASE_URL = env('DATABASE_URL')

log(SERVICE, 'running migrations')
const store = connect(DATABASE_URL)
await migrate(store.db, eventStoreMigrations)
setStore(store)

const endpoint = serveRestate([warehouseObject], RESTATE_PORT)
registerDeployment(env('RESTATE_DEPLOYMENT_URI', `http://localhost:${RESTATE_PORT}`), SERVICE)
log(SERVICE, `restate endpoint on :${RESTATE_PORT}`)

async function warehouseState(): Promise<WarehouseState> {
  return fold(await loadStream(store.db, WAREHOUSE_STREAM)) ?? emptyWarehouse()
}

/** Demo convenience: the same three items as the Kafka version, idempotent on boot. */
const SEEDS = [
  { sku: 'HT-LAUNCHER', name: 'Hostile Takeover launcher licence', priceCents: 2499, quantity: 40 },
  { sku: 'HT-PATCH', name: 'Patcher skin pack', priceCents: 999, quantity: 25 },
  { sku: 'HT-MUG', name: 'Hostile Takeover mug', priceCents: 1499, quantity: 15 },
]

retryInBackground(`${SERVICE}:seed`, async () => {
  for (const seed of SEEDS) {
    await ingressCall({ service: 'Warehouse', key: WAREHOUSE_KEY, handler: 'addItem' }, seed)
  }
})

const createItemBody = z.object({
  sku: z.string().min(1),
  name: z.string().min(1),
  priceCents: z.number().int().nonnegative(),
  quantity: z.number().int().nonnegative(),
})

const receiveStockBody = z.object({ quantity: z.number().int().positive() })

const app = new Hono()
app.use('*', cors())

app.onError((error, c) => {
  if (error instanceof DomainError) return c.json({ error: error.message }, error.status)
  console.error(`[${SERVICE}]`, error)
  return c.json({ error: 'internal error' }, 500)
})

app.get('/health', (c) => c.json({ status: 'ok', service: SERVICE }))

app.get('/api/items', async (c) => {
  const state = await warehouseState()
  return c.json({ items: state.items, reservations: state.reservations })
})

app.get('/api/events', async (c) => {
  const until = c.req.query('untilSequence')
  const events = await loadEvents(store.db, until ? Number(until) : undefined)
  return c.json({ events: events.filter((event) => event.streamType === 'warehouse') })
})

app.post('/api/items', async (c) => {
  const parsed = createItemBody.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) {
    throw new DomainError(parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join(', '))
  }

  const state = await ingressCall<WarehouseState>(
    { service: 'Warehouse', key: WAREHOUSE_KEY, handler: 'addItem' },
    parsed.data,
  )
  return c.json({ item: state.items.find((item) => item.sku === parsed.data.sku) }, 201)
})

app.post('/api/items/:sku/stock', async (c) => {
  const sku = c.req.param('sku')
  const parsed = receiveStockBody.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) {
    throw new DomainError(parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join(', '))
  }

  const state = await ingressCall<WarehouseState>(
    { service: 'Warehouse', key: WAREHOUSE_KEY, handler: 'receiveStock' },
    { sku, quantity: parsed.data.quantity },
  )
  return c.json({ item: state.items.find((item) => item.sku === sku) })
})

const server = Bun.serve({ port: PORT, fetch: app.fetch, idleTimeout: 60 })
log(SERVICE, `listening on :${PORT}`)

onShutdown(async () => {
  server.stop()
  endpoint.stop()
  await store.close()
})
