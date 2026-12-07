/**
 * Mileage limit: a new car in the yard should not have more than this on it
 * (04/12: 30 km · 07/12: 35 km — the limit lives in lib/readingAlerts with the other readings).
 */
import { MILEAGE_MAX_KM } from './readingAlerts'
export const MILEAGE_LIMIT_KM = MILEAGE_MAX_KM

/** The km in a Mileage cell ("21", "21 km", "1,234.5") — null when nothing is recorded. */
export function mileageKm(value: string | number | null | undefined): number | null {
  const m = String(value ?? '').replace(/,/g, '').match(/\d+(?:\.\d+)?/)
  if (!m) return null
  const n = Number(m[0])
  return Number.isFinite(n) ? n : null
}

/** Over the limit? Exactly 30 is still fine; nothing recorded is not "over". */
export function mileageOver(value: string | number | null | undefined, limit: number = MILEAGE_LIMIT_KM): boolean {
  const km = mileageKm(value)
  return km != null && km > limit
}
