/**
 * The Invoice aggregate.
 *
 * One stream per invoice (`invoice:<uuid>`). The invoice id is derived from the
 * order id (`invoiceIdFor`), so the saga can issue, revoke and pay an invoice
 * without ever looking up "the invoice of this order".
 */
import type { DomainEvent, NewEvent } from '../../../shared/types.ts'
import { DomainError } from '../../../shared/types.ts'

export type InvoiceStatus = 'ISSUED' | 'PAID' | 'REVOKED'

export interface InvoiceState extends Record<string, unknown> {
  id: string
  orderId: string
  customerId: string
  number: string
  amountCents: number
  status: InvoiceStatus
  issuedAt: string
  paidAt: string | null
  revokedAt: string | null
  revokeReason?: string
  version: number
  updatedAt: string
}

export function emptyInvoice(id: string): InvoiceState {
  return {
    id,
    orderId: '',
    customerId: '',
    number: '',
    amountCents: 0,
    status: 'ISSUED',
    issuedAt: '',
    paidAt: null,
    revokedAt: null,
    version: 0,
    updatedAt: '',
  }
}

export function fold(id: string, events: DomainEvent[]): InvoiceState | null {
  if (events.length === 0) return null
  const state = emptyInvoice(id)

  for (const event of events) {
    state.version = event.version
    state.updatedAt = event.occurredAt
    if (!state.issuedAt) state.issuedAt = event.occurredAt

    switch (event.type) {
      case 'InvoiceIssued':
        state.orderId = String(event.data.orderId)
        state.customerId = String(event.data.customerId)
        state.number = String(event.data.number)
        state.amountCents = Number(event.data.amountCents)
        state.status = 'ISSUED'
        break
      case 'InvoicePaid':
        state.status = 'PAID'
        state.paidAt = String(event.data.paidAt ?? event.occurredAt)
        break
      case 'InvoiceRevoked':
        state.status = 'REVOKED'
        state.revokedAt = String(event.data.revokedAt ?? event.occurredAt)
        if (event.data.reason) state.revokeReason = String(event.data.reason)
        break
    }
  }

  return state
}

export function decideIssue(
  invoiceId: string,
  orderId: string,
  customerId: string,
  amountCents: number,
  number: string,
): NewEvent[] {
  if (!Number.isInteger(amountCents) || amountCents <= 0) {
    throw new DomainError('amountCents must be a positive integer')
  }
  return [{ type: 'InvoiceIssued', data: { invoiceId, orderId, customerId, amountCents, number } }]
}

export function decidePay(state: InvoiceState, paidAt: string): NewEvent[] {
  if (state.status === 'REVOKED') throw new DomainError('A revoked invoice cannot be paid', 409)
  if (state.status === 'PAID') throw new DomainError('Invoice is already paid', 409)
  return [
    {
      type: 'InvoicePaid',
      data: {
        invoiceId: state.id,
        orderId: state.orderId,
        customerId: state.customerId,
        paidAt,
      },
    },
  ]
}

export function decideRevoke(state: InvoiceState, revokedAt: string, reason?: string): NewEvent[] {
  if (state.status === 'REVOKED') return []
  return [
    {
      type: 'InvoiceRevoked',
      data: {
        invoiceId: state.id,
        orderId: state.orderId,
        customerId: state.customerId,
        number: state.number,
        amountCents: state.amountCents,
        revokedAt,
        ...(reason ? { reason } : {}),
      },
    },
  ]
}
