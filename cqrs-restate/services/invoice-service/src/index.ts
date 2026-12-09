/**
 * Invoice Service.
 *
 * Owns `invoices_db`. The saga issues an invoice as the last step of the order
 * workflow; paying is a local command. Reads fold the event store.
 */
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { connect } from '../../../shared/db.ts'
import { loadEvents } from '../../../shared/eventstore.ts'
import { migrate } from '../../../shared/migrations.ts'
import { ingressCall, registerDeployment, serveRestate } from '../../../shared/restate.ts'
import { env, envInt, log, onShutdown } from '../../../shared/runtime.ts'
import { setStore } from '../../../shared/store.ts'
import { DomainError, entityId, type DomainEvent } from '../../../shared/types.ts'
import { fold, type InvoiceState } from './invoice.ts'
import { invoiceObject } from './invoice-object.ts'
import { invoiceMigrations } from './migrations.ts'

const PORT = envInt('PORT', 3104)
const RESTATE_PORT = envInt('RESTATE_PORT', 9083)
const SERVICE = 'cqrs-restate-invoice-service'
const DATABASE_URL = env('DATABASE_URL')

log(SERVICE, 'running migrations')
const store = connect(DATABASE_URL)
await migrate(store.db, invoiceMigrations)
setStore(store)

const endpoint = serveRestate([invoiceObject], RESTATE_PORT)
registerDeployment(env('RESTATE_DEPLOYMENT_URI', `http://localhost:${RESTATE_PORT}`), SERVICE)
log(SERVICE, `restate endpoint on :${RESTATE_PORT}`)

async function listInvoices(): Promise<InvoiceState[]> {
  const events = await loadEvents(store.db)
  const byStream = new Map<string, DomainEvent[]>()

  for (const event of events) {
    if (event.streamType !== 'invoice') continue
    const list = byStream.get(event.stream) ?? []
    list.push(event)
    byStream.set(event.stream, list)
  }

  const invoices: InvoiceState[] = []
  for (const [stream, streamEvents] of byStream) {
    const state = fold(entityId(stream), streamEvents)
    if (state) invoices.push(state)
  }
  return invoices.sort((a, b) => b.issuedAt.localeCompare(a.issuedAt))
}

const app = new Hono()
app.use('*', cors())

app.onError((error, c) => {
  if (error instanceof DomainError) return c.json({ error: error.message }, error.status)
  console.error(`[${SERVICE}]`, error)
  return c.json({ error: 'internal error' }, 500)
})

app.get('/health', (c) => c.json({ status: 'ok', service: SERVICE }))

app.get('/api/invoices', async (c) => c.json({ invoices: await listInvoices() }))

app.get('/api/invoices/events', async (c) => {
  const events = await loadEvents(store.db)
  return c.json({ events: events.filter((event) => event.streamType === 'invoice') })
})

app.post('/api/invoices/:id/pay', async (c) => {
  const invoiceId = c.req.param('id')
  const invoice = await ingressCall<InvoiceState>(
    { service: 'Invoice', key: invoiceId, handler: 'pay' },
    {},
  )
  log(SERVICE, `InvoicePaid ${invoiceId}`)
  return c.json({ invoice })
})

const server = Bun.serve({ port: PORT, fetch: app.fetch, idleTimeout: 60 })
log(SERVICE, `listening on :${PORT}`)

onShutdown(async () => {
  server.stop()
  endpoint.stop()
  await store.close()
})
