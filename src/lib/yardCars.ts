/**
 * แยกข้อมูลรายยาร์ด ขั้นที่ 3 — `yard_cars` (docs/site-separation-design.md §3.1, แผน 15 ธ.ค.)
 *
 * 1 ระเบียน = รถ 1 คัน ใน 1 รอบ ที่ 1 ยาร์ด · กุญแจ (site_id, vin, seq) — seq คือ "รอบที่" ของรถ
 * (ตัวเลขเดียวกับ visits.round / roundOf) รถที่กลับมายาร์ดเดิมรอบใหม่จึงมีหลายระเบียนในยาร์ดเดียวกันได้
 *
 * ระเบียนเปิด  = departed_at ว่าง: Pre Gate-in (arrived_at ว่าง) หรืออยู่ในยาร์ด (arrived_at มีค่า)
 * ระเบียนปิด   = departed_at มีค่า: ประวัติ ไม่มีใครเขียนทับ
 *
 * ไฟล์นี้เป็นฟังก์ชันล้วน (ไม่แตะเครือข่าย) ใช้ทั้งตัวย้ายข้อมูล (scripts/migrate-yard-cars.ts) และ test
 */
import type { Site } from '../types'
import type { RowEvent, TrackRow } from './excelTracking'
import type { Visit } from './visits'
import { missingVisitsOf } from './visits'
import { TRIPS_CELL, roundHistory, tripsOf } from './tripHistory'
import { deriveCarStatus, GATE_OUT_ORIGIN_AT_KEY } from './carStatus'
import { candidateSiteIds, siteIdForLocation } from './siteScope'

export interface YardCarRecord {
  /** ที่มา — live: แถว tracking_rows (คีย์ vin) · visit: แถว visits (คีย์ id) · trip: ก้อน __trips ที่ยังไม่มีแถว visits */
  src: 'live' | 'visit' | 'trip'
  /** คีย์ของแถวต้นทาง (vin / visit id) — SQL backfill คัดลอก cells/history จากแถวนี้ในฐานข้อมูลเอง */
  src_key: string
  site_id: string
  vin: string
  seq: number
  cells: Record<string, string>
  history: RowEvent[]
  car_status: string
  arrived_at: string | null
  departed_at: string | null
  updated_at: string
  deleted_at: string | null
}

/** สถานะที่ถือว่ารถ "ออกจากยาร์ดนี้แล้ว" — ระเบียนปิด (ตรงกับ trigger yard_cars_sync_status)
 *  Pre Gate-out: ยิงออกแล้ว รอรอบตัด 09:30 — ช่องไม่ถูกเขียนใหม่หลังรอบตัด จึงปิดตั้งแต่เวลายิง */
export const DEPARTED_STATUSES = new Set(['Gate-out', 'Pre Gate-out'])

export interface YardCarsPlan {
  records: YardCarRecord[]
  report: {
    liveRows: number
    open: number            // ระเบียนเปิด (Pre Gate-in + อยู่ในยาร์ด)
    preGateIn: number
    departedLive: number    // แถวสดที่สถานะ Gate-out → ระเบียนปิด
    candidateRecords: number // Pre Gate-in ของ shuttle ร่วม (ยาร์ดละ 1 ระเบียน)
    closedFromVisits: number
    closedFromTrips: number // ก้อน __trips ที่ยังไม่มีแถว visits
    unassigned: string[]    // แถวสดที่หายาร์ดไม่เจอ (ไม่มีป้าย / Location yard ไม่ตรงยาร์ดไหน / ไม่ใช่ candidate)
    visitsNoSite: number    // แถว visits ที่ไม่รู้ยาร์ด → ไม่ย้าย (SQL cutover เทียบกับจำนวนแถว visits)
    tripsNoSite: number     // ก้อน __trips ที่ไม่รู้ยาร์ด → ไม่ย้าย
    duplicateKeys: string[] // (site, vin, seq) ซ้ำ — ต้องเป็น 0
    multiArrived: string[]  // VIN ที่มีระเบียน "อยู่ในยาร์ด" มากกว่า 1 — ต้องเป็น 0
  }
}

const iso = (ms: number | undefined): string | null => (ms && ms > 0 ? new Date(ms).toISOString() : null)

/** epoch ms ในช่อง (แอปเขียนเวลาแบบตัวเลข) — ไม่ใช่ตัวเลข = 0 */
function msCell(cells: Record<string, string>, key: string): number {
  const v = (cells[key] ?? '').trim()
  return /^\d{12,}$/.test(v) ? Number(v) : 0
}

function stripTrips(cells: Record<string, string>): Record<string, string> {
  if (!(TRIPS_CELL in cells)) return cells
  const out = { ...cells }
  delete out[TRIPS_CELL]
  return out
}

function closedFromVisit(v: Visit, siteId: string, src: 'visit' | 'trip'): YardCarRecord {
  const out = v.gateOutAt || v.closedAt || v.updatedAt || Date.now()
  const cells = stripTrips(v.cells)
  return {
    src, src_key: v.id,
    site_id: siteId, vin: v.vin, seq: v.round,
    cells, history: v.history ?? [],
    car_status: 'Gate-out',
    arrived_at: iso(out), departed_at: iso(out),
    updated_at: iso(v.updatedAt || out)!, deleted_at: null,
  }
}

/**
 * แถวสด (`tracking_rows` ที่ยังไม่ถูกลบ) + แถวรอบ (`visits`) → ระเบียน `yard_cars`
 *  - แถวสด → ระเบียนของรอบปัจจุบัน (seq = รอบที่ปิดแล้วมากสุด + 1) ที่ยาร์ดของแถว
 *    (ป้าย `site` · ไม่มีป้ายใช้ Location yard · shuttle ร่วมที่ยังไม่มีเจ้าของ = Pre Gate-in ทุกยาร์ดที่เป็น candidate)
 *  - สถานะ Gate-out → ระเบียนปิด · Pre Gate-in → เปิดแต่ยังไม่เข้า · อื่น ๆ → อยู่ในยาร์ด
 *  - แถวรอบที่รู้ยาร์ด → ระเบียนปิด seq = round · ก้อน __trips ที่ยังไม่มีแถวรอบ แปลงด้วยกติกาเดียวกับแอป (missingVisitsOf)
 */
export interface PlanOptions {
  /** ยาร์ดซ้ำที่รวมเข้ายาร์ดหลักตอนย้าย (เช่น site-2-rayong-yard → site-4-rayong-yard ยืนยัน 16 ธ.ค. ว่าเป็นลานเดียวกัน) */
  remap?: Record<string, string>
}

export function planYardCars(liveRows: TrackRow[], visits: Visit[], sites: Site[], opts: PlanOptions = {}): YardCarsPlan {
  const remap = (id: string | undefined): string | undefined => (id ? opts.remap?.[id] ?? id : id)
  const records: YardCarRecord[] = []
  const rep: YardCarsPlan['report'] = {
    liveRows: 0, open: 0, preGateIn: 0, departedLive: 0, candidateRecords: 0,
    closedFromVisits: 0, closedFromTrips: 0, unassigned: [], visitsNoSite: 0, tripsNoSite: 0, duplicateKeys: [], multiArrived: [],
  }
  const known = new Set(sites.map((s) => s.id))
  const visitIds = new Set(visits.map((v) => v.id))
  const maxRound = new Map<string, number>()
  const bump = (vin: string, r: number) => { if (r > (maxRound.get(vin) ?? 0)) maxRound.set(vin, r) }

  const addVisit = (v: Visit, from: 'visits' | 'trips') => {
    bump(v.vin, v.round)
    const vs = remap(v.site)
    if (!vs || !known.has(vs)) { if (from === 'visits') rep.visitsNoSite++; else rep.tripsNoSite++; return }
    records.push(closedFromVisit(v, vs, from === 'visits' ? 'visit' : 'trip'))
    if (from === 'visits') rep.closedFromVisits++; else rep.closedFromTrips++
  }
  for (const v of visits) addVisit(v, 'visits')

  for (const r of liveRows) {
    if (r.deletedAt || !r.vin) continue
    rep.liveRows++
    for (const v of missingVisitsOf(r, (id) => visitIds.has(id), sites)) addVisit(v, 'trips')
    for (const t of tripsOf(r.cells)) bump(r.vin, t.round)
  }

  for (const r of liveRows) {
    if (r.deletedAt || !r.vin) continue
    const seq = (maxRound.get(r.vin) ?? 0) + 1
    const cells = stripTrips(r.cells)
    const history = roundHistory(r)
    const status = deriveCarStatus(cells)
    const updated = iso(r.updatedAt) ?? new Date().toISOString()
    const base = { src: 'live' as const, src_key: r.vin, vin: r.vin, seq, cells, history, car_status: status, updated_at: updated, deleted_at: null }

    let siteIds: string[] = []
    let candidate = false
    if (r.site && known.has(remap(r.site)!)) siteIds = [remap(r.site)!]
    else {
      const byLoc = remap(siteIdForLocation(cells, sites))
      if (byLoc) siteIds = [byLoc]
      else {
        siteIds = [...new Set(candidateSiteIds(cells).map((id) => remap(id)!))].filter((id) => known.has(id))
        candidate = siteIds.length > 0
      }
    }
    if (!siteIds.length) { rep.unassigned.push(r.vin); continue }

    if (DEPARTED_STATUSES.has(status)) {
      const out = msCell(cells, GATE_OUT_ORIGIN_AT_KEY) || msCell(cells, 'Gate Out Time') || r.updatedAt || Date.now()
      for (const site_id of siteIds) records.push({ ...base, site_id, arrived_at: iso(out), departed_at: iso(out) })
      rep.departedLive++
      continue
    }
    const pre = status === 'Pre Gate-in' || candidate
    const arrived = pre ? null : iso(msCell(cells, 'Gate In Time') || r.updatedAt || Date.now())
    for (const site_id of siteIds) {
      records.push({ ...base, site_id, car_status: pre ? 'Pre Gate-in' : status, arrived_at: arrived, departed_at: null })
      rep.open++
      if (pre) rep.preGateIn++
      if (candidate) rep.candidateRecords++
    }
  }

  const keys = new Set<string>()
  const arrivedOpen = new Map<string, number>()
  for (const x of records) {
    const k = `${x.site_id}|${x.vin}|${x.seq}`
    if (keys.has(k)) rep.duplicateKeys.push(k); else keys.add(k)
    if (x.arrived_at && !x.departed_at && !x.deleted_at) arrivedOpen.set(x.vin, (arrivedOpen.get(x.vin) ?? 0) + 1)
  }
  for (const [vin, n] of arrivedOpen) if (n > 1) rep.multiArrived.push(vin)
  return { records, report: rep }
}

/** ยอดต่อยาร์ด (ใช้เทียบก่อน/หลัง cutover) */
export function tallyBySite(records: YardCarRecord[]): Record<string, { inYard: number; preGateIn: number; departed: number }> {
  const out: Record<string, { inYard: number; preGateIn: number; departed: number }> = {}
  for (const x of records) {
    const t = (out[x.site_id] ??= { inYard: 0, preGateIn: 0, departed: 0 })
    if (x.departed_at) t.departed++
    else if (x.arrived_at) t.inYard++
    else t.preGateIn++
  }
  return out
}

/** หัวตาราง plan CSV — ตรงกับตาราง yard_cars_plan ใน supabase-yard-cars-backfill.sql (ทุกคอลัมน์เป็น text) */
export const PLAN_CSV_COLUMNS = ['src', 'src_key', 'site_id', 'vin', 'seq', 'car_status', 'arrived_at', 'departed_at', 'cells', 'history'] as const

const csvField = (v: string): string => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)

/**
 * ระเบียน → plan CSV (นำเข้าตาราง yard_cars_plan ผ่าน Supabase Table Editor)
 * live / visit: ไม่ใส่ cells/history — SQL คัดลอกจากแถวต้นทางในฐานข้อมูลเอง (ไฟล์เล็ก ~ไม่กี่ MB)
 * trip: ไม่มีแถวต้นทางในฐานข้อมูล (มีแค่ในก้อน __trips) → ใส่ cells/history เป็น JSON
 */
export function planToCsv(records: YardCarRecord[]): string {
  const lines = [PLAN_CSV_COLUMNS.join(',')]
  for (const r of records) {
    const trip = r.src === 'trip'
    lines.push([
      r.src, r.src_key, r.site_id, r.vin, String(r.seq), r.car_status,
      r.arrived_at ?? '', r.departed_at ?? '',
      trip ? JSON.stringify(r.cells) : '', trip ? JSON.stringify(r.history ?? []) : '',
    ].map(csvField).join(','))
  }
  return lines.join('\n') + '\n'
}
