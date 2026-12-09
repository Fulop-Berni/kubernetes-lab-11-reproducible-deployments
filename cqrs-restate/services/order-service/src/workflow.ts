/**
 * The Order saga: the one durable workflow of the demo.
 *
 * What used to be five services reacting to each other over four broker topics
 * is one function with a `try`/`catch`:
 *
 *   append OrderCreated
 *   reserve credit          <- Customer object, serialised per customer
 *   reserve stock           <- Warehouse object, serialised per warehouse
 *   await approval          <- durable workflow promise, no polling, no timeout
 *   capture credit
 *   commit stock
 *   issue invoice
 *   append OrderApproved
 *
 * If any step fails - a business failure (`TerminalError`: not enough credit,
 * not enough stock, operator rejected) - the compensations registered so far run
 * in reverse order, `OrderRejected` is appended, and the workflow returns. A
 * *transient* failure is not caught: it is re-thrown, so Restate replays the
 * invocation from the journal and retries instead of cancelling the order.
 *
 * The workflow runs once per order id, and it is started with a one-way call
 * (`/restate/send/...`) from the HTTP API, because `run` deliberately blocks on
 * the approval promise.
 */
import * as restate from '@restatedev/restate-sdk/fetch'
import { invoiceIdFor } from '../../../shared/ids.ts'
import { guard } from '../../../shared/restate.ts'
import { log } from '../../../shared/runtime.ts'
import { streamId, type OrderLine } from '../../../shared/types.ts'
import { customerObject } from '../../customer-service/src/customer-object.ts'
import { recordEvents } from '../../order-history-service/src/feed.ts'
import { invoiceObject } from '../../invoice-service/src/invoice-object.ts'
import { WAREHOUSE_KEY, warehouseObject } from '../../warehouse-service/src/warehouse-object.ts'
import {
  decideCreate,
  orderApprovedEvent,
  orderRejectedEvent,
  orderTotal,
} from './order.ts'

export interface OrderWorkflowRequest {
  customerId: string
  lines: OrderLine[]
}

type Decision = { action: 'approve' } | { action: 'reject'; reason?: string }

/** Resolve the decision promise once; a second call returns the first decision. */
async function decide(ctx: restate.WorkflowSharedContext, decision: Decision): Promise<Decision> {
  try {
    await ctx.promise<Decision>('decision').resolve(decision)
    return decision
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (!/already completed/i.test(message)) throw error
    return ctx.promise<Decision>('decision')
  }
}

export const orderWorkflow = restate.workflow({
  name: 'OrderWorkflow',
  handlers: {
    run: (ctx: restate.WorkflowContext, req: OrderWorkflowRequest) =>
      guard(async () => {
        const orderId = ctx.key
        const stream = streamId('order', orderId)
        const { customerId } = req
        const lines = req.lines ?? []
        const totalCents = orderTotal(lines)

        // Validation happens here as well as in the HTTP layer: the workflow can
        // also be started from the Restate UI or the CLI.
        await recordEvents(ctx, {
          stream,
          streamType: 'order',
          events: decideCreate(orderId, customerId, lines),
        })
        log('order', `OrderCreated ${orderId} (${totalCents} cents)`)

        const compensations: { step: string; run: () => Promise<unknown> }[] = []

        try {
          const customer = ctx.objectClient(customerObject, customerId)
          compensations.push({
            step: 'credit.release',
            run: () => customer.release({ orderId, reason: 'order saga compensation' }),
          })
          await customer.reserve({ orderId, amountCents: totalCents })

          const warehouse = ctx.objectClient(warehouseObject, WAREHOUSE_KEY)
          compensations.push({
            step: 'stock.release',
            run: () => warehouse.release({ orderId, customerId }),
          })
          await warehouse.reserve({ orderId, customerId, lines })

          // The human decision. The invocation suspends here (no container, no
          // connection, no DB lock) for as long as it takes.
          const decision = await ctx.promise<Decision>('decision')
          if (decision.action === 'reject') {
            throw new restate.TerminalError(decision.reason ?? 'rejected by the operator', {
              errorCode: 409,
            })
          }

          await customer.capture({ orderId })
          await warehouse.commit({ orderId, customerId })
          await ctx
            .objectClient(invoiceObject, invoiceIdFor(orderId))
            .issue({ orderId, customerId, amountCents: totalCents })

          await recordEvents(ctx, {
            stream,
            streamType: 'order',
            events: [orderApprovedEvent(orderId, customerId, totalCents, lines)],
          })
          log('order', `OrderApproved ${orderId}`)
          return { orderId, status: 'APPROVED' as const }
        } catch (error) {
          // Only business failures are compensated. Anything else is transient:
          // let Restate retry the invocation from the journal.
          if (!(error instanceof restate.TerminalError)) throw error

          const reason = error.message
          for (const compensation of compensations.reverse()) {
            log('order', `compensating ${compensation.step} for ${orderId}`)
            await compensation.run()
          }

          await recordEvents(ctx, {
            stream,
            streamType: 'order',
            events: [orderRejectedEvent(orderId, customerId, totalCents, lines, reason)],
          })
          log('order', `OrderRejected ${orderId} (${reason})`)
          return { orderId, status: 'REJECTED' as const, reason }
        }
      }),

    /** Called by `POST /api/orders/:id/approve`. */
    approve: (ctx: restate.WorkflowSharedContext) => guard(() => decide(ctx, { action: 'approve' })),

    /** Called by `POST /api/orders/:id/reject`. */
    reject: (ctx: restate.WorkflowSharedContext, req?: { reason?: string }) =>
      guard(() => decide(ctx, { action: 'reject', reason: req?.reason })),
  },
})
