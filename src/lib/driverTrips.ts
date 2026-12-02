/**
 * Driver trips in the cloud (01/12). A drive used to live only on the phone that drove it — the
 * Tracking page and the car popup on an admin PC read 0 trips / 0 drivers. Each finished drive is
 * now saved to the `driver_trips` table (supabase-driver-trips.sql): who, from → to, start/end,
 * distance, speed, and the GPS path thinned to a few hundred points for the route map.
 */
import type { GpsPoint, Trip } from '../types'
import { parseYardLocCode, blockCode } from './groupingImport'
import { haversineM } from './geo'

export const TRIP_PATH_MAX = 200

/** Keep at most `max` points, evenly spaced, always the first and the last. */
export function thinPath(path: GpsPoint[], max = TRIP_PATH_MAX): GpsPoint[] {
  if (path.length <= max) return path
  const out: GpsPoint[] = []
  const step = (path.length - 1) / (max - 1)
  for (let i = 0; i < max; i++) out.push(path[Math.round(i * step)])
  return out
}

export interface TripSummary { durationSec: number; distanceM: number; avgKmh: number; maxKmh: number }

export function tripSummary(t: Trip): TripSummary {
  const end = t.endedAt ?? t.path[t.path.length - 1]?.t ?? t.startedAt
  const durationSec = Math.max(0, Math.round((end - t.startedAt) / 1000))
  let distanceM = t.distanceM ?? 0
  if (!t.distanceM) for (let i = 1; i < t.path.length; i++) distanceM += haversineM(t.path[i - 1], t.path[i])
  distanceM = Math.round(distanceM)
  const maxKmh = Math.round(t.path.reduce((m, p) => Math.max(m, p.speed ?? 0), 0))
  const avgKmh = durationSec > 0 ? Math.round((distanceM / durationSec) * 3.6) : 0
  return { durationSec, distanceM, avgKmh, maxKmh }
}

/** cloud row ⇄ Trip */
export interface DriverTripRow {
  id: string; vin: string; site_id: string | null; driver: string
  from_label: string | null; to_label: string | null
  started_at: string; ended_at: string | null
  distance_m: number | null; avg_kmh: number | null; max_kmh: number | null
  sim: boolean | null; path: GpsPoint[] | null
}
export function tripToRow(t: Trip, site?: string | null): DriverTripRow {
  const s = tripSummary(t)
  return {
    id: t.id, vin: t.vin, site_id: site ?? null, driver: t.driver,
    from_label: t.from ?? null, to_label: t.to ?? null,
    started_at: new Date(t.startedAt).toISOString(), ended_at: t.endedAt ? new Date(t.endedAt).toISOString() : null,
    distance_m: s.distanceM, avg_kmh: s.avgKmh, max_kmh: s.maxKmh, sim: !!t.sim,
    path: thinPath(t.path),
  }
}
export function rowToTrip(r: DriverTripRow): Trip {
  return {
    id: r.id, vin: r.vin, driver: r.driver ?? '',
    startedAt: Date.parse(r.started_at), endedAt: r.ended_at ? Date.parse(r.ended_at) : undefined,
    from: r.from_label ?? undefined, to: r.to_label ?? undefined,
    path: Array.isArray(r.path) ? r.path : [], distanceM: r.distance_m ?? undefined, sim: r.sim ?? undefined,
  }
}

/** This device's trips and the cloud's, one per id (this device's copy keeps its full path), oldest first. */
export function mergeTrips(local: Trip[], cloud: Trip[]): Trip[] {
  const by = new Map<string, Trip>()
  for (const t of cloud) by.set(t.id, t)
  for (const t of local) by.set(t.id, t)
  return [...by.values()].sort((a, b) => a.startedAt - b.startedAt)
}

// ── which of this device's drives are already in the cloud (so a boot upload sends each one once) ──
const SYNCED_KEY = 'sjwd-trips-synced'
export function syncedTripIds(): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem(SYNCED_KEY) || '[]') as string[]) } catch { return new Set() }
}
export function markTripsSynced(ids: string[]): void {
  if (!ids.length) return
  try {
    const all = [...syncedTripIds(), ...ids]
    localStorage.setItem(SYNCED_KEY, JSON.stringify(all.slice(-500))) // the device keeps ≤30 trips; 500 is plenty
  } catch { /* storage full / private mode — the next boot simply re-sends (upsert by id, no duplicates) */ }
}
/** Finished drives this device holds that the cloud does not have yet (real cars only). */
export function tripsToBackfill(trips: Trip[], isRealCar: (vin: string) => boolean, synced = syncedTripIds()): Trip[] {
  return trips.filter((t) => t.endedAt && !synced.has(t.id) && isRealCar(t.vin))
}

// ── labels: where a drive started / ended ─────────────────────────────────────────
/** placeholder destination a free drive carried until the driver typed the spot (01/12 builds) */
export const PENDING_DEST = 'ตำแหน่งที่จอดจริง'
const LOC_FIELDS = new Set(['Location', 'location', '__location'])
/** "M0601" → "M06" (the lane, as the yard writes it); anything else as is */
export const laneOfLoc = (loc: string): string => {
  const p = parseYardLocCode(loc)
  return p ? `${blockCode(p.block)}${String(p.slot).padStart(2, '0')}` : loc
}
/**
 * Drives saved before the destination was written back (01/12, between #733 and #735) read
 * "Gate → ตำแหน่งที่จอดจริง". The spot the driver typed IS in the car's history — the Location line
 * logged when the drive ended — so read it from there ("M06"); "Gate" reads as "Preload".
 */
export function labelTrips(trips: Trip[], history: { at?: number; field?: string; from?: string; to?: string }[] = []): Trip[] {
  const locs = history.filter((h) => h.field && LOC_FIELDS.has(h.field) && h.at && (h.to ?? '').trim())
  return trips.map((t) => {
    let to = t.to
    if ((!to || to === PENDING_DEST) && t.endedAt) {
      const end = t.endedAt
      // the Location line is written as the drive ends (after the cloud answers) — the closest one around it
      const hit = locs
        .filter((h) => (h.at as number) >= t.startedAt - 60_000 && (h.at as number) <= end + 5 * 60_000)
        .sort((a, b) => Math.abs((a.at as number) - end) - Math.abs((b.at as number) - end))[0]
      to = hit ? laneOfLoc(hit.to as string) : to
    } else if (to) to = laneOfLoc(to)
    const from = t.from === 'Gate' ? 'Preload' : t.from ? laneOfLoc(t.from) : t.from
    return to === t.to && from === t.from ? t : { ...t, to, from }
  })
}
