import { useState, type FormEvent } from 'react'
import { money } from '../lib/format'
import type { HistoryItem } from '../types'

interface Props {
  items: HistoryItem[]
  onAdd: (item: { sku: string; name: string; priceCents: number; quantity: number }) => Promise<void>
  onReceive: (sku: string, quantity: number) => Promise<void>
}

export function ItemsPanel({ items, onAdd, onReceive }: Props) {
  const [sku, setSku] = useState('')
  const [name, setName] = useState('')
  const [price, setPrice] = useState('9.99')
  const [quantity, setQuantity] = useState('10')

  const [receiveSku, setReceiveSku] = useState('')
  const [receiveQuantity, setReceiveQuantity] = useState('5')

  async function add(event: FormEvent) {
    event.preventDefault()
    const priceCents = Math.round(Number(price) * 100)
    const stock = Math.round(Number(quantity))
    if (!sku.trim() || !name.trim() || !Number.isFinite(priceCents) || stock < 0) return

    await onAdd({ sku: sku.trim(), name: name.trim(), priceCents, quantity: stock })
    setSku('')
    setName('')
  }

  async function receive(event: FormEvent) {
    event.preventDefault()
    const amount = Math.round(Number(receiveQuantity))
    if (!receiveSku || !Number.isFinite(amount) || amount <= 0) return
    await onReceive(receiveSku, amount)
  }

  const selected = items.some((item) => item.sku === receiveSku) ? receiveSku : (items[0]?.sku ?? '')

  return (
    <section className="panel">
      <div className="panel__head">
        <h2>Items</h2>
        <span className="service-tag service-tag--warehouse">items_view</span>
      </div>

      <div className="cards">
        {items.length === 0 && <p className="empty">Waiting for the warehouse projection…</p>}

        {items.map((item) => (
          <div className="item-row" key={item.sku}>
            <div>
              <code>{item.sku}</code>
              <div className="muted">{item.name}</div>
            </div>
            <div className="item-row__numbers">
              <span className="amount">{money(item.priceCents ?? 0)}</span>
              <span className="muted">
                {item.available} available · {item.reserved} reserved
              </span>
            </div>
          </div>
        ))}
      </div>

      <form onSubmit={add} className="compact-form">
        <label>
          New item
          <input value={sku} onChange={(event) => setSku(event.target.value)} placeholder="SKU" />
        </label>
        <input value={name} onChange={(event) => setName(event.target.value)} placeholder="Name" />
        <div className="form-row">
          <input
            type="number"
            min="0"
            step="0.01"
            value={price}
            onChange={(event) => setPrice(event.target.value)}
            aria-label="Price"
          />
          <input
            type="number"
            min="0"
            step="1"
            value={quantity}
            onChange={(event) => setQuantity(event.target.value)}
            aria-label="Initial stock"
          />
          <button type="submit" className="button">
            Add
          </button>
        </div>
      </form>

      <form onSubmit={receive} className="compact-form">
        <div className="form-row">
          <select
            value={selected}
            onChange={(event) => setReceiveSku(event.target.value)}
            disabled={items.length === 0}
            aria-label="Item to restock"
          >
            {items.map((item) => (
              <option key={item.sku} value={item.sku}>
                {item.sku}
              </option>
            ))}
          </select>
          <input
            type="number"
            min="1"
            step="1"
            value={receiveQuantity}
            onChange={(event) => setReceiveQuantity(event.target.value)}
            aria-label="Quantity to receive"
          />
          <button type="submit" className="button" disabled={items.length === 0}>
            Receive
          </button>
        </div>
      </form>
    </section>
  )
}
