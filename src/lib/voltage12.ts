/**
 * The 12V battery reading (07/12): required on every PM / PDI / Final Check save, and typed as
 * at most two digits before the point — "13.24", "9.8". Staff typed "134" for 13.4 V.
 *
 * While typing, a third digit with no point yet becomes the first decimal ("134" → "13.4",
 * so typing 1-3-2-4 gives "13.24"); at most two decimals; anything but digits and one point is dropped.
 */
export const V12_KEY = 'Voltage of 12V'
const V12_RE = /^\d{1,2}(\.\d{1,2})?$/

export function formatV12Input(raw: string): string {
  let s = raw.replace(/,/g, '.').replace(/[^\d.]/g, '')
  const dot = s.indexOf('.')
  if (dot >= 0) s = s.slice(0, dot + 1) + s.slice(dot + 1).replace(/\./g, '')
  let [int, dec] = s.includes('.') ? s.split('.') as [string, string] : [s, undefined]
  // digits past the second before the point are the start of the decimals ("134" → "13.4", "134.5" → "13.45")
  if (int.length > 2) { dec = int.slice(2) + (dec ?? ''); int = int.slice(0, 2) }
  if (dec !== undefined) return `${int}.${dec.slice(0, 2)}`
  return int
}

/** A complete reading: 1–2 digits, optional point and 1–2 decimals, between 1 and 20 V. */
export function v12Valid(s: string): boolean {
  const t = s.trim()
  if (!V12_RE.test(t)) return false
  const n = Number(t)
  return n >= 1 && n <= 20
}

/** What's wrong with the field, for the message under it ('' = fine). */
export function v12Problem(s: string): string {
  if (!s.trim()) return 'ต้องกรอกแบต 12V'
  if (!v12Valid(s)) return 'ใส่แบบ 13.24 (ไม่เกิน 2 หลักหน้าจุด)'
  return ''
}
