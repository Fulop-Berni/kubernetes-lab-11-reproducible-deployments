/** Every read goes through SWR; this is the only place that knows the URLs. */

import type { HistoryFilters, OrderLine } from './types'

export const POLL_INTERVAL = 2000

export const ORDERS_KEY = '/api/order/orders'
export const CUSTOMERS_KEY = '/api/customer/customers'
export const WAREHOUSE_ITEMS_KEY = '/api/warehouse/items'
export const INVOICES_KEY = '/api/invoice/invoices'
export const HISTORY_ITEMS_KEY = '/api/history/items'
export const HISTORY_STATS_KEY = '/api/history/stats'

/** Lists are plain URLs, so the SWR key is the request itself. */
export function historyOrdersUrl(filters: HistoryFilters): string {
  const params = new URLSearchParams()
  if (filters.customerId) params.set('customerId', filters.customerId)
  if (filters.status) params.set('status', filters.status)
  if (filters.q.trim()) params.set('q', filters.q.trim())
  const query = params.toString()
  return query ? `/api/history/orders?${query}` : '/api/history/orders'
}

export const historyOrderUrl = (orderId: string) => `/api/history/orders/${orderId}`

export async function fetcher<T>(url: string): Promise<T> {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`${url} -> ${res.status}`)
  return (await res.json()) as T
}

async function post(url: string, body?: unknown) {
  const res = await fetch(url, {
    method: 'POST',
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

  if (!res.ok) {
    const payload = (await res.json().catch(() => null)) as { error?: string } | null
    throw new Error(payload?.error ?? `HTTP ${res.status}`)
  }
  return res.json().catch(() => null)
}

export const createOrder = (customerId: string, lines: OrderLine[]) =>
  post('/api/order/orders', { customerId, lines })

export const decideOrder = (id: string, action: 'approve' | 'reject') =>
  post(`/api/order/orders/${id}/${action}`)

export const createItem = (item: {
  sku: string
  name: string
  priceCents: number
  quantity: number
}) => post('/api/warehouse/items', item)

export const receiveStock = (sku: string, quantity: number) =>
  post(`/api/warehouse/items/${encodeURIComponent(sku)}/stock`, { quantity })

export const payInvoice = (id: string) => post(`/api/invoice/invoices/${id}/pay`)

export const rebuildView = () => post('/api/history/rebuild')
