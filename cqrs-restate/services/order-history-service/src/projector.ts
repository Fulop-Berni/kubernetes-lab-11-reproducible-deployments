/**
 * Domain events -> view rows.
 *
 * The projectors are unchanged from the Kafka version: every handler is an
 * idempotent upsert keyed by `order_id`, a topic only writes the fields it owns,
 * and the timeline insert is keyed by `event_id`.
 *
 * What changed is the *trigger*: a projector runs inside the `record` handler of
 * the `HistoryFeed` object, called one-way by whichever service appended the
 * event. Restate retries that call until it succeeds, and the object key (the
 * order id) makes the projections for one order run in arrival order.
 */
import { sql, type Kysely, type Transaction } from 'kysely'
import type { Database } from '../../../shared/db.ts'
import { entityId, type DomainEvent, type OrderLine } from '../../../shared/types.ts'

const money = (cents: number) => `€${(cents / 100).toFixed(2)}`

function linesFrom(value: unknown): OrderLine[] {
  if (!Array.isArray(value)) return []
  return value.map((entry) => {
    const line = entry as Partial<OrderLine>
    return {
      sku: String(line.sku ?? ''),
      name: String(line.name ?? line.sku ?? ''),
      quantity: Number(line.quantity ?? 0),
      unitPriceCents: Number(line.unitPriceCents ?? 0),
    }
  })
}

function reservationLinesFrom(value: unknown): { sku: string; quantity: number }[] {
  if (!Array.isArray(value)) return []
  return value.map((entry) => {
    const line = entry as { sku?: string; quantity?: number }
    return { sku: String(line.sku ?? ''), quantity: Number(line.quantity ?? 0) }
  })
}

const at = (event: DomainEvent) => new Date(event.occurredAt)

async function ensureOrder(tx: Transaction<Database>, orderId: string, customerId: string): Promise<void> {
  await tx
    .insertInto('order_history')
    .values({
      order_id: orderId,
      customer_id: customerId,
      status: 'UNKNOWN',
      total_cents: 0,
      item_count: 0,
      items: JSON.stringify([]),
    })
    .onConflict((oc) => oc.column('order_id').doNothing())
    .execute()
}

/** The columns the projectors own; keeps `set` honest without a cast. */
interface OrderPatch {
  status?: string
  credit_status?: string
  stock_status?: string
  invoice_id?: string
  invoice_number?: string
  invoice_status?: string
}

/** Update the fields an event owns, without letting a late event move time backwards. */
async function touchOrder(
  tx: Transaction<Database>,
  orderId: string,
  occurredAt: Date,
  patch: OrderPatch,
): Promise<void> {
  await tx
    .updateTable('order_history')
    .set({
      ...patch,
      projected_at: new Date(),
      updated_at: sql`greatest(coalesce(order_history.updated_at, ${occurredAt}), ${occurredAt})`,
    })
    .where('order_id', '=', orderId)
    .execute()
}

async function addTimeline(tx: Transaction<Database>, event: DomainEvent, orderId: string, summary: string) {
  await tx
    .insertInto('order_history_events')
    .values({
      event_id: event.eventId,
      order_id: orderId,
      topic: event.streamType,
      type: event.type,
      occurred_at: at(event),
      summary,
      payload: JSON.stringify(event.data),
    })
    .onConflict((oc) => oc.column('event_id').doNothing())
    .execute()
}

/* ---- orders -------------------------------------------------------------- */

async function projectOrderEvent(tx: Transaction<Database>, event: DomainEvent): Promise<void> {
  const data = event.data as {
    orderId?: string
    customerId?: string
    totalCents?: number
    lines?: unknown
  }
  const orderId = data.orderId
  if (!orderId) return

  switch (event.type) {
    case 'OrderCreated': {
      if (!data.customerId) return
      const customerId = data.customerId
      const lines = linesFrom(data.lines)
      const totalCents = Number(data.totalCents ?? 0)
      const occurredAt = at(event)

      await tx
        .insertInto('order_history')
        .values({
          order_id: orderId,
          customer_id: customerId,
          status: 'CREATED',
          total_cents: totalCents,
          item_count: lines.length,
          items: JSON.stringify(lines),
          created_at: occurredAt,
          updated_at: occurredAt,
        })
        .onConflict((oc) =>
          oc.column('order_id').doUpdateSet({
            customer_id: customerId,
            status: 'CREATED',
            total_cents: totalCents,
            item_count: lines.length,
            items: JSON.stringify(lines),
            created_at: sql`coalesce(order_history.created_at, ${occurredAt})`,
            updated_at: sql`greatest(coalesce(order_history.updated_at, ${occurredAt}), ${occurredAt})`,
            projected_at: new Date(),
          }),
        )
        .execute()

      // The customer may or may not have been projected already.
      await tx
        .updateTable('order_history')
        .set({
          customer_name: sql<string | null>`(select name from customers_view where customer_id = ${customerId})`,
        })
        .where('order_id', '=', orderId)
        .execute()

      await addTimeline(
        tx,
        event,
        orderId,
        `Order created · ${lines.length} line${lines.length === 1 ? '' : 's'} · ${money(totalCents)}`,
      )
      return
    }

    case 'OrderApproved':
    case 'OrderRejected': {
      const customerId = data.customerId ?? ''
      if (!customerId) return
      await ensureOrder(tx, orderId, customerId)
      const status = event.type === 'OrderApproved' ? 'APPROVED' : 'REJECTED'
      await touchOrder(tx, orderId, at(event), { status })
      const reason =
        event.type === 'OrderRejected' && (data as { reason?: string }).reason
          ? ` · ${String((data as { reason?: string }).reason)}`
          : ''
      await addTimeline(tx, event, orderId, `Order ${status.toLowerCase()}${reason}`)
      return
    }
  }
}

/* ---- customers ----------------------------------------------------------- */

const CREDIT_STATUS: Record<string, string> = {
  CreditReserved: 'reserved',
  CreditCaptured: 'captured',
  CreditReleased: 'released',
  CreditReservationFailed: 'failed',
  CreditCaptureFailed: 'failed',
}

async function projectCustomerEvent(tx: Transaction<Database>, event: DomainEvent): Promise<void> {
  const customerId = entityId(event.stream)
  const data = event.data as {
    name?: string
    creditLimitCents?: number
    orderId?: string
    amountCents?: number
    reason?: string
  }

  if (event.type === 'CustomerRegistered') {
    const name = String(data.name ?? customerId)
    const creditLimitCents = Number(data.creditLimitCents ?? 0)

    await tx
      .insertInto('customers_view')
      .values({ customer_id: customerId, name, credit_limit_cents: creditLimitCents })
      .onConflict((oc) =>
        oc.column('customer_id').doUpdateSet({ name, credit_limit_cents: creditLimitCents, updated_at: new Date() }),
      )
      .execute()

    await tx
      .updateTable('order_history')
      .set({ customer_name: name })
      .where('customer_id', '=', customerId)
      .execute()
    return
  }

  const orderId = data.orderId
  const creditStatus = CREDIT_STATUS[event.type]
  if (!orderId || !creditStatus) return

  await ensureOrder(tx, orderId, customerId)
  await touchOrder(tx, orderId, at(event), { credit_status: creditStatus })

  const amount = money(Number(data.amountCents ?? 0))
  const summary =
    event.type === 'CreditReservationFailed'
      ? `Credit failed · ${amount} · ${String(data.reason ?? 'not enough credit')}`
      : event.type === 'CreditCaptureFailed'
        ? `Credit capture failed · ${amount} · ${String(data.reason ?? 'no active credit reservation')}`
        : `${creditStatus[0]!.toUpperCase()}${creditStatus.slice(1)} credit · ${amount}`

  await addTimeline(tx, event, orderId, summary)
}

/* ---- warehouse ----------------------------------------------------------- */

const STOCK_STATUS: Record<string, string> = {
  StockReserved: 'reserved',
  StockCommitted: 'committed',
  StockReleased: 'released',
  StockReservationFailed: 'failed',
}

async function projectWarehouseEvent(tx: Transaction<Database>, event: DomainEvent): Promise<void> {
  const data = event.data as {
    sku?: string
    name?: string
    priceCents?: number
    quantity?: number
    orderId?: string
    customerId?: string
    lines?: unknown
    reason?: string
    fromStatus?: string
  }

  if (event.type === 'ItemCreated') {
    const sku = String(data.sku ?? '')
    if (!sku) return
    await tx
      .insertInto('items_view')
      .values({
        sku,
        name: String(data.name ?? sku),
        price_cents: Number(data.priceCents ?? 0),
        available: Number(data.quantity ?? 0),
        reserved: 0,
      })
      .onConflict((oc) =>
        oc.column('sku').doUpdateSet({
          name: String(data.name ?? sku),
          price_cents: Number(data.priceCents ?? 0),
          updated_at: new Date(),
        }),
      )
      .execute()
    return
  }

  if (event.type === 'StockReceived') {
    const sku = String(data.sku ?? '')
    if (!sku) return
    await tx
      .updateTable('items_view')
      .set({
        available: sql`items_view.available + ${Number(data.quantity ?? 0)}`,
        updated_at: new Date(),
      })
      .where('sku', '=', sku)
      .execute()
    return
  }

  const orderId = data.orderId
  const customerId = data.customerId
  const stockStatus = STOCK_STATUS[event.type]
  if (!orderId || !customerId || !stockStatus) return

  const lines = reservationLinesFrom(data.lines)
  await ensureOrder(tx, orderId, customerId)

  for (const line of lines) {
    if (event.type === 'StockReserved') {
      await tx
        .updateTable('items_view')
        .set({
          available: sql`greatest(items_view.available - ${line.quantity}, 0)`,
          reserved: sql`items_view.reserved + ${line.quantity}`,
          updated_at: new Date(),
        })
        .where('sku', '=', line.sku)
        .execute()
    } else if (event.type === 'StockCommitted') {
      await tx
        .updateTable('items_view')
        .set({
          reserved: sql`greatest(items_view.reserved - ${line.quantity}, 0)`,
          updated_at: new Date(),
        })
        .where('sku', '=', line.sku)
        .execute()
    } else if (event.type === 'StockReleased') {
      const fromCommitted = data.fromStatus === 'committed'
      await tx
        .updateTable('items_view')
        .set({
          available: sql`items_view.available + ${line.quantity}`,
          ...(fromCommitted
            ? {}
            : { reserved: sql`greatest(items_view.reserved - ${line.quantity}, 0)` }),
          updated_at: new Date(),
        })
        .where('sku', '=', line.sku)
        .execute()
    }
  }

  await touchOrder(tx, orderId, at(event), { stock_status: stockStatus })
  const missing = (event.type === 'StockReservationFailed' ? (data as { missing?: unknown }).missing : undefined) as
    | { sku: string; requested: number; available: number }[]
    | undefined
  const shortage = Array.isArray(missing) && missing.length > 0
    ? ` · ${missing.map((line) => `${line.sku} (want ${line.requested}, have ${line.available})`).join(', ')}`
    : ''

  await addTimeline(
    tx,
    event,
    orderId,
    event.type === 'StockReservationFailed'
      ? `Stock reservation failed · ${String(data.reason ?? 'not enough stock')}${shortage}`
      : `Stock ${stockStatus} · ${lines.reduce((sum, line) => sum + line.quantity, 0)} unit(s)`,
  )
}

/* ---- invoices ------------------------------------------------------------ */

async function projectInvoiceEvent(tx: Transaction<Database>, event: DomainEvent): Promise<void> {
  const data = event.data as {
    invoiceId?: string
    orderId?: string
    customerId?: string
    number?: string
    amountCents?: number
    reason?: string
  }
  const orderId = data.orderId
  const customerId = data.customerId
  if (!orderId || !customerId) return

  await ensureOrder(tx, orderId, customerId)

  if (event.type === 'InvoiceIssued') {
    const number = String(data.number ?? '')
    await touchOrder(tx, orderId, at(event), {
      invoice_id: String(data.invoiceId ?? ''),
      invoice_number: number,
      invoice_status: 'issued',
    })
    await addTimeline(tx, event, orderId, `Invoice ${number} issued · ${money(Number(data.amountCents ?? 0))}`)
    return
  }

  if (event.type === 'InvoicePaid') {
    await touchOrder(tx, orderId, at(event), { invoice_status: 'paid' })
    await addTimeline(tx, event, orderId, 'Invoice paid')
    return
  }

  if (event.type === 'InvoiceRevoked') {
    const number = String(data.number ?? '')
    await touchOrder(tx, orderId, at(event), {
      ...(data.invoiceId ? { invoice_id: String(data.invoiceId) } : {}),
      ...(number ? { invoice_number: number } : {}),
      invoice_status: 'revoked',
    })
    const reason = data.reason ? ` · ${String(data.reason)}` : ''
    await addTimeline(tx, event, orderId, `Invoice ${number} revoked${reason}`)
  }
}

/* ---- entrypoint ---------------------------------------------------------- */

/**
 * Apply one event to the view, exactly once.
 *
 * `projected_events` is what makes re-projection safe: the items view stores
 * *deltas* (`available -= qty`), so applying the same event twice would drift
 * the numbers. Restate already delivers each `record` call once; this table is
 * what additionally makes a full rebuild idempotent.
 */
export async function projectEvent(db: Kysely<Database>, event: DomainEvent): Promise<boolean> {
  return db.transaction().execute(async (trx) => {
    const claimed = await trx
      .insertInto('projected_events')
      .values({ event_id: event.eventId })
      .onConflict((oc) => oc.column('event_id').doNothing())
      .returning('event_id')
      .executeTakeFirst()
    if (!claimed) return false

    switch (event.streamType) {
      case 'order':
        await projectOrderEvent(trx, event)
        break
      case 'customer':
        await projectCustomerEvent(trx, event)
        break
      case 'warehouse':
        await projectWarehouseEvent(trx, event)
        break
      case 'invoice':
        await projectInvoiceEvent(trx, event)
        break
      default:
        console.warn(`[cqrs-restate-order-history-service] unknown stream type ${event.streamType}`)
    }
    return true
  })
}

export async function truncateView(db: Kysely<Database>): Promise<void> {
  await sql`truncate order_history, order_history_events, customers_view, items_view, projected_events`.execute(db)
}

export async function countOrders(db: Kysely<Database>): Promise<number> {
  const row = await db
    .selectFrom('order_history')
    .select(sql<number>`count(*)::int`.as('total'))
    .executeTakeFirst()
  return Number(row?.total ?? 0)
}
