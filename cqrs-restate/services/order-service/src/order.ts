/**
 * The Order aggregate.
 *
 * An order is a basket: every command carries the full set of lines, so
 * downstream services (warehouse, invoice, order history) get a self-contained
 * event and never have to ask the order service a follow-up question.
 *
 * The only thing that changed compared to the Kafka version: the decisions are
 * no longer driven by foreign failure events. `OrderWorkflow` calls the other
 * services directly and gets their terminal errors back in the same handler, so
 * the compensating rejection is a `catch` block instead of a subscription.
 */
import type { DomainEvent, NewEvent, OrderLine } from '../../../shared/types.ts'
import { DomainError } from '../../../shared/types.ts'

export type OrderStatus = 'CREATED' | 'APPROVED' | 'REJECTED'

export interface OrderState extends Record<string, unknown> {
  id: string
  customerId: string
  totalCents: number
  lines: OrderLine[]
  status: OrderStatus
  reason?: string
  version: number
  createdAt: string
  updatedAt: string
}

export function emptyOrder(id: string): OrderState {
  return {
    id,
    customerId: '',
    totalCents: 0,
    lines: [],
    status: 'CREATED',
    version: 0,
    createdAt: '',
    updatedAt: '',
  }
}

/** Tolerate events written before orders had lines. */
export function normalizeLines(value: unknown): OrderLine[] {
  if (!Array.isArray(value)) return []

  return value.map((entry) => {
    const line = entry as Partial<OrderLine>
    return {
      sku: String(line.sku ?? ''),
      name: String(line.name ?? line.sku ?? ''),
      quantity: Number(line.quantity ?? 0),
      unitPriceCents: Number(line.unitPriceCents ?? 0),
    }
  })
}

export const orderTotal = (lines: OrderLine[]) =>
  lines.reduce((sum, line) => sum + line.quantity * line.unitPriceCents, 0)

/** Replay events into the order's current state. */
export function fold(id: string, events: DomainEvent[]): OrderState | null {
  if (events.length === 0) return null
  const state = emptyOrder(id)

  for (const event of events) {
    state.version = event.version
    state.updatedAt = event.occurredAt
    if (!state.createdAt) state.createdAt = event.occurredAt

    switch (event.type) {
      case 'OrderCreated':
        state.customerId = String(event.data.customerId)
        state.totalCents = Number(event.data.totalCents)
        state.lines = normalizeLines(event.data.lines)
        state.status = 'CREATED'
        break
      case 'OrderApproved':
        state.status = 'APPROVED'
        break
      case 'OrderRejected':
        state.status = 'REJECTED'
        state.reason = event.data.reason ? String(event.data.reason) : undefined
        break
    }
  }

  return state
}

export function decideCreate(orderId: string, customerId: string, lines: OrderLine[]): NewEvent[] {
  if (!customerId) throw new DomainError('customerId is required')
  if (lines.length === 0) throw new DomainError('an order needs at least one line')

  for (const line of lines) {
    if (!line.sku.trim()) throw new DomainError('every line needs a sku')
    if (!Number.isInteger(line.quantity) || line.quantity <= 0) {
      throw new DomainError(`quantity for ${line.sku} must be a positive integer`)
    }
    if (!Number.isInteger(line.unitPriceCents) || line.unitPriceCents < 0) {
      throw new DomainError(`unitPriceCents for ${line.sku} must be a non-negative integer`)
    }
  }

  return [
    {
      type: 'OrderCreated',
      data: { orderId, customerId, totalCents: orderTotal(lines), lines },
    },
  ]
}

/** `OrderApproved`, with the basket repeated so consumers never call back. */
export function orderApprovedEvent(
  orderId: string,
  customerId: string,
  totalCents: number,
  lines: OrderLine[],
): NewEvent {
  return {
    type: 'OrderApproved',
    data: { orderId, customerId, totalCents, lines },
  }
}

/** `OrderRejected`, used both by the operator's reject and by a failed saga. */
export function orderRejectedEvent(
  orderId: string,
  customerId: string,
  totalCents: number,
  lines: OrderLine[],
  reason?: string,
): NewEvent {
  return {
    type: 'OrderRejected',
    data: { orderId, customerId, totalCents, lines, ...(reason ? { reason } : {}) },
  }
}

/* ---- guards used by the HTTP layer before it signals the workflow -------- */

export function decideApprove(state: OrderState): NewEvent[] {
  if (state.status === 'APPROVED') throw new DomainError('Order is already approved', 409)
  if (state.status === 'REJECTED') throw new DomainError('A rejected order cannot be approved', 409)
  return [orderApprovedEvent(state.id, state.customerId, state.totalCents, state.lines)]
}

export function decideReject(state: OrderState, reason?: string): NewEvent[] {
  if (state.status === 'REJECTED') throw new DomainError('Order is already rejected', 409)
  if (state.status === 'APPROVED') throw new DomainError('An approved order cannot be rejected', 409)
  return [orderRejectedEvent(state.id, state.customerId, state.totalCents, state.lines, reason)]
}
