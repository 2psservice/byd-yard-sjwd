/**
 * "ถ่ายหน้าปัด" → Claude reads the photo and pre-fills the form (04/12).
 *
 * The photo goes to /api/read-dash (a server function that holds the Claude API key); what comes
 * back is only what is visible on the screen — % SOC, odometer, the four tyre pressures. Staff
 * still check every number against the photo before Save, and anything they already typed is
 * never overwritten. Not set up / offline / unreadable photo = nothing happens, they type as before.
 */
export interface DashReading {
  soc: number | null
  odoKm: number | null
  tire: { fl: number | null; fr: number | null; rl: number | null; rr: number | null }
  tireUnit: 'kPa' | 'psi' | 'bar' | null
}

const READ_URL = '/api/read-dash'
const TIMEOUT_MS = 30_000

// the logged-in session token — useYard wires the reader (same pattern as photoStore; no store import here)
let sessionToken: () => string | null = () => null
export function setDashSessionToken(get: () => string | null): void { sessionToken = get }

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null)

/** Keep only believable numbers from the server's answer — a reading is a suggestion, never trusted blindly. */
export function cleanReading(raw: unknown): DashReading | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const t = (r.tire && typeof r.tire === 'object' ? r.tire : {}) as Record<string, unknown>
  const soc = num(r.soc)
  const unit = r.tireUnit === 'kPa' || r.tireUnit === 'psi' || r.tireUnit === 'bar' ? r.tireUnit : null
  const out: DashReading = {
    soc: soc != null && soc <= 100 ? soc : null,
    odoKm: num(r.odoKm),
    tire: { fl: num(t.fl), fr: num(t.fr), rl: num(t.rl), rr: num(t.rr) },
    tireUnit: unit,
  }
  return hasAnyReading(out) ? out : null
}

export const hasAnyReading = (r: DashReading): boolean =>
  r.soc != null || r.odoKm != null || Object.values(r.tire).some((v) => v != null)

/** Send the photo (a JPEG data-URL) to be read. null = no reading (not set up, offline, unreadable …) — never throws. */
export async function readDash(dataUrl: string): Promise<DashReading | null> {
  if (!dataUrl.startsWith('data:')) return null
  try {
    const blob = await (await fetch(dataUrl)).blob()
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
    const res = await fetch(READ_URL, {
      method: 'POST',
      body: blob,
      headers: { 'content-type': blob.type || 'image/jpeg', ...(sessionToken() ? { 'x-sjwd-token': sessionToken()! } : {}) },
      signal: ctrl.signal,
    })
    clearTimeout(timer)
    if (!res.ok) return null // 501 = not set up yet; anything else = type the values as before
    const body = (await res.json()) as { reading?: unknown }
    return cleanReading(body.reading)
  } catch {
    return null
  }
}

const str = (n: number | null): string => (n == null ? '' : String(n))

/** Form values the reading offers. Tyre pressures go in as displayed (the cluster shows kPa). */
export function readingValues(r: DashReading): Record<string, string> {
  return {
    '% SOC': str(r.soc),
    'Mileage': str(r.odoKm),
    'Tire Pressure FL': str(r.tire.fl),
    'Tire Pressure FR': str(r.tire.fr),
    'Tire Pressure RL': str(r.tire.rl),
    'Tire Pressure RR': str(r.tire.rr),
  }
}

/**
 * Merge a reading into the form: only EMPTY fields are filled — what a person typed always stays.
 * Returns the new values and which keys were filled (for the "AI filled" note).
 */
export function fillFromReading(current: Record<string, string>, r: DashReading): { values: Record<string, string>; filled: string[] } {
  const offered = readingValues(r)
  const values = { ...current }
  const filled: string[] = []
  for (const [k, v] of Object.entries(offered)) {
    if (!v || (current[k] ?? '').trim()) continue
    values[k] = v
    filled.push(k)
  }
  return { values, filled }
}

/** One line for the photo box: "SOC 28% · ODO 12 km · ลมยาง 317 / 300 / 347 / 345 kPa". */
export function readingSummary(r: DashReading): string {
  const parts: string[] = []
  if (r.soc != null) parts.push(`SOC ${r.soc}%`)
  if (r.odoKm != null) parts.push(`ODO ${r.odoKm} km`)
  const t = [r.tire.fl, r.tire.fr, r.tire.rl, r.tire.rr]
  if (t.some((v) => v != null)) parts.push(`ลมยาง ${t.map((v) => (v == null ? '—' : v)).join(' / ')}${r.tireUnit ? ` ${r.tireUnit}` : ''}`)
  return parts.join(' · ')
}
