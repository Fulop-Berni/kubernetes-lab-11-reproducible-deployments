const eur = new Intl.NumberFormat('en-IE', { style: 'currency', currency: 'EUR' })

export const money = (cents: number) => eur.format(cents / 100)

export const clock = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour12: false })

export const short = (id: string) => id.slice(0, 8)

/** "0.4s ago" / "12s ago" / "3m ago", for projection lag. */
export function ago(iso: string | null): string {
  if (!iso) return 'never'
  const seconds = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000)
  if (seconds < 1) return 'just now'
  if (seconds < 60) return `${seconds.toFixed(seconds < 10 ? 1 : 0)}s ago`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  return `${Math.floor(minutes / 60)}h ago`
}
