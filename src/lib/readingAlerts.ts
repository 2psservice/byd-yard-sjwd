/**
 * Readings out of range (07/12) — one place for every limit the yard checks:
 *   - % แบตเตอรี่ (SOC) ต่ำกว่า 20 %
 *   - เลขไมล์ เกิน 35 km
 *   - ลมยาง นอกเกณฑ์ของรุ่น (16/12, WI-OP-02 Preventive Maintenance 5.7): DOLPHIN 280–310 kPa · SEAL / SEALION 5 /
 *     SEALION 6 — and, by the admin, every other model — 300–350 kPa. A cluster that shows psi is held to the same
 *     limits converted (1 psi = 6.895 kPa).
 * Used by the warning popup (stations, Gate-out, save) and the red blinking numbers on the car card.
 */
import { tireReadings } from './tireReadings'

export const SOC_MIN = 20
export const MILEAGE_MAX_KM = 35
/** kPa per psi */
export const KPA_PER_PSI = 6.895
/** WI-OP-02 5.7: the tyre pressure each model must have, in kPa */
export const TIRE_KPA_DOLPHIN: readonly [number, number] = [280, 310]
export const TIRE_KPA_OTHER: readonly [number, number] = [300, 350]
const modelOf = (cells?: Record<string, string> | null) => (cells?.['Model name'] || cells?.['Model'] || '').trim()
/** the car's own range in kPa — by its model name (the sheet's "Model name" / "Model", or the unit's) */
export const tireRangeKpa = (model?: string): readonly [number, number] => (/DOLPHIN/i.test(model ?? '') ? TIRE_KPA_DOLPHIN : TIRE_KPA_OTHER)
/** the range in the unit the cluster shows; psi to one decimal (40.6–45.0) */
export function tireRange(model: string | undefined, unit: 'psi' | 'kPa'): { min: number; max: number } {
  const [lo, hi] = tireRangeKpa(model)
  if (unit === 'kPa') return { min: lo, max: hi }
  return { min: Math.round((lo / KPA_PER_PSI) * 10) / 10, max: Math.round((hi / KPA_PER_PSI) * 10) / 10 }
}
/** "280–310 kPa" · "40.6–45 psi" */
export const tireRangeText = (model: string | undefined, unit: 'psi' | 'kPa') => {
  const r = tireRange(model, unit)
  return `${r.min}–${r.max} ${unit}`
}

export type AlertKind = 'soc' | 'mileage' | 'tire'
export interface ReadingAlert {
  kind: AlertKind
  /** short Thai name: "% แบตเตอรี่", "เลขไมล์", "ลมยาง FL" */
  label: string
  /** the reading with its unit: "18%", "45 km", "300 kPa" */
  value: string
  /** the rule broken: "ต่ำกว่า 20%" */
  rule: string
  /** wheel for a tyre alert */
  wheel?: 'FL' | 'FR' | 'RL' | 'RR'
  /** a tyre over its range (not under) */
  high?: boolean
}

const num = (v: unknown): number | null => {
  const m = String(v ?? '').replace(/,/g, '').match(/\d+(?:\.\d+)?/)
  if (!m) return null
  const n = Number(m[0])
  return Number.isFinite(n) ? n : null
}

export const socLow = (v: unknown) => { const n = num(v); return n != null && n < SOC_MIN }
export const mileageHigh = (v: unknown) => { const n = num(v); return n != null && n > MILEAGE_MAX_KM }
/** A tyre reading against the car's range, in the unit the cluster shows: 'low' · 'high' · null (in range / no reading) */
export function tireState(v: unknown, unit: 'psi' | 'kPa', model?: string): 'low' | 'high' | null {
  const n = num(v)
  if (n == null || n <= 0) return null
  const r = tireRange(model, unit)
  return n < r.min ? 'low' : n > r.max ? 'high' : null
}
/** out of the car's range, either way — the red blinking number */
export const tireOff = (v: unknown, unit: 'psi' | 'kPa', model?: string) => tireState(v, unit, model) != null

/** Every reading in these cells that is out of range, in a fixed order (battery, mileage, FL FR RL RR). */
export function readingAlerts(cells?: Record<string, string> | null): ReadingAlert[] {
  const out: ReadingAlert[] = []
  const soc = num(cells?.['% SOC'])
  if (soc != null && soc < SOC_MIN) out.push({ kind: 'soc', label: '% แบตเตอรี่', value: `${soc}%`, rule: `ต่ำกว่า ${SOC_MIN}%` })
  const km = num(cells?.['Mileage'])
  if (km != null && km > MILEAGE_MAX_KM) out.push({ kind: 'mileage', label: 'เลขไมล์', value: `${km.toLocaleString()} km`, rule: `เกิน ${MILEAGE_MAX_KM} km` })
  const t = tireReadings(cells)
  const model = modelOf(cells)
  const r = tireRange(model, t.unit)
  const wheels = ['FL', 'FR', 'RL', 'RR'] as const
  t.values.forEach((v, i) => {
    const st = tireState(v, t.unit, model)
    if (!st) return
    out.push({
      kind: 'tire', wheel: wheels[i], label: `ลมยาง ${wheels[i]}`, value: `${v} ${t.unit}`, high: st === 'high',
      rule: st === 'low' ? `ต่ำกว่า ${r.min} ${t.unit}` : `เกิน ${r.max} ${t.unit}`,
    })
  })
  return out
}

/** Same check for a form that is being filled in (keys as the forms use them). */
export function formAlerts(values: { soc?: string; mileage?: string; tire?: Record<string, string>; model?: string }): ReadingAlert[] {
  const cells: Record<string, string> = {}
  if (values.model) cells['Model name'] = values.model
  if (values.soc) cells['% SOC'] = values.soc
  if (values.mileage) cells['Mileage'] = values.mileage
  for (const [k, v] of Object.entries(values.tire ?? {})) if (v) cells[k] = v
  return readingAlerts(cells)
}

/** A stable key for a set of alerts — "the operator already confirmed exactly these" */
export const alertsKey = (a: ReadingAlert[]) => a.map((x) => `${x.kind}${x.wheel ?? ''}=${x.value}`).join('|')

const WHEEL_TH = { FL: 'ล้อหน้าซ้าย', FR: 'ล้อหน้าขวา', RL: 'ล้อหลังซ้าย', RR: 'ล้อหลังขวา' } as const
/** Units read out loud the way staff say them */
const spokenValue = (v: string) => v
  .replace(/\s*psi$/i, ' พี เอส ไอ')
  .replace(/\s*kPa$/i, ' กิโลปาสกาล')
  .replace(/\s*km$/i, ' กิโลเมตร')
  .replace(/%$/, ' เปอร์เซ็นต์')
  .replace(/,/g, '')

/** What the phone says for one alert, e.g. "ค่าลมยาง ล้อหน้าขวา 30 พี เอส ไอ ต่ำกว่ามาตรฐาน" (07/12). */
export function alertSpeech(a: ReadingAlert): string {
  const v = spokenValue(a.value)
  if (a.kind === 'soc') return `แบตเตอรี่ ${v} ต่ำกว่ามาตรฐาน`
  if (a.kind === 'mileage') return `เลขไมล์ ${v} เกินมาตรฐาน`
  return `ค่าลมยาง ${a.wheel ? WHEEL_TH[a.wheel] + ' ' : ''}${v} ${a.high ? 'สูงกว่า' : 'ต่ำกว่า'}มาตรฐาน`
}

/** The whole announcement, one sentence per alert. */
export const alertsSpeech = (alerts: ReadingAlert[]) => alerts.map(alertSpeech).join(' . ')
