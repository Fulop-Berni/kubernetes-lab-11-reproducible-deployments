/**
 * The Customer aggregate.
 *
 * Customers have their own event store and their own events. Nothing in this
 * file knows that orders exist: the order saga calls `reserve` / `capture` /
 * `release` on the Customer object, and this aggregate decides what that means.
 */
import type { DomainEvent, NewEvent } from '../../../shared/types.ts'
import { DomainError } from '../../../shared/types.ts'

export type ReservationStatus = 'reserved' | 'captured' | 'released' | 'failed'

export interface Reservation {
  orderId: string
  amountCents: number
  status: ReservationStatus
  reason?: string
}

export interface CustomerState extends Record<string, unknown> {
  id: string
  name: string
  creditLimitCents: number
  reservedCents: number
  capturedCents: number
  availableCents: number
  reservations: Reservation[]
  version: number
  createdAt: string
  updatedAt: string
}

export function fold(id: string, events: DomainEvent[]): CustomerState | null {
  if (events.length === 0) return null

  const state: CustomerState = {
    id,
    name: '',
    creditLimitCents: 0,
    reservedCents: 0,
    capturedCents: 0,
    availableCents: 0,
    reservations: [],
    version: 0,
    createdAt: '',
    updatedAt: '',
  }
  const byOrder = new Map<string, Reservation>()

  for (const event of events) {
    state.version = event.version
    state.updatedAt = event.occurredAt
    if (!state.createdAt) state.createdAt = event.occurredAt

    const orderId = String(event.data.orderId ?? '')
    const existing = byOrder.get(orderId)

    switch (event.type) {
      case 'CustomerRegistered':
        state.name = String(event.data.name)
        state.creditLimitCents = Number(event.data.creditLimitCents)
        break

      case 'CreditReserved':
        if (existing && existing.status !== 'failed') break
        byOrder.set(orderId, {
          orderId,
          amountCents: Number(event.data.amountCents),
          status: 'reserved',
        })
        state.reservedCents += Number(event.data.amountCents)
        break

      case 'CreditCaptured':
        if (existing?.status !== 'reserved') break
        existing.status = 'captured'
        state.reservedCents -= existing.amountCents
        state.capturedCents += existing.amountCents
        break

      case 'CreditReleased':
        if (!existing || (existing.status !== 'reserved' && existing.status !== 'captured')) break
        if (existing.status === 'reserved') state.reservedCents -= existing.amountCents
        else state.capturedCents -= existing.amountCents
        existing.status = 'released'
        break

      case 'CreditReservationFailed':
      case 'CreditCaptureFailed':
        if (existing?.status === 'captured' || existing?.status === 'released') break
        byOrder.set(orderId, {
          orderId,
          amountCents: Number(event.data.amountCents ?? existing?.amountCents ?? 0),
          status: 'failed',
          reason: String(event.data.reason ?? 'not enough credit'),
        })
        break
    }
  }

  state.availableCents = state.creditLimitCents - state.reservedCents - state.capturedCents
  state.reservations = [...byOrder.values()].sort((a, b) => a.orderId.localeCompare(b.orderId))
  return state
}

export function decideRegister(customerId: string, name: string, creditLimitCents: number): NewEvent[] {
  if (!name.trim()) throw new DomainError('name is required')
  if (!Number.isInteger(creditLimitCents) || creditLimitCents <= 0) {
    throw new DomainError('creditLimitCents must be a positive integer')
  }
  return [{ type: 'CustomerRegistered', data: { customerId, name: name.trim(), creditLimitCents } }]
}

/** Reserve credit for an order, or explain why it cannot be reserved. */
export function decideReserve(state: CustomerState, orderId: string, amountCents: number): NewEvent[] {
  const existing = state.reservations.find((r) => r.orderId === orderId)
  if (existing && existing.status !== 'failed') return []

  if (state.availableCents >= amountCents) {
    return [{ type: 'CreditReserved', data: { orderId, amountCents } }]
  }
  return [
    {
      type: 'CreditReservationFailed',
      data: { orderId, amountCents, reason: 'not enough available credit' },
    },
  ]
}

export function decideCapture(state: CustomerState, orderId: string, amountCents = 0): NewEvent[] {
  const existing = state.reservations.find((r) => r.orderId === orderId)
  if (existing?.status === 'captured' || existing?.status === 'released') return []
  if (existing?.status === 'reserved') {
    return [{ type: 'CreditCaptured', data: { orderId, amountCents: existing.amountCents } }]
  }
  return [
    {
      type: 'CreditCaptureFailed',
      data: {
        orderId,
        amountCents: existing?.amountCents ?? amountCents,
        reason: existing?.reason ?? 'no active credit reservation',
      },
    },
  ]
}

export function decideRelease(state: CustomerState, orderId: string): NewEvent[] {
  const existing = state.reservations.find((r) => r.orderId === orderId)
  if (!existing || (existing.status !== 'reserved' && existing.status !== 'captured')) return []
  return [
    {
      type: 'CreditReleased',
      data: { orderId, amountCents: existing.amountCents, fromStatus: existing.status },
    },
  ]
}
