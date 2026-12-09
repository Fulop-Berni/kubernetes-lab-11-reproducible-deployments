/**
 * The Invoice service as a Restate Virtual Object keyed by invoice id.
 *
 * The key is derived from the order id (`invoiceIdFor`), so:
 *  - `issue` is idempotent: the same order always addresses the same invoice;
 *  - the saga can revoke an invoice it may never have issued, without a lookup;
 *  - paying is a plain command on a known key.
 */
import * as restate from '@restatedev/restate-sdk/fetch'
import { appendIn, eventIdSource, loadStream, runCommand } from '../../../shared/eventstore.ts'
import { guard } from '../../../shared/restate.ts'
import { store, storeTransaction } from '../../../shared/store.ts'
import { streamId } from '../../../shared/types.ts'
import { emitEvents } from '../../order-history-service/src/feed.ts'
import { decideIssue, decidePay, decideRevoke, fold, type InvoiceState } from './invoice.ts'
import { nextInvoiceNumber } from './migrations.ts'

type ObjectCtx = restate.ObjectContext
type SharedCtx = restate.ObjectSharedContext

const streamOf = (invoiceId: string) => streamId('invoice', invoiceId)
const foldOf = (invoiceId: string) => (events: Parameters<typeof fold>[1]) => fold(invoiceId, events)

export const invoiceObject = restate.object({
  name: 'Invoice',
  handlers: {
    /**
     * Issue the invoice for an order.
     *
     * The sequence value and the append share one transaction, and the event ids
     * are derived from the invocation id, so a replayed workflow step either
     * finds the invoice already there or takes exactly one number.
     */
    issue: (ctx: ObjectCtx, req: { orderId: string; customerId: string; amountCents: number }) =>
      guard(async () => {
        const invoiceId = ctx.key
        const stream = streamOf(invoiceId)
        const nextId = eventIdSource(ctx, 'issue')

        const stored = await ctx.run('issue invoice', () =>
          storeTransaction(async (trx) => {
            const already = await loadStream(trx, stream)
            if (already.length > 0) return already

            const number = await nextInvoiceNumber(trx)
            return appendIn(trx, {
              stream,
              streamType: 'invoice',
              events: decideIssue(invoiceId, req.orderId, req.customerId, req.amountCents, number).map((event) => ({
                id: nextId(),
                ...event,
              })),
            })
          }),
        )

        emitEvents(ctx, stored)
        return fold(invoiceId, stored)
      }),

    pay: (ctx: ObjectCtx) =>
      guard(async () => {
        const paidAt = new Date(await ctx.date.now()).toISOString()
        const result = await runCommand(
          ctx,
          'pay',
          { stream: streamOf(ctx.key), streamType: 'invoice', fold: foldOf(ctx.key) },
          (events) => {
            const state = fold(ctx.key, events)
            if (!state) {
              return { events: [], failure: { message: `Invoice ${ctx.key} not found`, code: 404 } }
            }
            return { events: decidePay(state, paidAt) }
          },
        )

        emitEvents(ctx, result.stored)
        if (result.failure) {
          throw new restate.TerminalError(result.failure.message, { errorCode: result.failure.code })
        }
        return result.state
      }),

    /** Compensation. Idempotent: revoking twice appends nothing. */
    revoke: (ctx: ObjectCtx, req?: { reason?: string }) =>
      guard(async () => {
        const revokedAt = new Date(await ctx.date.now()).toISOString()
        const result = await runCommand(
          ctx,
          'revoke',
          { stream: streamOf(ctx.key), streamType: 'invoice', fold: foldOf(ctx.key) },
          (events) => {
            const state = fold(ctx.key, events)
            if (!state) return { events: [] }
            return { events: decideRevoke(state, revokedAt, req?.reason) }
          },
        )

        emitEvents(ctx, result.stored)
        return result.state
      }),

    snapshot: restate.handlers.object.shared(async (ctx: SharedCtx): Promise<InvoiceState | null> => {
      return fold(ctx.key, await loadStream(store().db, streamOf(ctx.key)))
    }),
  },
})
