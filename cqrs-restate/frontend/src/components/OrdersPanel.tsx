import { useState, type KeyboardEvent, type MouseEvent } from 'react'
import { clock, money, short } from '../lib/format'
import type { Customer, Order, Reservation } from '../types'

interface Props {
  orders: Order[]
  customers: Customer[]
  onInspect: (orderId: string) => void
  onDecide: (id: string, action: 'approve' | 'reject') => Promise<void>
}

export function OrdersPanel({ orders, customers, onInspect, onDecide }: Props) {
  const [busy, setBusy] = useState<string | null>(null)

  const credit = new Map<string, Reservation>()
  for (const customer of customers) {
    for (const reservation of customer.reservations) credit.set(reservation.orderId, reservation)
  }
  const names = new Map(customers.map((customer) => [customer.id, customer.name]))

  async function decide(id: string, action: 'approve' | 'reject') {
    setBusy(id)
    try {
      await onDecide(id, action)
    } finally {
      setBusy(null)
    }
  }

  const stop = (handler: () => void) => (event: MouseEvent) => {
    event.stopPropagation()
    handler()
  }

  const activate = (id: string) => (event: KeyboardEvent) => {
    if (event.target !== event.currentTarget) return
    if (event.key !== 'Enter' && event.key !== ' ') return
    event.preventDefault()
    onInspect(id)
  }

  return (
    <section className="panel">
      <div className="panel__head">
        <h2>Orders · write side</h2>
        <span className="service-tag service-tag--order">orders_db</span>
      </div>

      <div className="cards">
        {orders.length === 0 && <p className="empty">No orders yet. Issue one on the left.</p>}

        {orders.map((order) => {
          const reservation = credit.get(order.id)

          return (
            <article
              key={order.id}
              className="card card--clickable"
              role="button"
              tabIndex={0}
              aria-label={`Open order ${short(order.id)} in the history view`}
              onClick={() => onInspect(order.id)}
              onKeyDown={activate(order.id)}
            >
              <header>
                <code title={order.id}>{short(order.id)}</code>
                <span className="card__meta">
                  <span className="chip">history</span>
                  <span className={`badge badge--${order.status.toLowerCase()}`}>{order.status}</span>
                </span>
              </header>

              <div className="rows">
                <div className="row">
                  <span className="muted">{names.get(order.customerId) ?? short(order.customerId)}</span>
                  <span className="amount">{money(order.totalCents)}</span>
                </div>
                <div className="row">
                  <span className="muted">{order.lines.length} lines</span>
                  <span className="muted">{clock(order.updatedAt)}</span>
                </div>
                <div className="row">
                  <span className="muted">Credit</span>
                  {reservation ? (
                    <span className={`credit credit--${reservation.status}`}>
                      {reservation.status}
                      {reservation.reason ? ` · ${reservation.reason}` : ''}
                    </span>
                  ) : (
                    <span className="credit credit--pending">awaiting customer service…</span>
                  )}
                </div>
                {order.reason && (
                  <div className="row">
                    <span className="muted">Reason</span>
                    <span className="credit credit--failed">{order.reason}</span>
                  </div>
                )}
              </div>

              {order.status === 'CREATED' && (
                <footer className="card__actions">
                  <button
                    type="button"
                    className="button button--ok"
                    disabled={busy === order.id}
                    onClick={stop(() => void decide(order.id, 'approve'))}
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    className="button button--danger"
                    disabled={busy === order.id}
                    onClick={stop(() => void decide(order.id, 'reject'))}
                  >
                    Reject
                  </button>
                </footer>
              )}
            </article>
          )
        })}
      </div>
    </section>
  )
}
