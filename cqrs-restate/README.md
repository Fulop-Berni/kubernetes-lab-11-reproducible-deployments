# CQRS with durable workflows: Orders, Stock, Invoices & a Query-Side View

The CQRS demo from the event-sourcing lab, rebuilt on **Restate** instead of
Apache Iggy/Kafka. Same five microservices, same HTTP API, same UI, same event
catalogue - a different coordination mechanism:

```
              Kafka/Iggy version                      Restate version
  ────────────────────────────────────   ──────────────────────────────────────
  event store + outbox                   event store (no outbox)
  publisher tails the log                ─
  broker topic per aggregate             ─
  consumer loop + offset per topic       one-way call per event
  inbox table (dedupe by event id)       exactly-once invocation (the journal)
  advisory locks + expectedVersion       Virtual Object key serialisation
  failure events -> order subscribes ->  one workflow with a try/catch and a
  compensating rejection                 compensation stack (the saga)
  approve/reject = another command       approve/reject = resolve a durable promise
```

What the services still do is identical: each owns one database, appends events
to its own event store, folds them for reads, and the Order History service
projects the four stores into a read model that the browser queries directly.
What disappeared is the *plumbing between* them: no broker, no publisher loop, no
consumer loop, no offsets, no inbox, and no "which event makes which service emit
the next event" choreography.

## The shape of the application

```
                          ┌──────────────────────────────┐
   POST /api/orders  ───▶ │ OrderWorkflow/<orderId>      │  (Restate Workflow)
                          │                              │
                          │  1 append OrderCreated       │──▶ orders_db
                          │  2 Customer.reserve          │──▶ Customer/<customerId>  (Virtual Object)
                          │  3 Warehouse.reserve         │──▶ Warehouse/main         (Virtual Object)
                          │  4 await promise "decision"  │◀── approve() / reject()
                          │  5 Customer.capture          │
                          │  6 Warehouse.commit          │
                          │  7 Invoice.issue             │──▶ Invoice/<invoiceId>    (Virtual Object)
                          │  8 append OrderApproved      │──▶ orders_db
                          │                              │
                          │  catch TerminalError:        │
                          │    compensations in reverse  │──▶ release / release / revoke
                          │    append OrderRejected      │
                          └──────────────┬───────────────┘
                                         │ one-way call per event
                                         ▼
                          ┌──────────────────────────────┐
                          │ HistoryFeed/<orderId>        │  (Virtual Object)
                          │  projects into order_history │──▶ order_history_db
                          └──────────────────────────────┘
                                         ▲
                          ┌──────────────┴───────────────┐
                          │ RebuildWorkflow              │  replays the four event
                          │                              │  stores into the view
                          └──────────────────────────────┘
```

## The five services

| Service | Port | Restate endpoint | Owns | Restate primitives |
| --- | --- | --- | --- | --- |
| `order-service` | 3101 | 9080 | `orders_db` | Workflow `OrderWorkflow` (one per order) |
| `customer-service` | 3102 | 9081 | `customers_db` | Virtual Object `Customer` (one per customer) |
| `warehouse-service` | 3103 | 9082 | `warehouse_db` | Virtual Object `Warehouse` (key `main`) |
| `invoice-service` | 3104 | 9083 | `invoices_db` | Virtual Object `Invoice` (id derived from the order) |
| `order-history-service` | 3105 | 9084 | `order_history_db` | Virtual Object `HistoryFeed` + Workflow `RebuildWorkflow` |

Each pod serves two ports: the HTTP API the browser uses (via nginx) and the
Restate endpoint the runtime invokes. All five run from one image; the Deployment
picks the entry with `command:`.

### The saga

`services/order-service/src/workflow.ts` is the whole orchestration:

```ts
await recordEvents(ctx, { stream, streamType: 'order', events: decideCreate(...) })

const compensations = []
try {
  compensations.push(() => customer.release({ orderId }))
  await customer.reserve({ orderId, amountCents: totalCents })

  compensations.push(() => warehouse.release({ orderId, customerId }))
  await warehouse.reserve({ orderId, customerId, lines })

  const decision = await ctx.promise<Decision>('decision')   // durable, no polling
  if (decision.action === 'reject') throw new restate.TerminalError(...)

  await customer.capture({ orderId })
  await warehouse.commit({ orderId, customerId })
  await invoice.issue({ orderId, customerId, amountCents })
  await recordEvents(ctx, { stream, streamType: 'order', events: [orderApprovedEvent(...)] })
} catch (error) {
  if (!(error instanceof restate.TerminalError)) throw error   // transient: retry
  for (const compensation of compensations.reverse()) await compensation()
  await recordEvents(ctx, { stream, streamType: 'order', events: [orderRejectedEvent(...)] })
}
```

- A compensation is registered **before** its forward step, so a step that
  half-succeeded is still undone.
- Compensations run in **reverse** order and are themselves durable calls: the
  runtime retries them until they succeed.
- Only `TerminalError` (business failures, the operator's reject) triggers
  compensation. Anything else is a transient failure and is re-thrown so Restate
  replays the invocation from the journal.
- `CreditRelease` / `StockRelease` / `InvoiceRevoke` are idempotent, so a
  compensation that runs twice is harmless.

### The approval signal

`run` suspends on a **workflow promise** until someone approves or rejects:

```
POST /api/orders/:id/approve  ->  OrderWorkflow/<id>/approve  ->  promise.resolve({action:'approve'})
```

Nothing polls, nothing holds a database lock, and the workflow stays suspended
for as long as it takes. Resolving the promise before `run` reaches the `await`
also works - the promise stores the value.

## What each service does

- **Order** - validates the basket, starts the workflow one-way (`/restate/send/...`),
  keeps the saga, exposes the order read model folded from `orders_db`.
- **Customer** - `register`, `reserve`, `capture`, `release`. A shortfall writes
  `CreditReservationFailed` and then fails terminally, which is the signal the
  saga catches.
- **Warehouse** - `addItem`, `receiveStock`, `reserve`, `commit`, `release`. The
  single `main` key makes a multi-line reservation atomic.
- **Invoice** - `issue`, `pay`, `revoke`. The invoice id is derived from the order
  id (`invoiceIdFor`), so the saga can revoke an invoice it never issued without
  a lookup table.
- **Order History** - `HistoryFeed.record` projects one event; `RebuildWorkflow`
  truncates the view and replays the four event stores.

The event catalogue and the causal map are in [EVENTS.md](EVENTS.md).

## Native Restate features used

| Feature | Where | Why it matters here |
| --- | --- | --- |
| **Workflow** | `OrderWorkflow` | Runs once per order id, survives restarts, can wait for days |
| **Workflow promise** | `approve` / `reject` | The human decision as a durable signal instead of a command + event |
| **Virtual Object** | `Customer`, `Warehouse`, `Invoice`, `HistoryFeed` | Per-key serialisation replaces advisory locks and `expectedVersion` |
| **Durable steps (`ctx.run`)** | every event-store write | A crash mid-step replays instead of half-writing |
| **One-way calls** | `ctx.objectSendClient` to the feed | Durable, ordered, retried projection without a consumer |
| **Terminal errors** | business failures | Stop retrying a business decision; compensation instead |
| **Derived keys** | `invoiceIdFor(orderId)` | Idempotent issue/revoke on a key the saga can recompute |
| **Ingress + admin UI** | `:8080` / `:9070` | Watch the journal: suspended workflow, compensation calls, retries |
| **Idempotent registration** | on boot + the k8s Job | A restarted pod or a re-applied bundle needs no manual step |

## Delivery and durability

| Concern | Kafka version | Restate version |
| --- | --- | --- |
| Message delivery | at least once, dedupe in `inbox` | exactly once per invocation, journaled |
| Ordering per aggregate | one partition per topic | per object key (serialised invocations) |
| Cross-aggregate ordering | none, projectors are order-independent | none, same projectors |
| Retry | consumer loop retry + offset | automatic, exponential backoff, forever |
| Crash mid-handler | replay from offset, dedupe by `event_id` | replay from the journal |
| Long-running approval | reservation held, no process | invocation suspended, no resources held |
| Compensations | event-driven, eventually consistent | in the saga, before the workflow ends |

Two idempotency layers remain, both deliberate:

- `events (event_id)` - an event id is derived from the invocation id
  (`eventIdSource`), so a replayed `ctx.run` cannot append twice.
- `projected_events (event_id)` - the items view stores deltas, so a *rebuild* or
  a late projection must be a no-op rather than a double decrement.

## Determinism, the one rule that bites

Everything that steers control flow must be inside `ctx.run`. A handler that
reads the database outside a durable step and then branches on it is
non-deterministic: on replay the database has moved on, the code takes a
different path, and Restate stops the invocation with a *journal mismatch*
(and, until the invocation is killed, that object key is blocked).

That is why every handler here is built from exactly two shapes:

```ts
// one command = one journaled transaction
const result = await runCommand(ctx, 'reserve', { stream, streamType, fold }, (events) => {...})

// one append outside a command (the workflow)
await recordEvents(ctx, { stream, streamType, events })
```

The *effects* (SQL) are ordinary code; only the *decisions* (which Restate
operation comes next) have to be replayable.

## Storage footprint

| Service | Streams | Tables |
| --- | --- | --- |
| order | `order:<uuid>` per order | `events`, `schema_migrations` |
| customer | `customer:<uuid>` per customer | `events`, `schema_migrations` |
| warehouse | `warehouse:main` | `events`, `schema_migrations` |
| invoice | `invoice:<uuid>` per invoice | `events`, `schema_migrations`, `invoice_number_seq` |
| history | none | `order_history`, `order_history_events`, `customers_view`, `items_view`, `projected_events`, `schema_migrations` |
| Restate | - | its own volume: the journal, promises, object state |

## Layout

```
shared/            db, event store + runCommand, migrations, Restate ingress
                   helpers, deterministic ids, types
services/order-service/           saga (workflow.ts), aggregate, HTTP API
services/customer-service/        Customer object, aggregate, HTTP API
services/warehouse-service/       Warehouse object, aggregate, HTTP API
services/invoice-service/         Invoice object, aggregate, invoice numbering
services/order-history-service/   view migrations, projector, HistoryFeed,
                                  RebuildWorkflow, HTTP API
frontend/          Vite + React + SWR (the same UI as the Kafka version)
docker/            Dockerfiles, nginx (k8s + compose variants), db init
k8s/               CloudNativePG, db init, Restate server, registration Job,
                   five services, frontend, two ingresses
helm/              the same objects as one Helm chart (values.yaml drives it)
terraform/         the same objects as Terraform resources (.tf, terraform.tfvars)
docker-compose.yml local stack: Postgres + Restate + five services + UI
```

## Running locally

### Everything in Docker

```bash
docker compose up --build
```

- app: <http://localhost:8090>
- Restate UI: <http://localhost:9070> (open an `OrderWorkflow` invocation and watch
  the journal grow as you click Approve)

The services register themselves with Restate on boot, so no extra step is
needed. Postgres creates the five databases from `docker/db-init.sql` the first
time the volume is initialised.

### With `bun` on the host

```bash
docker run -d --name cqrs-restate-pg -e POSTGRES_PASSWORD=postgres -p 5432:5432 \
  -v "$PWD/docker/db-init.sql:/docker-entrypoint-initdb.d/01-databases.sql:ro" postgres:18-alpine

docker run -d --name cqrs-restate-server -p 8080:8080 -p 9070:9070 \
  --add-host=host.docker.internal:host-gateway \
  docker.restate.dev/restatedev/restate:1.8.1-hotfix.3

bun install

export RESTATE_INGRESS_URL=http://localhost:8080
export RESTATE_ADMIN_URL=http://localhost:9070
export PG=postgresql://postgres:postgres@localhost:5432

DATABASE_URL=$PG/orders_db        PORT=3101 RESTATE_PORT=9080 \
  RESTATE_DEPLOYMENT_URI=http://host.docker.internal:9080 \
  bun run services/order-service/src/index.ts &
DATABASE_URL=$PG/customers_db     PORT=3102 RESTATE_PORT=9081 \
  RESTATE_DEPLOYMENT_URI=http://host.docker.internal:9081 \
  bun run services/customer-service/src/index.ts &
DATABASE_URL=$PG/warehouse_db     PORT=3103 RESTATE_PORT=9082 \
  RESTATE_DEPLOYMENT_URI=http://host.docker.internal:9082 \
  bun run services/warehouse-service/src/index.ts &
DATABASE_URL=$PG/invoices_db      PORT=3104 RESTATE_PORT=9083 \
  RESTATE_DEPLOYMENT_URI=http://host.docker.internal:9083 \
  bun run services/invoice-service/src/index.ts &
DATABASE_URL=$PG/order_history_db PORT=3105 RESTATE_PORT=9084 \
  RESTATE_DEPLOYMENT_URI=http://host.docker.internal:9084 \
  bun run services/order-history-service/src/index.ts &

cd frontend && bun install && bun run dev     # http://localhost:5173
```

`host.docker.internal` is how the Restate container reaches a service running on
the host (hence `--add-host`). With `bun` inside Docker you would use the service
names, as `docker-compose.yml` does.

The customer service seeds Ada, Grace and Alan (fixed ids, idempotent) and the
warehouse seeds three items. Seeds are ordinary commands sent through the
ingress, so they are projected into the view like everything else.

### Watching the demo

1. Create an order for Ada Lovelace with 2 × `HT-MUG`.
2. In the Restate UI, open `OrderWorkflow` for that order: the journal shows
   `run` suspended on the promise, with the two reservations already recorded.
3. Approve in the CQRS UI - the journal continues with `capture`, `commit`,
   `issue`, then `OrderApproved`.
4. Make an order that is too expensive for Alan Turing: the journal shows the
   failed `reserve` (terminal, error code 402), the compensation call and
   `OrderRejected`.
5. Restart the order-service pod mid-saga: the workflow resumes where it stopped.
6. `POST /api/history/rebuild` (the button in the UI) replays the four event
   stores into a truncated view.

## Deploying to Kubernetes

The manifests use their own names (`cqrs-restate-*`) so this demo can run beside
the Kafka-based one in the same namespace.

```bash
# in the manifests: change the two ingress hosts
kubectl apply -f k8s/ -n <namespace>
```

The same stack is available two other ways, with the same object names and the
same defaults. Use one of the three, not several at once.

```bash
helm upgrade --install cqrs-restate ./helm -n <namespace> --create-namespace
```

```bash
cd terraform && terraform init && terraform apply
```

`helm/values.yaml` and `terraform/terraform.tfvars` hold the ingress hosts and
the image tags. See [helm/README.md](helm/README.md) and
[terraform/README.md](terraform/README.md) for the prerequisites (the
CloudNativePG CRD, the ingress class and the pull secret) and the knobs.

Build and push the two images (the workers are arm64):

```bash
docker buildx build --platform linux/arm64 -f docker/service.Dockerfile \
  -t <registry>/lab10-cqrs-restate-service:0.2 --push .
docker buildx build --platform linux/arm64 -f docker/frontend.Dockerfile \
  -t <registry>/lab10-cqrs-restate-frontend:0.1 --push .
```

The manifests use `lab10-cqrs-restate-service:0.2`, the tag that is deployed.

The CPU profile is deliberately lean, because the course namespace has a hard
quota:

| Component | request | limit |
| --- | --- | --- |
| CloudNativePG | 50m | 500m / 512Mi |
| Restate server | 50m / 192Mi | 400m / 1Gi |
| each of the five services | 25m | 150m / 256Mi |
| frontend | 10m | 100m / 128Mi |

That is 2.25 CPU of limits in steady state for the whole demo. A 150m ceiling
throttles a hot handler, not correctness; raise it if you hammer the UI.

The Restate server needs **more than 512Mi**: it keeps a RocksDB cache and its
default budget is 2 GiB, so a small limit gets OOM-killed (`Exit Code 137`) once
the journal has a few hundred invocations. The manifest sets
`RESTATE_ROCKSDB_TOTAL_MEMORY_SIZE=384 MiB` and a 1 GiB limit; measured usage
after a load burst and a full view rebuild is ~600Mi.

Notes:

- `03-restate.yaml` is a single-node Restate server with a 1 GiB volume. For a
  real cluster use the operator or the Helm chart (see the Restate docs); nothing
  in the application changes.
- `04-restate-register.yaml` registers the five endpoints with the admin API. The
  services also self-register on boot; the Job covers a recreated Restate volume
  while the app pods keep running.
- The frontend pod waits in an init container until the five backend Services
  resolve. nginx resolves `proxy_pass` upstreams once, at startup, and refuses to
  start if one is missing - apply the whole directory, not the frontend alone.
- The pods expose `http` and `restate` ports; the Services carry both names.
- The tenant namespace in the course cluster has a hard CPU quota (8 CPU of
  limits) and a 20-Service quota. This stack needs ~1.75 CPU and 10 Services, so
  deploying it beside the older Iggy-based cqrs demo does not fit. For the course
  deployment the superseded demo was scaled to zero and its Services removed:

  ```bash
  kubectl scale deploy/cqrs-order-service deploy/cqrs-customer-service \
    deploy/cqrs-warehouse-service deploy/cqrs-invoice-service \
    deploy/cqrs-order-history-service deploy/cqrs-frontend deploy/cqrs-iggy \
    --replicas=0 -n <namespace>
  kubectl delete svc cqrs-order-service cqrs-customer-service \
    cqrs-warehouse-service cqrs-invoice-service cqrs-order-history-service \
    cqrs-frontend cqrs-iggy -n <namespace>
  ```

  To bring it back: `kubectl apply -f ../cqrs/k8s/ -n <namespace>` and scale the
  deployments to 1 again. Its Postgres cluster (`cqrs-pg`) was left running, so
  the data is intact.

## What this version deliberately leaves out

- **Multi-node Restate.** One process is enough to explain the model; the
  cluster/operator story is a separate lecture.
- **Snapshots and partition sizing.** Defaults are fine for a demo.
- **A real outbox.** There is no outbox because there is no dual write: the event
  store is the only durable record and the runtime journals the calls.
- **Broker-grade fan-out.** The projection feed is one durable call per event.
  That is cheap at demo scale; a fan-out to many read models would use
  `ctx.serviceSendClient` per consumer or Restate's Kafka subscription support.
