/**
 * The query side's ingest: a Virtual Object keyed by order id.
 *
 * Every write handler ends with `emitEvents(...)`, which sends one durable,
 * one-way call per appended event to this object. There is no topic, no
 * consumer, no inbox and no offset: the runtime retries the call until it is
 * accepted, and because the key is the order id, the events of one order are
 * projected in the order they were sent.
 *
 * Dimension events (`CustomerRegistered`, `ItemCreated`, `StockReceived`) have
 * no order id and go to the `dimensions` key.
 */
import * as restate from '@restatedev/restate-sdk/fetch'
import { append, eventIdSource, toEnvelope } from '../../../shared/eventstore.ts'
import { store } from '../../../shared/store.ts'
import type { NewEvent, StoredEvent, StreamType } from '../../../shared/types.ts'
import { projectEvent } from './projector.ts'

export const DIMENSION_KEY = 'dimensions'

export const historyFeed = restate.object({
  name: 'HistoryFeed',
  handlers: {
    /** Idempotent: the projector claims `event_id` before touching the view. */
    record: async (ctx: restate.ObjectContext, event: StoredEvent): Promise<boolean> =>
      ctx.run(`project ${event.type}`, () => projectEvent(store().db, toEnvelope(event))),
  },
})

/** Send stored events to the feed. One-way, durable, ordered per key. */
export function emitEvents(ctx: restate.Context, events: StoredEvent[]) {
  for (const event of events) {
    const orderId = event.data.orderId
    const key = typeof orderId === 'string' && orderId.length > 0 ? orderId : DIMENSION_KEY
    ctx.objectSendClient(historyFeed, key).record(event)
  }
}

/**
 * Append decided events to this service's store and feed the read model.
 *
 * Event ids are derived from the invocation id, so a replay of the same handler
 * step produces the same ids and the append is a no-op the second time.
 */
export async function recordEvents(
  ctx: restate.Context,
  opts: { stream: string; streamType: StreamType; events: NewEvent[] },
) {
  const label = opts.events.map((event) => event.type).join('+')
  const nextId = eventIdSource(ctx, `append:${label}`)
  const drafts = opts.events.map((event) => ({ id: nextId(), ...event }))

  const stored = await ctx.run(`append ${label}`, () => append(store().db, { ...opts, events: drafts }))
  emitEvents(ctx, stored)
  return stored
}
