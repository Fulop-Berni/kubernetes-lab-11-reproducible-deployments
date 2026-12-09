/**
 * The Warehouse service as one Restate Virtual Object keyed `main`.
 *
 * The key matters: every stock operation in the system - for every order and
 * every SKU - goes through the same object, so `reserve` sees a consistent
 * catalogue and a multi-line reservation is all-or-nothing. This is the same
 * design as the single `warehouse:main` stream in the Kafka version, but the
 * mutual exclusion is Restate's rather than a Postgres advisory lock.
 */
import * as restate from '@restatedev/restate-sdk/fetch'
import { loadStream, runCommand } from '../../../shared/eventstore.ts'
import { guard } from '../../../shared/restate.ts'
import { store } from '../../../shared/store.ts'
import { emitEvents } from '../../order-history-service/src/feed.ts'
import {
  decideCommit,
  decideCreateItem,
  decideReceiveStock,
  decideRelease,
  decideReserve,
  emptyWarehouse,
  fold,
  normalizeReservationLines,
  type WarehouseState,
} from './warehouse.ts'

export const WAREHOUSE_STREAM = 'warehouse:main'
export const WAREHOUSE_KEY = 'main'

type ObjectCtx = restate.ObjectContext
type SharedCtx = restate.ObjectSharedContext

/** Restate guarantees one writer per key, so the stream name is fixed. */
const command = <S>(
  ctx: ObjectCtx,
  name: string,
  decide: Parameters<typeof runCommand<WarehouseState>>[3],
) =>
  runCommand(ctx, name, { stream: WAREHOUSE_STREAM, streamType: 'warehouse', fold }, decide)

const stateOf = (events: Parameters<typeof fold>[0]) => fold(events) ?? emptyWarehouse()

export const warehouseObject = restate.object({
  name: 'Warehouse',
  handlers: {
    /** Idempotent: adding an existing SKU returns the catalogue unchanged. */
    addItem: (ctx: ObjectCtx, req: { sku: string; name: string; priceCents: number; quantity: number }) =>
      guard(async () => {
        const result = await command(ctx, 'addItem', (events) => {
          const state = stateOf(events)
          if (state.items.some((item) => item.sku === req.sku)) return { events: [] }
          return { events: decideCreateItem(state, req.sku, req.name, req.priceCents, req.quantity) }
        })

        emitEvents(ctx, result.stored)
        return result.state ?? emptyWarehouse()
      }),

    receiveStock: (ctx: ObjectCtx, req: { sku: string; quantity: number }) =>
      guard(async () => {
        const result = await command(ctx, 'receiveStock', (events) => ({
          events: decideReceiveStock(stateOf(events), req.sku, req.quantity),
        }))

        emitEvents(ctx, result.stored)
        return result.state ?? emptyWarehouse()
      }),

    /** Reserve every line, or write the shortfall and fail terminally. */
    reserve: (ctx: ObjectCtx, req: { orderId: string; customerId: string; lines: unknown }) =>
      guard(async () => {
        const result = await command(ctx, 'reserve', (events) => {
          const state = stateOf(events)
          const decided = decideReserve(state, req.orderId, req.customerId, normalizeReservationLines(req.lines))

          const failed = decided.find((event) => event.type === 'StockReservationFailed')
          if (!failed) return { events: decided }

          const missing = (failed.data.missing ?? []) as { sku: string; requested: number; available: number }[]
          const detail = missing
            .map((line) => `${line.sku} (want ${line.requested}, have ${line.available})`)
            .join(', ')
          return {
            events: decided,
            failure: {
              message: `${String(failed.data.reason ?? 'not enough stock')}${detail ? `: ${detail}` : ''}`,
              code: 409,
            },
          }
        })

        emitEvents(ctx, result.stored)
        if (result.failure) {
          throw new restate.TerminalError(result.failure.message, { errorCode: result.failure.code })
        }
        return result.state ?? emptyWarehouse()
      }),

    commit: (ctx: ObjectCtx, req: { orderId: string; customerId: string }) =>
      guard(async () => {
        const result = await command(ctx, 'commit', (events) => {
          const state = stateOf(events)
          // Idempotent: a replayed step (crash before the journal recorded the
          // result) must not turn a committed reservation into a failure.
          const existing = state.reservations.find((reservation) => reservation.orderId === req.orderId)
          if (existing?.status === 'committed') return { events: [] }

          const decided = decideCommit(state, req.orderId, req.customerId)
          return {
            events: decided,
            failure:
              decided.length === 0
                ? { message: `No stock reservation for order ${req.orderId}`, code: 409 }
                : undefined,
          }
        })

        emitEvents(ctx, result.stored)
        if (result.failure) {
          throw new restate.TerminalError(result.failure.message, { errorCode: result.failure.code })
        }
        return result.state ?? emptyWarehouse()
      }),

    /** Compensation. Idempotent: nothing to release appends nothing. */
    release: (ctx: ObjectCtx, req: { orderId: string; customerId: string }) =>
      guard(async () => {
        const result = await command(ctx, 'release', (events) => ({
          events: decideRelease(stateOf(events), req.orderId, req.customerId),
        }))

        emitEvents(ctx, result.stored)
        return result.state ?? emptyWarehouse()
      }),

    snapshot: restate.handlers.object.shared(async (_ctx: SharedCtx): Promise<WarehouseState> => {
      return stateOf(await loadStream(store().db, WAREHOUSE_STREAM))
    }),
  },
})
