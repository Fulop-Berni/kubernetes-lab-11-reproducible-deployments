/**
 * Invoice numbering: a Postgres sequence, as in the Kafka version. The
 * difference is that `issue` runs inside one transaction, so a replayed
 * workflow step either finds the invoice already there or takes exactly one
 * number.
 */
import { sql, type Kysely } from 'kysely'
import type { Database } from '../../../shared/db.ts'
import { eventStoreMigrations, type Migration } from '../../../shared/migrations.ts'
import type { Executor } from '../../../shared/eventstore.ts'

export const invoiceMigrations: Migration[] = [
  ...eventStoreMigrations,
  {
    name: '002_invoice_number_sequence',
    async up(db: Kysely<Database>) {
      await sql`create sequence if not exists invoice_number_seq start 1`.execute(db)
    },
  },
]

export async function nextInvoiceNumber(db: Executor): Promise<string> {
  const result = await sql<{ value: string }>`select nextval('invoice_number_seq') as value`.execute(db)
  const sequence = Number(result.rows[0]?.value ?? 0)
  return `INV-${new Date().getUTCFullYear()}-${String(sequence).padStart(4, '0')}`
}
