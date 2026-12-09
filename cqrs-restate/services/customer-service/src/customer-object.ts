/**
 * The Customer service as a Restate Virtual Object.
 *
 * One object per customer (`ctx.key` is the customer id). Restate serialises
 * invocations per key, so `reserve` and `capture` for the same customer can
 * never interleave: check-then-append is atomic without an advisory lock or an
 * optimistic version check.
 *
 * Each handler is one `runCommand`: load the stream, decide, append - all inside
 * a single journaled `ctx.run`, so a replay reuses the recorded outcome instead
 * of re-reading a database that has already moved on.
 */
import * as restate from '@restatedev/restate-sdk/fetch'
import { loadStream, runCommand } from '../../../shared/eventstore.ts'
import { guard } from '../../../shared/restate.ts'
import { store } from '../../../shared/store.ts'
import { streamId } from '../../../shared/types.ts'
import { emitEvents } from '../../order-history-service/src/feed.ts'
import { decideCapture, decideRegister, decideRelease, decideReserve, fold, type CustomerState } from './customer.ts'

type ObjectCtx = restate.ObjectContext
type SharedCtx = restate.ObjectSharedContext

const streamOf = (customerId: string) => streamId('customer', customerId)

export const customerObject = restate.object({
  name: 'Customer',
  handlers: {
    /** Idempotent: registering an existing customer returns its state. */
    register: (ctx: ObjectCtx, req: { name: string; creditLimitCents: number }) =>
      guard(async () => {
        const result = await runCommand(
          ctx,
          'register',
          { stream: streamOf(ctx.key), streamType: 'customer', fold: (events) => fold(ctx.key, events) },
          (events) => {
            if (fold(ctx.key, events)) return { events: [] }
            return { events: decideRegister(ctx.key, req.name, req.creditLimitCents) }
          },
        )

        emitEvents(ctx, result.stored)
        return result.state
      }),

    /**
     * Reserve credit for one order. A shortfall is a *business* failure: the
     * `CreditReservationFailed` event is written (so the timeline keeps the
     * reason) and the handler then fails terminally, which is what the saga in
     * `OrderWorkflow` catches and compensates.
     */
    reserve: (ctx: ObjectCtx, req: { orderId: string; amountCents: number }) =>
      guard(async () => {
        const result = await runCommand(
          ctx,
          'reserve',
          { stream: streamOf(ctx.key), streamType: 'customer', fold: (events) => fold(ctx.key, events) },
          (events) => {
            const state = fold(ctx.key, events)
            if (!state) {
              return { events: [], failure: { message: `Customer ${ctx.key} not found`, code: 404 } }
            }

            const decided = decideReserve(state, req.orderId, Number(req.amountCents ?? 0))
            const failed = decided.find((event) => event.type === 'CreditReservationFailed')
            return {
              events: decided,
              failure: failed
                ? { message: String(failed.data.reason ?? 'not enough available credit'), code: 402 }
                : undefined,
            }
          },
        )

        emitEvents(ctx, result.stored)
        if (result.failure) {
          throw new restate.TerminalError(result.failure.message, { errorCode: result.failure.code })
        }
        return result.state
      }),

    /** Turn the reservation into a charge. */
    capture: (ctx: ObjectCtx, req: { orderId: string }) =>
      guard(async () => {
        const result = await runCommand(
          ctx,
          'capture',
          { stream: streamOf(ctx.key), streamType: 'customer', fold: (events) => fold(ctx.key, events) },
          (events) => {
            const state = fold(ctx.key, events)
            if (!state) {
              return { events: [], failure: { message: `Customer ${ctx.key} not found`, code: 404 } }
            }

            const decided = decideCapture(state, req.orderId)
            const failed = decided.find((event) => event.type === 'CreditCaptureFailed')
            return {
              events: decided,
              failure: failed
                ? { message: String(failed.data.reason ?? 'credit capture failed'), code: 409 }
                : undefined,
            }
          },
        )

        emitEvents(ctx, result.stored)
        if (result.failure) {
          throw new restate.TerminalError(result.failure.message, { errorCode: result.failure.code })
        }
        return result.state
      }),

    /** Compensation. Idempotent: nothing to release appends nothing. */
    release: (ctx: ObjectCtx, req: { orderId: string; reason?: string }) =>
      guard(async () => {
        const result = await runCommand(
          ctx,
          'release',
          { stream: streamOf(ctx.key), streamType: 'customer', fold: (events) => fold(ctx.key, events) },
          (events) => {
            const state = fold(ctx.key, events)
            if (!state) return { events: [] }
            return { events: decideRelease(state, req.orderId) }
          },
        )

        emitEvents(ctx, result.stored)
        return result.state
      }),

    /** Read-only handler, so it can run while an exclusive handler is busy. */
    snapshot: restate.handlers.object.shared(async (ctx: SharedCtx): Promise<CustomerState | null> => {
      return fold(ctx.key, await loadStream(store().db, streamOf(ctx.key)))
    }),
  },
})
