/**
 * Tyre pressure per wheel for display (Check → ข้อมูล).
 *
 * Sources, best first:
 *   1. the per-wheel cells "Tire Pressure FL/FR/RL/RR" (always psi — the station form's unit)
 *   2. the combined "Tire Pressure" cell: "37 / 36 / 37 / 36 psi" (new) or "320 / 318 / 315 / 316" (older kPa)
 * The unit written once at the end of the combined cell belongs to all four values,
 * so it is stripped from the last one. A combined value with no unit is psi when the
 * numbers are psi-sized, kPa when they are large (the older readings).
 */
export type TireUnit = 'psi' | 'kPa'
export interface TireReadings { values: [string, string, string, string]; unit: TireUnit }

const WHEELS = ['FL', 'FR', 'RL', 'RR'] as const
const num = (s: string) => {
  const m = String(s ?? '').match(/\d+(?:\.\d+)?/)
  return m ? m[0] : ''
}

export function tireReadings(cells?: Record<string, string> | null): TireReadings {
  const perWheel = WHEELS.map((w) => num(cells?.[`Tire Pressure ${w}`] ?? ''))
  if (perWheel.some(Boolean)) return { values: perWheel as TireReadings['values'], unit: 'psi' }

  const raw = String(cells?.['Tire Pressure'] ?? '')
  const parts = raw.split('/').map(num)
  const values = WHEELS.map((_, i) => parts[i] ?? '') as TireReadings['values']
  let unit: TireUnit
  if (/kpa/i.test(raw)) unit = 'kPa'
  else if (/psi/i.test(raw)) unit = 'psi'
  else unit = values.some((v) => v && Number(v) > 100) ? 'kPa' : 'psi'
  return { values, unit }
}
