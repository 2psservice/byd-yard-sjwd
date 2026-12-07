/**
 * EV Charging QR at the charger (07/12) — finish a charge without logging in.
 *
 * Staff unplugged cars and walked away without recording "หลังชาร์จ", so the board showed 11 cars
 * charging on 2 chargers. A QR sticker on each charger head opens /ev-qr: no login, the cars still
 * charging at that yard, tap one, photograph the battery screen, type the %, done.
 *
 * The QR carries a key (k) made on the server from a secret only the server knows, per yard + head.
 * Anyone holding the sticker's link can finish a charge at that yard — the same thing a logged-in
 * worker can do — and nothing else: no other yard, no other table, no reading of the rest of the app.
 * Recorded as "QR หัวชาร์จ 1" (no name — the yard chose not to ask who).
 */
import { type EvCharge, chargeMs, evCellText, resumeCharge, SOC_CELL, EV_CELL } from './evCharging'

export const QR_KEY_LEN = 22

/** Who the round is recorded by when finished from the charger's QR. */
export const qrBy = (head: number | string) => `QR หัวชาร์จ ${head}`

/** Heads a yard can have (stickers are printed per head). */
export const MAX_HEADS = 10
export const validHead = (h: unknown): number | null => {
  const n = Number(h)
  return Number.isInteger(n) && n >= 1 && n <= MAX_HEADS ? n : null
}

const b64url = (bytes: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

/** The sticker's key: HMAC-SHA256(secret, "ev-qr:v1:<site>:<head>"), first 22 base64url chars. Server only. */
export async function evQrKey(secret: string, site: string, head: number): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`ev-qr:v1:${site}:${head}`))
  return b64url(sig).slice(0, QR_KEY_LEN)
}

/** Constant-time compare of the key in a scanned link with the one the server makes. */
export async function evQrKeyOk(secret: string, site: string, head: number, k: string): Promise<boolean> {
  if (!secret || !site || typeof k !== 'string' || k.length !== QR_KEY_LEN) return false
  const want = await evQrKey(secret, site, head)
  let diff = 0
  for (let i = 0; i < QR_KEY_LEN; i++) diff |= want.charCodeAt(i) ^ k.charCodeAt(i)
  return diff === 0
}

/** The link printed in the QR. */
export const evQrLink = (origin: string, site: string, head: number, k: string) =>
  `${origin.replace(/\/$/, '')}/ev-qr?s=${encodeURIComponent(site)}&h=${head}&k=${encodeURIComponent(k)}`

/** % typed on the QR page: a whole number 0–100, else null. */
export const qrPct = (v: unknown): number | null => {
  const t = typeof v === 'number' ? '' : String(v ?? '').trim()
  if (typeof v !== 'number' && !/^\d{1,3}$/.test(t)) return null
  const n = typeof v === 'number' ? v : Number(t)
  return Number.isInteger(n) && n >= 0 && n <= 100 ? n : null
}

/** The round finished from the QR — same as the station's "หลังชาร์จ" save (a pause still open ends now). */
export function finishByQr(c: EvCharge, pct: number, photo: string, head: number, at: number): EvCharge {
  const by = qrBy(head)
  return { ...resumeCharge(c, by, at), afterPhoto: photo, afterPct: pct, afterAt: at, afterBy: by, updatedAt: at }
}

/**
 * The car's sheet cells after a QR finish — what the station writes (EV summary + the % SOC just read),
 * so Units and the readings alert see the charged battery, not the % from before charging.
 * `tzOffsetMs` shifts the times shown in the summary text to the yard's clock (the server runs in UTC).
 */
export function qrSheetCells(c: EvCharge, tzOffsetMs = 0): Record<string, string> {
  const shift = (t: number) => (t ? t + tzOffsetMs : t)
  const shown: EvCharge = {
    ...c, beforeAt: shift(c.beforeAt), afterAt: shift(c.afterAt),
    pauses: c.pauses?.map((p) => ({ ...p, at: shift(p.at), ...(p.until ? { until: shift(p.until) } : {}) })),
  }
  return { [EV_CELL]: evCellText(shown), ...(c.afterPct != null ? { [SOC_CELL]: String(c.afterPct) } : {}) }
}

/** Charged time in this round (for the "done" screen). */
export const qrChargedMs = (c: EvCharge) => chargeMs(c, c.afterAt || Date.now())
