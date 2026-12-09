import { useState, type FormEvent } from 'react'
import { money } from '../lib/format'
import type { Customer, OrderLine, WarehouseItem } from '../types'

interface Props {
  customers: Customer[]
  items: WarehouseItem[]
  onCreate: (customerId: string, lines: OrderLine[]) => Promise<void>
}

interface Row {
  sku: string
  quantity: string
}

export function OrderForm({ customers, items, onCreate }: Props) {
  const [customerId, setCustomerId] = useState('')
  const [rows, setRows] = useState<Row[]>([{ sku: '', quantity: '1' }])
  const [pending, setPending] = useState(false)

  const selectedCustomer = customers.some((customer) => customer.id === customerId)
    ? customerId
    : (customers[0]?.id ?? '')

  const catalogue = new Map(items.map((item) => [item.sku, item]))
  const resolved = rows.map((row) => {
    const item = catalogue.get(row.sku) ?? items[0]
    const quantity = Math.max(0, Math.round(Number(row.quantity)))
    return { item, quantity }
  })
  const lines: OrderLine[] = resolved
    .filter((line) => line.item && line.quantity > 0)
    .map((line) => ({
      sku: line.item!.sku,
      name: line.item!.name,
      quantity: line.quantity,
      unitPriceCents: line.item!.priceCents,
    }))
  const total = lines.reduce((sum, line) => sum + line.quantity * line.unitPriceCents, 0)

  function updateRow(index: number, patch: Partial<Row>) {
    setRows((current) => current.map((row, position) => (position === index ? { ...row, ...patch } : row)))
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!selectedCustomer || lines.length === 0) return

    setPending(true)
    try {
      await onCreate(selectedCustomer, lines)
      setRows([{ sku: '', quantity: '1' }])
    } finally {
      setPending(false)
    }
  }

  return (
    <form onSubmit={submit} autoComplete="off">
      <label>
        Customer
        <select
          value={selectedCustomer}
          onChange={(event) => setCustomerId(event.target.value)}
          disabled={customers.length === 0}
        >
          {customers.map((customer) => (
            <option key={customer.id} value={customer.id}>
              {customer.name}
            </option>
          ))}
        </select>
      </label>

      <div className="basket">
        {rows.map((row, index) => {
          const item = catalogue.get(row.sku) ?? items[0]
          return (
            <div className="basket__row" key={index}>
              <select
                value={item?.sku ?? ''}
                onChange={(event) => updateRow(index, { sku: event.target.value })}
                disabled={items.length === 0}
                aria-label="Item"
              >
                {items.map((option) => (
                  <option key={option.sku} value={option.sku}>
                    {option.sku} · {money(option.priceCents)} · {option.available} left
                  </option>
                ))}
              </select>
              <input
                type="number"
                min="1"
                step="1"
                value={row.quantity}
                onChange={(event) => updateRow(index, { quantity: event.target.value })}
                aria-label="Quantity"
              />
              <button
                type="button"
                className="button button--ghost"
                onClick={() => setRows((current) => current.filter((_, position) => position !== index))}
                disabled={rows.length === 1}
                aria-label="Remove line"
              >
                ✕
              </button>
            </div>
          )
        })}

        <button
          type="button"
          className="button button--ghost"
          onClick={() => setRows((current) => [...current, { sku: items[0]?.sku ?? '', quantity: '1' }])}
          disabled={items.length === 0}
        >
          + Add line
        </button>
      </div>

      <div className="row total-row">
        <span className="muted">Total</span>
        <span className="amount">{money(total)}</span>
      </div>

      <button type="submit" disabled={pending || customers.length === 0 || lines.length === 0}>
        {pending ? 'Creating…' : 'Create order'}
      </button>
    </form>
  )
}
