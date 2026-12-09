import { ago, money, short } from '../lib/format'
import type { Customer, HistoryFilters, HistoryOrder, HistoryStats } from '../types'

interface Props {
  orders: HistoryOrder[]
  total: number
  filters: HistoryFilters
  customers: Customer[]
  stats: HistoryStats | null
  rebuilding: boolean
  onChange: (filters: HistoryFilters) => void
  onInspect: (orderId: string) => void
  onRebuild: () => void
}

const chipClass = (value: string | null) => {
  switch (value) {
    case 'captured':
    case 'committed':
    case 'paid':
    case 'APPROVED':
      return 'chip--ok'
    case 'failed':
    case 'revoked':
    case 'REJECTED':
      return 'chip--danger'
    case 'reserved':
    case 'issued':
      return 'chip--warn'
    default:
      return 'chip--muted'
  }
}

export function HistoryPanel({
  orders,
  total,
  filters,
  customers,
  stats,
  rebuilding,
  onChange,
  onInspect,
  onRebuild,
}: Props) {
  return (
    <section className="panel panel--wide">
      <div className="panel__head">
        <h2>Order history · one query, four services</h2>
        <span className="service-tag service-tag--history">order_history_db</span>
      </div>

      <div className="history-bar">
        <div className="filters">
          <select
            value={filters.customerId}
            onChange={(event) => onChange({ ...filters, customerId: event.target.value })}
            aria-label="Filter by customer"
          >
            <option value="">All customers</option>
            {customers.map((customer) => (
              <option key={customer.id} value={customer.id}>
                {customer.name}
              </option>
            ))}
          </select>

          <select
            value={filters.status}
            onChange={(event) => onChange({ ...filters, status: event.target.value })}
            aria-label="Filter by status"
          >
            <option value="">Any status</option>
            <option value="CREATED">Created</option>
            <option value="APPROVED">Approved</option>
            <option value="REJECTED">Rejected</option>
          </select>

          <input
            type="search"
            value={filters.q}
            placeholder="Search order, invoice or customer"
            onChange={(event) => onChange({ ...filters, q: event.target.value })}
          />
        </div>

        <div className="history-bar__meta">
          <span className="muted">
            {total} order{total === 1 ? '' : 's'} · view updated {ago(stats?.lastProjectedAt ?? null)}
          </span>
          <button type="button" className="button button--ghost" onClick={onRebuild} disabled={rebuilding}>
            {rebuilding ? 'Rebuilding…' : 'Rebuild view'}
          </button>
        </div>
      </div>

      <div className="cards">
        {orders.length === 0 && (
          <p className="empty">
            No orders in the view yet. Create one on the left; the four services project it here.
          </p>
        )}

        {orders.map((order) => (
          <article
            key={order.orderId}
            className="card card--clickable"
            role="button"
            tabIndex={0}
            aria-label={`Open order ${short(order.orderId)}`}
            onClick={() => onInspect(order.orderId)}
            onKeyDown={(event) => {
              if (event.target !== event.currentTarget) return
              if (event.key !== 'Enter' && event.key !== ' ') return
              event.preventDefault()
              onInspect(order.orderId)
            }}
          >
            <header>
              <code title={order.orderId}>{short(order.orderId)}</code>
              <span className="card__meta">
                <span className="chip">details</span>
                <span className={`badge badge--${order.status.toLowerCase()}`}>{order.status}</span>
              </span>
            </header>

            <div className="rows">
              <div className="row">
                <span className="muted">Customer</span>
                <span>{order.customerName ?? short(order.customerId)}</span>
              </div>
              <div className="row">
                <span className="muted">Basket</span>
                <span>
                  {order.itemCount} line{order.itemCount === 1 ? '' : 's'} ·{' '}
                  <span className="amount">{money(order.totalCents)}</span>
                </span>
              </div>
            </div>

            <div className="chips">
              <span className={`chip ${chipClass(order.status)}`}>order {order.status.toLowerCase()}</span>
              <span className={`chip ${chipClass(order.creditStatus)}`}>
                credit {order.creditStatus ?? 'pending'}
              </span>
              <span className={`chip ${chipClass(order.stockStatus)}`}>
                stock {order.stockStatus ?? 'pending'}
              </span>
              <span className={`chip ${chipClass(order.invoiceStatus)}`}>
                {order.invoiceNumber ? `${order.invoiceNumber} ${order.invoiceStatus}` : 'no invoice yet'}
              </span>
            </div>
          </article>
        ))}
      </div>
    </section>
  )
}
