/**
 * One car across every yard it has been in (08/12) — the Work tab lists, under Gate In / PDI /
 * Final Check / PM / Gate Out, which yard did it and when:
 *
 *   Gate In   60 RAI 01/12/2026 · NYB2 05/12/2026 · RAYONG #2 08/12/2026
 *   PM        PM1 60 RAI 01/12/2026 · PM2 NYB2 05/12/2026 …
 *
 * A closed round is a TripSnapshot under __trips (yard, gate in / out, the inspection cells as they stood
 * when the car left); the live cells are the round at the yard the car is in now.
 */
import { tripsOf, type TripSnapshot } from './tripHistory'
import { defaultColumns, type Column } from './trackingColumns'
import { fmtGateOutStamp, gateOutScanMs } from './carStatus'
import type { RowEvent, TrackRow } from './excelTracking'

export interface YardStep {
  /** which slot of a ladder: "PDI", "RE PDI #1", "PM2" … (none for Gate In / Gate Out) */
  label?: string
  yard: string
  date: string
  by?: string
}

type Row = Pick<TrackRow, 'cells' | 'history'>
const clean = (s?: string) => (s ?? '').trim()
const yardOf = (t: TripSnapshot) => clean(t.yard) || '—'
const liveYard = (cells: Record<string, string>) => clean(cells['Location yard']) || '—'

/** has the car been in more than one yard (a round already closed)? */
export const hasYardHistory = (row: Row): boolean => tripsOf(row.cells).length > 0

/** every arrival: the closed rounds in order, then the yard the car is in now */
export function gateInByYard(row: Row): YardStep[] {
  const out: YardStep[] = []
  for (const t of tripsOf(row.cells)) {
    const date = clean(t.gateIn) || clean(t.cells['Gate In (Rayong yard)']) || clean(t.cells['Gate In Date'])
    if (date) out.push({ yard: yardOf(t), date, by: clean(t.cells['Gate In Inspector']) || undefined })
  }
  const c = row.cells
  const now = clean(c['Gate In (Rayong yard)'])
  if (now) out.push({ yard: liveYard(c), date: now, by: clean(c['Gate In Inspector']) || undefined })
  return out
}

/** every departure: a closed round left when its gate-out was scanned, else when the round was closed */
export function gateOutByYard(row: Row): YardStep[] {
  const out: YardStep[] = []
  // who scanned it out: the history line that wrote this very stamp
  const scannedBy = (stamp: string) => (row.history ?? []).find((h) => h.field === 'Gate Out time stamp' && clean(h.to) === stamp)?.by
  for (const t of tripsOf(row.cells)) {
    const ms = gateOutScanMs(t.cells) || t.closedAt || 0
    const date = clean(t.gateOut) || clean(t.cells['Gate Out time stamp']) || (ms ? fmtGateOutStamp(ms) : '')
    if (date) out.push({ yard: yardOf(t), date, by: scannedBy(date) })
  }
  const c = row.cells
  const now = clean(c['Gate Out time stamp'])
  if (now) out.push({ yard: liveYard(c), date: now, by: scannedBy(now) })
  return out
}

const shortLabel = (key: string) => key.replace(/^RE PDI\s+Date\s+#/, 'RE PDI #')

/**
 * Which yard filled each slot of a date ladder (PDI / RE PDI / PM1…15 / Final check date).
 * The slot belongs to the earliest round that can be shown to have had it: the first closed round whose
 * snapshot carries the value, or the round the value was first written in (its history line) — whichever is
 * earlier. With neither, the yard the car is in now did it.
 */
export function stationByYard(row: Row, keys: readonly string[], columns?: Column[]): YardStep[] {
  const trips = tripsOf(row.cells)
  const cols = columns ?? defaultColumns()
  const roundAt = (at: number) => { const i = trips.findIndex((t) => at <= (t.closedAt || 0)); return i < 0 ? trips.length : i }
  const out: YardStep[] = []
  for (const key of keys) {
    const value = clean(row.cells[key])
    if (!value) continue
    const label = cols.find((c) => c.key === key)?.label
    // the write itself — not a later re-save of the same day, which logs from === to
    let first: RowEvent | undefined
    for (const h of row.history ?? []) {
      if ((h.field !== key && h.field !== label) || clean(h.to) !== value || clean(h.from) === value) continue
      if (!first || h.at < first.at) first = h
    }
    const snap = trips.findIndex((t) => clean(t.cells[key]) === value)
    const cand = [snap >= 0 ? snap : Infinity, first ? roundAt(first.at) : Infinity]
    const idx = Math.min(...cand, trips.length)
    out.push({ label: shortLabel(key), yard: idx < trips.length ? yardOf(trips[idx]) : liveYard(row.cells), date: value, by: first?.by })
  }
  return out
}
