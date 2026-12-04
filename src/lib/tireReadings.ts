/**
 * Tyre pressure per wheel for display (Check → ข้อมูล, stations, Gate-out, admin popup).
 *
 * Sources, best first:
 *   1. the per-wheel cells "Tire Pressure FL/FR/RL/RR"
 *   2. the combined "Tire Pressure" cell: "37 / 36 / 37 / 36 psi" (new) or "320 / 318 / 315 / 316" (older)
 * The unit written once at the end of the combined cell belongs to all four values,
 * so it is stripped from the last one.
 *
 * The unit is decided by the numbers, not by the label: a car tyre is ~30–45 psi but
 * ~200–350 kPa, so anything over 100 is kPa. Readings typed in kPa into the psi form
 * ("322" in a cell that the form saved as "… psi") must not be shown as 322 psi (04/12).
 */
export type TireUnit = 'psi' | 'kPa'
export interface TireReadings { values: [string, string, string, string]; unit: TireUnit }

const WHEELS = ['FL', 'FR', 'RL', 'RR'] as const
const num = (s: string) => {
  const m = String(s ?? '').match(/\d+(?:\.\d+)?/)
  return m ? m[0] : ''
}
const KPA_ABOVE = 100

export function tireReadings(cells?: Record<string, string> | null): TireReadings {
  let values = WHEELS.map((w) => num(cells?.[`Tire Pressure ${w}`] ?? '')) as TireReadings['values']
  if (!values.some(Boolean)) {
    const parts = String(cells?.['Tire Pressure'] ?? '').split('/').map(num)
    values = WHEELS.map((_, i) => parts[i] ?? '') as TireReadings['values']
  }
  const unit: TireUnit = values.some((v) => v && Number(v) > KPA_ABOVE) ? 'kPa' : 'psi'
  return { values, unit }
}
