/**
 * ช่องที่ "ใช้ร่วมกันต่อคัน" ข้ามยาร์ด — ผลตรวจ PDI/PM/FINAL และค่าวัด
 *
 * แยกข้อมูลรายยาร์ด ขั้นที่ 1 (docs/site-separation-design.md §3.4): ช่องเหล่านี้เป็นของ
 * "รถ" ไม่ใช่ของ "ยาร์ด" แต่ตอนนี้ยังอยู่ในแถวชีต (tracking_rows.cells) ซึ่งขั้นที่ 3 จะแยก
 * เป็นแถวต่อยาร์ด ตาราง station_checks (vin, key) เก็บค่าล่าสุดให้ทุกยาร์ดเห็นตรงกัน
 *
 * ขั้นนี้แอป "เขียนสองทาง": ทุกแถวที่ถูกส่งขึ้นคลาวด์ (pushRows — ทางเดียวที่ทุกการแก้/
 * นำเข้าไฟล์ผ่าน) จะถูกเทียบกับค่าที่เครื่องนี้รู้ครั้งก่อน แล้วส่งเฉพาะช่องร่วมที่เปลี่ยน
 * ไปตารางด้วย การอ่านยังมาจากชีตเหมือนเดิม — เครื่องมือตรวจใน Settings ใช้ดูว่าตารางตรงกับ
 * ชีตแล้วก่อนสลับการอ่านในขั้นถัดไป
 */
import { PDI_KEYS, PM_KEYS, defaultColumns } from './trackingColumns'
import type { TrackRow, RowEvent } from './excelTracking'

/** ช่องร่วมต่อคัน — ต้องตรงกับรายการใน supabase-station-checks.sql (backfill) */
export const SHARED_VIN_KEYS: readonly string[] = [
  'Status', 'Vin Of Status', 'Final Status', 'Final check date', 'OK date', 'PIC (PDI)',
  '% SOC', 'Tire Pressure', 'Aging PM',
  'Tire Pressure FL', 'Tire Pressure FR', 'Tire Pressure RL', 'Tire Pressure RR',
  'Mileage', 'Voltage of 12V',
  ...PDI_KEYS, ...PM_KEYS,
]
const SHARED = new Set(SHARED_VIN_KEYS)
export const isSharedVinKey = (key: string): boolean => SHARED.has(key)

export interface StationCheck {
  vin: string
  key: string
  value: string
  at?: number
  by?: string
  src?: string
  site?: string
}

/** ค่าช่องร่วมของแถว (เฉพาะที่มีค่า) — ใช้เป็น "ลายเซ็น" เทียบว่าอะไรเปลี่ยน */
export function sharedCellsOf(row: TrackRow): Record<string, string> {
  const out: Record<string, string> = {}
  const cells = row.cells ?? {}
  for (const k of SHARED_VIN_KEYS) {
    const v = (cells[k] ?? '').trim()
    if (v) out[k] = v
  }
  return out
}

// ประวัติเก็บ "ชื่อหัวคอลัมน์" (label) ไม่ใช่ key — ส่วนใหญ่ตรงกัน แต่ RE-PDI ต่างกัน
// ("RE PDI  Date #1" → "RE PDI #1") เดิมเทียบแค่ key จึงหาประวัติของ RE-PDI ไม่เจอ
let labelOf: Map<string, string> | undefined
const labelFor = (key: string): string => {
  if (!labelOf) labelOf = new Map(defaultColumns().map((c) => [c.key, c.label]))
  return labelOf.get(key) ?? key
}

/** บรรทัดประวัติล่าสุดของช่องนั้น — บอกว่าใคร/เมื่อไร/จากสถานีหรือแอดมิน */
function lastEvent(row: TrackRow, key: string): RowEvent | undefined {
  const h = row.history
  if (!h?.length) return undefined
  const label = labelFor(key)
  for (let i = h.length - 1; i >= 0; i--) if (h[i].field === key || h[i].field === label) return h[i]
  return undefined
}

/** เวลาที่ชีตเขียนช่องนี้ล่าสุด (จากประวัติ) · 0 = ไม่รู้ (ไม่มีบรรทัดประวัติ) */
export const sharedEventAt = (row: TrackRow, key: string): number => lastEvent(row, key)?.at ?? 0

/**
 * "ค่าในชีตตอนนี้" ได้มาเมื่อไร — บรรทัดประวัติล่าสุดของช่องนี้ที่ to ตรงกับค่าปัจจุบัน
 * (บรรทัด from=to ของ logScan ที่จดค่าอื่นไว้จึงไม่นับ) · ไม่มีบรรทัดตรง แต่ช่องมีค่า = ค่ามาทางอื่น
 * (นำเข้า / แก้ด้วย SQL ซึ่งตั้ง updated_at) → ใช้เวลาแถว · ช่องว่างและไม่มีบรรทัดตรง = 0 (ให้ตารางเติม)
 */
export function sheetValueAt(row: TrackRow, key: string): number {
  const cur = (row.cells[key] ?? '').trim()
  const h = row.history
  if (h?.length) {
    const label = labelFor(key)
    for (let i = h.length - 1; i >= 0; i--) {
      const e = h[i]
      if ((e.field === key || e.field === label) && (e.to ?? '').trim() === cur) return e.at
    }
  }
  return cur ? row.updatedAt ?? 0 : 0
}

/**
 * ช่องร่วมที่เปลี่ยนไปจากครั้งก่อน (prev = ลายเซ็นที่เครื่องนี้รู้ · ไม่มี = ถือว่าทุกช่องที่มีค่า
 * เป็นของใหม่) · ช่องที่ถูกล้างเป็นว่างส่งเป็น value '' เพื่อให้ตารางตามชีต
 */
export function sharedDelta(prev: Record<string, string> | undefined, row: TrackRow, fallbackBy: string, site?: string): StationCheck[] {
  const now = sharedCellsOf(row)
  const out: StationCheck[] = []
  const keys = new Set<string>([...Object.keys(now), ...Object.keys(prev ?? {})])
  for (const key of keys) {
    const v = now[key] ?? ''
    if (prev && (prev[key] ?? '') === v) continue
    if (!prev && !v) continue
    const ev = lastEvent(row, key)
    out.push({ vin: row.vin, key, value: v, at: ev?.at ?? row.updatedAt ?? Date.now(), by: ev?.by ?? fallbackBy,
      src: ev?.src === 'scan' ? 'scan' : ev ? 'admin' : 'import', site: row.site ?? site })
  }
  return out
}

/** ผลตรวจความตรงกัน ชีต vs ตาราง (เครื่องมือใน Settings) */
export interface StationChecksAudit {
  rows: number          // แถวชีตของยาร์ดที่ตรวจ
  sheetCells: number    // ช่องร่วมที่มีค่าในชีต
  equal: number
  missingInTable: number
  differ: number
  onlyInTable: number
  samples: { vin: string; key: string; sheet: string; table: string }[]
}

export function auditStationChecks(rows: TrackRow[], table: StationCheck[]): StationChecksAudit {
  const byVin = new Map<string, Map<string, string>>()
  for (const t of table) {
    let m = byVin.get(t.vin); if (!m) { m = new Map(); byVin.set(t.vin, m) }
    m.set(t.key, (t.value ?? '').trim())
  }
  const a: StationChecksAudit = { rows: rows.length, sheetCells: 0, equal: 0, missingInTable: 0, differ: 0, onlyInTable: 0, samples: [] }
  const push = (s: StationChecksAudit['samples'][number]) => { if (a.samples.length < 30) a.samples.push(s) }
  for (const r of rows) {
    const sheet = sharedCellsOf(r)
    const tbl = byVin.get(r.vin) ?? new Map<string, string>()
    for (const [key, v] of Object.entries(sheet)) {
      a.sheetCells++
      if (!tbl.has(key) || !tbl.get(key)) { a.missingInTable++; push({ vin: r.vin, key, sheet: v, table: '' }); continue }
      if (tbl.get(key) === v) a.equal++
      else { a.differ++; push({ vin: r.vin, key, sheet: v, table: tbl.get(key)! }) }
    }
    for (const [key, v] of tbl) if (v && !sheet[key]) { a.onlyInTable++; push({ vin: r.vin, key, sheet: '', table: v }) }
  }
  return a
}

// ── แยกยาร์ด ขั้น 1b: อ่านช่องร่วมจากตาราง station_checks ──────────────────────────────
// ค่าในตารางซ้อนทับ "ตอนแสดงผล/ตอนตัดสินใจ" เท่านั้น ไม่เขียนลง row.cells (ไม่งั้นการแก้ครั้งถัดไป
// จะส่งค่าตารางกลับขึ้น tracking_rows และส่งซ้ำเข้า station_checks ด้วยเวลา/ชื่อคนผิด)
/** ค่าในตารางของรถ 1 คัน: key → ค่า + เวลาที่เขียน (ms · 0 = ไม่รู้) */
export type SharedEntries = Record<string, { value: string; at: number }>

const overlayCache = new WeakMap<TrackRow, { entries: SharedEntries | undefined; out: TrackRow }>()

/**
 * แถวสำหรับแสดงผล/ตัดสินใจ: ช่องร่วมเป็น "ค่าใหม่สุด" ระหว่างชีตกับตาราง (ผู้ใช้เลือก 16 ธ.ค.)
 * - ตารางเขียนหลังบรรทัดประวัติล่าสุดของช่องนั้นในชีต → ใช้ค่าตาราง (รวมค่าว่าง = ถูกล้าง)
 * - เวลาเท่ากัน → ชีต (คือการเขียนเดียวกันที่สะท้อนไปตาราง) · เวลาของชีต = sheetValueAt
 * - ตารางไม่รู้เวลา → ใช้เฉพาะเติมช่องที่ชีตว่าง
 * คืน object เดิมเมื่อไม่มีอะไรเปลี่ยน
 */
export function overlayShared(row: TrackRow, entries: SharedEntries | undefined): TrackRow {
  if (!entries) return row
  const hit = overlayCache.get(row)
  if (hit && hit.entries === entries) return hit.out
  let patch: Record<string, string> | undefined
  for (const key in entries) {
    if (!SHARED.has(key)) continue
    const t = entries[key]
    const tv = (t.value ?? '').trim()
    const sv = (row.cells[key] ?? '').trim()
    if (tv === sv) continue
    let take: boolean
    if (!t.at) take = !sv
    else take = t.at > sheetValueAt(row, key)
    if (take) (patch ??= {})[key] = tv
  }
  const out = patch ? { ...row, cells: { ...row.cells, ...patch } } : row
  overlayCache.set(row, { entries, out })
  return out
}
