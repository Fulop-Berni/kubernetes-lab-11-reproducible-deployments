/**
 * Customer Service.
 *
 * Owns `customers_db`. Commands go through the `Customer` Virtual Object (one
 * per customer); reads fold the local event store. It could not tell you what a
 * broker is.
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
import { DomainError, entityId, type DomainEvent } from '../../../shared/types.ts'
import { fold, type CustomerState } from './customer.ts'
import { customerObject } from './customer-object.ts'

const PORT = envInt('PORT', 3102)
const RESTATE_PORT = envInt('RESTATE_PORT', 9081)
const SERVICE = 'cqrs-restate-customer-service'
const DATABASE_URL = env('DATABASE_URL')

log(SERVICE, 'running migrations')
const store = connect(DATABASE_URL)
await migrate(store.db, eventStoreMigrations)
setStore(store)

const endpoint = serveRestate([customerObject], RESTATE_PORT)
registerDeployment(env('RESTATE_DEPLOYMENT_URI', `http://localhost:${RESTATE_PORT}`), SERVICE)
log(SERVICE, `restate endpoint on :${RESTATE_PORT}`)

async function listCustomers(untilSequence?: number): Promise<CustomerState[]> {
  const events = await loadEvents(store.db, untilSequence)
  const byStream = new Map<string, DomainEvent[]>()

  for (const event of events) {
    if (event.streamType !== 'customer') continue
    const list = byStream.get(event.stream) ?? []
    list.push(event)
    byStream.set(event.stream, list)
  }

  const customers: CustomerState[] = []
  for (const [stream, streamEvents] of byStream) {
    const state = fold(entityId(stream), streamEvents)
    if (state) customers.push(state)
  }
  return customers.sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * Demo convenience: three known customers, addressed by fixed ids so booting
 * the service twice does not add them twice (`register` is idempotent).
 */
const SEEDS = [
  { id: '11111111-1111-4111-8111-111111111111', name: 'Ada Lovelace', creditLimitCents: 100_000 },
  { id: '22222222-2222-4222-8222-222222222222', name: 'Grace Hopper', creditLimitCents: 60_000 },
  { id: '33333333-3333-4333-8333-333333333333', name: 'Alan Turing', creditLimitCents: 30_000 },
]

retryInBackground(`${SERVICE}:seed`, async () => {
  for (const seed of SEEDS) {
    await ingressCall(
      { service: 'Customer', key: seed.id, handler: 'register' },
      { name: seed.name, creditLimitCents: seed.creditLimitCents },
    )
  }
})

const createCustomerBody = z.object({
  name: z.string().min(1),
  creditLimitCents: z.number().int().positive(),
})

const app = new Hono()
app.use('*', cors())

app.onError((error, c) => {
  if (error instanceof DomainError) return c.json({ error: error.message }, error.status)
  console.error(`[${SERVICE}]`, error)
  return c.json({ error: 'internal error' }, 500)
})

app.get('/health', (c) => c.json({ status: 'ok', service: SERVICE }))

app.get('/api/customers', async (c) => {
  const until = c.req.query('untilSequence')
  return c.json({ customers: await listCustomers(until ? Number(until) : undefined) })
})

app.get('/api/customers/events', async (c) => {
  const until = c.req.query('untilSequence')
  return c.json({ events: await loadEvents(store.db, until ? Number(until) : undefined) })
})

app.post('/api/customers', async (c) => {
  const parsed = createCustomerBody.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) {
    throw new DomainError(parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join(', '))
  }

  const customerId = crypto.randomUUID()
  const customer = await ingressCall<CustomerState>(
    { service: 'Customer', key: customerId, handler: 'register' },
    parsed.data,
  )
  log(SERVICE, `CustomerRegistered ${customerId}`)
  return c.json({ customer }, 201)
})

const server = Bun.serve({ port: PORT, fetch: app.fetch, idleTimeout: 60 })
log(SERVICE, `listening on :${PORT}`)

onShutdown(async () => {
  server.stop()
  endpoint.stop()
  await store.close()
})
