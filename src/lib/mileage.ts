/**
 * Mileage limit (04/12): a new car in the yard should not have more than 30 km on it.
 * PDI / PM / Final Check warn when the reading is over; Gate-out asks for an explicit confirm.
 */
export const MILEAGE_LIMIT_KM = 30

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
