import { useCallback, useEffect, useRef, useState } from 'react'
import useSWR, { useSWRConfig } from 'swr'
import {
  CUSTOMERS_KEY,
  HISTORY_ITEMS_KEY,
  HISTORY_STATS_KEY,
  INVOICES_KEY,
  ORDERS_KEY,
  WAREHOUSE_ITEMS_KEY,
  createItem,
  createOrder,
  decideOrder,
  historyOrderUrl,
  historyOrdersUrl,
  payInvoice,
  receiveStock,
  rebuildView,
} from './api'
import { CustomersPanel } from './components/CustomersPanel'
import { HistoryDrawer } from './components/HistoryDrawer'
import { HistoryPanel } from './components/HistoryPanel'
import { InvoicesPanel } from './components/InvoicesPanel'
import { ItemsPanel } from './components/ItemsPanel'
import { OrderForm } from './components/OrderForm'
import { OrdersPanel } from './components/OrdersPanel'
import { Stats } from './components/Stats'
import type {
  Customer,
  HistoryEvent,
  HistoryFilters,
  HistoryItem,
  HistoryOrder,
  HistoryStats,
  Invoice,
  Order,
  OrderLine,
  WarehouseItem,
} from './types'

const emptyFilters: HistoryFilters = { customerId: '', status: '', q: '' }

function readInspect(): string | null {
  return new URLSearchParams(window.location.search).get('inspect')
}

export default function App() {
  const [filters, setFilters] = useState<HistoryFilters>(emptyFilters)
  const [inspectId, setInspectId] = useState<string | null>(readInspect)
  const [rebuilding, setRebuilding] = useState(false)
  const [toast, setToast] = useState<{ message: string; kind: 'ok' | 'error' } | null>(null)
  const toastTimer = useRef<number | undefined>(undefined)

  const notify = useCallback((message: string, kind: 'ok' | 'error' = 'ok') => {
    setToast({ message, kind })
    window.clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => setToast(null), 3500)
  }, [])

  const { mutate } = useSWRConfig()
  const refreshAll = useCallback(() => mutate(() => true), [mutate])

  const { data: historyData } = useSWR<{ orders: HistoryOrder[]; total: number }>(
    historyOrdersUrl(filters),
  )
  const { data: stats } = useSWR<HistoryStats>(HISTORY_STATS_KEY)
  const { data: ordersData } = useSWR<{ orders: Order[] }>(ORDERS_KEY)
  const { data: customersData } = useSWR<{ customers: Customer[] }>(CUSTOMERS_KEY)
  const { data: catalogueData } = useSWR<{ items: WarehouseItem[] }>(WAREHOUSE_ITEMS_KEY)
  const { data: itemsData } = useSWR<{ items: HistoryItem[] }>(HISTORY_ITEMS_KEY)
  const { data: invoicesData } = useSWR<{ invoices: Invoice[] }>(INVOICES_KEY)
  const {
    data: detail,
    isLoading: detailLoading,
    error: detailError,
  } = useSWR<{ order: HistoryOrder; events: HistoryEvent[] }>(
    inspectId ? historyOrderUrl(inspectId) : null,
  )

  const orders = ordersData?.orders ?? []
  const customers = customersData?.customers ?? []
  const catalogue = catalogueData?.items ?? []
  const items = itemsData?.items ?? []
  const invoices = invoicesData?.invoices ?? []

  const openInspect = (orderId: string) => {
    setInspectId(orderId)
    window.history.replaceState(null, '', `?inspect=${orderId}`)
  }

  const closeInspect = () => {
    setInspectId(null)
    window.history.replaceState(null, '', window.location.pathname)
  }

  useEffect(() => {
    const onPopState = () => setInspectId(readInspect())
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  const handleCreate = async (customerId: string, lines: OrderLine[]) => {
    try {
      await createOrder(customerId, lines)
      notify('Order issued — warehouse, invoice and history will react on their own')
      await refreshAll()
    } catch (error) {
      notify(`Could not create the order: ${String(error)}`, 'error')
    }
  }

  const handleDecide = async (id: string, action: 'approve' | 'reject') => {
    try {
      await decideOrder(id, action)
      notify(`Order ${action === 'approve' ? 'approved' : 'rejected'}`)
      await refreshAll()
    } catch (error) {
      notify(`Could not ${action} the order: ${String(error)}`, 'error')
    }
  }

  const handleAddItem = async (item: {
    sku: string
    name: string
    priceCents: number
    quantity: number
  }) => {
    try {
      await createItem(item)
      notify(`Item ${item.sku} added`)
      await refreshAll()
    } catch (error) {
      notify(`Could not add the item: ${String(error)}`, 'error')
    }
  }

  const handleReceive = async (sku: string, quantity: number) => {
    try {
      await receiveStock(sku, quantity)
      notify(`Received ${quantity} × ${sku}`)
      await refreshAll()
    } catch (error) {
      notify(`Could not receive stock: ${String(error)}`, 'error')
    }
  }

  const handlePay = async (id: string) => {
    try {
      await payInvoice(id)
      notify('Invoice paid')
      await refreshAll()
    } catch (error) {
      notify(`Could not pay the invoice: ${String(error)}`, 'error')
    }
  }

  const handleRebuild = async () => {
    setRebuilding(true)
    try {
      await rebuildView()
      notify('View rebuilt from the four event stores')
      await refreshAll()
    } catch (error) {
      notify(`Rebuild failed: ${String(error)}`, 'error')
    } finally {
      setRebuilding(false)
    }
  }

  return (
    <div className="app">
      <main className="layout">
        <section className="panel panel--command">
          <h2>Issue an order</h2>
          <OrderForm customers={customers} items={catalogue} onCreate={handleCreate} />
          <p className="hint">
            The Order Service appends <code>OrderCreated</code>. Warehouse reserves stock, the
            customer reserves credit, and the history service projects all of it.
          </p>
          <Stats stats={stats ?? null} />

          <ItemsPanel items={items} onAdd={handleAddItem} onReceive={handleReceive} />
        </section>

        <div className="stack">
          <HistoryPanel
            orders={historyData?.orders ?? []}
            total={historyData?.total ?? 0}
            filters={filters}
            customers={customers}
            stats={stats ?? null}
            rebuilding={rebuilding}
            onChange={setFilters}
            onInspect={openInspect}
            onRebuild={() => void handleRebuild()}
          />

          <OrdersPanel
            orders={orders}
            customers={customers}
            onInspect={openInspect}
            onDecide={handleDecide}
          />

          <CustomersPanel customers={customers} />

          <InvoicesPanel invoices={invoices} onPay={handlePay} />
        </div>
      </main>

      {inspectId && (
        <HistoryDrawer
          orderId={inspectId}
          order={detail?.order ?? null}
          events={detail?.events ?? []}
          loading={detailLoading && !detailError}
          onClose={closeInspect}
          onCopied={() => notify('JSON copied to the clipboard')}
        />
      )}

      {toast && (
        <div className={`toast toast--${toast.kind} is-visible`} role="status">
          {toast.message}
        </div>
      )}
    </div>
  )
}
