/**
 * แยกข้อมูลรายยาร์ด ขั้นที่ 3 — ชั้นข้อมูลของโหมด `yard_cars` (docs/site-separation-design.md §5.2)
 *
 * แปลงที่ขอบ: store/หน้าจอยังใช้ `TrackRow` (แถวสด 1 แถวต่อ VIN ของยาร์ดที่เลือก) และ `Visit` (รอบที่ปิด)
 * ฟังก์ชัน tracking/visits ใน db.ts ส่งงานมาที่นี่เมื่อสวิตช์ `cars_mode` = 'yard_cars'
 *
 *  - อ่าน: เฉพาะยาร์ดเดียว = ระเบียนเปิด + ระเบียนที่ปิดภายใน RECENT_DEPARTED_MS (KPI วันนี้ / รถ Gate-out ล่าสุด)
 *          1 VIN มีหลายระเบียนในยาร์ดเดียวได้ (กลับมารอบใหม่) → เลือก "ระเบียนปัจจุบัน" (pickCurrent)
 *  - เขียน: ผ่าน RPC `yard_cars_put` ทางเดียว (หาระเบียนเป้าหมาย/เลขรอบให้ · ปิดยาร์ดเดิมที่ค้าง)
 *  - ทุกการอ่านไล่หน้าแบบ keyset — PostgREST ตัดที่ 1,000 แถว "เงียบ ๆ"
 */
import { supabase, isConfigured } from './supabase'
import type { TrackRow } from './excelTracking'
import type { Visit } from './visits'
import { TRIPS_CELL } from './tripHistory'
import { deriveCarStatus } from './carStatus'

export const YARD_CARS = 'yard_cars'
/** รถที่ออกจากยาร์ดภายในช่วงนี้ยังโหลดมาด้วย (สรุปวันนี้ · รถรอ Pre Gate-out เมื่อวาน · แก้ข้อมูลรถที่เพิ่งออก) */
export const RECENT_DEPARTED_MS = 48 * 3600_000
const PAGE = 1000
const COLS = 'site_id, vin, seq, cells, history, car_status, arrived_at, departed_at, updated_at, deleted_at'

export interface YardCarRow {
  site_id: string
  vin: string
  seq: number
  cells: Record<string, string> | null
  history: TrackRow['history'] | null
  car_status?: string | null
  arrived_at?: string | null
  departed_at: string | null
  updated_at: string | null
  deleted_at: string | null
}

const ms = (s: string | null | undefined) => (s ? new Date(s).getTime() : undefined)

export function yardCarToTrackRow(r: YardCarRow): TrackRow {
  return {
    vin: r.vin,
    cells: r.cells ?? {},
    updatedAt: ms(r.updated_at),
    site: r.site_id,
    history: r.history ?? undefined,
    deletedAt: ms(r.deleted_at),
    seq: r.seq,
    seqSite: r.site_id,
  }
}

/** ลำดับความเป็น "ระเบียนปัจจุบัน" ของ VIN: เปิดและเข้าลานแล้ว > เปิด (Pre Gate-in) > ปิด (seq มากกว่าชนะ) · ที่ถูกลบอยู่ท้ายสุด */
function rank(r: YardCarRow): number {
  if (r.deleted_at) return 0
  if (r.departed_at) return 1
  return r.arrived_at ? 3 : 2
}
/** ระเบียนหลายรอบ/หลายยาร์ดของ VIN เดียว → ระเบียนปัจจุบันระเบียนเดียวต่อ VIN (คงลำดับที่พบ VIN ครั้งแรก) */
export function pickCurrent(rows: YardCarRow[]): YardCarRow[] {
  const best = new Map<string, YardCarRow>()
  for (const r of rows) {
    const b = best.get(r.vin)
    if (!b || rank(r) > rank(b) || (rank(r) === rank(b) && r.seq > b.seq)) best.set(r.vin, r)
  }
  return [...best.values()]
}

function stripTrips(cells: Record<string, string>): Record<string, string> {
  if (!(TRIPS_CELL in cells)) return cells
  const out = { ...cells }
  delete out[TRIPS_CELL]
  return out
}

/** แอปย้ายรถออกจากยาร์ด (ปิดรอบ) — แถวที่ส่งไปยาร์ดปลายทางบอก RPC ให้ปิดระเบียนของยาร์ดต้นทาง (close_from) */
const moveFrom = new Map<string, { from: string; to: string }>()
/** แอดมินบังคับรับเข้า (ข้อตัดสินใจ 6.4): แถวถัดไปของ VIN นี้ที่ยาร์ดนี้ส่ง force → ฐานข้อมูลปิดระเบียนที่ยาร์ดอื่นให้ */
const forceFor = new Map<string, { site: string; by: string }>()
const NOT_ARRIVING = new Set(['Gate-out', 'Pre Gate-out', 'Pre Gate-in'])
export function noteForce(vin: string, site: string, by: string): void { forceFor.set(vin, { site, by }) }

/**
 * ยาร์ดอื่นที่รถคันนี้ "อยู่ในลาน" ตอนนี้ (ระเบียนเปิดที่เข้าลานแล้ว) — null = ไม่มี · โยน error เมื่อถามไม่ได้
 * ประตูใช้ถามก่อนเขียนอะไรลงเครื่อง (Gate-in ที่ฐานข้อมูลปฏิเสธทีหลังจะทิ้งช่องจอด/ล็อต/ทะเบียนรถค้างไว้)
 */
export async function arrivedElsewhere(vin: string, siteId: string): Promise<string | null> {
  if (!isConfigured()) return null
  const { data, error } = await supabase.from('yard_cars').select('site_id')
    .eq('vin', vin).neq('site_id', siteId).not('arrived_at', 'is', null).is('departed_at', null).is('deleted_at', null).limit(1)
  if (error) throw error
  return (data?.[0] as { site_id?: string } | undefined)?.site_id ?? null
}
export function noteMoveFrom(vin: string, from: string | undefined, to: string | undefined): void {
  if (from && to && from !== to) moveFrom.set(vin, { from, to })
}

/** แถวของแอป → payload ของ yard_cars_put (ไม่มี site = ข้าม — RPC คืน reason no_site)
 *  car_status = สถานะที่แอปคำนวณ (deriveCarStatus) — ช่อง Car Status ว่างไม่ได้แปลว่า Pre Gate-in
 *  seq ส่งเฉพาะเมื่อเป็นเลขรอบของยาร์ดเดียวกับแถว (seqSite) — ไม่งั้นให้ RPC หาเอง */
export function trackRowToPut(r: TrackRow): Record<string, unknown> {
  const cells = stripTrips(r.cells ?? {})
  const mv = moveFrom.get(r.vin)
  const f = forceFor.get(r.vin)
  const status = deriveCarStatus(cells)
  // force มีผลเฉพาะแถวที่ "เข้าลาน" — แถวก่อนหน้า (เช่นจดประวัติตอนยังเป็น Pre Gate-in) ห้ามพาธงไปใช้หมด
  // (ซ้อม 17 ธ.ค.: ธงถูกใช้กับแถวจดประวัติ แถวรับเข้าจริงไปถึงฐานโดยไม่มีธง → arrived_elsewhere)
  const forcing = !!f && f.site === r.site && !NOT_ARRIVING.has(status) && !r.deletedAt
  return {
    site_id: r.site ?? null,
    vin: r.vin,
    seq: r.seq != null && r.seqSite === r.site ? r.seq : null,
    car_status: status,
    ...(mv && mv.to === r.site ? { close_from: mv.from } : {}),
    ...(forcing ? { force: true, forced_by: f!.by } : {}),
    cells,
    history: r.history ?? [],
    updated_at: new Date(r.updatedAt ?? Date.now()).toISOString(),
    deleted_at: r.deletedAt ? new Date(r.deletedAt).toISOString() : null,
  }
}

/** แถวรอบ (Visit) → ระเบียนปิด (site, vin, seq = round) — ช่อง Car Status ตั้ง Gate-out ให้ trigger ปิดระเบียน */
export function visitToPut(v: Visit): Record<string, unknown> {
  const out = v.gateOutAt || v.closedAt || v.updatedAt || Date.now()
  return {
    site_id: v.site ?? null,
    vin: v.vin,
    seq: v.round,
    cells: { ...stripTrips(v.cells), 'Car Status': 'Gate-out', 'Car Status Set At': String(out) },
    history: v.history ?? [],
    updated_at: new Date(v.updatedAt || Date.now()).toISOString(),
    deleted_at: null,
    close_only: true,
  }
}

const sleep = (t: number) => new Promise((r) => setTimeout(r, t))
/** ข้อผิดพลาดที่ลองซ้ำก็ได้ผลเดิม (ชน unique / ข้อความจากฐานข้อมูล / ตัวกันแอปเก่า) — ไม่ลองซ้ำ */
const DETERMINISTIC = new Set(['23505', 'P0001', '22P02', '42883', '42P01', '42703'])
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function retry(fn: () => PromiseLike<any>, attempts = 3): Promise<{ data: any; error: any }> {
  let res = await fn()
  for (let i = 1; i < attempts && res.error && !DETERMINISTIC.has(res.error?.code); i++) { await sleep(400 * i); res = await fn() }
  return res
}

/** seq ที่ RPC เลือกให้แถวที่ส่งไปโดยไม่รู้เลขรอบ — ให้การปิดรอบครั้งถัดไปใช้เลขถูก (useTracking closeRoundRow) */
const seqSeen = new Map<string, number>()
export const knownSeq = (site: string | undefined, vin: string): number | undefined => (site ? seqSeen.get(`${site}|${vin}`) : undefined)
function noteSeq(rows: { site_id: string | null; vin: string; seq: number | null }[]) {
  for (const r of rows) if (r.site_id && r.seq != null) seqSeen.set(`${r.site_id}|${r.vin}`, r.seq)
}

export interface PutSkip { vin: string; site: string | null; reason: string }
/**
 * เขียนผ่าน yard_cars_put ทีละ 200 · คำขอล้ม (เครือข่าย/ฐานข้อมูล) = โยน (ผู้เรียกเก็บไว้ส่งใหม่แบบเดิม)
 * คืนแถวที่ RPC ไม่เขียน พร้อมเหตุผล (no_site / stale_round / arrived_elsewhere / conflict) — แถวอื่นในชุดเขียนแล้ว
 * แถวพวกนี้ไม่ถูกส่งซ้ำอัตโนมัติ: ส่งซ้ำก็ได้ผลเดิม (ดู DETERMINISTIC)
 */
export async function putYardCars(payload: Record<string, unknown>[]): Promise<PutSkip[]> {
  const skipped: PutSkip[] = []
  if (!isConfigured() || !payload.length) return skipped
  // ธง force ใช้หมดเฉพาะเมื่อแถวที่ "ส่ง force ไปจริง" ถูกเขียนสำเร็จ
  const forcedSent = new Set(payload.filter((p) => p.force).map((p) => `${p.site_id}|${p.vin}`))
  for (let i = 0; i < payload.length; i += 200) {
    const { data, error } = await retry(() => supabase.rpc('yard_cars_put', { rows: payload.slice(i, i + 200) }))
    if (error) { console.error('[db] yard_cars_put', error); throw error }
    const got = (data ?? []) as { site_id: string | null; vin: string; seq: number | null; reason: string | null }[]
    noteSeq(got)
    for (const r of got) {
      if (r.seq == null) skipped.push({ vin: r.vin, site: r.site_id, reason: r.reason ?? 'unknown' })
      else {
        const mv = moveFrom.get(r.vin); if (mv && mv.to === r.site_id) moveFrom.delete(r.vin)
        if (forcedSent.has(`${r.site_id}|${r.vin}`)) forceFor.delete(r.vin)
      }
    }
  }
  if (skipped.length) console.error('[db] yard_cars_put not written', skipped.length, skipped.slice(0, 5))
  return skipped
}

/** เงื่อนไข "ระเบียนที่ยาร์ดนี้ถือในเครื่อง": ยังไม่ถูกลบ และ (เปิด หรือปิดไม่เกิน RECENT_DEPARTED_MS) */
function siteScope(q: any, siteId: string, now = Date.now()): any {
  const since = new Date(now - RECENT_DEPARTED_MS).toISOString()
  return q.eq('site_id', siteId).is('deleted_at', null).or(`departed_at.is.null,departed_at.gt.${since}`)
}

/** ไล่หน้าแบบ keyset (vin, seq) — ล้มเหลว = โยน ไม่คืนครึ่งเดียว */
async function keysetPull(apply: (q: any) => any, onPage?: (rows: YardCarRow[]) => void, cols = COLS): Promise<YardCarRow[]> {
  const out: YardCarRow[] = []
  let cur: { vin: string; seq: number } | null = null
  for (;;) {
    const c = cur
    const { data, error } = await retry(() => {
      let q: any = apply(supabase.from(YARD_CARS).select(cols))
      if (c) {
        const v = `"${c.vin.replace(/"/g, '\\"')}"`
        q = q.or(`vin.gt.${v},and(vin.eq.${v},seq.gt.${c.seq})`)
      }
      return q.order('vin').order('seq').limit(PAGE)
    })
    if (error) { console.error('[db] yard_cars pull', error); throw error }
    const batch = (data ?? []) as YardCarRow[]
    out.push(...batch)
    onPage?.(batch)
    if (batch.length < PAGE) return out
    const last = batch[batch.length - 1]
    cur = { vin: last.vin, seq: last.seq }
    await sleep(0)
  }
}

/** แถวของยาร์ดเดียว (เปิด + ปิดล่าสุด) เป็น TrackRow ระเบียนปัจจุบันต่อ VIN · onBatch ได้แถวทีละหน้า */
export async function fetchSiteCars(siteId: string, onBatch?: (rows: TrackRow[]) => void): Promise<TrackRow[]> {
  if (!isConfigured()) return []
  // หน้าเรียงตาม (vin, seq) — ระเบียนของ VIN เดียวกันอาจคร่อมหน้า จึงส่งให้ onBatch เฉพาะ VIN ที่จบแล้ว
  let pending: YardCarRow[] = []
  const flush = (rows: YardCarRow[], final: boolean) => {
    const all = [...pending, ...rows]
    if (!final && all.length) {
      const lastVin = all[all.length - 1].vin
      pending = all.filter((r) => r.vin === lastVin)
      const done = all.filter((r) => r.vin !== lastVin)
      if (done.length) onBatch?.(pickCurrent(done).map(yardCarToTrackRow))
    } else {
      pending = []
      if (all.length) onBatch?.(pickCurrent(all).map(yardCarToTrackRow))
    }
  }
  const rows = await keysetPull((q) => siteScope(q, siteId), onBatch ? (b) => flush(b, b.length < PAGE) : undefined)
  return pickCurrent(rows).map(yardCarToTrackRow)
}

/** จำนวนระเบียนที่ยาร์ดนี้ถือ (เทียบกับในเครื่อง) — null = ตอบไม่ได้ · VIN ที่มีหลายรอบใน 48 ชม. นับเกินได้ (หายาก) */
export async function countSiteCars(siteId: string): Promise<number | null> {
  if (!isConfigured()) return null
  const { count, error } = await siteScope(supabase.from(YARD_CARS).select('vin', { count: 'exact', head: true }), siteId)
  if (error || count == null) return null
  return count as number
}

/** ส่วนต่างของยาร์ดหลังเวลา since — รวมระเบียนที่ถูกลบ (tombstone) และที่ปิดไปแล้ว · keyset (updated_at, vin, seq) */
export async function fetchSiteCarsSince(siteId: string, sinceMs: number): Promise<TrackRow[]> {
  if (!isConfigured()) return []
  const rows: YardCarRow[] = []
  let cur: { u: string; vin: string; seq: number } | null = null
  const sinceIso = new Date(sinceMs).toISOString()
  for (let guard = 0; guard < 500; guard++) {
    const c = cur
    const { data, error } = await retry(() => {
      let q: any = supabase.from(YARD_CARS).select(COLS).eq('site_id', siteId)
      if (!c) q = q.gt('updated_at', sinceIso)
      else {
        const k = (v: string) => `"${v.replace(/"/g, '\\"')}"`
        q = q.or(`updated_at.gt.${k(c.u)},and(updated_at.eq.${k(c.u)},vin.gt.${k(c.vin)}),and(updated_at.eq.${k(c.u)},vin.eq.${k(c.vin)},seq.gt.${c.seq})`)
      }
      return q.order('updated_at').order('vin').order('seq').limit(PAGE)
    })
    if (error) { console.error('[db] yard_cars since', error); throw error }
    const batch = (data ?? []) as YardCarRow[]
    rows.push(...batch)
    if (batch.length < PAGE) break
    const last = batch[batch.length - 1]
    cur = { u: last.updated_at ?? sinceIso, vin: last.vin, seq: last.seq }
  }
  // ระเบียนเก่า (รอบก่อน) ที่ถูกแก้ ไม่ทับแถวปัจจุบันของ VIN — store เทียบ seq เอง (ดู shouldApplyYardCar)
  return pickCurrent(rows).map(yardCarToTrackRow)
}

/** ระเบียนปัจจุบันของ VIN ข้ามทุกยาร์ด (เต็ม 17 ตัว = ตรง · สั้นกว่า = เลขท้าย) */
export async function fetchCarsByVinQuery(q: string): Promise<TrackRow[]> {
  if (!isConfigured() || q.length < 3) return []
  let query: any = supabase.from(YARD_CARS).select(COLS)
  query = q.length >= 17 ? query.eq('vin', q) : query.like('vin', `%${q}`)
  const { data, error } = await query.order('vin').order('seq', { ascending: false }).limit(60)
  if (error) { console.error('[db] yard_cars by vin', error); throw error }
  return pickCurrent((data ?? []) as YardCarRow[]).filter((r) => !r.deleted_at).slice(0, 6).map(yardCarToTrackRow)
}

/** ระเบียนปัจจุบันของแต่ละ VIN ในรายการ (ข้ามยาร์ด) — รวมที่ถูกลบ ผู้เรียกดู deletedAt เอง */
export async function fetchCarsByVins(vins: string[]): Promise<TrackRow[]> {
  if (!isConfigured() || !vins.length) return []
  const out: YardCarRow[] = []
  for (let i = 0; i < vins.length; i += 100) {
    const slice = vins.slice(i, i + 100)
    out.push(...await keysetPull((q) => q.in('vin', slice)))
  }
  return pickCurrent(out).map(yardCarToTrackRow)
}

/** VIN ที่มีระเบียนในตารางแล้ว (ยาร์ดไหนก็ได้ รวมที่ถูกลบ) — ใช้แทน "แถวมีอยู่แล้ว" ของ insertTrackingRowsIfAbsent */
export async function existingVins(vins: string[]): Promise<Set<string>> {
  const have = new Set<string>()
  for (let i = 0; i < vins.length; i += 200) {
    const { data, error } = await retry(() => supabase.from(YARD_CARS).select('vin').in('vin', vins.slice(i, i + 200)).limit(PAGE))
    if (error) { console.error('[db] yard_cars existing', error); throw error }
    for (const r of (data ?? []) as { vin: string }[]) have.add(r.vin)
  }
  return have
}

/** VIN ที่ทุกระเบียนถูกลบ (มีระเบียนอย่างน้อย 1 และไม่มีระเบียนที่ยังไม่ถูกลบ) — ความหมายเดียวกับ fetchDeletedVins เดิม */
export async function deletedVins(vins: string[]): Promise<Set<string>> {
  const live = new Set<string>()
  const any = new Set<string>()
  for (let i = 0; i < vins.length; i += 100) {
    const slice = vins.slice(i, i + 100)
    const rows = await keysetPull((q) => q.in('vin', slice), undefined, 'vin, seq, deleted_at') // เบา: ไม่เอา cells/history
    for (const r of rows) { any.add(r.vin); if (!r.deleted_at) live.add(r.vin) }
  }
  return new Set([...any].filter((v) => !live.has(v)))
}

/** ลบรถออกจากรายการของยาร์ดนี้ — tombstone ทุกระเบียนของ VIN ที่ยาร์ดนี้ (ยาร์ดอื่นไม่แตะ) */
export async function tombstoneSiteCars(siteId: string, vins: string[]): Promise<void> {
  const nowIso = new Date().toISOString()
  for (let i = 0; i < vins.length; i += 200) {
    const { error } = await retry(() => supabase.from(YARD_CARS)
      .update({ deleted_at: nowIso, updated_at: nowIso }).eq('site_id', siteId).in('vin', vins.slice(i, i + 200)).is('deleted_at', null))
    if (error) { console.error('[db] yard_cars tombstone', error); throw error }
  }
}

export async function purgeYardCarTombstones(olderThanMs: number): Promise<void> {
  if (!isConfigured()) return
  const cutoff = new Date(Date.now() - olderThanMs).toISOString()
  const { error } = await supabase.from(YARD_CARS).delete().not('deleted_at', 'is', null).lt('deleted_at', cutoff)
  if (error) console.error('[db] yard_cars purge', error)
}

/** แถวรอบ: id = "<vin>#<round>" → (vin, seq) · ลบ = tombstone ระเบียนนั้น */
export async function tombstoneVisits(ids: string[], siteOf: (id: string) => string | undefined): Promise<boolean> {
  const nowIso = new Date().toISOString()
  for (const id of ids) {
    const m = /^(.*)#(\d+)$/.exec(id)
    if (!m) continue
    let q: any = supabase.from(YARD_CARS).update({ deleted_at: nowIso, updated_at: nowIso }).eq('vin', m[1]).eq('seq', Number(m[2])).not('departed_at', 'is', null)
    // seq ซ้ำข้ามยาร์ดได้ (Pre Gate-in ของ shuttle หลายยาร์ดในรอบเดียว) — ไม่รู้ยาร์ด = ไม่ลบ
    const site = siteOf(id)
    if (!site) { console.error('[db] yard_cars tombstone visit — no yard', id); continue }
    q = q.eq('site_id', site)
    const { error } = await q
    if (error) { console.error('[db] yard_cars tombstone visit', error); return false }
  }
  return true
}

/**
 * realtime/ส่วนต่าง: ควรเอาระเบียนที่เข้ามาไปแทนแถวในเครื่องหรือไม่
 * แทนเมื่อ: เป็น VIN ใหม่ · seq เท่ากัน (ระเบียนเดียวกัน) · seq ใหม่กว่า (รอบใหม่) ·
 * ระเบียนในเครื่องปิดแล้วแต่ที่เข้ามาเปิดอยู่ — ไม่แทนเมื่อเป็นการแก้ระเบียนรอบเก่าที่ปิดไปแล้ว
 */
export function shouldApplyYardCar(local: TrackRow | undefined, incoming: TrackRow, incomingDeparted: boolean): boolean {
  if (!local || local.seq == null || incoming.seq == null) return true
  if (incoming.seq >= local.seq) return true
  return !incomingDeparted && (local.cells['Car Status'] ?? '').trim() === 'Gate-out'
}

/**
 * โหมด yard_cars: แถวในเครื่องที่ "ไม่ใช่ของยาร์ดนี้แล้ว" ต้องทิ้ง ไม่ใช่ส่งขึ้นคลาวด์
 *  - แถวของยาร์ดอื่น (ย้ายออกไปแล้ว / ค้างจากยาร์ดที่เลือกก่อนหน้า)
 *  - ดึงเต็ม: แถวที่คลาวด์ไม่ส่งมา (ออกจากยาร์ดเกิน 48 ชม. / ถูกลบ) — โหมดเดิมถือว่า "คลาวด์ไม่มี = ส่งขึ้น"
 * ยกเว้นแถวที่ยังมีงานเขียนค้าง (แก้หลัง lastSync / ส่งไม่สำเร็จ / รอเพิ่ม) — ส่งให้ถึงก่อน รอบหน้าค่อยทิ้ง
 */
export function yardOutOfScope(
  local: Record<string, TrackRow>, cloudVins: Set<string> | null, siteId: string,
  lastSync: number, pending: (vin: string) => boolean,
): string[] {
  const out: string[] = []
  for (const vin in local) {
    const r = local[vin]
    if ((r.updatedAt ?? 0) > lastSync || pending(vin)) continue
    if (r.site !== siteId || (cloudVins && !cloudVins.has(vin))) out.push(vin)
  }
  return out
}

/** จำนวนแถวในเครื่องที่อยู่ในขอบเขตเดียวกับ countSiteCars (ยาร์ดนี้ · เปิด หรือออกไม่เกิน 48 ชม.) — ใช้เทียบหาสำเนาขาด */
export function yardLocalCount(local: Record<string, TrackRow>, siteId: string, now = Date.now()): number {
  let n = 0
  for (const vin in local) {
    const r = local[vin]
    if (r.site !== siteId) continue
    if ((r.cells['Car Status'] ?? '').trim() === 'Gate-out') {
      const at = Number((r.cells['Car Status Set At'] ?? '').trim())
      if (at > 0 && now - at > RECENT_DEPARTED_MS) continue
    }
    n++
  }
  return n
}

/**
 * รายงานย้อนหลัง: ระเบียนปิดของยาร์ดนี้ที่ออกตั้งแต่ sinceMs (เครื่องถือแค่ 48 ชม.) — keyset (vin, seq)
 * ระเบียนปิดหลายรอบของ VIN เดียวได้ทุกรอบ (ผู้เรียกเลือกเอง) · ล้มเหลว = โยน
 */
export async function fetchSiteClosedCars(siteId: string, sinceMs: number, withHistory = false): Promise<TrackRow[]> {
  if (!isConfigured()) return []
  const since = new Date(sinceMs).toISOString()
  // ประวัติ (history) หนักที่สุดของแถว — รายงานจำนวน/รายการรถไม่ใช้ ดึงเฉพาะเมื่อขอ
  const cols = withHistory ? COLS : COLS.replace(' history,', '')
  const rows = await keysetPull((q) => q.eq('site_id', siteId).is('deleted_at', null).gte('departed_at', since), undefined, cols)
  return rows.map(yardCarToTrackRow)
}

/** จำนวนรถที่ออกจากยาร์ดนี้ทั้งหมด (ระเบียนปิด) — การ์ด Gate-out ไม่มีกรอบเวลา · null = ตอบไม่ได้ */
export async function countSiteClosedCars(siteId: string): Promise<number | null> {
  if (!isConfigured()) return null
  const { count, error } = await supabase.from(YARD_CARS).select('vin', { count: 'exact', head: true })
    .eq('site_id', siteId).is('deleted_at', null).not('departed_at', 'is', null)
  if (error || count == null) return null
  return count as number
}

/** ระเบียนล่าสุดของยาร์ดนี้ต่อ VIN (รวมที่ปิดนานแล้ว) — พิมพ์ DN/IR ซ้ำของรถที่ออกไปเกิน 48 ชม. */
export async function fetchSiteCarsByVins(siteId: string, vins: string[]): Promise<TrackRow[]> {
  if (!isConfigured() || !vins.length) return []
  const out: YardCarRow[] = []
  for (let i = 0; i < vins.length; i += 100) {
    const slice = vins.slice(i, i + 100)
    out.push(...await keysetPull((q) => q.eq('site_id', siteId).in('vin', slice).is('deleted_at', null)))
  }
  return pickCurrent(out).map(yardCarToTrackRow)
}
