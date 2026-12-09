import { clock, money, short } from '../lib/format'
import type { Invoice } from '../types'

interface Props {
  invoices: Invoice[]
  onPay: (id: string) => Promise<void>
}

export function InvoicesPanel({ invoices, onPay }: Props) {
  return (
    <section className="panel panel--wide">
      <div className="panel__head">
        <h2>Invoices</h2>
        <span className="service-tag service-tag--invoice">invoices_db</span>
      </div>

      <div className="cards cards--grid">
        {invoices.length === 0 && (
          <p className="empty">No invoices yet. Approve an order and the invoice service issues one.</p>
        )}

        {invoices.map((invoice) => {
          const badgeClass =
            invoice.status === 'PAID'
              ? 'approved'
              : invoice.status === 'REVOKED'
                ? 'rejected'
                : 'created'
          return (
            <article className="card" key={invoice.id}>
              <header>
                <code>{invoice.number}</code>
                <span className={`badge badge--${badgeClass}`}>{invoice.status}</span>
              </header>

              <div className="rows">
                <div className="row">
                  <span className="muted">Order</span>
                  <code>{short(invoice.orderId)}</code>
                </div>
                <div className="row">
                  <span className="muted">Amount</span>
                  <span className="amount">{money(invoice.amountCents)}</span>
                </div>
                <div className="row">
                  <span className="muted">Issued</span>
                  <span className="muted">{clock(invoice.issuedAt)}</span>
                </div>
                {invoice.revokeReason && (
                  <div className="row">
                    <span className="muted">Reason</span>
                    <span>{invoice.revokeReason}</span>
                  </div>
                )}
              </div>

              {invoice.status === 'ISSUED' && (
                <footer className="card__actions">
                  <button type="button" className="button button--ok" onClick={() => void onPay(invoice.id)}>
                    Pay invoice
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
