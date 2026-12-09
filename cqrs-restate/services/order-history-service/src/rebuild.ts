/**
 * Rebuild the disposable view from the four event stores.
 *
 * In the Kafka version this was "stop the consumers, truncate, replay four
 * topics from offset 0". Here it is a Restate Workflow: it fetches each
 * service's own event store over its read API, truncates the view and replays
 * the events in causal order. Because it is a workflow, a crash halfway through
 * resumes where it stopped instead of leaving the view empty.
 */
import * as restate from '@restatedev/restate-sdk/fetch'
import { env, log, sleep } from '../../../shared/runtime.ts'
import { store } from '../../../shared/store.ts'
import type { DomainEvent } from '../../../shared/types.ts'
import { countOrders, projectEvent, truncateView } from './projector.ts'

interface Source {
  name: string
  url: () => string
  path: string
}

const SOURCES: Source[] = [
  { name: 'customers', url: () => env('CUSTOMER_SERVICE_URL', 'http://localhost:3102'), path: '/api/customers/events' },
  { name: 'warehouse', url: () => env('WAREHOUSE_SERVICE_URL', 'http://localhost:3103'), path: '/api/events' },
  { name: 'orders', url: () => env('ORDER_SERVICE_URL', 'http://localhost:3101'), path: '/api/orders/events' },
  { name: 'invoices', url: () => env('INVOICE_SERVICE_URL', 'http://localhost:3104'), path: '/api/invoices/events' },
]

async function fetchEvents(source: Source): Promise<DomainEvent[]> {
  const res = await fetch(`${source.url()}${source.path}`)
  if (!res.ok) throw new Error(`GET ${source.name} events -> ${res.status} ${await res.text()}`)
  const body = (await res.json()) as { events: DomainEvent[] }
  return body.events
}

/**
 * Dimensions first (they have no order id), then every order-scoped event in
 * the order it happened. The projectors are order-independent by design, so the
 * exact interleaving across orders does not matter.
 */
export function orderForReplay(events: DomainEvent[]): DomainEvent[] {
  const dimensions = events.filter((event) => typeof event.data.orderId !== 'string')
  const orderScoped = events
    .filter((event) => typeof event.data.orderId === 'string')
    .sort((a, b) => a.occurredAt.localeCompare(b.occurredAt) || a.eventId.localeCompare(b.eventId))
  return [...dimensions, ...orderScoped]
}

export const rebuildWorkflow = restate.workflow({
  name: 'RebuildWorkflow',
  handlers: {
    run: async (ctx: restate.WorkflowContext) => {
      const collected: DomainEvent[] = []
      for (const source of SOURCES) {
        const events = await ctx.run(`fetch ${source.name}`, async () => {
          // The other pods may still be starting; retry inside the step.
          for (let attempt = 1; ; attempt++) {
            try {
              return await fetchEvents(source)
            } catch (error) {
              if (attempt >= 20) throw error
              await sleep(1000)
            }
          }
        })
        collected.push(...events)
      }

      const ordered = orderForReplay(collected)
      await ctx.run('truncate the view', () => truncateView(store().db))
      await ctx.run('replay', async () => {
        for (const event of ordered) await projectEvent(store().db, event)
      })

      const orders = await ctx.run('count', () => countOrders(store().db))
      log('rebuild', `replayed ${ordered.length} event(s) into ${orders} order row(s)`)
      return { orders, replayed: ordered.length }
    },
  },
})
