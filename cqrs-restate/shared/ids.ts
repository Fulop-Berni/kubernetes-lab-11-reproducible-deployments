/**
 * Deterministic ids.
 *
 * Restate keys objects by a string. Using a *derived* key instead of a random
 * one is what lets the order saga address an invoice it may or may not have
 * issued yet: `invoiceIdFor(orderId)` is the same value in the happy path and in
 * the compensation path, so no lookup table is needed.
 */
import { createHash } from 'node:crypto'

/** RFC 4122 DNS namespace; any fixed UUID works for a demo. */
const NAMESPACE = '6ba7b810-9dad-11d1-80b4-00c04fd430c8'

export function uuidv5(name: string, namespace = NAMESPACE): string {
  const ns = Buffer.from(namespace.replace(/-/g, ''), 'hex')
  const digest = createHash('sha1').update(Buffer.concat([ns, Buffer.from(name, 'utf8')])).digest()
  const bytes = Buffer.from(digest.subarray(0, 16))
  bytes[6] = (bytes[6]! & 0x0f) | 0x50 // version 5
  bytes[8] = (bytes[8]! & 0x3f) | 0x80 // RFC 4122 variant

  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/** One invoice per order, addressed by a key the saga can always recompute. */
export const invoiceIdFor = (orderId: string) => uuidv5(`invoice:${orderId}`)
