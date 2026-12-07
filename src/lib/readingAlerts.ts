/**
 * Readings out of range (07/12) — one place for every limit the yard checks:
 *   - % แบตเตอรี่ (SOC) ต่ำกว่า 20 %
 *   - เลขไมล์ เกิน 35 km
 *   - ลมยาง ต่ำกว่า 35 psi (หรือ 310 kPa ถ้าหน้าปัดแสดง kPa)
 * Used by the warning popup (stations, Gate-out, save) and the red blinking numbers on the car card.
 */
import { tireReadings } from './tireReadings'

export const SOC_MIN = 20
export const MILEAGE_MAX_KM = 35
export const TIRE_MIN_PSI = 35
export const TIRE_MIN_KPA = 310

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
}

const num = (v: unknown): number | null => {
  const m = String(v ?? '').replace(/,/g, '').match(/\d+(?:\.\d+)?/)
  if (!m) return null
  const n = Number(m[0])
  return Number.isFinite(n) ? n : null
}

export const socLow = (v: unknown) => { const n = num(v); return n != null && n < SOC_MIN }
export const mileageHigh = (v: unknown) => { const n = num(v); return n != null && n > MILEAGE_MAX_KM }
/** A tyre reading is low against the limit of ITS unit — 300 kPa is low, 300 psi is not a reading anyone types. */
export const tireLow = (v: unknown, unit: 'psi' | 'kPa') => {
  const n = num(v)
  if (n == null || n <= 0) return false
  return unit === 'kPa' ? n < TIRE_MIN_KPA : n < TIRE_MIN_PSI
}

/** Every reading in these cells that is out of range, in a fixed order (battery, mileage, FL FR RL RR). */
export function readingAlerts(cells?: Record<string, string> | null): ReadingAlert[] {
  const out: ReadingAlert[] = []
  const soc = num(cells?.['% SOC'])
  if (soc != null && soc < SOC_MIN) out.push({ kind: 'soc', label: '% แบตเตอรี่', value: `${soc}%`, rule: `ต่ำกว่า ${SOC_MIN}%` })
  const km = num(cells?.['Mileage'])
  if (km != null && km > MILEAGE_MAX_KM) out.push({ kind: 'mileage', label: 'เลขไมล์', value: `${km.toLocaleString()} km`, rule: `เกิน ${MILEAGE_MAX_KM} km` })
  const t = tireReadings(cells)
  const wheels = ['FL', 'FR', 'RL', 'RR'] as const
  t.values.forEach((v, i) => {
    if (!tireLow(v, t.unit)) return
    out.push({
      kind: 'tire', wheel: wheels[i], label: `ลมยาง ${wheels[i]}`, value: `${v} ${t.unit}`,
      rule: `ต่ำกว่า ${t.unit === 'kPa' ? `${TIRE_MIN_KPA} kPa` : `${TIRE_MIN_PSI} psi`}`,
    })
  })
  return out
}

/** Same check for a form that is being filled in (keys as the forms use them). */
export function formAlerts(values: { soc?: string; mileage?: string; tire?: Record<string, string> }): ReadingAlert[] {
  const cells: Record<string, string> = {}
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
  return `ค่าลมยาง ${a.wheel ? WHEEL_TH[a.wheel] + ' ' : ''}${v} ต่ำกว่ามาตรฐาน`
}

/** The whole announcement, one sentence per alert. */
export const alertsSpeech = (alerts: ReadingAlert[]) => alerts.map(alertSpeech).join(' . ')
