/**
 * Order Service.
 *
 * Owns `orders_db` and the order aggregate. The write path is the
 * `OrderWorkflow` saga; this file is the HTTP face of the service:
 *
 *   POST /api/orders              -> one-way start of OrderWorkflow (202/201)
 *   POST /api/orders/:id/approve  -> resolve the decision promise
 *   POST /api/orders/:id/reject   -> resolve the decision promise
 *   GET  /api/orders              -> fold the local event store
 *
 * It never talks to a broker. The only calls out are to the Restate ingress.
 */
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { z } from 'zod'
import { connect } from '../../../shared/db.ts'
import { loadEvents, loadStream } from '../../../shared/eventstore.ts'
import { eventStoreMigrations, migrate } from '../../../shared/migrations.ts'
import { ingressCall, ingressSend, registerDeployment, serveRestate } from '../../../shared/restate.ts'
import { env, envInt, log, onShutdown } from '../../../shared/runtime.ts'
import { setStore } from '../../../shared/store.ts'
import { DomainError, entityId, type DomainEvent } from '../../../shared/types.ts'
import { decideApprove, decideCreate, decideReject, fold, orderTotal, type OrderState } from './order.ts'
import { orderWorkflow } from './workflow.ts'

const PORT = envInt('PORT', 3101)
const RESTATE_PORT = envInt('RESTATE_PORT', 9080)
const SERVICE = 'cqrs-restate-order-service'
const DATABASE_URL = env('DATABASE_URL')

log(SERVICE, 'running migrations')
const store = connect(DATABASE_URL)
await migrate(store.db, eventStoreMigrations)
setStore(store)

const endpoint = serveRestate([orderWorkflow], RESTATE_PORT)
registerDeployment(env('RESTATE_DEPLOYMENT_URI', `http://localhost:${RESTATE_PORT}`), SERVICE)
log(SERVICE, `restate endpoint on :${RESTATE_PORT}`)

async function orderState(orderId: string): Promise<OrderState> {
  const state = fold(orderId, await loadStream(store.db, `order:${orderId}`))
  if (!state) throw new DomainError(`Order ${orderId} not found`, 404)
  return state
}

async function listOrders(untilSequence?: number): Promise<OrderState[]> {
  const events = await loadEvents(store.db, untilSequence)
  const byStream = new Map<string, DomainEvent[]>()

  for (const event of events) {
    if (event.streamType !== 'order') continue
    const list = byStream.get(event.stream) ?? []
    list.push(event)
    byStream.set(event.stream, list)
  }

  const orders: OrderState[] = []
  for (const [stream, streamEvents] of byStream) {
    const state = fold(entityId(stream), streamEvents)
    if (state) orders.push(state)
  }
  return orders.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

const orderLineBody = z.object({
  sku: z.string().min(1),
  name: z.string().min(1),
  quantity: z.number().int().positive(),
  unitPriceCents: z.number().int().nonnegative(),
})

const createOrderBody = z.object({
  customerId: z.string().min(1),
  lines: z.array(orderLineBody).min(1),
})

const app = new Hono()
app.use('*', cors())

app.onError((error, c) => {
  if (error instanceof DomainError) return c.json({ error: error.message }, error.status)
  console.error(`[${SERVICE}]`, error)
  return c.json({ error: 'internal error' }, 500)
})

app.get('/health', (c) => c.json({ status: 'ok', service: SERVICE }))

app.get('/api/orders', async (c) => {
  const until = c.req.query('untilSequence')
  return c.json({ orders: await listOrders(until ? Number(until) : undefined) })
})

/** The raw event log: the source of truth behind the timeline and the replays. */
app.get('/api/orders/events', async (c) => {
  const until = c.req.query('untilSequence')
  return c.json({ events: await loadEvents(store.db, until ? Number(until) : undefined) })
})

app.post('/api/orders', async (c) => {
  const parsed = createOrderBody.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) {
    throw new DomainError(parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join(', '))
  }

  const orderId = crypto.randomUUID()
  const totalCents = orderTotal(parsed.data.lines)

  // Validate with the same function the workflow uses, so bad input is a 400
  // here instead of a failed invocation in the Restate journal.
  decideCreate(orderId, parsed.data.customerId, parsed.data.lines)

  // One-way: `run` blocks on the approval promise, so the HTTP call must not.
  await ingressSend(
    { service: 'OrderWorkflow', key: orderId, handler: 'run' },
    { customerId: parsed.data.customerId, lines: parsed.data.lines },
  )
  log(SERVICE, `OrderWorkflow started ${orderId}`)

  const now = new Date().toISOString()
  return c.json(
    {
      order: {
        id: orderId,
        customerId: parsed.data.customerId,
        totalCents,
        lines: parsed.data.lines,
        status: 'CREATED',
        version: 0,
        createdAt: now,
        updatedAt: now,
      } satisfies OrderState,
    },
    201,
  )
})

app.post('/api/orders/:id/approve', async (c) => {
  const orderId = c.req.param('id')
  const state = await orderState(orderId)
  decideApprove(state)

  await ingressCall({ service: 'OrderWorkflow', key: orderId, handler: 'approve' })
  return c.json({ order: await orderState(orderId) })
})

app.post('/api/orders/:id/reject', async (c) => {
  const orderId = c.req.param('id')
  const state = await orderState(orderId)
  decideReject(state)

  const body = (await c.req.json().catch(() => null)) as { reason?: string } | null
  await ingressCall({ service: 'OrderWorkflow', key: orderId, handler: 'reject' }, { reason: body?.reason })
  return c.json({ order: await orderState(orderId) })
})

const server = Bun.serve({ port: PORT, fetch: app.fetch, idleTimeout: 60 })
log(SERVICE, `listening on :${PORT}`)

onShutdown(async () => {
  server.stop()
  endpoint.stop()
  await store.close()
})
