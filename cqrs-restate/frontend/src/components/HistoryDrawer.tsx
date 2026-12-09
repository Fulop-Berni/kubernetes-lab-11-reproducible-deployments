import { useEffect, useRef } from 'react'
import { clock, money, short } from '../lib/format'
import type { HistoryEvent, HistoryOrder } from '../types'

interface Props {
  orderId: string
  order: HistoryOrder | null
  events: HistoryEvent[]
  loading: boolean
  onClose: () => void
  onCopied: () => void
}

export function HistoryDrawer({ orderId, order, events, loading, onClose, onCopied }: Props) {
  const closeButton = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    document.body.classList.add('is-inspecting')
    closeButton.current?.focus()

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKeyDown)

    return () => {
      document.body.classList.remove('is-inspecting')
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [onClose])

  async function copy() {
    if (!order) return
    try {
      await navigator.clipboard.writeText(JSON.stringify({ order, events }, null, 2))
      onCopied()
    } catch {
      // Clipboard access can be denied; the JSON is still on screen.
    }
  }

  return (
    <div className="drawer">
      <div className="drawer__backdrop" onClick={onClose} />

      <aside className="drawer__panel" role="dialog" aria-modal="true" aria-label="Order history">
        <header className="drawer__head">
          <div>
            <span className="service-tag service-tag--history">order_history_db</span>
            <h2 className="drawer__title">
              {order ? `Order ${short(order.orderId)}` : `Order ${short(orderId)}`}
            </h2>
            <p className="muted">
              {order
                ? `${order.customerName ?? short(order.customerId)} · ${order.status} · ${money(order.totalCents)}`
                : loading
                  ? 'Loading projection…'
                  : 'not present in the view'}
            </p>
          </div>
          <div className="drawer__actions">
            <button type="button" className="button button--ghost" onClick={() => void copy()} disabled={!order}>
              Copy JSON
            </button>
            <button ref={closeButton} type="button" className="button button--ghost" onClick={onClose}>
              Close ✕
            </button>
          </div>
        </header>

        <div className="drawer__body">
          {!order ? (
            <p className="empty">
              {loading ? 'Waiting for the read model…' : 'This order has not reached the view yet.'}
            </p>
          ) : (
            <>
              <section className="json-block">
                <div className="json-block__head">
                  <span>Projected order</span>
                </div>
                <div className="drawer-fields">
                  <div className="row">
                    <span className="muted">Customer</span>
                    <span>{order.customerName ?? short(order.customerId)}</span>
                  </div>
                  <div className="row">
                    <span className="muted">Order status</span>
                    <span>{order.status}</span>
                  </div>
                  <div className="row">
                    <span className="muted">Credit</span>
                    <span>{order.creditStatus ?? 'pending'}</span>
                  </div>
                  <div className="row">
                    <span className="muted">Stock</span>
                    <span>{order.stockStatus ?? 'pending'}</span>
                  </div>
                  <div className="row">
                    <span className="muted">Invoice</span>
                    <span>
                      {order.invoiceNumber ? `${order.invoiceNumber} · ${order.invoiceStatus}` : 'not issued'}
                    </span>
                  </div>
                  <div className="row">
                    <span className="muted">Updated</span>
                    <span className="muted">{order.updatedAt ? clock(order.updatedAt) : '—'}</span>
                  </div>
                </div>

                <table className="line-items">
                  <thead>
                    <tr>
                      <th>Item</th>
                      <th>Qty</th>
                      <th>Unit</th>
                      <th>Line</th>
                    </tr>
                  </thead>
                  <tbody>
                    {order.items.map((line) => (
                      <tr key={line.sku}>
                        <td>
                          <code>{line.sku}</code>
                          <div className="muted">{line.name}</div>
                        </td>
                        <td>{line.quantity}</td>
                        <td className="amount">{money(line.unitPriceCents)}</td>
                        <td className="amount">{money(line.quantity * line.unitPriceCents)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>

              <section className="json-block">
                <div className="json-block__head">
                  <span>Timeline · merged from four services</span>
                </div>
                <ol className="timeline">
                  {events.map((event) => (
                    <li key={event.eventId} className="timeline__item">
                      <span className={`service-tag service-tag--${event.topic}`}>{event.topic}</span>
                      <div className="timeline__body">
                        <div className="timeline__summary">{event.summary}</div>
                        <div className="muted">
                          {event.type} · {clock(event.occurredAt)}
                        </div>
                      </div>
                    </li>
                  ))}
                </ol>
              </section>

              <details className="json-block">
                <summary className="json-block__head">Raw events</summary>
                <pre>{JSON.stringify(events, null, 2)}</pre>
              </details>
            </>
          )}
        </div>
      </aside>
    </div>
  )
}
