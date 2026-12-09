# Event map

Who appends what, and which call causes the next service to append the next
event. The payloads and the aggregate streams are unchanged from the Kafka
version of the CQRS lab; what changed is the transport and the orchestration.

Every arrow below is a **Restate call**, never a broker topic and never a direct
HTTP request between services. Writes go to the service's own Postgres event
store first; the projection is a durable one-way call to `HistoryFeed`.

## The five services and what they append

| Service | Stream | Events it appends |
| --- | --- | --- |
| `order-service` | `order:<orderId>` | `OrderCreated`, `OrderApproved`, `OrderRejected` |
| `customer-service` | `customer:<customerId>` | `CustomerRegistered`, `CreditReserved`, `CreditReservationFailed`, `CreditCaptured`, `CreditCaptureFailed`, `CreditReleased` |
| `warehouse-service` | `warehouse:main` | `ItemCreated`, `StockReceived`, `StockReserved`, `StockReservationFailed`, `StockCommitted`, `StockReleased` |
| `invoice-service` | `invoice:<invoiceId>` | `InvoiceIssued`, `InvoicePaid`, `InvoiceRevoked` |
| `order-history-service` | - | none: it only projects |

The invoice id is derived from the order id (`invoiceIdFor(orderId)` = UUIDv5), so
there is exactly one invoice per order and the saga can address it without a
lookup.

## Call graph

```
POST /api/orders
  └─ OrderWorkflow/<orderId>.run
       ├─ append OrderCreated            (orders_db)
       ├─ Customer/<customerId>.reserve
       │    ├─ append CreditReserved | CreditReservationFailed
       │    └─ on failure: TerminalError(402)
       ├─ Warehouse/main.reserve
       │    ├─ append StockReserved | StockReservationFailed
       │    └─ on failure: TerminalError(409)
       ├─ await promise "decision"   ◀── approve() / reject() from the HTTP API
       ├─ Customer/<customerId>.capture
       │    ├─ append CreditCaptured | CreditCaptureFailed
       │    └─ on failure: TerminalError(409)
       ├─ Warehouse/main.commit
       │    ├─ append StockCommitted | TerminalError(409)
       ├─ Invoice/<invoiceId>.issue
       │    └─ append InvoiceIssued
       ├─ append OrderApproved           (orders_db)
       └─ on any TerminalError:
            ├─ Customer.release         append CreditReleased
            ├─ Warehouse.release        append StockReleased
            ├─ Invoice.revoke           append InvoiceRevoked
            └─ append OrderRejected     (orders_db)

POST /api/invoices/:id/pay
  └─ Invoice/<invoiceId>.pay           append InvoicePaid

POST /api/items                        └─ Warehouse/main.addItem      append ItemCreated
POST /api/items/:sku/stock             └─ Warehouse/main.receiveStock append StockReceived
POST /api/customers                    └─ Customer/<id>.register      append CustomerRegistered
```

Every append is followed by a one-way call to `HistoryFeed`:

- events with an `orderId` go to `HistoryFeed/<orderId>`;
- `CustomerRegistered`, `ItemCreated`, `StockReceived` go to
  `HistoryFeed/dimensions`.

## Causal chain (happy path)

```
#    event                appended by      caused by
1    OrderCreated         order            OrderWorkflow.run
2a   CreditReserved       customer         Customer.reserve (called by the saga)
2b   StockReserved        warehouse        Warehouse.reserve (called by the saga)
3    CreditCaptured       customer         Customer.capture
4    StockCommitted       warehouse        Warehouse.commit
5    InvoiceIssued        invoice          Invoice.issue
6    OrderApproved        order            OrderWorkflow.run
7    InvoicePaid          invoice          POST /api/invoices/:id/pay
```

2a and 2b are two durable calls in the same handler; 3-5 run only after the
approval promise resolves. The order of 2a/2b is now fixed (credit first) instead
of "whichever consumer was scheduled first", which is what makes the failure
reason deterministic.

## Causal chain (compensation)

```
1    OrderCreated             order       OrderWorkflow.run
2a   CreditReserved           customer    reserve succeeds
2b   StockReservationFailed   warehouse   reserve fails: TerminalError(409)
3    CreditReleased           customer    compensation (reverse order)
4    OrderRejected            order       catch block, reason = the terminal error
```

If the approval arrived before the stock call failed, the compensation set also
contains `StockReleased` and `InvoiceRevoked`; the compensations run in reverse
registration order, so the last completed step is undone first.

## Event catalogue

### `order:<orderId>` - order service

| Event | Emitted when | Payload |
| --- | --- | --- |
| `OrderCreated` | workflow starts | `{ orderId, customerId, totalCents, lines: [{ sku, name, quantity, unitPriceCents }] }` |
| `OrderApproved` | capture/commit/issue all succeeded | `{ orderId, customerId, totalCents, lines }` |
| `OrderRejected` | operator rejected, or a saga step failed | `{ orderId, customerId, totalCents, lines, reason }` |

The decision events repeat the basket so no projector or invoice ever calls back.

### `customer:<customerId>` - customer service

| Event | Emitted when | Payload |
| --- | --- | --- |
| `CustomerRegistered` | `POST /api/customers`, seed | `{ customerId, name, creditLimitCents }` |
| `CreditReserved` | `reserve`, enough credit | `{ orderId, amountCents }` |
| `CreditReservationFailed` | `reserve`, not enough credit | `{ orderId, amountCents, reason }` |
| `CreditCaptured` | `capture`, reservation is `reserved` | `{ orderId, amountCents }` |
| `CreditCaptureFailed` | `capture`, reservation missing or failed | `{ orderId, amountCents, reason }` |
| `CreditReleased` | `release`, reservation `reserved` or `captured` | `{ orderId, amountCents, fromStatus }` |

All reservations of one customer live in that customer's stream, so the fold has
`reservedCents`, `capturedCents`, `availableCents` and one reservation per order.

### `warehouse:main` - warehouse service

| Event | Emitted when | Payload |
| --- | --- | --- |
| `ItemCreated` | `POST /api/items`, seed | `{ sku, name, priceCents, quantity }` |
| `StockReceived` | `POST /api/items/:sku/stock` | `{ sku, quantity }` |
| `StockReserved` | `reserve`, every line is available | `{ orderId, customerId, lines: [{ sku, quantity }] }` |
| `StockReservationFailed` | `reserve`, a line is short or unknown | `{ orderId, customerId, lines, reason, missing: [{ sku, requested, available }] }` |
| `StockCommitted` | `commit`, reservation is `reserved` | `{ orderId, customerId, lines }` |
| `StockReleased` | `release`, reservation `reserved` or `committed` | `{ orderId, customerId, lines, fromStatus }` |

One stream for the whole catalogue makes a multi-line reservation atomic; the
`Warehouse/main` object key provides the same exclusivity at runtime.

### `invoice:<invoiceId>` - invoice service

| Event | Emitted when | Payload |
| --- | --- | --- |
| `InvoiceIssued` | `issue` (last saga step) | `{ invoiceId, orderId, customerId, number, amountCents }` |
| `InvoicePaid` | `POST /api/invoices/:id/pay` | `{ invoiceId, orderId, customerId, paidAt }` |
| `InvoiceRevoked` | compensation | `{ invoiceId, orderId, customerId, number, amountCents, revokedAt, reason? }` |

The number comes from the `invoice_number_seq` Postgres sequence
(`INV-2026-0001`), taken inside the same transaction as the append.

## What each event does to the view

| Event | `order_history` effect |
| --- | --- |
| `OrderCreated` | insert row: status `CREATED`, total, item count, `items`, `created_at`; resolve `customer_name` |
| `OrderApproved` / `OrderRejected` | status `APPROVED` / `REJECTED` |
| `CustomerRegistered` | upsert `customers_view`; backfill `customer_name` |
| `CreditReserved` / `CreditCaptured` / `CreditReleased` | `credit_status = reserved / captured / released` |
| `CreditReservationFailed` / `CreditCaptureFailed` | `credit_status = failed` |
| `ItemCreated` | upsert `items_view` |
| `StockReceived` | `items_view.available += quantity` |
| `StockReserved` | `stock_status = reserved`; per line `available -= qty`, `reserved += qty` |
| `StockReservationFailed` | `stock_status = failed` (no quantity change) |
| `StockCommitted` | `stock_status = committed`; per line `reserved -= qty` |
| `StockReleased` | `stock_status = released`; per line `available += qty` (and `reserved -= qty` when not committed) |
| `InvoiceIssued` | invoice id/number; `invoice_status = issued` |
| `InvoicePaid` | `invoice_status = paid` |
| `InvoiceRevoked` | `invoice_status = revoked` |

Every order-scoped event also appends one row to `order_history_events`, which is
the merged timeline in the drawer. Dimension events only update the dimensions.

## Guarantees

| Scope | Guarantee |
| --- | --- |
| Inside a stream | strict version order; `events (stream, version)` is unique |
| Inside one aggregate | one writer: the Restate Workflow / Virtual Object key |
| Projection of one order | ordered: one object key, one-way calls delivered in order |
| Across services | no global order; the projectors are order-independent |
| Delivery | exactly once per invocation; the journal is the dedupe |
| Event append | idempotent on `event_id`, derived from the invocation id |
| Projection | idempotent on `event_id` (`projected_events`), because the items view stores deltas |
| Rebuild | `RebuildWorkflow` truncates, replays dimensions then order-scoped events by `occurred_at`, and resumes on crash |

## Storage footprint

| Service | Streams | Tables |
| --- | --- | --- |
| order | `order:<uuid>` | `events`, `schema_migrations` |
| customer | `customer:<uuid>` | `events`, `schema_migrations` |
| warehouse | `warehouse:main` | `events`, `schema_migrations` |
| invoice | `invoice:<uuid>` | `events`, `schema_migrations`, `invoice_number_seq` |
| history | - | `order_history`, `order_history_events`, `customers_view`, `items_view`, `projected_events`, `schema_migrations` |
| Restate server | - | journal, promises and object state on its own volume |
