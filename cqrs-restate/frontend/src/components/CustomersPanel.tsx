import { money, short } from '../lib/format'
import type { Customer } from '../types'

interface Props {
  customers: Customer[]
}

const dotFor = (status: string) =>
  status === 'failed' ? 'danger' : status === 'captured' ? 'ok' : 'warn'

export function CustomersPanel({ customers }: Props) {
  return (
    <section className="panel">
      <div className="panel__head">
        <h2>Customers · write side</h2>
        <span className="service-tag service-tag--customer">customers_db</span>
      </div>

      <div className="cards">
        {customers.length === 0 && <p className="empty">Waiting for customers…</p>}

        {customers.map((customer) => {
          const limit = customer.creditLimitCents || 1
          const captured = Math.round((customer.capturedCents / limit) * 100)
          const reserved = Math.round((customer.reservedCents / limit) * 100)

          return (
            <article key={customer.id} className="card">
              <header>
                <h3>{customer.name}</h3>
                <span className="muted">{money(customer.creditLimitCents)} limit</span>
              </header>

              <div className="meter" title="captured + reserved of the credit limit">
                <i className="meter__captured" style={{ width: `${Math.min(captured, 100)}%` }} />
                <i
                  className="meter__reserved"
                  style={{ width: `${Math.min(captured + reserved, 100 - Math.min(captured, 100))}%` }}
                />
              </div>

              <div className="rows">
                <div className="row">
                  <span className="muted">available</span>
                  <span className="amount">{money(customer.availableCents)}</span>
                </div>
                <div className="row">
                  <span className="muted">reserved</span>
                  <span>{money(customer.reservedCents)}</span>
                </div>
                <div className="row">
                  <span className="muted">captured</span>
                  <span>{money(customer.capturedCents)}</span>
                </div>
              </div>

              {customer.reservations.length > 0 && (
                <ul className="reservations">
                  {customer.reservations.map((reservation) => (
                    <li key={reservation.orderId}>
                      <span className={`dot dot--${dotFor(reservation.status)}`} />
                      <code>{short(reservation.orderId)}</code>
                      <span className="muted">
                        {reservation.status}
                        {reservation.reason ? ` · ${reservation.reason}` : ''}
                      </span>
                      <span className="amount">{money(reservation.amountCents)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </article>
          )
        })}
      </div>
    </section>
  )
}
