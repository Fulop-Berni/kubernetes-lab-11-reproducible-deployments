/** Types shared by all services (and mirrored by the frontend). */

export type StreamType = 'order' | 'customer' | 'warehouse' | 'invoice'

/** One line of an order. The price is the catalogue price at order time. */
export interface OrderLine {
  sku: string
  name: string
  quantity: number
  unitPriceCents: number
}

/**
 * An event as it is handed to the history feed, and as it is folded back into
 * state. There is no broker anymore: the envelope is the *argument of a durable
 * one-way call* to the history service.
 */
export interface DomainEvent {
  eventId: string
  stream: string
  streamType: StreamType
  version: number
  type: string
  occurredAt: string
  data: Record<string, unknown>
}

/** An event decided by an aggregate but not written yet. */
export interface NewEvent {
  type: string
  data: Record<string, unknown>
}

/** An event as it is stored in a service's own database. */
export interface StoredEvent extends DomainEvent {
  sequence: number
}

export class DomainError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 402 | 404 | 409 | 502 = 400,
  ) {
    super(message)
  }
}

/** `order:<uuid>` / `customer:<uuid>` */
export function streamId(type: StreamType, id: string): string {
  return `${type}:${id}`
}

export function entityId(stream: string): string {
  const idx = stream.indexOf(':')
  return idx === -1 ? stream : stream.slice(idx + 1)
}
