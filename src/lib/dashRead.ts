/**
 * Dashboard photo → readings. Staff photograph the instrument cluster; the
 * /api/dash-read Pages Function asks Claude to read SOC, ODO and the four tyre
 * pressures. The form is filled from that answer and staff still press Save —
 * anything they type over is recorded as "แก้มือ" next to the photo, so a
 * made-up number can be checked against the picture later.
 */
import { compressToDataUrl } from './photo'
import { storePhoto, photoSessionToken } from './photoStore'
import { TIRE_WHEELS, TIRE_SPEC } from '../components/MeasurementField'

const READ_URL = '/api/dash-read'
const TIMEOUT_MS = 45_000

/** Answer of /api/dash-read (see functions/api/dash-read.ts). */
export type DashReading = {
  soc: number | null
  odo: number | null
  unit: 'psi' | 'kPa' | 'bar' | null
  FL: number | null
  FR: number | null
  RL: number | null
  RR: number | null
  readable: boolean
  note: string
}

export type DashResult = {
  /** short R2 URL, or the data-URL when upload wasn't possible */
  photo: string
  /** tracking cell key → value the AI read ('% SOC', 'Mileage', 'Tire Pressure FL'…) */
  fields: Record<string, string>
  /** why some/all values are missing — shown under the photo */
  note: string
}

/** Convert one tyre reading to the unit the form records in. */
export function toTireUnit(v: number, from: DashReading['unit']): number {
  const kpa = from === 'kPa' ? v : from === 'bar' ? v * 100 : v * 6.894757
  const out = TIRE_SPEC.unit === 'kPa' ? kpa : kpa / 6.894757
  return Math.round(out)
}

/** AI answer → form fields. Missing values are simply absent (left for typing). */
export function readingToFields(r: DashReading): Record<string, string> {
  const f: Record<string, string> = {}
  if (r.soc != null) f['% SOC'] = String(Math.round(r.soc))
  if (r.odo != null) f['Mileage'] = String(Math.round(r.odo))
  for (const w of TIRE_WHEELS) {
    const v = r[w.en]
    if (v != null) f[w.key] = String(toTireUnit(v, r.unit))
  }
  return f
}

const SHORT: Record<string, string> = { '% SOC': 'SOC', Mileage: 'Mileage' }
const shortName = (key: string) => SHORT[key] ?? key.replace('Tire Pressure ', '')

/**
 * What the save records in DASH_SOURCE_CELL: "AI" when every AI value was kept,
 * "AI · แก้มือ: FL,Mileage" when staff changed (or cleared) some of them.
 * Empty when no photo was read.
 */
export function dashSource(ai: Record<string, string>, final: Record<string, string>): string {
  const keys = Object.keys(ai)
  if (!keys.length) return ''
  const edited = keys.filter(k => (final[k] ?? '').trim() !== ai[k]).map(shortName)
  return edited.length ? `AI · แก้มือ: ${edited.join(',')}` : 'AI'
}

/** Per-field tag shown beside the input: AI-filled, or AI-filled then changed. */
export function fieldTag(ai: Record<string, string>, key: string, value: string): 'AI' | 'แก้มือ' | undefined {
  if (!(key in ai)) return undefined
  return value.trim() === ai[key] ? 'AI' : 'แก้มือ'
}

/** Compress, upload and read one dashboard photo. Throws a Thai message on failure. */
export async function readDashboard(file: File): Promise<DashResult> {
  // larger than the 900 px damage photos — the small psi digits must stay legible
  const dataUrl = await compressToDataUrl(file, 1280)
  // keep the photo even when the AI can't help — it is the evidence either way
  const [stored, asked] = await Promise.allSettled([storePhoto(dataUrl), askAi(dataUrl)])
  const photo = stored.status === 'fulfilled' ? stored.value : dataUrl
  if (asked.status === 'rejected') {
    return { photo, fields: {}, note: asked.reason instanceof Error ? asked.reason.message : 'AI อ่านหน้าปัดไม่สำเร็จ — กรอกเอง' }
  }
  const reading = asked.value
  if (!reading.readable) return { photo, fields: {}, note: reading.note || 'อ่านหน้าปัดไม่ได้ — ถ่ายใหม่ให้เห็นหน้าปัดชัด ๆ หรือกรอกเอง' }
  const fields = readingToFields(reading)
  const missing = ['% SOC', 'Mileage', ...TIRE_WHEELS.map(w => w.key)].filter(k => !(k in fields))
  const note = reading.note || (missing.length ? `อ่านไม่ได้: ${missing.map(shortName).join(', ')} — กรอกเอง` : '')
  return { photo, fields, note }
}

async function askAi(dataUrl: string): Promise<DashReading> {
  const blob = await (await fetch(dataUrl)).blob()
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
  let res: Response
  try {
    const token = photoSessionToken()
    res = await fetch(READ_URL, {
      method: 'POST', body: blob, signal: ctrl.signal,
      headers: { 'content-type': blob.type || 'image/jpeg', ...(token ? { 'x-sjwd-token': token } : {}) },
    })
  } catch {
    throw new Error('ส่งรูปให้ AI ไม่ได้ (เน็ตหลุดหรือช้าเกินไป) — ลองใหม่ หรือกรอกเอง')
  } finally { clearTimeout(timer) }
  if (res.status === 501 || res.status === 404) throw new Error('ยังไม่ได้เปิดใช้ AI อ่านหน้าปัด — เก็บรูปไว้แล้ว กรอกค่าเอง')
  if (res.status === 401) throw new Error('ต้องล็อกอินใหม่ก่อนใช้ AI อ่านหน้าปัด')
  if (!res.ok) throw new Error('AI อ่านหน้าปัดไม่สำเร็จ — ลองถ่ายใหม่ หรือกรอกเอง')
  return (await res.json()) as DashReading
}
