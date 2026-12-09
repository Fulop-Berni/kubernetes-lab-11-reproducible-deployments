export type Service = 'order' | 'customer' | 'warehouse' | 'invoice'

export interface OrderLine {
  sku: string
  name: string
  quantity: number
  unitPriceCents: number
}

/* ---- write side --------------------------------------------------------- */

export interface Order {
  id: string
  customerId: string
  totalCents: number
  lines: OrderLine[]
  status: 'CREATED' | 'APPROVED' | 'REJECTED'
  reason?: string
  version: number
  createdAt: string
  updatedAt: string
}

export interface Reservation {
  orderId: string
  amountCents: number
  status: 'reserved' | 'captured' | 'released' | 'failed'
  reason?: string
}

export interface Customer {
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

export interface WarehouseItem {
  sku: string
  name: string
  priceCents: number
  available: number
  reserved: number
}

export interface Invoice {
  id: string
  orderId: string
  customerId: string
  number: string
  amountCents: number
  status: 'ISSUED' | 'PAID' | 'REVOKED'
  issuedAt: string
  paidAt: string | null
  revokedAt?: string | null
  revokeReason?: string
  version: number
  updatedAt: string
}

/* ---- read side ---------------------------------------------------------- */

export interface HistoryItem {
  sku: string
  name: string | null
  priceCents: number | null
  available: number
  reserved: number
}

export interface HistoryOrder {
  orderId: string
  customerId: string
  customerName: string | null
  status: string
  totalCents: number
  itemCount: number
  creditStatus: string | null
  stockStatus: string | null
  invoiceId: string | null
  invoiceNumber: string | null
  invoiceStatus: string | null
  items: OrderLine[]
  createdAt: string | null
  updatedAt: string | null
}

export interface HistoryEvent {
  eventId: string
  orderId: string
  topic: string
  type: string
  occurredAt: string
  summary: string
  payload: Record<string, unknown>
}

export interface HistoryStats {
  orders: number
  events: number
  gmvCents: number
  lastProjectedAt: string | null
}

export interface HistoryFilters {
  customerId: string
  status: string
  q: string
}
