import { ago, money } from '../lib/format'
import type { HistoryStats } from '../types'

interface Props {
  stats: HistoryStats | null
}

export function Stats({ stats }: Props) {
  return (
    <div className="stats">
      <div>
        <span className="stat">{stats?.orders ?? 0}</span>
        <span className="muted">orders in the view</span>
      </div>
      <div>
        <span className="stat">{stats?.events ?? 0}</span>
        <span className="muted">projected events</span>
      </div>
      <div>
        <span className="stat">{money(stats?.gmvCents ?? 0)}</span>
        <span className="muted">projected value</span>
      </div>
      <div>
        <span className="stat">{ago(stats?.lastProjectedAt ?? null)}</span>
        <span className="muted">projection lag</span>
      </div>
    </div>
  )
}
