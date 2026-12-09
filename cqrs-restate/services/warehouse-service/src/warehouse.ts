/**
 * The Warehouse aggregate.
 *
 * One stream (`warehouse:main`) holds the catalogue and every reservation, so a
 * multi-line reservation is atomic. In the Restate version the same stream is
 * served by one Virtual Object keyed `main`, which gives that atomicity for
 * free: every `reserve` / `commit` / `release` for the whole warehouse is
 * serialised by the runtime.
 */
import type { DomainEvent, NewEvent } from '../../../shared/types.ts'
import { DomainError } from '../../../shared/types.ts'

export interface WarehouseItem extends Record<string, unknown> {
  sku: string
  name: string
  priceCents: number
  available: number
  reserved: number
}

export interface ReservationLine {
  sku: string
  quantity: number
}

export type ReservationStatus = 'reserved' | 'committed' | 'released' | 'failed'

export interface WarehouseReservation {
  orderId: string
  lines: ReservationLine[]
  status: ReservationStatus
  reason?: string
}

export interface WarehouseState extends Record<string, unknown> {
  items: WarehouseItem[]
  reservations: WarehouseReservation[]
  version: number
  createdAt: string
  updatedAt: string
}

export function emptyWarehouse(): WarehouseState {
  return { items: [], reservations: [], version: 0, createdAt: '', updatedAt: '' }
}

export function normalizeReservationLines(value: unknown): ReservationLine[] {
  if (!Array.isArray(value)) return []
  return value.map((entry) => {
    const line = entry as Partial<ReservationLine>
    return { sku: String(line.sku ?? ''), quantity: Number(line.quantity ?? 0) }
  })
}

export function fold(events: DomainEvent[]): WarehouseState | null {
  if (events.length === 0) return null

  const state = emptyWarehouse()
  const items = new Map<string, WarehouseItem>()
  const reservations = new Map<string, WarehouseReservation>()

  for (const event of events) {
    state.version = event.version
    state.updatedAt = event.occurredAt
    if (!state.createdAt) state.createdAt = event.occurredAt

    const sku = String(event.data.sku ?? '')
    const item = items.get(sku)

    switch (event.type) {
      case 'ItemCreated':
        items.set(sku, {
          sku,
          name: String(event.data.name ?? sku),
          priceCents: Number(event.data.priceCents ?? 0),
          available: Number(event.data.quantity ?? 0),
          reserved: 0,
        })
        break

      case 'StockReceived':
        if (item) item.available += Number(event.data.quantity ?? 0)
        break

      case 'StockReserved': {
        const lines = normalizeReservationLines(event.data.lines)
        for (const line of lines) {
          const target = items.get(line.sku)
          if (!target) continue
          target.available -= line.quantity
          target.reserved += line.quantity
        }
        reservations.set(String(event.data.orderId), {
          orderId: String(event.data.orderId),
          lines,
          status: 'reserved',
        })
        break
      }

      case 'StockReservationFailed': {
        const orderId = String(event.data.orderId)
        reservations.set(orderId, {
          orderId,
          lines: normalizeReservationLines(event.data.lines),
          status: 'failed',
          reason: String(event.data.reason ?? 'not enough stock'),
        })
        break
      }

      case 'StockCommitted': {
        const orderId = String(event.data.orderId)
        const reservation = reservations.get(orderId)
        if (!reservation || reservation.status !== 'reserved') break
        for (const line of reservation.lines) {
          const target = items.get(line.sku)
          if (target) target.reserved -= line.quantity
        }
        reservation.status = 'committed'
        break
      }

      case 'StockReleased': {
        const orderId = String(event.data.orderId)
        const reservation = reservations.get(orderId)
        if (!reservation || (reservation.status !== 'reserved' && reservation.status !== 'committed')) break
        const wasReserved = reservation.status === 'reserved'
        for (const line of reservation.lines) {
          const target = items.get(line.sku)
          if (!target) continue
          if (wasReserved) target.reserved -= line.quantity
          target.available += line.quantity
        }
        reservation.status = 'released'
        break
      }
    }
  }

  state.items = [...items.values()].sort((a, b) => a.sku.localeCompare(b.sku))
  state.reservations = [...reservations.values()].sort((a, b) => a.orderId.localeCompare(b.orderId))
  return state
}

export function decideCreateItem(
  state: WarehouseState,
  sku: string,
  name: string,
  priceCents: number,
  quantity: number,
): NewEvent[] {
  if (!sku.trim()) throw new DomainError('sku is required')
  if (!name.trim()) throw new DomainError('name is required')
  if (!Number.isInteger(priceCents) || priceCents < 0) {
    throw new DomainError('priceCents must be a non-negative integer')
  }
  if (!Number.isInteger(quantity) || quantity < 0) {
    throw new DomainError('quantity must be a non-negative integer')
  }
  if (state.items.some((item) => item.sku === sku)) {
    throw new DomainError(`Item ${sku} already exists`, 409)
  }

  return [{ type: 'ItemCreated', data: { sku: sku.trim(), name: name.trim(), priceCents, quantity } }]
}

export function decideReceiveStock(state: WarehouseState, sku: string, quantity: number): NewEvent[] {
  if (!Number.isInteger(quantity) || quantity <= 0) {
    throw new DomainError('quantity must be a positive integer')
  }
  if (!state.items.some((item) => item.sku === sku)) {
    throw new DomainError(`Item ${sku} not found`, 404)
  }
  return [{ type: 'StockReceived', data: { sku, quantity } }]
}

/** Reserve every line of an order, or explain exactly which lines are short. */
export function decideReserve(
  state: WarehouseState,
  orderId: string,
  customerId: string,
  lines: ReservationLine[],
): NewEvent[] {
  const existing = state.reservations.find((reservation) => reservation.orderId === orderId)
  if (existing && existing.status !== 'failed') return []

  const missing = lines
    .map((line) => {
      const item = state.items.find((candidate) => candidate.sku === line.sku)
      return {
        sku: line.sku,
        requested: line.quantity,
        available: item?.available ?? 0,
      }
    })
    .filter((line) => {
      const item = state.items.find((candidate) => candidate.sku === line.sku)
      return !item || item.available < line.requested
    })

  if (missing.length > 0) {
    return [
      {
        type: 'StockReservationFailed',
        data: {
          orderId,
          customerId,
          lines,
          reason: missing.some((line) => !state.items.some((item) => item.sku === line.sku))
            ? 'unknown item'
            : 'not enough stock',
          missing,
        },
      },
    ]
  }

  return [{ type: 'StockReserved', data: { orderId, customerId, lines } }]
}

export function decideCommit(state: WarehouseState, orderId: string, customerId: string): NewEvent[] {
  const reservation = state.reservations.find((candidate) => candidate.orderId === orderId)
  if (!reservation || reservation.status !== 'reserved') return []
  return [{ type: 'StockCommitted', data: { orderId, customerId, lines: reservation.lines } }]
}

export function decideRelease(state: WarehouseState, orderId: string, customerId: string): NewEvent[] {
  const reservation = state.reservations.find((candidate) => candidate.orderId === orderId)
  if (!reservation || (reservation.status !== 'reserved' && reservation.status !== 'committed')) return []
  return [
    {
      type: 'StockReleased',
      data: { orderId, customerId, lines: reservation.lines, fromStatus: reservation.status },
    },
  ]
}
