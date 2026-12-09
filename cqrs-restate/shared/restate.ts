/**
 * The Restate glue.
 *
 * Two directions:
 *
 *  - Services call each other with `ctx.objectClient(...)` / `ctx.objectSendClient(...)`
 *    (journaled, retried, exactly-once). That needs no helper.
 *  - The HTTP API in front of each service calls *into* Restate through the
 *    ingress, either as a request (`/Service/key/handler`, errors propagate) or
 *    as a one-way message (`/restate/send/...`, returns 202 immediately).
 *
 * There is no broker client, no topic creation, no consumer loop and no
 * offset bookkeeping anywhere in this file. That is the whole point of the
 * rewrite.
 */
import * as restate from '@restatedev/restate-sdk/fetch'
import { DomainError } from './types.ts'
import { env, log, sleep } from './runtime.ts'

const INGRESS = () => env('RESTATE_INGRESS_URL', 'http://localhost:8080')
const ADMIN = () => env('RESTATE_ADMIN_URL', '')

type Services = Parameters<typeof restate.createEndpointHandler>[0]['services']

/** Serve the Restate endpoint (the protocol Restate invokes) on its own port. */
export function serveRestate(services: Services, port: number) {
  const handler = restate.createEndpointHandler({ services })
  return Bun.serve({ port, fetch: handler })
}

interface Target {
  service: string
  /** Object / workflow key. Omit for plain services. */
  key?: string
  handler: string
}

function url(target: Target, oneWay: boolean): string {
  const parts = [INGRESS(), oneWay ? 'restate/send' : null, target.service, target.key, target.handler]
  return parts.filter(Boolean).join('/')
}

/** Fire-and-forget: the runtime owns delivery and retries. */
export async function ingressSend(target: Target, payload: unknown = {}): Promise<void> {
  const res = await fetch(url(target, true), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (!res.ok) throw toDomainError(res.status, await res.text())
}

/** Request-response: the handler's terminal errors reach the HTTP caller. */
export async function ingressCall<T>(target: Target, payload: unknown = {}): Promise<T> {
  const res = await fetch(url(target, false), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  })
  const body = (await res.json().catch(() => null)) as { message?: string; code?: number } | null
  if (!res.ok) throw toDomainError(res.status, body?.message ?? `restate ${res.status}`)
  return body as T
}

function toDomainError(status: number, message: string): DomainError {
  const mapped = status === 400 || status === 402 || status === 404 || status === 409 ? status : 502
  return new DomainError(message, mapped)
}

/**
 * Turn a domain error into a terminal error, so Restate stops retrying it, and
 * let everything else bubble up as transient. Every handler body is wrapped in
 * this: a validation error must not be retried forever, a database outage must.
 */
export async function guard<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (error) {
    if (error instanceof DomainError) {
      throw new restate.TerminalError(error.message, { errorCode: error.status })
    }
    throw error
  }
}

/**
 * Tell Restate where this service's endpoint lives.
 *
 * Idempotent: registering the same URI again is a no-op (the admin API answers
 * 200, or 409 on older versions). Runs in the background so a service can serve
 * HTTP reads while Restate is still starting.
 */
export function registerDeployment(uri: string, label: string) {
  const admin = ADMIN()
  if (!admin) return

  void (async () => {
    for (let attempt = 1; attempt <= 100; attempt++) {
      try {
        const res = await fetch(`${admin}/deployments`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ uri, use_http_11: true }),
        })
        if (res.ok || res.status === 409) {
          log(label, `registered with restate at ${admin} as ${uri}`)
          return
        }
        throw new Error(`${res.status} ${await res.text()}`)
      } catch (error) {
        if (attempt === 100) {
          log(label, 'could not register with restate:', String(error))
          return
        }
        if (attempt === 1) log(label, 'waiting for the restate admin API:', String(error))
        await sleep(2000)
      }
    }
  })()
}
