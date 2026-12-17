// Cloudflare Pages Function — finish an EV charge from the QR sticker on the charger (07/12). No login.
//
//   GET  /api/ev-qr?s=<site>&h=<head>&k=<key>
//     → 200 { site: { id, name }, head, charging: [{ id, vin, model, color, beforePct, beforeAt, paused }] }
//   POST /api/ev-qr   { s, h, k, id, pct, photo }   photo = JPEG data URL of the battery screen
//     → 200 { ok, vin, beforePct, afterPct, chargedMs }   · 409 already finished · 404 not at this yard
//   401 wrong / missing key · 501 not set up
//
// The key in the sticker is HMAC(EV_QR_SECRET, yard + head) (src/lib/evQr.ts). A sticker works for its own yard only,
// and only finishes rounds that are still charging there. ev_charges and tracking_rows (yard_cars once cars_mode
// is flipped — the car's open record at this yard) are written with the
// anon key exactly like the app does (same table policies); the photo goes to R2 like every other photo.
//
// Uses: SUPABASE_URL, SUPABASE_ANON_KEY (already set) · PHOTOS (R2 binding, already bound)
//       EV_QR_SECRET (secret, one-time setup: Cloudflare Pages → Settings → Variables and Secrets, any long random
//       text; changing it later makes every printed sticker stop working) — LOGIN_PEPPER is used if it is not set

import { evQrKeyOk, finishByQr, qrChargedMs, qrPct, qrSheetCells, qrBy, validHead } from '../../../src/lib/evQr'
import type { EvCharge, EvPause } from '../../../src/lib/evCharging'

interface Env {
  SUPABASE_URL?: string
  SUPABASE_ANON_KEY?: string
  LOGIN_PEPPER?: string
  /** the stickers' own secret (07/12) — LOGIN_PEPPER is used only if this one is not set */
  EV_QR_SECRET?: string
  PHOTOS?: { put(key: string, value: ArrayBuffer, opts?: { httpMetadata?: { contentType?: string } }): Promise<unknown> }
}
type Ctx = { request: Request; env: Env }

const BKK_MS = 7 * 3600_000
const MAX_PHOTO = 2 * 1024 * 1024
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } })

function rest(env: Env) {
  const base = `${env.SUPABASE_URL!.replace(/\/$/, '')}/rest/v1`
  const h = { apikey: env.SUPABASE_ANON_KEY!, authorization: `Bearer ${env.SUPABASE_ANON_KEY}`, 'content-type': 'application/json' }
  return {
    get: (path: string) => fetch(`${base}/${path}`, { headers: h }),
    patch: (path: string, body: unknown) => fetch(`${base}/${path}`, { method: 'PATCH', headers: { ...h, prefer: 'return=representation' }, body: JSON.stringify(body) }),
  }
}

async function checkKey(env: Env, s: unknown, h: unknown, k: unknown): Promise<{ site: string; head: number } | Response> {
  if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY || !(env.EV_QR_SECRET || env.LOGIN_PEPPER)) return json({ error: 'not configured' }, 501)
  const site = typeof s === 'string' ? s : ''
  const head = validHead(h)
  if (!site || !head || !(await evQrKeyOk((env.EV_QR_SECRET || env.LOGIN_PEPPER)!, site, head, String(k ?? '')))) return json({ error: 'QR ไม่ถูกต้อง' }, 401)
  return { site, head }
}

const msOf = (v: unknown) => (v ? new Date(String(v)).getTime() || 0 : 0)
const pausesOf = (v: unknown): EvPause[] => Array.isArray(v)
  ? v.filter((p) => p && Number(p.at)).map((p) => ({ at: Number(p.at), by: String(p.by ?? ''), ...(p.until ? { until: Number(p.until), untilBy: String(p.untilBy ?? '') } : {}) }))
  : []

export const onRequestGet = async ({ request, env }: Ctx): Promise<Response> => {
  const u = new URL(request.url)
  const who = await checkKey(env, u.searchParams.get('s'), u.searchParams.get('h'), u.searchParams.get('k'))
  if (who instanceof Response) return who
  const db = rest(env)
  const [siteRes, chRes] = await Promise.all([
    db.get(`sites?id=eq.${encodeURIComponent(who.site)}&select=id,name`),
    db.get(`ev_charges?site_id=eq.${encodeURIComponent(who.site)}&after_at=is.null&select=*&order=before_at.desc&limit=200`),
  ])
  if (!chRes.ok) return json({ error: 'อ่านข้อมูลไม่ได้ ลองใหม่' }, 502)
  const site = siteRes.ok ? ((await siteRes.json()) as { id: string; name: string }[])[0] : undefined
  const rows = (await chRes.json()) as Record<string, unknown>[]
  return json({
    site: { id: who.site, name: site?.name ?? who.site },
    head: who.head,
    charging: rows.map((r) => {
      const pauses = pausesOf(r.pauses)
      const last = pauses[pauses.length - 1]
      return {
        id: String(r.id), vin: String(r.vin), model: String(r.model ?? ''), color: String(r.color ?? ''),
        beforePct: r.before_pct == null ? null : Number(r.before_pct), beforeAt: msOf(r.before_at), paused: !!last && !last.until,
      }
    }),
  })
}

async function storePhoto(env: Env, dataUrl: string): Promise<string | null> {
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl)
  if (!m) return null
  const bin = atob(m[2])
  if (!bin.length || bin.length > MAX_PHOTO) return null
  if (!env.PHOTOS) return dataUrl // no R2: keep the photo inline, as the app does
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  const d = new Date(Date.now() + BKK_MS)
  const ym = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}`
  const ext = m[1] === 'image/png' ? 'png' : m[1] === 'image/webp' ? 'webp' : 'jpg'
  const key = `d/${ym}/${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}.${ext}`
  await env.PHOTOS.put(key, bytes.buffer, { httpMetadata: { contentType: m[1] } })
  return `/api/photos/${key}`
}

export const onRequestPost = async ({ request, env }: Ctx): Promise<Response> => {
  let body: Record<string, unknown>
  try { body = await request.json() } catch { return json({ error: 'bad request' }, 400) }
  const who = await checkKey(env, body.s, body.h, body.k)
  if (who instanceof Response) return who
  const id = typeof body.id === 'string' ? body.id : ''
  const pct = qrPct(body.pct)
  if (!id || pct == null) return json({ error: 'ใส่ % แบตหลังชาร์จ 0–100' }, 400)
  const db = rest(env)

  // the round must still be charging, at this sticker's yard
  const rowRes = await db.get(`ev_charges?id=eq.${encodeURIComponent(id)}&select=*`)
  if (!rowRes.ok) return json({ error: 'อ่านข้อมูลไม่ได้ ลองใหม่' }, 502)
  const row = ((await rowRes.json()) as Record<string, unknown>[])[0]
  if (!row || row.site_id !== who.site) return json({ error: 'ไม่พบรถคันนี้ที่ยาร์ดนี้' }, 404)
  if (row.after_at) return json({ error: 'รถคันนี้บันทึกหลังชาร์จไปแล้ว' }, 409)

  const photo = await storePhoto(env, typeof body.photo === 'string' ? body.photo : '')
  if (!photo) return json({ error: 'ถ่ายรูปหน้าจอแบตก่อนบันทึก' }, 400)

  const at = Date.now()
  const c0: EvCharge = {
    id, site: who.site, vin: String(row.vin), model: String(row.model ?? ''), color: String(row.color ?? ''), from: String(row.from_yard ?? ''),
    remark: String(row.remark ?? ''), vinPhoto: String(row.vin_photo ?? ''),
    beforePhoto: String(row.before_photo ?? ''), beforePct: row.before_pct == null ? null : Number(row.before_pct), beforeAt: msOf(row.before_at), beforeBy: String(row.before_by ?? ''),
    afterPhoto: '', afterPct: null, afterAt: 0, afterBy: '', pauses: pausesOf(row.pauses), updatedAt: msOf(row.updated_at),
  }
  const c = finishByQr(c0, pct, photo, who.head, at)
  const patch: Record<string, unknown> = {
    after_photo: c.afterPhoto, after_pct: c.afterPct, after_at: new Date(at).toISOString(), after_by: c.afterBy,
    updated_at: new Date(at).toISOString(),
    ...('pauses' in row && c.pauses?.length ? { pauses: c.pauses } : {}),
  }
  // after_at=is.null: two phones finishing the same car at once — only the first lands
  const upd = await db.patch(`ev_charges?id=eq.${encodeURIComponent(id)}&after_at=is.null`, patch)
  if (!upd.ok) return json({ error: 'บันทึกไม่สำเร็จ ลองใหม่' }, 502)
  if (!((await upd.json()) as unknown[]).length) return json({ error: 'รถคันนี้บันทึกหลังชาร์จไปแล้ว' }, 409)

  // the car's sheet: EV summary + % SOC, so Units and the readings alert see the charged battery (best effort)
  // cars_mode = yard_cars (แยกยาร์ดขั้น 3): แถวชีตคือระเบียนเปิดของรถที่ยาร์ดนี้ · tracking_rows ถูกปิดการเขียนแล้ว
  try {
    const mr = await db.get('app_config?id=eq.cars_mode&select=value')
    const mode = mr.ok ? ((await mr.json()) as { value?: { mode?: string } }[])[0]?.value?.mode : undefined
    const yard = mode === 'yard_cars'
    const v = encodeURIComponent(c.vin)
    const key = yard
      ? `yard_cars?site_id=eq.${encodeURIComponent(who.site)}&vin=eq.${v}&departed_at=is.null&deleted_at=is.null`
      : `tracking_rows?vin=eq.${v}`
    const tr = await db.get(`${key}&select=${yard ? 'seq,' : ''}cells,history`)
    const t = tr.ok ? ((await tr.json()) as { seq?: number; cells: Record<string, string> | null; history?: unknown }[])[0] : undefined
    if (t) {
      const cells = { ...(t.cells ?? {}) }
      const next = qrSheetCells(c, BKK_MS)
      const hist = Array.isArray(t.history) ? [...t.history] : null
      for (const [field, to] of Object.entries(next)) {
        if ((cells[field] ?? '') === to) continue
        hist?.push({ at, by: qrBy(who.head), field, from: cells[field] ?? '', to, src: 'scan' })
        cells[field] = to
      }
      const target = yard ? `yard_cars?site_id=eq.${encodeURIComponent(who.site)}&vin=eq.${v}&seq=eq.${t.seq}` : key
      const p = await db.patch(target, { cells, updated_at: new Date(at).toISOString(), ...(hist ? { history: hist } : {}) })
      if (!p.ok) console.warn('[ev-qr] sheet update', p.status)
    }
  } catch (e) { console.warn('[ev-qr] sheet update failed', e) }

  return json({ ok: true, vin: c.vin, beforePct: c.beforePct, afterPct: c.afterPct, chargedMs: qrChargedMs(c) })
}
