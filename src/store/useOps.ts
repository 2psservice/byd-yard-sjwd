/**
 * useOps — admin "Operation" work queues (PM / Wash for sale / PDI / FINAL CHECK
 * or any custom name). Each queue holds a list of VINs; operators mark each VIN
 * done, and the queue shows a live countdown of remaining vehicles.
 */
import { useMemo } from 'react'
import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import * as db from '../lib/db'
import { onSync, sendSync } from '../lib/syncBus'
import { useYard } from './useYard'
import { useTracking } from './useTracking' // one-way: tracking never imports ops
import { sharedRow } from './useSharedChecks'
import { hasLeftGate, deriveCarStatus, isGateOutStamp, gateOutScanMs, GATE_OUT_ORIGIN_SITE_KEY } from '../lib/carStatus'
import { departedFromSite, departureFromSite, rowInSite, siteWorksWith } from '../lib/siteScope'
import { PM_KEYS } from '../lib/trackingColumns'
import type { TrackRow } from '../lib/excelTracking'
import type { Site } from '../types'
import { quotaSafeStorage } from '../lib/persistStorage'
import { seqPlanKey, mergeSeqItems, withPlanDay, withPlanCounts, titlePlanDay } from '../lib/seqPlan'
import { groupNo, destPurpose, runGroupPurpose } from '../lib/groupRuns'
import { awaitingArrival, selfDriveLog, selfDriveOf, type SelfDrive } from '../lib/selfDrive'
import { tripsOf } from '../lib/tripHistory'
import { mergeQueueItems, sameItems } from '../lib/queueMerge'

/** Process stage of one vehicle within a station queue (PDI / PM / Wash …).
 *  queued → (driver delivers) at-station → (staff records) checked → (driver returns) done. */
export type QueueStage = 'queued' | 'at-station' | 'checked'

/** Work category of a queue — drives the icon and, more importantly, WHERE a
 *  completed car's date is stamped back into the tracking sheet (its Overview):
 *   PM → the next empty PM1…PM15 slot · PDI → the "PDI" date ·
 *   FINAL → "Final check date" (+ Final Status) · WASH / SPECIAL → no cell,
 *   the completion is only recorded in the car's Event log. */
export type QueueType = 'PDI' | 'PM' | 'FINAL' | 'REPAIR' | 'WASH' | 'SPECIAL' | 'GATEIN' | 'SELFDRIVE'

/** Preset work types offered on the Operation page (order = button order). */
export const QUEUE_TYPES: { type: QueueType; name: string; th: string }[] = [
  { type: 'PM', name: 'PM', th: 'PM' },
  { type: 'PDI', name: 'PDI', th: 'PDI' },
  { type: 'FINAL', name: 'FINAL CHECK', th: 'FINAL CHECK' },
  { type: 'REPAIR', name: 'ช่าง (ซ่อม)', th: 'ช่าง (ซ่อม)' },
  // 'WASH' stays in the QueueType union for legacy queues, but is no longer
  // offered when creating a new one.
  { type: 'SPECIAL', name: 'งานพิเศษ', th: 'งานพิเศษ' },
  // driven by a person to another yard of the app (09/12): the driver's เริ่มขับ is the Gate-out here,
  // ถึงแล้ว is the Gate-in there (see DriverView · lib/yardMove)
  { type: 'SELFDRIVE', name: 'Self drive', th: 'Self drive' },
]

export interface QueueItem {
  vin: string
  addedAt: number
  done: boolean            // fully complete: checked + returned to a parking slot
  doneAt?: number
  doneBy?: string
  stage?: QueueStage       // undefined === 'queued'
  result?: 'OK' | 'NG'     // station inspection outcome
  stamped?: boolean        // overview write-back already applied (stamp once per item)
  fromSlot?: string        // slot the car was at before going to the station (e.g. "A1.1")
  // per-station people history
  drivingBy?: string       // driver CURRENTLY behind the wheel (cleared on arrival)
  drivingAt?: number
  deliveredBy?: string     // driver who drove the car TO the station
  deliveredAt?: number
  checkedBy?: string       // staff who recorded OK / NG at the station
  checkedAt?: number
  returnedBy?: string      // driver who drove the car back to a parking slot
  returnedAt?: number
  // ── delivery sequence (Grouping to Dealer) ──
  laneLoad?: string        // loading-lane target, from the grouping Lane load (e.g. "O1")
  /** who last typed this lane on the Grouping sheet, and when — an import's
   *  own O1, O2 … carries neither, so a lane with a name on it was set by hand */
  laneBy?: string
  laneAt?: number
  dest?: string            // delivery / dealer location
  /** Model / Color as the grouping plan file printed them — a reprint of the run still has them when
   *  the car's own sheet row is missing on this yard (moved, or never imported here) */
  model?: string
  color?: string
  /** หมายเหตุ from the grouping plan — what the office wrote against this car.
   *  Kept on the item so a reprint of the run still carries it. */
  remark?: string
  /** Trailer Name from the grouping plan (18/12) — the truck that takes the car's group */
  trailer?: string
  /** Grouping code this car was imported under ("ATL260803-071"). Records which
   *  codes the run covers, so a car re-stamped with one joins it even after the
   *  last car of that group was taken out. Absent on pre-existing queues. */
  group?: string
  /** "พิมพ์แล้ว" DN / IR for a car with no sheet row at this yard — the row normally carries the mark
   *  (lib/printMarks), same value format "<Grouping> · dd/mm/yy HH:MM" */
  printed?: { dn?: string; ir?: string }
  atWashAt?: number        // driver scan #1: car moved to Wash for sale
  atLaneAt?: number        // driver scan #2: car moved from Wash for sale to its loading lane
  /** Self drive queue: the yard (Site.id) this car is driven to — also kept on the queue's `kind`; on the
   *  item it survives a cloud round-trip that drops `kind`. Never `dest` (that makes a delivery run). */
  toSite?: string
  gatedOut?: boolean       // gate-out confirmed → Car Status set to Gate-out
  /** A human UN-ticked this item — the sheet-date reconciler must not re-tick
   *  it (the manual decision outranks the Co-Inspection file's date). */
  manualUndoneAt?: number
}

export interface WorkQueue {
  id: string
  name: string
  createdAt: number
  createdBy?: string
  items: QueueItem[]
  site?: string // Site.id the queue was created under (queues are scoped per yard)
  type?: QueueType  // work category (PM / PDI / FINAL / WASH / SPECIAL) — drives write-back
  /** 'sequence' = a Grouping-to-Dealer delivery run (drives Wash → lane → gate-out)
   *  'selfdrive:<siteId>' = a Self drive queue and the yard its cars are driven to — kept in the same
   *  `kind` column so the destination survives the cloud round-trip without a new column */
  kind?: 'sequence' | `selfdrive:${string}`
}

/** Self drive queue → the yard (Site.id) its cars are driven to */
export const selfDriveDest = (q: WorkQueue): string | undefined =>
  (q.kind?.startsWith('selfdrive:') ? q.kind.slice('selfdrive:'.length) || undefined : undefined) ?? q.items?.find((i) => !!i.toSite)?.toSite
export const isSelfDriveQueue = (q: WorkQueue): boolean => queueTypeOf(q) === 'SELFDRIVE'

export const PRESET_QUEUES = ['PM', 'Wash for sale', 'PDI', 'FINAL CHECK'] as const

/** ดึงคิวงานแบบส่วนต่าง (ดู loadFromCloud) — ทั้งชุดทุกเท่านี้ เผื่อการแก้ที่ updated_at คลาด/ตกหล่น */
export const OPS_FULL_EVERY_MS = 15 * 60_000
/** ช่วงทับซ้อนของการดึงส่วนต่าง — updated_at มาจากนาฬิกาเครื่องที่เขียน (upsertOpsQueue) */
export const OPS_DELTA_OVERLAP_MS = 10 * 60_000
const opsPull: { inFlight: Promise<void> | null; again: boolean; againAuth: boolean; lastFull: number; lastPull: number } =
  { inFlight: null, again: false, againAuth: false, lastFull: 0, lastPull: 0 }

/** คิวที่เก็บสำเนาในเครื่อง (localStorage) — เฉพาะคิวที่สร้างภายในกี่วัน
 *  26 ต.ค. คิวทั้งระบบ 262 คิว ~3.8MB เกินโควตา Safari (~5MB นับเป็น UTF-16) → บันทึกล้ม ("พื้นที่จัดเก็บในเครื่องเต็ม")
 *  แล้วเครื่องค้างสำเนาเก่าที่เก็บได้ครั้งสุดท้ายไว้ใช้ตอนเปิดแอป · คิวที่เก่ากว่านี้ดึงจากคลาวด์ตอนเปิดแอปเหมือนเดิม */
export const PERSIST_QUEUE_DAYS = 7
export const queuesToPersist = (queues: WorkQueue[], now: number): WorkQueue[] =>
  queues.filter((q) => (q.createdAt || 0) >= now - PERSIST_QUEUE_DAYS * 86_400_000)

/** Resolve a queue's work category — explicit `type` on new queues, else inferred
 *  from the name so legacy queues (created before `type` existed) still classify. */
export function queueTypeOf(q: WorkQueue): QueueType {
  // a Self drive queue is stored as type SPECIAL + kind 'selfdrive:<yard>' (see createTypedQueue), or is
  // known by its items carrying the destination — checked before `type`
  // (every item of such a queue carries it — the first one is enough; this runs on hot paths over big queues)
  if (q.kind?.startsWith('selfdrive:') || q.type === 'SELFDRIVE' || !!q.items?.[0]?.toSite) return 'SELFDRIVE'
  if (q.type) return q.type
  // arrival lots are named "(yard · date · N)" by the importer
  if ((q.name ?? '').trim().startsWith('(')) return 'GATEIN'
  const n = (q.name ?? '').toLowerCase()
  if (n.includes('pdi')) return 'PDI'
  // PM before FINAL: a legacy queue named "FINAL PM" is a PM run — classifying
  // it FINAL stamped "Final check date" instead of the next PM1..15 slot.
  if (/\bpm\b|^pm|pm[\s·-]/.test(n) || n.startsWith('pm')) return 'PM'
  if (n.includes('final')) return 'FINAL'
  if (n.includes('ช่าง') || n.includes('ซ่อม') || n.includes('repair')) return 'REPAIR'
  if (n.includes('wash')) return 'WASH'
  return 'SPECIAL'
}

/** "DD/MM/YYYY" — the date format the yard stations write into the sheet.
 *  Defaults to today; pass a real timestamp to stamp a PAST date instead
 *  (see repairMissingStationDates — backfilling must never show today). */
function dmyCell(at: number = Date.now()): string {
  const n = new Date(at)
  return `${String(n.getDate()).padStart(2, '0')}/${String(n.getMonth() + 1).padStart(2, '0')}/${n.getFullYear()}`
}

/** PDI ladder: the 1st PDI fills "PDI", the 2nd fills the first RE-PDI slot, and
 *  so on down the eight re-PDI columns (header spelling has two spaces). */
const PDI_KEYS = ['PDI', ...Array.from({ length: 8 }, (_, i) => `RE PDI  Date #${i + 1}`)]

/**
 * Stamp a finished queue car's date back into the tracking sheet (its Overview),
 * so a PM/PDI/FINAL recorded on the field shows up on the master row. Side-effect
 * only (writes through useTracking.updateCell → syncs + logs history). Returns
 * true if it wrote a cell, so the caller can flip the item's `stamped` flag and
 * never double-write (which would eat a second PM slot on a re-toggle).
 */
/**
 * Stamp a station check's date into the tracking sheet, using the per-type
 * ladder — PM → next empty PM1…PM15, PDI → PDI then RE-PDI 1…8, FINAL →
 * "Final check date" (single). Queue-independent so field stations can stamp
 * even when the car isn't part of a work queue. Returns true if a cell was
 * written. WASH / SPECIAL have no date cell.
 *
 * `at` defaults to now (a live station save); pass a past timestamp to
 * backfill a check that already happened (see repairMissingStationDates).
 */
export function stampStationDate(vin: string, type: QueueType, at?: number): boolean {
  // REPAIR/WASH/SPECIAL have no date column on the master sheet — event log only.
  // GATEIN neither: arrival is stamped by the gate station's own write (Gate In
  // Time / Inspector), and falling through here would date 'Final check date'.
  if (type === 'REPAIR' || type === 'WASH' || type === 'SPECIAL' || type === 'GATEIN' || type === 'SELFDRIVE') return false
  const tr = useTracking.getState()
  const stored = tr.rows[vin]
  if (!stored) return false
  // ช่อง PM/PDI ที่กรอกแล้ว = ค่าใหม่สุดระหว่างชีตกับ station_checks (ขั้น 1b): รถที่ย้ายมาจากยาร์ดอื่น
  // ชีตอาจว่างแต่ตารางมี PM1–PM2 ของยาร์ดเดิม — อ่านแค่ชีตจะเขียน PM1 ซ้ำ
  const row = sharedRow(stored)
  const d = dmyCell(at)
  const day = parseDayCell(d)
  // the same calendar day in whatever format a file wrote it ("7-Nov-26", "2026-11-07")
  const sameDay = (val: string) => val === d || (day !== undefined && parseDayCell(val) === day)
  // The yard did the work NOW even when the sheet already holds the day's date — an imported file wrote
  // it first (07/11: 3D LCB PM cars closed from a file date showed no time and no one), or this is a
  // corrected re-save. No slot is burnt, but the scan is logged with its time and who: that line is what
  // the PDI / PM / FINAL lists read for Date, P1–P5 and ผู้บันทึก (scanStamp in opsReport).
  const logScan = (key: string) => {
    if (at !== undefined) return // a back-fill of work already done, not a live scan
    const value = (row.cells[key] || '').trim()
    const field = tr.columns.find((c) => c.key === key)?.label ?? key
    tr.appendHistory(vin, { at: Date.now(), by: useYard.getState().currentUser, field, from: value, to: value, src: 'scan' })
  }
  // The new date goes in the slot AFTER the last filled one (08/12). It used to take the FIRST empty
  // slot: a car whose sheet had a gap (PM1 blank, PM2–PM4 filled) got its December PM written into
  // PM1 — dates out of order, PM5 still empty, and the PM list kept saying P4.
  // Idempotent per date: when the LAST filled slot already carries this same day this is a re-save of
  // the same inspection (double-tap / corrected entry) — no new slot is burnt.
  const ladder = (keys: readonly string[]): boolean => {
    let last = -1
    for (let i = 0; i < keys.length; i++) if ((row.cells[keys[i]] || '').trim()) last = i
    if (last >= 0 && sameDay((row.cells[keys[last]] || '').trim())) {
      logScan(keys[last]) // latest stamp is already this day → no new slot, but the scan is recorded
      return false
    }
    // the ladder's last slot is taken → fall back to a gap, so the work still gets its date
    const slot = last + 1 < keys.length ? keys[last + 1] : keys.find((k) => !(row.cells[k] || '').trim())
    if (!slot) return false // all slots already used
    // 'scan' — this only ever runs from a station save, and the entry's `at` is
    // then the only record of WHEN the yard did the work for a car with no
    // queue item to hold a checkedAt (see stationDone in opsReport)
    tr.updateCell(vin, slot, d, 'scan')
    return true
  }
  if (type === 'PM') return ladder(PM_KEYS)
  if (type === 'PDI') return ladder(PDI_KEYS) // 1st PDI → "PDI"; each redo → next RE-PDI slot
  // FINAL — stamp the done-date into "Final check date"
  if (sameDay((row.cells['Final check date'] || '').trim())) logScan('Final check date')
  else tr.updateCell(vin, 'Final check date', d, 'scan')
  return true
}

function stampOverview(q: WorkQueue, vin: string, _result?: 'OK' | 'NG'): boolean {
  return stampStationDate(vin, queueTypeOf(q))
}

/**
 * ซ่อมวันที่ตรวจ PDI/PM/FINAL ที่หายไปเงียบๆ — สถานีเขียนวันที่ตรวจ + ค่าที่
 * วัดได้ (SOC/แรงดัน/เลขไมล์/ลมยาง) ลงแถวชีต tracking แยกจาก Event log/Defect
 * (ซึ่งเขียนลงคิวงาน/unit เสมอ) ถ้าเครื่องที่บันทึกตอนนั้นยังไม่มีแถวชีตของ
 * VIN นั้น (unit โหลดมาแล้วจนตรวจได้ แต่แถวชีตยังไม่ทันซิงก์) การเขียนวันที่จะ
 * เงียบๆ ไม่เกิดขึ้นเลย ทั้งที่ checkedAt/result ยังถูกบันทึกไว้ในคิวงานครบ —
 * ฟังก์ชันนี้เดินดูทุกคิวงาน หาคันที่ checkedAt มีแต่ยังไม่เคย stamped แล้วเขียน
 * วันที่ (ของวันที่ตรวจจริง ไม่ใช่วันนี้) ย้อนกลับให้
 *
 * ค่าที่วัดได้ (SOC/แรงดัน/เลขไมล์/ลมยาง) กู้คืนไม่ได้ด้วยวิธีนี้ — ไม่เคยถูก
 * เก็บไว้ที่ไหนอื่นนอกจากแถวชีตที่เขียนไม่สำเร็จ ต้องให้ทีมวัดค่าใหม่จริงๆ
 *
 * แอดมินกดจากหน้าตั้งค่า ปลอดภัยกดซ้ำ (ข้ามคันที่ stamped ไปแล้ว/ไม่มีแถวชีต)
 */
export function repairMissingStationDates(): { fixed: number; skipped: number } {
  const tr = useTracking.getState()
  let fixed = 0
  let skipped = 0
  const dirtyIds: string[] = []
  const nextQueues = useOps.getState().queues.map((q) => {
    const type = queueTypeOf(q)
    if (isSequenceQueue(q) || type === 'REPAIR' || type === 'WASH' || type === 'SPECIAL' || type === 'GATEIN' || type === 'SELFDRIVE') return q
    let changed = false
    const items = q.items.map((it) => {
      if (!it.checkedAt || it.stamped) return it
      if (!tr.rows[it.vin]) { skipped++; return it }
      const wrote = stampStationDate(it.vin, type, it.checkedAt)
      if (!wrote) { skipped++; return it }
      changed = true
      fixed++
      return { ...it, stamped: true }
    })
    if (!changed) return q
    dirtyIds.push(q.id)
    return { ...q, items }
  })
  if (dirtyIds.length) {
    useOps.setState({ queues: nextQueues })
    pushQueues(useOps.getState, dirtyIds)
  }
  return { fixed, skipped }
}

/** Coerce a queue from ANY source (old localStorage, cloud rows, another app
 *  version) into a safe shape. A queue with name:null / items:null crashed
 *  every screen that touched it — and swallowed the Grouping "Create Sequence"
 *  click with no feedback at all. */
function sanitizeQueue(q: unknown): WorkQueue | null {
  const r = q as Partial<WorkQueue> | null
  if (!r || typeof r !== 'object' || !r.id) return null
  return {
    ...r,
    id: String(r.id),
    name: typeof r.name === 'string' ? r.name : '',
    createdAt: typeof r.createdAt === 'number' ? r.createdAt : 0,
    items: Array.isArray(r.items) ? r.items.filter((i) => i && typeof i.vin === 'string') : [],
  } as WorkQueue
}
const sanitizeQueues = (list: unknown): WorkQueue[] =>
  (Array.isArray(list) ? list : []).map(sanitizeQueue).filter((q): q is WorkQueue => q !== null)

let qid = 0

interface OpsState {
  queues: WorkQueue[]
  /** Admin-closed queues — id → when/who. A closed queue is archived to its
   *  day (calendar view) and stops occupying the daily board; an OPEN queue
   *  keeps showing every day until finished + closed. Synced via app_config
   *  ('ops_closed_queues') so no table migration is needed. */
  closed: Record<string, { at: number; by?: string }>
  /** Tombstones for DELETED queues — id → when. A deleted queue used to come
   *  straight back: the cloud row delete could fail (or simply lose the race
   *  against a refetch), and every pull re-adopted the row. Worse, a phone that
   *  still had the queue in its own localStorage re-uploaded it the next time
   *  it booted to an empty cloud. A tombstone outlives all of that — the id is
   *  filtered out of every pull, never re-seeded, and the cloud row is deleted
   *  again if it turns out to still be there. Synced via app_config
   *  ('ops_deleted_queues'), same as `closed`, so no table migration is needed. */
  deleted: Record<string, number>
  /**
   * รถที่ถูก "เอาออกจากกระดานประตู" ด้วยมือ — vin → เวลาที่เอาออก
   *
   * การ์ด "(รอ Gate-in · ยังไม่มีคิวงาน)" ถูกสร้างสดจากชีท: รถทุกคันที่สถานะ
   * เป็น Pre Gate-in และไม่มีคิวงานไหนคุมอยู่ จะถูกรวบมาไว้ในการ์ดนี้เสมอ
   * ผลข้างเคียงคือ "เอารถออกจากคิวงาน" ไม่เคยได้ผลจริง — พอเอาออกจากล็อต
   * รถก็หลุดไปโผล่ที่การ์ดนี้แทน หน้างานจึงเห็นว่าเอารถออกไม่ได้สักที
   *
   * บันทึกนี้คือคำสั่งของหน้างานว่า "คันนี้ไม่ได้มา อย่าเอามาขึ้นประตูอีก"
   * ไม่แตะสถานะในชีทเลย และไม่ปิดกั้นอะไร — ถ้ารถโผล่มาจริง สแกนเลขวินที่
   * สถานี Gate-in ก็รับเข้าได้ตามปกติ (สถานีค้นจากชีท ไม่ได้ค้นจากคิวงาน)
   *
   * ล้างตัวเองเมื่อ: รถถูกใส่กลับเข้าคิวงานใด ๆ หรือสถานะไม่ใช่ Pre Gate-in
   * อีกต่อไป (เข้าลาน / ออกจากลาน) — รอบการมาถึงครั้งใหม่จึงเริ่มจากศูนย์เสมอ
   * ซิงค์ผ่าน app_config ('ops_dismissed_pregatein') เหมือน closed/deleted
   */
  dismissed: Record<string, number>
  /** เอารถออกจากกระดานประตู (ไม่แตะชีท) */
  dismissPreGateIn: (vins: string[]) => void
  /** ยกเลิกการเอาออก — เรียกเองอัตโนมัติเมื่อรถกลับเข้าคิวงาน */
  undismissPreGateIn: (vins: string[]) => void
  closeQueue: (id: string, by?: string) => void
  reopenQueue: (id: string) => void
  createQueue: (name: string, by?: string, site?: string) => string
  /** Find-or-create a Pre Gate-in queue by name and add these VINs in ONE atomic
   *  state update + ONE cloud push. Avoids the create(empty)+addVins(full) race
   *  that could leave the queue persisted with 0 items. */
  createGateInQueue: (name: string, vins: string[], by?: string, site?: string) => string
  /** Create a NEW typed queue (PM / PDI / FINAL / WASH / SPECIAL), auto-uniquing
   *  its display name within the site so the same type can be created many times
   *  (e.g. one PM queue per lot). Always makes a fresh queue — never dedups. */
  createTypedQueue: (type: QueueType, name: string, by?: string, site?: string, kind?: WorkQueue['kind']) => string
  removeQueue: (id: string) => void
  renameQueue: (id: string, name: string) => void
  addVins: (id: string, vins: string[]) => { added: number; dup: number }
  removeVin: (id: string, vin: string) => void
  /** Put a car back on this lot as WAITING, whether or not the lot still holds
   *  an old record of it. A car that left the yard (motor show, a dealer that
   *  sent it back) and came back to Pre Gate-in leaves its finished record
   *  behind in the lot it originally arrived on; that record is history and the
   *  boards hide it, so the car shows as having no lot at all — while `addVins`
   *  reads the raw lot, finds the VIN, and refuses the move as a duplicate.
   *  This clears the old record's station/gate state and re-dates it to now, so
   *  the lot lists the car once, waiting, for the trip it is on today.
   *  Returns false only when the lot itself is gone.
   *  `plan` fills what an old record doesn't carry (a car with no record in the
   *  lot yet joins under this grouping / lane / dealer). */
  reviveVin: (id: string, vin: string, plan?: Pick<QueueItem, 'group' | 'laneLoad' | 'dest'>) => boolean
  /** Move one VIN from one Gate-in lot to another, carrying its record (when it
   *  was gated in, by whom) with it. Returns false if the move can't be made. */
  moveVin: (fromId: string, toId: string, vin: string) => boolean
  /** Drop these VINs from EVERY queue — the car was deleted from the system, so
   *  no station should keep asking for it. Returns how many items were removed. */
  purgeVins: (vins: string[]) => number
  /** The office re-announced these cars as expected arrivals. Any arrival lot
   *  that has ALREADY gated them in lets them go — see the action for why. */
  releaseArrivedFromLots: (vins: string[]) => void
  /** A car closed a round (gated out, now back — see tripHistory.ts): drop it
   *  from the arrival lot it already gated in on and the delivery run it
   *  already left on, so neither re-opens asking for it again. Open items —
   *  the new round's own lot — are left alone. */
  releaseFinishedRound: (vins: string[]) => void
  /** Drop every car that has already gated in from ONE arrival lot, leaving the
   *  cars still expected. Returns how many were removed. */
  dropArrivedFromLot: (id: string) => number
  toggleDone: (id: string, vin: string, by?: string) => void
  setAllDone: (id: string, done: boolean, by?: string) => void
  clearQueues: () => void
  // process flow
  /** Driver picked the car up and is on the move — broadcast so every other
   *  phone sees who has it. Pass `by = undefined` to clear (drive cancelled). */
  setDriving: (id: string, vin: string, by?: string) => void
  /** A Self drive is over (the driver's "ถึงแล้ว", or the destination's gate received the car): every Self drive
   *  queue holding the car records who drove it and when it arrived (deliveredBy / deliveredAt) and nobody is
   *  driving it any more — the Driver list shows it as "จอดแล้ว · <driver>" (16/12). */
  selfDriveDelivered: (vin: string, destId: string, outAt: number | undefined, by?: string) => void
  deliverToStation: (id: string, vin: string, fromSlot?: string, by?: string) => void
  recordCheck: (id: string, vin: string, result: 'OK' | 'NG', by?: string) => void
  returnToSlot: (id: string, vin: string, by?: string) => void
  // ── delivery sequence (Grouping to Dealer) ──
  /** `day` (yyyy-mm-dd) = the plan's day when the file's title carries another (a title copied from an older
   *  plan): the run is filed — and matched — on it, and its name says it. */
  createSequence: (name: string, by: string, items: { vin: string; laneLoad?: string; laneBy?: string; laneAt?: number; dest?: string; group?: string; remark?: string; model?: string; color?: string; trailer?: string }[], opts?: { day?: string }) => string
  /** A Self drive queue from a "Plan Shuttle … self drive" file uploaded on the Grouping page (15/12): one queue
   *  per plan day and destination yard — a re-upload of the same plan joins it (cars already on the road keep their
   *  progress; new cars are added). Items carry `toSite` + the file's group / remark / model / color, never `dest`
   *  or `laneLoad` (those make a Wash → lane delivery run). Returns the queue id ('' = nothing to create). */
  createSelfDriveRun: (name: string, by: string, toSite: string, items: { vin: string; group?: string; remark?: string; model?: string; color?: string; trailer?: string }[], opts?: { day?: string }) => string
  markAtWash: (id: string, vin: string, by?: string) => void        // driver scan #1
  markAtLane: (id: string, vin: string, by?: string) => void        // driver scan #2
  confirmSeqGateOut: (id: string, vin: string, by?: string) => void // gate-out confirmed
  /** Close many cars of the same sequence at once (scan-DN bulk gate-out) —
   *  ONE state update + ONE cloud push for the whole run. */
  confirmSeqGateOutMany: (id: string, vins: string[], by?: string) => void
  /** Admin edited the Lane load per grouping code on ONE delivery run's sheet —
   *  apply it to that run's items only (another day's or yard's run that happens
   *  to carry the same code is a different plan), stamping who / when, so the
   *  field's queue cards show the new lane immediately. Returns how many items changed. */
  setLaneLoads: (queueId: string, byGroup: Record<string, string>, by: string) => number
  /** Record DN / IR printed on a run's items (vin → mark value) — for cars whose mark has no row here to live on */
  markSeqPrinted: (queueId: string, kind: 'dn' | 'ir', values: Record<string, string>) => void
  /** Pull queues from the cloud. authoritative=true replaces local even when the cloud is empty
   *  (broadcast refetch); false = boot merge (cloud wins when non-empty, else seed local up). */
  loadFromCloud: (authoritative?: boolean) => Promise<void>
}

/**
 * Queues whose cloud write is still in flight (or has failed and is being
 * retried) — id → the exact copy this device is trying to save.
 *
 * Every 'ops' sync replaces the whole queue list with the cloud copy, and the
 * cloud does not have an unconfirmed write yet. Without this, a change made on
 * screen jumps back to its old value a second later: the operator moves a VIN
 * to another lot, some other device (or this one) broadcasts, the pull lands
 * before the upsert does, and the move is undone. Pulls now re-apply whatever
 * is in here on top of the cloud copy, so a pending change survives until the
 * write is actually confirmed — or until it is given up on and rolled back
 * with an error the operator can see.
 */
const pendingPush = new Map<string, WorkQueue>()

/** Tombstones stop being useful once the row is long gone everywhere — drop the
 *  old ones so the synced config blob can't grow without bound. */
const TOMBSTONE_TTL = 120 * 24 * 3600_000 // 120 days
function pruneTombstones(t: Record<string, number>): Record<string, number> {
  const cutoff = Date.now() - TOMBSTONE_TTL
  const out: Record<string, number> = {}
  for (const [id, at] of Object.entries(t)) if (at > cutoff) out[id] = at
  return out
}

/** Re-apply unconfirmed local writes over a freshly fetched cloud list. */
function applyPending(cloud: WorkQueue[]): WorkQueue[] {
  if (!pendingPush.size) return cloud
  const out = cloud.map((q) => pendingPush.get(q.id) ?? q)
  const have = new Set(out.map((q) => q.id))
  for (const [id, q] of pendingPush) if (!have.has(id)) out.push(q) // brand-new queue
  return out
}

/**
 * Push queues to the cloud, then tell every client to refetch — ONE broadcast,
 * after ALL of them land. Broadcasting per queue is what corrupted a move
 * between two lots: the first upsert's broadcast triggered a refetch while the
 * second queue was still only local, so everyone pulled a half-applied move.
 */
/**
 * Each queue's items as this device last saw them IN THE CLOUD (pulled, pushed, or — on boot — the persisted
 * copy). pushQueues merges against it (lib/queueMerge): only what THIS device changed since is written, so a
 * device holding an old copy can no longer wipe cars another device added (15/12 NYB2: 37 → 33 twice).
 */
const cloudBase = new Map<string, QueueItem[]>()
export function markCloudBase(qs: WorkQueue[]) {
  for (const q of qs) if (q?.id && Array.isArray(q.items)) cloudBase.set(q.id, q.items)
}

/** Re-read the queues being pushed and fold this device's changes onto the cloud copy. A failed read pushes
 *  the local copy as before (offline / table missing — nothing better to go on). */
async function mergeWithCloud(get: () => OpsState, qs: WorkQueue[]): Promise<WorkQueue[]> {
  let cloud: WorkQueue[] | null = null
  try { cloud = await db.fetchOpsQueues({ ids: qs.map((q) => q.id) }) } catch { cloud = null }
  if (!cloud) return qs
  const byId = new Map(cloud.map((q) => [q.id, q]))
  const out = qs.map((q) => {
    const c = byId.get(q.id)
    if (!c) return q // not in the cloud yet: a new queue
    const items = mergeQueueItems(cloudBase.get(q.id), q.items, c.items ?? [])
    return sameItems(items, q.items) ? q : { ...q, items }
  })
  const changed = out.filter((q, k) => q !== qs[k])
  if (changed.length) {
    // the screen follows the merged copy — unless this device edited the queue again meanwhile
    const now = new Map(changed.map((q) => [q.id, q]))
    const was = new Map(qs.map((q) => [q.id, q]))
    useOps.setState((s) => ({ queues: s.queues.map((x) => (now.has(x.id) && x === was.get(x.id) ? now.get(x.id)! : x)) }))
  }
  return out
}

function pushQueues(get: () => OpsState, ids: string[]) {
  const local = ids.map((id) => get().queues.find((x) => x.id === id)).filter((q): q is WorkQueue => !!q)
  if (!local.length) return
  for (const q of local) pendingPush.set(q.id, q)
  let qs = local
  mergeWithCloud(get, local).then((merged) => {
    qs = merged
    for (const [k, q] of merged.entries()) if (pendingPush.get(q.id) === local[k]) pendingPush.set(q.id, q)
    return Promise.all(merged.map((q) => db.upsertOpsQueue(q)))
  }).then(
    () => {
      for (const q of qs) cloudBase.set(q.id, q.items)
      // only clear entries this push owns — a newer edit may have replaced them
      for (const q of qs) if (pendingPush.get(q.id) === q) pendingPush.delete(q.id)
      sendSync('ops')
    },
    (e) => {
      console.error('[db] pushQueues', e)
      for (const q of qs) if (pendingPush.get(q.id) === q) pendingPush.delete(q.id)
      // NOT just a log: with the write given up on, the next sync rolls the
      // change back on screen — the operator must know it didn't save.
      useYard.getState().toast('err', `บันทึกคิว "${qs[0].name ?? ''}" ขึ้น cloud ไม่สำเร็จ — กรุณาลองใหม่`)
    },
  )
}

/** Push one queue to the cloud + tell other clients to refetch (fire-and-forget). */
function pushQueue(get: () => OpsState, id: string) {
  pushQueues(get, [id])
}

export const useOps = create<OpsState>()(
  persist(
    (set, get) => ({
      queues: [],
      closed: {},
      deleted: {},
      dismissed: {},

      dismissPreGateIn: (vins) => {
        const next = { ...get().dismissed }
        const now = Date.now()
        let changed = false
        for (const raw of vins) {
          const v = (raw || '').trim().toUpperCase()
          if (!v || next[v]) continue
          next[v] = now
          changed = true
        }
        if (!changed) return
        set({ dismissed: next })
        db.saveAppConfig('ops_dismissed_pregatein', next).then(() => sendSync('ops')).catch(() => {})
      },

      undismissPreGateIn: (vins) => {
        const cur = get().dismissed
        const hit = vins.map((v) => (v || '').trim().toUpperCase()).filter((v) => v && cur[v])
        if (!hit.length) return
        const next = { ...cur }
        for (const v of hit) delete next[v]
        set({ dismissed: next })
        db.saveAppConfig('ops_dismissed_pregatein', next).then(() => sendSync('ops')).catch(() => {})
      },

      closeQueue: (id, by) => {
        const closed = { ...get().closed, [id]: { at: Date.now(), by } }
        set({ closed })
        db.saveAppConfig('ops_closed_queues', closed).then(() => sendSync('ops')).catch(() => {})
      },

      reopenQueue: (id) => {
        const closed = { ...get().closed }
        delete closed[id]
        set({ closed })
        db.saveAppConfig('ops_closed_queues', closed).then(() => sendSync('ops')).catch(() => {})
      },

      createQueue: (name, by, site) => {
        const n = name.trim()
        if (!n) return ''
        const existing = get().queues.find((q) => (q.name ?? '').toLowerCase() === n.toLowerCase())
        if (existing) return existing.id
        const id = `q${++qid}${Date.now()}`
        // caller may pin the queue to a specific yard (multi-yard import); else the active site
        const siteTag = site ?? useYard.getState().currentSite ?? undefined
        set((s) => ({ queues: [...s.queues, { id, name: n, createdAt: Date.now(), createdBy: by, items: [], site: siteTag }] }))
        pushQueue(get, id)
        return id
      },

      createGateInQueue: (name, vins, by, site) => {
        const n = name.trim()
        if (!n) return ''
        const siteTag = site ?? useYard.getState().currentSite ?? undefined
        const now = Date.now()
        let id = get().queues.find((q) => (q.name ?? '').toLowerCase() === n.toLowerCase())?.id ?? ''
        if (!id) id = `q${++qid}${now}`
        set((s) => {
          const base = s.queues.some((q) => q.id === id)
            ? s.queues
            : [...s.queues, { id, name: n, createdAt: now, createdBy: by, items: [] as QueueItem[], site: siteTag, type: 'GATEIN' as QueueType }]
          return {
            queues: base.map((q) => {
              if (q.id !== id) return q
              const have = new Set(q.items.map((i) => i.vin))
              const items = [...q.items]
              for (const raw of vins) {
                const v = raw.trim().toUpperCase()
                if (!v || have.has(v)) continue
                have.add(v)
                items.push({ vin: v, addedAt: now, done: false })
              }
              return { ...q, items }
            }),
          }
        })
        pushQueue(get, id) // single push, WITH items → no empty-then-full race
        // ไฟล์ชุดใหม่พารถกลับเข้าคิวงาน = รอบการมาถึงครั้งใหม่ ล้างที่เคยเอาออก
        get().undismissPreGateIn(vins)
        return id
      },

      createTypedQueue: (type, name, by, site, kind) => {
        const siteTag = site ?? useYard.getState().currentSite ?? undefined
        // a leading "(" is reserved for auto-named Pre Gate-in queues — a custom
        // queue named "(รอบเช้า)…" would vanish from the Operation board and be
        // auto-completed by the gate-in reconciler
        const base = (name || '').trim().replace(/^\(+\s*/, '') || (QUEUE_TYPES.find((t) => t.type === type)?.name ?? type)
        // unique display name within this yard: "PM", "PM 2", "PM 3" …
        const taken = new Set(
          get().queues.filter((q) => (q.site ?? null) === (siteTag ?? null)).map((q) => (q.name ?? '').toLowerCase()),
        )
        let n = base
        for (let k = 2; taken.has(n.toLowerCase()); k++) n = `${base} ${k}`
        const id = `q${++qid}${Date.now()}`
        // a device still on a build from before Self drive throws on a queue type it does not know (its
        // badge table has no entry) — the type column therefore says SPECIAL, and `kind` says Self drive
        const stored: QueueType = type === 'SELFDRIVE' ? 'SPECIAL' : type
        set((s) => ({ queues: [...s.queues, { id, name: n, type: stored, createdAt: Date.now(), createdBy: by, items: [], site: siteTag, ...(kind ? { kind } : {}) }] }))
        pushQueue(get, id)
        return id
      },

      removeQueue: (id) => {
        pendingPush.delete(id) // deleted — never re-apply it over a later pull
        // tombstone FIRST, and keep it whether or not the cloud delete lands:
        // it is what stops the row coming back on the next pull (see `deleted`)
        const deleted = pruneTombstones({ ...get().deleted, [id]: Date.now() })
        set((s) => ({ deleted, queues: s.queues.filter((q) => q.id !== id) }))
        db.saveAppConfig('ops_deleted_queues', deleted).catch((e) => console.error('[db] tombstone', e))
        db.deleteOpsQueue(id).then(() => sendSync('ops')).catch((e) => {
          console.error('[db] removeQueue', e)
          useYard.getState().toast('err', 'ลบคิวงานขึ้น cloud ไม่สำเร็จ — คิวจะถูกลบซ้ำอัตโนมัติเมื่อเชื่อมต่อได้')
        })
      },

      renameQueue: (id, name) => {
        set((s) => ({
          queues: s.queues.map((q) => {
            if (q.id !== id) return q
            // Pin what the queue IS before renaming it, because for a lot that
            // predates the `type` field the old name is the only thing saying
            // so — rename it first and that fact is gone for good.
            const type = q.type ?? queueTypeOf(q)
            return { ...q, name: name.trim() || q.name, type }
          }),
        }))
        pushQueue(get, id)
      },

      addVins: (id, vins) => {
        let added = 0, dup = 0
        set((s) => ({
          queues: s.queues.map((q) => {
            if (q.id !== id) return q
            const have = new Set(q.items.map((i) => i.vin))
            const items = [...q.items]
            const toSite = selfDriveDest(q)
            for (const raw of vins) {
              const v = raw.trim().toUpperCase()
              if (!v) continue
              if (have.has(v)) { dup++; continue }
              have.add(v)
              items.push({ vin: v, addedAt: Date.now(), done: false, ...(toSite ? { toSite } : {}) })
              added++
            }
            return { ...q, items }
          }),
        }))
        pushQueue(get, id)
        // ใส่กลับเข้าคิวงานแล้ว = ยกเลิก "เอาออกจากกระดานประตู" ของคันนั้น
        get().undismissPreGateIn(vins)
        return { added, dup }
      },

      reviveVin: (id, vin, plan) => {
        const v = vin.trim().toUpperCase()
        if (!v || !get().queues.some((q) => q.id === id)) return false
        set((s) => ({
          queues: s.queues.map((q) => {
            if (q.id !== id) return q
            const old = q.items.find((i) => i.vin === v)
            // keep only what belongs to the LOT (its plan), never the old trip's
            // ticks, times or people — those are what made the car look done
            const fresh: QueueItem = { vin: v, addedAt: Date.now(), done: false }
            // the plan passed in is the car's CURRENT group on this run. An old item written
            // under another group (the car was re-grouped since) carries that group's lane and
            // dealer, which no longer apply — only the same group's old values may fill gaps.
            const norm = (g?: string) => (g ?? '').toUpperCase().replace(/\s+/g, '')
            const keepOld = !old || !plan?.group || !old.group || norm(old.group) === norm(plan.group)
            const was = keepOld ? old : undefined
            const group = was?.group || plan?.group || old?.group // same group: keep the run's own spelling of it
            const laneLoad = was?.laneLoad || plan?.laneLoad, dest = was?.dest || plan?.dest
            if (laneLoad) fresh.laneLoad = laneLoad
            if (laneLoad && laneLoad === was?.laneLoad && was.laneBy) { fresh.laneBy = was.laneBy; fresh.laneAt = was.laneAt }
            if (dest) fresh.dest = dest
            if (group) fresh.group = group
            if (old?.remark) fresh.remark = old.remark
            return { ...q, items: old ? q.items.map((i) => (i.vin === v ? fresh : i)) : [...q.items, fresh] }
          }),
        }))
        pushQueue(get, id)
        get().undismissPreGateIn([v])
        return true
      },

      removeVin: (id, vin) => {
        set((s) => ({ queues: s.queues.map((q) => (q.id === id ? { ...q, items: q.items.filter((i) => i.vin !== vin) } : q)) }))
        pushQueue(get, id)
      },

      // A car planned onto the wrong arrival lot (the truck it actually came on
      // differs from the one the import file said) used to need remove-then-add
      // by hand, which threw away when/who gated it in. This carries the whole
      // item across in ONE state update, then pushes BOTH queues — a half-push
      // would leave the VIN duplicated or lost on the other devices.
      moveVin: (fromId, toId, vin) => {
        if (fromId === toId) return false
        const s0 = get()
        const from = s0.queues.find((q) => q.id === fromId)
        const to = s0.queues.find((q) => q.id === toId)
        const item = from?.items.find((i) => i.vin === vin)
        if (!from || !to || !item) return false
        set((s) => ({
          queues: s.queues.map((q) => {
            if (q.id === fromId) return { ...q, items: q.items.filter((i) => i.vin !== vin) }
            if (q.id === toId) {
              // already listed there (a double-import overlap) → keep the target's
              // own copy rather than showing the VIN twice in one lot
              if (q.items.some((i) => i.vin === vin)) return q
              return { ...q, items: [...q.items, { ...item }] }
            }
            return q
          }),
        }))
        // ONE push for both lots: a per-queue broadcast let everyone refetch a
        // half-applied move, and the VIN bounced back to where it started
        pushQueues(get, [fromId, toId])
        return true
      },

      // A car deleted from the system (transport cancelled, never arrived) used
      // to stay in its work queue forever: the station kept counting it as
      // outstanding, and the line showed a bare VIN with no model, colour or
      // location because the row behind it was gone. Deleting a car now clears
      // it out of every queue it was planned into.
      purgeVins: (vins) => {
        if (!vins.length) return 0
        const kill = new Set(vins)
        const touched: string[] = []
        let removed = 0
        set((s) => ({
          queues: s.queues.map((q) => {
            const items = q.items.filter((i) => !kill.has(i.vin))
            if (items.length === q.items.length) return q
            removed += q.items.length - items.length
            touched.push(q.id)
            return { ...q, items }
          }),
        }))
        for (const id of touched) pushQueue(get, id)
        return removed
      },

      /**
       * A car the office has just re-announced as an expected arrival leaves the
       * arrival lot that already gated it in.
       *
       * An arrival lot is one shipment. Once its cars are in the yard it is
       * finished and drops off the board. Setting some of those cars back to Pre
       * Gate-in (Unit List edit, or a move to another yard) is the office saying
       * "these are coming in AGAIN" — a new arrival, not an undo of the old one.
       * But the lot still listed them, and the board reads arrival from the car's
       * LIVE status, so the finished shipment re-opened and read "249/291 · รอ
       * Gate-in 42" — a number that describes neither the old shipment (all 291
       * did arrive) nor the new batch the gate actually has to work.
       *
       * Letting the lot go of them leaves the old shipment reading its own true
       * history, and the 42 fall through to the board's "รอ Gate-in · ยังไม่มี
       * คิวงาน" card as 0/42 — where the gate names them into their own lot.
       * Only items the lot had already ticked in are released; a car still
       * waiting in a live lot stays exactly where it is.
       */
      releaseFinishedRound: (vins) => {
        const want = new Set(vins.map((v) => v.trim().toUpperCase()).filter(Boolean))
        if (!want.size) return
        const touched: string[] = []
        set((s) => ({
          queues: s.queues.map((q) => {
            const seq = isSequenceQueue(q)
            if (!seq && queueTypeOf(q) !== 'GATEIN') return q
            // ONLY items the closed round finished: an arrival it already gated
            // in, a delivery run it already left on. An item still open — above
            // all the arrival lot this same import is about to create for the
            // NEW round — is untouched, so this landing late cannot undo it.
            const items = q.items.filter((i) => !(want.has(i.vin) && (i.done || (seq && i.gatedOut))))
            if (items.length === q.items.length) return q
            touched.push(q.id)
            return { ...q, items }
          }),
        }))
        for (const id of touched) pushQueue(get, id)
      },

      releaseArrivedFromLots: (vins) => {
        const want = new Set(vins.map((v) => v.trim().toUpperCase()).filter(Boolean))
        if (!want.size) return
        const touched: string[] = []
        set((s) => ({
          queues: s.queues.map((q) => {
            if (queueTypeOf(q) !== 'GATEIN') return q
            const items = q.items.filter((i) => !(want.has(i.vin) && i.done))
            if (items.length === q.items.length) return q
            touched.push(q.id)
            return { ...q, items }
          }),
        }))
        for (const id of touched) pushQueue(get, id)
      },

      /**
       * Clear the cars already in the yard out of ONE arrival lot.
       *
       * The companion to releaseArrivedFromLots, for a lot that is ALREADY in
       * that muddled state — cars re-announced before the release rule existed,
       * or a lot the office reused for a second round. The card then reads
       * "249/291 · รอ Gate-in 42": the 249 are last round's and long parked, and
       * the gate has to read past them to find the 42 that matter.
       *
       * Deliberately a button, not automatic: mid-round, "249/291 · รอ 42" is
       * exactly the number the gate wants (this truck, this much of it in). Only
       * the office knows the arrived cars belong to a finished round, so only
       * the office can say to drop them.
       */
      dropArrivedFromLot: (id) => {
        const q = get().queues.find((x) => x.id === id)
        if (!q || queueTypeOf(q) !== 'GATEIN') return 0
        const items = q.items.filter((i) => !gateInArrived(i, q))
        const removed = q.items.length - items.length
        if (!removed) return 0
        set((s) => ({ queues: s.queues.map((x) => (x.id === id ? { ...x, items } : x)) }))
        pushQueue(get, id)
        return removed
      },

      toggleDone: (id, vin, by) => {
        const q = get().queues.find((x) => x.id === id)
        const it = q?.items.find((i) => i.vin === vin)
        // becoming done for the first time → stamp its date into the Overview
        const wrote = q && it && !it.done && !it.stamped ? stampOverview(q, vin, it.result) : false
        set((s) => ({
          queues: s.queues.map((qq) =>
            qq.id === id
              ? { ...qq, items: qq.items.map((i) => (i.vin === vin ? { ...i, done: !i.done, doneAt: !i.done ? Date.now() : undefined, doneBy: !i.done ? by : undefined, stamped: i.stamped || wrote, manualUndoneAt: !i.done ? undefined : Date.now() } : i)) }
              : qq,
          ),
        }))
        pushQueue(get, id)
      },

      setAllDone: (id, done, by) => {
        const q = get().queues.find((x) => x.id === id)
        // stamp every car that is finishing now (and hasn't been stamped before)
        if (q && done) for (const i of q.items) if (!i.done && !i.stamped) { if (stampOverview(q, i.vin, i.result)) i.stamped = true }
        set((s) => ({
          queues: s.queues.map((qq) =>
            qq.id === id ? { ...qq, items: qq.items.map((i) => ({ ...i, done, doneAt: done ? Date.now() : undefined, doneBy: done ? by : undefined })) } : qq,
          ),
        }))
        pushQueue(get, id)
      },

      clearQueues: () => {
        // scoped to the ACTIVE yard — the old global clear deleted every yard's
        // queues (and the field phones' live work) from one site's button.
        const sid = useYard.getState().currentSite
        if (!sid) return
        const gone = get().queues.filter((q) => !q.site || q.site === sid).map((q) => q.id)
        for (const id of gone) pendingPush.delete(id) // deleted — don't re-apply
        const now = Date.now()
        const deleted = pruneTombstones({ ...get().deleted, ...Object.fromEntries(gone.map((id) => [id, now])) })
        set((s) => ({ deleted, queues: s.queues.filter((q) => q.site && q.site !== sid) }))
        db.saveAppConfig('ops_deleted_queues', deleted).catch((e) => console.error('[db] tombstone', e))
        Promise.all(gone.map((id) => db.deleteOpsQueue(id)))
          .then(() => sendSync('ops'))
          .catch((e) => console.error('[db] clearQueues', e))
      },

      // ── process flow ──────────────────────────────────────────────────────
      setDriving: (id, vin, by) => {
        set((s) => ({
          queues: s.queues.map((q) =>
            q.id === id
              ? { ...q, items: q.items.map((i) => (i.vin === vin ? { ...i, drivingBy: by || undefined, drivingAt: by ? Date.now() : undefined } : i)) }
              : q,
          ),
        }))
        pushQueue(get, id)
      },

      selfDriveDelivered: (vin, destId, outAt, by) => {
        const at = Date.now()
        const ids: string[] = []
        // THIS drive only: a queue driving to the yard that received the car, an item that left with this drive
        // (ticked at its Gate-out, or someone is driving it) and is not recorded as arrived after it yet — an
        // older trip of the same car, or another queue holding it, is left as it is
        const SLACK = 10 * 60_000
        const thisDrive = (i: QueueItem) => !!i.drivingBy || (i.done && (i.doneAt ?? 0) >= (outAt ?? 0) - SLACK)
        set((s) => ({
          queues: s.queues.map((q) => {
            if (!isSelfDriveQueue(q) || selfDriveDest(q) !== destId) return q
            let hit = false
            const items = q.items.map((i) => {
              if (i.vin !== vin || !thisDrive(i) || (i.deliveredAt && i.deliveredAt >= (outAt ?? 0) && !i.drivingBy)) return i
              hit = true
              // drivingAt stays: it is when this drive started (the list's "ออก hh:mm"); drivingBy alone means on the road
              return { ...i, deliveredBy: by || i.drivingBy || i.deliveredBy, deliveredAt: at, drivingBy: undefined }
            })
            if (!hit) return q
            ids.push(q.id)
            return { ...q, items }
          }),
        }))
        if (ids.length) pushQueues(get, ids)
      },

      deliverToStation: (id, vin, fromSlot, by) => {
        set((s) => ({
          queues: s.queues.map((q) =>
            q.id === id
              ? { ...q, items: q.items.map((i) => (i.vin === vin ? { ...i, stage: 'at-station', fromSlot, deliveredBy: by, deliveredAt: Date.now(), drivingBy: undefined, drivingAt: undefined } : i)) }
              : q,
          ),
        }))
        pushQueue(get, id)
      },

      recordCheck: (id, vin, result, by) => {
        const q = get().queues.find((x) => x.id === id)
        const it = q?.items.find((i) => i.vin === vin)
        // The station's own save is what belongs on the master row, so stamp the
        // date ladder HERE (PM → next empty PM1…PM15, PDI → PDI/RE-PDI, FINAL →
        // Final check date). It used to wait for the driver's return trip, which
        // left the Overview blank for hours after the inspection was recorded.
        const wrote = q && it && !it.stamped ? stampOverview(q, vin, result) : false
        set((s) => ({
          queues: s.queues.map((qq) =>
            qq.id === id
              ? { ...qq, items: qq.items.map((i) => (i.vin === vin ? { ...i, stage: 'checked', result, checkedBy: by, checkedAt: Date.now(), doneBy: by, stamped: i.stamped || !!wrote, drivingBy: undefined, drivingAt: undefined } : i)) }
              : qq,
          ),
        }))
        pushQueue(get, id)
      },

      returnToSlot: (id, vin, by) => {
        const q = get().queues.find((x) => x.id === id)
        const it = q?.items.find((i) => i.vin === vin)
        const wrote = q && it && !it.stamped ? stampOverview(q, vin, it.result) : false
        set((s) => ({
          queues: s.queues.map((qq) =>
            qq.id === id
              ? { ...qq, items: qq.items.map((i) => (i.vin === vin ? { ...i, done: true, doneAt: Date.now(), doneBy: by ?? i.doneBy, returnedBy: by, returnedAt: Date.now(), stamped: i.stamped || wrote, drivingBy: undefined, drivingAt: undefined } : i)) }
              : qq,
          ),
        }))
        pushQueue(get, id)
      },

      // ── delivery sequence (Grouping to Dealer) ────────────────────────────
      createSequence: (name, by, items, opts) => {
        const n = opts?.day ? withPlanDay(name.trim(), opts.day) : name.trim()
        if (!n) return ''
        const site = useYard.getState().currentSite ?? undefined
        const now = Date.now()
        const rows: QueueItem[] = items
          .map((it) => ({ vin: it.vin.trim().toUpperCase(), laneLoad: it.laneLoad, laneBy: it.laneBy, laneAt: it.laneAt, dest: it.dest, group: it.group?.trim().toUpperCase() || undefined, remark: it.remark?.trim() || undefined, model: it.model?.trim() || undefined, color: it.color?.trim() || undefined, trailer: it.trailer?.trim() || undefined }))
          .filter((it) => it.vin)
          .map((it) => {
            const row: QueueItem = { vin: it.vin, addedAt: now, done: false, laneLoad: it.laneLoad, dest: it.dest, group: it.group, remark: it.remark }
            if (it.laneBy) { row.laneBy = it.laneBy; row.laneAt = it.laneAt }
            if (it.model) row.model = it.model
            if (it.color) row.color = it.color
            if (it.trailer) row.trailer = it.trailer
            return row
          })
        // the run(s) this upload belongs to: the same name, or the same yard's plan for the same day
        // (a newer file of that plan carries more cars, so its title — the run's name — changes)
        // …and the same kind of work: a yard-move shuttle never folds into the dealer run of the day, nor back
        const purpose = runPurpose(rows, useYard.getState().sites)
        const matches = seqRunsFor(get().queues, n, site, { purpose })
        if (matches.length) {
          // one run per plan: the run with the most cars already sent carries on (its id stays, so the
          // field's stations keep working it); every car keeps its own progress from whichever run had
          // it; any other run of the same plan folds into it and is removed
          const doneOf = (q: WorkQueue) => q.items.filter((i) => i.done || i.gatedOut).length
          const exact = (q: WorkQueue) => (q.name ?? '').toLowerCase() === n.toLowerCase()
          // ties: the exact-name run, then the OLDEST (the run the field started on)
          const target = [...matches].sort((a, b) => doneOf(b) - doneOf(a) || Number(exact(b)) - Number(exact(a)) || a.createdAt - b.createdAt)[0]
          const merged = mergeSeqItems(rows, [target.items, ...matches.filter((q) => q.id !== target.id).map((q) => q.items)])
          // Clear any leftover `type` too — a name collision with an old
          // arrival lot (same shipment, uploaded once as Pre Gate-in and
          // once as Grouping to Dealer) must not leave this delivery run
          // still reading as a GATEIN lot on the Dashboard (see isPreGateInQueue).
          // the title counts the cars of THIS file; the run now holds the day's cars from every file
          const named = withPlanCounts(n, merged.length, new Set(merged.map((i) => groupNo(i.group)).filter(Boolean)).size)
          set((s) => ({ queues: s.queues.map((q) => (q.id === target.id
            ? { ...q, name: named, site: q.site ?? site, kind: 'sequence', type: undefined, items: merged, createdBy: by, createdAt: now } : q)) }))
          pushQueue(get, target.id)
          for (const q of matches) if (q.id !== target.id) get().removeQueue(q.id)
          return target.id
        }
        const id = `q${++qid}${Date.now()}`
        set((s) => ({ queues: [...s.queues, { id, name: n, createdAt: now, createdBy: by, items: rows, site, kind: 'sequence' }] }))
        pushQueue(get, id)
        return id
      },
      createSelfDriveRun: (name, by, toSite, items, opts) => {
        const n = opts?.day ? withPlanDay(name.trim(), opts.day) : name.trim()
        if (!n || !toSite) return ''
        const site = useYard.getState().currentSite ?? undefined
        const now = Date.now()
        const seen = new Set<string>()
        const rows: QueueItem[] = []
        for (const it of items) {
          const vin = it.vin.trim().toUpperCase()
          if (!vin || seen.has(vin)) continue
          seen.add(vin)
          const row: QueueItem = { vin, addedAt: now, done: false, toSite }
          const group = it.group?.trim().toUpperCase(); if (group) row.group = group
          const remark = it.remark?.trim(); if (remark) row.remark = remark
          const model = it.model?.trim(); if (model) row.model = model
          const color = it.color?.trim(); if (color) row.color = color
          const trailer = it.trailer?.trim(); if (trailer) row.trailer = trailer
          rows.push(row)
        }
        if (!rows.length) return ''
        const target = selfDriveRunFor(get().queues, n, site, toSite)
        if (target) {
          // the same plan again: every car keeps its own record (addedAt, done, who drove) and the file's details
          // are refreshed. Like a delivery run (mergeSeqItems): a car of one of the file's groups that the file no
          // longer lists leaves the queue — unless its drive has begun (the upload also cleared its number); groups
          // the file does not have stay as they are
          const fresh = new Map(rows.map((r) => [r.vin, r]))
          const gk = (g?: string) => (g ?? '').toUpperCase().replace(/\s+/g, '')
          const fileGroups = new Set(rows.map((r) => gk(r.group)).filter(Boolean))
          const started = (i: QueueItem) => i.done || i.gatedOut || !!i.drivingBy
          const kept = target.items.filter((i) => fresh.has(i.vin) || started(i) || !fileGroups.has(gk(i.group))).map((i) => {
            const r = fresh.get(i.vin)
            return r ? { ...i, toSite, group: r.group ?? i.group, remark: r.remark ?? i.remark, model: r.model ?? i.model, color: r.color ?? i.color, trailer: r.trailer ?? i.trailer } : i
          })
          const have = new Set(kept.map((i) => i.vin))
          const merged = [...kept, ...rows.filter((r) => !have.has(r.vin))]
          set((s) => ({ queues: s.queues.map((q) => (q.id === target.id ? { ...q, name: n, site: q.site ?? site, items: merged } : q)) }))
          pushQueue(get, target.id)
          get().undismissPreGateIn(rows.map((r) => r.vin))
          return target.id
        }
        const id = `q${++qid}${now}`
        // stored like every Self drive queue (createTypedQueue): type SPECIAL + kind 'selfdrive:<yard>'
        set((s) => ({ queues: [...s.queues, { id, name: n, type: 'SPECIAL', kind: `selfdrive:${toSite}`, createdAt: now, createdBy: by, items: rows, site }] }))
        pushQueue(get, id)
        get().undismissPreGateIn(rows.map((r) => r.vin))
        return id
      },

      // driver scan #1: slot → Wash for sale
      markAtWash: (id, vin, by) => {
        set((s) => ({
          queues: s.queues.map((q) =>
            q.id === id ? { ...q, items: q.items.map((i) => (i.vin === vin ? { ...i, atWashAt: Date.now(), deliveredBy: by } : i)) } : q,
          ),
        }))
        pushQueue(get, id)
      },
      // driver scan #2: Wash for sale → loading lane (laneLoad)
      markAtLane: (id, vin, by) => {
        set((s) => ({
          queues: s.queues.map((q) =>
            q.id === id ? { ...q, items: q.items.map((i) => (i.vin === vin ? { ...i, atLaneAt: Date.now(), returnedBy: by } : i)) } : q,
          ),
        }))
        pushQueue(get, id)
      },
      // gate-out confirmed → the item is fully done
      confirmSeqGateOut: (id, vin, by) => {
        set((s) => ({
          queues: s.queues.map((q) =>
            q.id === id
              ? { ...q, items: q.items.map((i) => (i.vin === vin ? { ...i, gatedOut: true, done: true, doneAt: Date.now(), doneBy: by ?? i.doneBy } : i)) }
              : q,
          ),
        }))
        pushQueue(get, id)
      },

      confirmSeqGateOutMany: (id, vins, by) => {
        const want = new Set(vins)
        const at = Date.now()
        set((s) => ({
          queues: s.queues.map((q) =>
            q.id === id
              ? { ...q, items: q.items.map((i) => (want.has(i.vin) ? { ...i, gatedOut: true, done: true, doneAt: at, doneBy: by ?? i.doneBy } : i)) }
              : q,
          ),
        }))
        pushQueue(get, id)
      },

      setLaneLoads: (queueId, byGroup, by) => {
        let changed = 0
        const at = Date.now()
        set((s) => ({
          queues: s.queues.map((q) => {
            if (q.id !== queueId || !isSequenceQueue(q)) return q
            const items = q.items.map((i) => {
              const g = i.group
              if (g && byGroup[g] != null && i.laneLoad !== byGroup[g]) {
                changed++
                return { ...i, laneLoad: byGroup[g], laneBy: by || undefined, laneAt: at }
              }
              return i
            })
            return changed ? { ...q, items } : q
          }),
        }))
        if (changed) pushQueue(get, queueId)
        return changed
      },

      markSeqPrinted: (queueId, kind, values) => {
        let changed = 0
        set((s) => ({
          queues: s.queues.map((q) => {
            if (q.id !== queueId || !isSequenceQueue(q)) return q
            const items = q.items.map((i) => {
              const v = values[i.vin]
              if (!v || i.printed?.[kind] === v) return i
              changed++
              return { ...i, printed: { ...i.printed, [kind]: v } }
            })
            return changed ? { ...q, items } : q
          }),
        }))
        if (changed) pushQueue(get, queueId)
      },

      loadFromCloud: async (authoritative = false) => {
        // รวมคำขอซ้อน: ระหว่างกำลังดึง คำขอใหม่ (สัญญาณ 'ops' รัว ๆ / เปิดจอ / นาฬิกา) ไม่ยิงซ้อน — ดึงอีกรอบเดียวหลังรอบนี้จบ
        if (opsPull.inFlight) { opsPull.again = true; opsPull.againAuth ||= authoritative; return opsPull.inFlight }
        opsPull.inFlight = (async () => {
          try {
            let auth = authoritative
            for (;;) {
              opsPull.again = false; opsPull.againAuth = false
              await pullQueues(auth)
              if (!opsPull.again) break
              auth = opsPull.againAuth
            }
          } finally { opsPull.inFlight = null }
        })()
        return opsPull.inFlight

        async function pullQueues(authoritative: boolean) {
        const startedAt = Date.now()
        // closures ride along on every queue refetch — cloud copy wins
        db.fetchAppConfig<Record<string, { at: number; by?: string }>>('ops_closed_queues')
          .then((c) => { if (c && typeof c === 'object') set({ closed: c }) })
          .catch(() => {})
        // เช่นเดียวกัน: รถที่หน้างานเอาออกจากกระดานประตู — cloud เป็นตัวจริง
        db.fetchAppConfig<Record<string, number>>('ops_dismissed_pregatein')
          .then((d) => { if (d && typeof d === 'object') set({ dismissed: d }) })
          .catch(() => {})
        // tombstones must be in hand BEFORE adopting the cloud list, or a
        // deleted queue flashes back on screen for this whole round trip
        const remoteTombs = await db.fetchAppConfig<Record<string, number>>('ops_deleted_queues').catch(() => null)
        const tombs = pruneTombstones({ ...get().deleted, ...(remoteTombs && typeof remoteTombs === 'object' ? remoteTombs : {}) })
        set({ deleted: tombs })

        // ส่วนต่าง: ปกติดึงเฉพาะคิวที่แก้หลังรอบก่อน (เผื่อนาฬิกาเครื่องที่เขียน updated_at คลาด OPS_DELTA_OVERLAP_MS)
        // + คิวที่เครื่องนี้ยังไม่มี · ทั้งชุดเฉพาะรอบแรกหลังเปิดแอป และทุก OPS_FULL_EVERY_MS — เดิมดึงทั้งชุด (~300 KB) ทุกนาที/ทุกสัญญาณ
        // ทุกเครื่อง = egress ส่วนใหญ่ของระบบ (26 ต.ค. วันละ 3–4 GB)
        if (opsPull.lastFull && startedAt - opsPull.lastFull < OPS_FULL_EVERY_MS) {
          const sinceIso = new Date(opsPull.lastPull - OPS_DELTA_OVERLAP_MS).toISOString()
          const [changed, ids] = await Promise.all([db.fetchOpsQueues({ sinceIso }), db.fetchOpsQueueIds()])
          if (changed === null || ids === null) return // offline — keep local state, try again next round
          const have = new Set(get().queues.map((q) => q.id))
          const got = new Set(changed.map((q) => q.id))
          const unseen = ids.filter((id) => !have.has(id) && !got.has(id) && !tombs[id])
          const extra = unseen.length ? await db.fetchOpsQueues({ ids: unseen }) : []
          if (extra === null) return
          const pulled = sanitizeQueues([...changed, ...extra])
          markCloudBase(pulled)
          const fresh = applyPending(pulled)
          for (const q of fresh) if (tombs[q.id]) db.deleteOpsQueue(q.id).catch((e) => console.error('[db] re-delete', e))
          const freshById = new Map(fresh.filter((q) => !tombs[q.id]).map((q) => [q.id, q]))
          const live = new Set(ids)
          const kept = get().queues.filter((q) => live.has(q.id) && !tombs[q.id]).map((q) => freshById.get(q.id) ?? q)
          const keptIds = new Set(kept.map((q) => q.id))
          const added = [...freshById.values()].filter((q) => !keptIds.has(q.id))
          set({ queues: [...kept, ...added].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0)) })
          opsPull.lastPull = startedAt
          return
        }

        const fetched = await db.fetchOpsQueues()
        if (fetched === null) return // table missing / offline — keep local state
        opsPull.lastFull = opsPull.lastPull = startedAt
        // unconfirmed local writes win over the cloud copy — see pendingPush
        const pulledAll = sanitizeQueues(fetched)
        markCloudBase(pulledAll)
        const all = applyPending(pulledAll)
        const cloud = all.filter((q) => !tombs[q.id])
        // a tombstoned row still in the cloud means an earlier delete never
        // landed (timeout / offline) — finish the job instead of fighting it
        // every sync from here on
        for (const q of all) if (tombs[q.id]) db.deleteOpsQueue(q.id).catch((e) => console.error('[db] re-delete', e))

        if (cloud.length) set({ queues: cloud })
        else if (authoritative) set({ queues: [] }) // e.g. another device cleared all
        else {
          // first run: cloud empty → seed it from this device's local queues.
          // NEVER re-seed a tombstoned one: a phone that still had the deleted
          // queue in its localStorage used to upload it straight back.
          const local = get().queues.filter((q) => !tombs[q.id])
          // best-effort seed — upsertOpsQueue now throws, and one failed queue
          // must not abort the rest (or reject this pull)
          if (local.length) await Promise.all(local.map((q) => db.upsertOpsQueue(q).catch((e) => console.error('[db] seed queue', e))))
          if (local.length !== get().queues.length) set({ queues: local })
        }
        }
      },
    }),
    {
      name: 'sjwd-ops',
      // quota-safe: a full localStorage must never break the action that
      // tried to persist — the cloud copy (pushQueue) is the real record
      storage: quotaSafeStorage(() =>
        useYard.getState().toast('err', 'พื้นที่จัดเก็บในเครื่องเต็ม — ข้อมูลยังถูกบันทึกขึ้น cloud ตามปกติ')),
      // เก็บเฉพาะคิวล่าสุด (ดู queuesToPersist) — ทั้งชุดอยู่ในคลาวด์ ดึงมาแทนตอนเปิดแอป
      partialize: (s) => ({ ...s, queues: queuesToPersist(s.queues, Date.now()) }),
      // heal corrupted queues left in localStorage by older app versions —
      // one name:null / items:null entry crashed every queue screen
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<OpsState>
        const deleted = p.deleted && typeof p.deleted === 'object' ? pruneTombstones(p.deleted) : {}
        const restored = sanitizeQueues(p.queues).filter((q) => !deleted[q.id])
        // the persisted copy is the last cloud state this device knew — the base its first pushes merge against
        markCloudBase(restored)
        return {
          ...current, ...p,
          // drop a deleted queue on boot too — the persisted copy is exactly
          // what used to bring it back before the cloud pull had a chance
          queues: restored,
          closed: p.closed && typeof p.closed === 'object' ? p.closed : {},
          dismissed: p.dismissed && typeof p.dismissed === 'object' ? p.dismissed : {},
          deleted,
        }
      },
    },
  ),
)

// another client changed a queue → refetch (cloud is authoritative on broadcast)
onSync('ops', () => { useOps.getState().loadFromCloud(true).catch((e) => console.error('[ops] sync pull', e)) })

// ── ทุกเครื่องเห็นคิวงานชุดเดียวกัน: นาฬิกากันดริฟท์ ──────────────────────────
// การอัปเดตคิวงานอาศัยแค่สัญญาณ broadcast ตอนมีคนแก้ (onSync ด้านบน) ต่างจาก
// ชีต tracking ที่มีทั้ง broadcast และนาฬิกาดึงซ้ำทุกนาที — จอไหนพลาดสัญญาณไป
// (แท็บไม่ได้โฟกัส หรือมีสัญญาณรัวๆ พร้อมกันตอนนำเข้าไฟล์ก้อนใหญ่) จะไม่มีอะไร
// ไปแก้ให้เองอีกเลยจนกว่าจะมีคนแก้คิวใหม่ — Dashboard เคยค้างเลข "365" ไว้ขณะที่
// หน้า Gate-in อีกเครื่องซิงก์ทันแล้วเหลือ "343" เพิ่มนาฬิกาแบบเดียวกับ tracking
// rows ให้จำกัดว่าสองจอห่างกันได้แค่ไหน (loadFromCloud ดึงทั้งชุดแต่เบา ไม่มี
// อะไรเปลี่ยนก็แทบไม่มีผลอะไรให้ set ใหม่)
const OPS_RESYNC_MS = 60_000
if (typeof window !== 'undefined') {
  const resyncOps = () => {
    if (document.visibilityState === 'hidden') return
    if (!useYard.getState().loggedInUserId) return
    useOps.getState().loadFromCloud().catch(() => {})
  }
  setInterval(resyncOps, OPS_RESYNC_MS)
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') resyncOps() })
  window.addEventListener('online', resyncOps)
}

// ── keep queues honest about the live Car Status (data-level, one place) ─────
// Two reconciliations run debounced whenever tracking data changes, so a queue
// reflects reality no matter HOW a car moved (ops-scan, Gate In/Out page, import):
//  • Gate-out: a car whose LIVE Car Status is Gate-out is finished work in EVERY
//    queue → mark its items gatedOut+done.
//  • Gate-in: a car in a PRE GATE-IN queue "(yard·date·N)" whose status is no
//    longer 'Pre Gate-in' has entered the yard → mark that item done, so the
//    "0/117" progress updates as cars gate in (regardless of the scan path).
//  • Grouping: a delivery run's membership IS the Grouping Number on the
//    tracking rows. Clear a car's grouping and it leaves the run (124 → 123);
//    stamp a run's grouping onto another car and it joins (124 → 125).
const GROUPING_KEY = 'Grouping  Number' // header carries two spaces
/** The delivery group a car currently belongs to, '' when it belongs to none:
 *  the cell is blank (the number was taken off), or it holds a leftover note
 *  ("เศษรอ Mix") that the sheet writes in place of a real grouping code. A car
 *  with no group must drop out of its run — otherwise the run can never reach
 *  100% and sits "คา" on the Gate-out board forever. */
function groupOf(cells: Record<string, string>): string {
  const g = (cells[GROUPING_KEY] || '').trim()
  if (!g) return ''
  const l = g.toLowerCase()
  return l.includes('เศษ') || l.includes('mix') ? '' : g.toUpperCase()
}

/** Parse a station date cell ("29/07/2026", "2026-07-29", "29-Jul-26") →
 *  local-midnight epoch; undefined when unreadable. */
function parseDayCell(s?: string): number | undefined {
  const t = (s ?? '').trim()
  if (!t) return undefined
  let m = t.match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2,4})$/) // 29/07/2026 (d/m/y)
  if (m) { const y = +m[3] < 100 ? 2000 + +m[3] : +m[3]; return new Date(y, +m[2] - 1, +m[1]).getTime() }
  m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/)                  // 2026-07-29
  if (m) return new Date(+m[1], +m[2] - 1, +m[3]).getTime()
  m = t.match(/^(\d{1,2})[-\s]([A-Za-z]{3})[A-Za-z]*[-\s](\d{2,4})$/) // 29-Jul-26
  if (m) {
    const mo = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'].indexOf(m[2].toLowerCase())
    if (mo >= 0) { const y = +m[3] < 100 ? 2000 + +m[3] : +m[3]; return new Date(y, mo, +m[1]).getTime() }
  }
  return undefined
}

/** The date ladder a queue type reads its "already recorded" signal from. */
const LADDER_OF: Partial<Record<QueueType, readonly string[]>> = {
  PM: PM_KEYS, PDI: PDI_KEYS, FINAL: ['Final check date'],
}

/** Local midnight of the day a car gated in, from the epoch "Gate In Time" the
 *  gate station stamps, else the "Gate In (Rayong yard)" day cell. */
function gateInDay(cells: Record<string, string>): number | undefined {
  const ms = parseInt(cells['Gate In Time'] || '')
  if (Number.isFinite(ms) && ms > 0) { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime() }
  return parseDayCell(cells['Gate In (Rayong yard)'])
}

/**
 * PDI / PM / FINAL count only what the yard itself recorded (admin: PM 07/11, PDI and Final 09/11): a date an
 * imported file put on the car is not the station's work until someone at the station records it. The record
 * is the row's own audit line on the type's date cell with `src: 'scan'` — every station save writes one
 * (stampStationDate), an import writes none. Returns the latest such line whose date is on or after `since`.
 * Same field match as the lists (STAMP_FIELD in opsReport), so a queue and its list agree on what counts.
 */
type LadderType = 'PM' | 'PDI' | 'FINAL'
const STATION_FIELD: Record<LadderType, RegExp> = {
  PM: /^PM\s*#?\d+$/i,            // PM1 … PM15
  PDI: /pdi/i,                     // PDI · RE PDI #1…#8 (a non-date PDI cell never parses as a day below)
  FINAL: /^final check date$/i,
}
function stationScanSince(r: TrackRow | undefined, type: LadderType, since: number): { at: number; by: string } | undefined {
  let hit: { at: number; by: string } | undefined
  for (const h of r?.history ?? []) {
    if (h.src !== 'scan' || !STATION_FIELD[type].test((h.field ?? '').trim())) continue
    const day = parseDayCell(h.to)
    if (day === undefined || day < since) continue
    if (!hit || h.at > hit.at) hit = { at: h.at, by: h.by }
  }
  return hit
}

/** From these days, an item the system closed from an imported file's date goes back to waiting — the day
 *  the rule came in for that station. Earlier closures stay as they were. */
export const PM_FILE_CLOSE_REOPEN_FROM = new Date(2026, 10, 7).getTime()
export const PDI_FINAL_FILE_CLOSE_REOPEN_FROM = new Date(2026, 10, 9).getTime()
const FILE_CLOSE_REOPEN_FROM: Record<LadderType, number> = {
  PM: PM_FILE_CLOSE_REOPEN_FROM, PDI: PDI_FINAL_FILE_CLOSE_REOPEN_FROM, FINAL: PDI_FINAL_FILE_CLOSE_REOPEN_FROM,
}
const ladderTypeOf = (q: WorkQueue): LadderType | undefined => {
  const t = queueTypeOf(q)
  return t === 'PM' || t === 'PDI' || t === 'FINAL' ? t : undefined
}

/** A PDI / PM / FINAL item closed only from a file's date — no station record, no scan line behind it. */
function isFileClosedStation(q: WorkQueue, i: QueueItem, r: TrackRow | undefined): boolean {
  const t = ladderTypeOf(q)
  if (!t || !i.done || i.gatedOut || hasStationRecord(i) || i.doneBy !== 'ไฟล์ Co-Inspection') return false
  if ((i.doneAt ?? 0) < FILE_CLOSE_REOPEN_FROM[t]) return false
  return !stationScanSince(r, t, ladderJoinDay(q, i))
}

/** Did this queue item ever see a real station action? recordCheck stamps
 *  stage/result/checkedBy/checkedAt and returnToSlot stamps returnedAt — a tick
 *  that carries none of those was never produced by the station itself. */
const hasStationRecord = (i: QueueItem): boolean =>
  !!i.checkedAt || !!i.result || !!i.returnedAt || i.stage === 'checked'

/**
 * A station queue (PDI / PM / FINAL …) whose item is only "done" because the
 * gate-in flow ticked it. Until this was fixed, saving a Gate In toggled every
 * queue holding that VIN done AND stamped today's date into the queue type's
 * ladder cell — so the sheet now carries fabricated PDI/PM dates that made the
 * reconciler below re-tick the item forever, and a PDI queue read 48/100 when
 * the station had really inspected 2. Gate-in and station work are separate
 * jobs: a station queue only counts what that station recorded.
 *
 * Fingerprint (all required): ticked, no station record of any kind, not a
 * gated-out closure (those are legitimate housekeeping), and the tick landed on
 * the very day the car gated in.
 */
function isGateInArtifact(q: WorkQueue, i: QueueItem, r: TrackRow | undefined): boolean {
  if (!i.done || i.gatedOut || hasStationRecord(i)) return false
  const cells = r?.cells
  if (!cells) return false
  // สถานีสแกนจริงตั้งแต่รถเข้าคิว = ไม่ใช่ติ๊กจาก Gate-in — ตัดสินแบบเดียวกับ ladder-close ด้านล่าง
  // (18 พ.ย.: Gate-in 17:01 + สแกน PDI 17:03 วันเดียวกัน → กฎนี้ถอด ladder-close ปิดใหม่ วนทุก ~15 วิบนทุกเครื่อง)
  const lt = ladderTypeOf(q)
  const otherYard = !!q.site && !!r?.site && r.site !== q.site
  const s = lt && !otherYard ? stationScanSince(r, lt, ladderJoinDay(q, i)) : undefined
  if (s && s.at > (i.manualUndoneAt ?? 0)) return false
  const gDay = gateInDay(cells)
  if (gDay === undefined) return false
  const at = i.doneAt
  if (!at) return false
  const d = new Date(at); d.setHours(0, 0, 0, 0)
  return d.getTime() === gDay
}

/** The day THIS item actually joined its queue's current round — the queue's
 *  own creation day, or later if the car was appended/revived into an
 *  already-existing queue (addVins, reviveVin never touch `q.createdAt`). A
 *  long-lived station queue keeps getting new rounds' cars pushed into it, so
 *  "the queue was created" is not "this car's round started". */
const ladderJoinDay = (q: WorkQueue, i: QueueItem): number => {
  const d = new Date(Math.max(q.createdAt || 0, i.addedAt || 0)); d.setHours(0, 0, 0, 0)
  return d.getTime()
}

/**
 * A ladder auto-close (see the `ladder` branch below) that used a date from
 * the car's PREVIOUS round, before this item joined the queue for its CURRENT
 * round. Only the ladder branch ever writes `doneBy: 'ไฟล์ Co-Inspection'`, so
 * that stamp plus no real station record is the fingerprint; comparing the
 * recorded date against THIS item's own join day (not caught until it was
 * re-added) is what tells a stale reuse apart from a legitimate same-round one.
 */
function isStaleLadderClosure(q: WorkQueue, i: QueueItem): boolean {
  if (!i.done || i.gatedOut || hasStationRecord(i) || i.doneBy !== 'ไฟล์ Co-Inspection') return false
  return (i.doneAt ?? 0) < ladderJoinDay(q, i)
}

/**
 * การจัดประเภทแถวชีตเพื่อ reconcile — คำนวณครั้งเดียวต่อ "ออบเจ็กต์แถว" (store สร้างออบเจ็กต์ใหม่ทุกครั้งที่แถวเปลี่ยน
 * แถวที่ไม่เปลี่ยนยังเป็นออบเจ็กต์เดิม) แล้วจำไว้ — reconcile ทำงานหลังทุกครั้งที่ store tracking/ops เปลี่ยน และเดิมวน
 * คำนวณใหม่ทุกแถว (62k แถว) ซ้ำอีก "ต่อคิวส่งรถทุกคิว": วัดจริง 79 ms (ไม่มีคิวส่งรถ) → 901 ms (20 คิว) บนเครื่องเดสก์ท็อป
 * บนมือถือ CPU ช้าเป็นงานค้าง 20 วินาที (กล้องขอไม่ผ่าน/จอดำ)
 * เวลาเป็นปัจจัยเดียวที่ทำให้ผลต่อแถวเปลี่ยนได้โดยออบเจ็กต์แถวไม่เปลี่ยน: deriveCarStatus อ่านเวลาปัจจุบันตอนตัดสิน
 * Pre Gate-out → Gate-out ที่ flush 09:30 (pastGateOutFlush) วันนี้ hasLeftGate นับทั้งสองสถานะเป็น "ออกแล้ว" เหมือนกัน
 * ผลจึงไม่ต่างข้าม flush แต่ผูกแคชกับ "รอบ flush" ไว้ (เปลี่ยนค่าทุก 09:30 ตามเวลาท้องถิ่น) เผื่อวันหนึ่งกติกานั้นเปลี่ยน
 * จะได้ไม่มีผลค้างข้ามรอบ
 */
type RowState = 'gone' | 'gatedIn' | 'waiting'
interface RowClass { state: RowState; group: string; epoch: number }
const rowClassCache = new WeakMap<TrackRow, RowClass>()
const flushEpoch = (now: number): number =>
  Math.floor((now - new Date(now).getTimezoneOffset() * 60_000 - (9 * 60 + 30) * 60_000) / 86_400_000)
function rowClassOf(r: TrackRow, epoch: number): RowClass {
  const hit = rowClassCache.get(r)
  if (hit && hit.epoch === epoch) return hit
  const cs = (r.cells['Car Status'] || '').trim()
  const state: RowState = hasLeftGate(r.cells) ? 'gone' : (cs && cs.toLowerCase() !== 'pre gate-in') ? 'gatedIn' : 'waiting'
  const c: RowClass = { state, group: groupOf(r.cells), epoch }
  rowClassCache.set(r, c)
  return c
}

let reconcileTimer: ReturnType<typeof setTimeout> | null = null
/** คิวส่งรถ: รอยออกจากลานที่เก่ากว่าเวลารถเข้าคิวเกินเท่านี้ ไม่นับเป็นการออกของรันนั้น (เผื่อนาฬิกาเครื่องคลาดกัน) */
export const SEQUENCE_DEPARTURE_SLACK_MS = 30 * 60_000

export function reconcileGateOuts() {
  const rows = useTracking.getState().rows
  const epoch = flushEpoch(Date.now())
  const classOfVin = (vin: string): RowClass | undefined => { const r = rows[vin]; return r ? rowClassOf(r, epoch) : undefined }
  // gone = ออกจากลานแล้ว · gatedIn = ไม่ใช่ Pre Gate-in แล้ว (เข้าลานแล้ว) · waiting = แถวยังเป็น Pre Gate-in (สถานะว่างนับด้วย)
  // — ครึ่งหลังของการซิงก์ gate-in: รายการคิวที่ติ๊กไว้จากรอบก่อน (เช่น ล้างข้อมูลยาร์ดแล้วนำเข้า VIN เดิมกลับมาเป็น
  // Pre Gate-in สำหรับรอบมาใหม่) ต้องถูกถอดติ๊ก ไม่งั้นบอร์ดอ่านว่า "309/309 เสร็จ" ทั้งที่ยังไม่ได้เข้าจริงรอบนี้
  const isGone = (vin: string) => classOfVin(vin)?.state === 'gone'
  const isGatedIn = (vin: string) => classOfVin(vin)?.state === 'gatedIn'
  const isWaiting = (vin: string) => classOfVin(vin)?.state === 'waiting'
  const groupOfVin = (vin: string) => classOfVin(vin)?.group // undefined = ไม่มีแถว · '' = ไม่มีกลุ่ม
  // ดัชนี รหัสกลุ่ม → [vin, ลำดับในชีต] สร้างเมื่อมีคิวส่งรถอย่างน้อยหนึ่งคิวเท่านั้น (ครั้งเดียวต่อรอบ)
  let groupIdx: Map<string, Array<[string, number]>> | null = null
  const groupIndex = () => {
    if (groupIdx) return groupIdx
    groupIdx = new Map()
    let pos = 0
    for (const vin in rows) {
      const g = rowClassOf(rows[vin], epoch).group
      if (g) { const l = groupIdx.get(g); if (l) l.push([vin, pos]); else groupIdx.set(g, [[vin, pos]]) }
      pos++
    }
    return groupIdx
  }
  const queues = useOps.getState().queues
  // The grouping codes each run covers: what the import recorded on its items,
  // falling back to what its cars carry now (queues created before the code was
  // stored). One code belongs to ONE run — first wins — so a car stamped with it
  // joins exactly one sequence.
  const groupsOfRun = new Map<string, Set<string>>()
  const runOfGroup = new Map<string, string>()
  const sites = useYard.getState().sites
  // One number, two kinds of work (lib/groupRuns): a yard's dealer plan and its move to another yard
  // can carry the SAME code. In a yard where open runs give a code different purposes, the code alone
  // cannot say which run a car is for, so the sync never auto-adds a car on it (the upload already put
  // each car in its own run). A car one of those runs wrongly took in (the IN step below did, before
  // this rule) leaves it only on explicit evidence: the run of the other purpose holds the car too,
  // AND the car's own row names that purpose (its Delivery Location).
  const purposeCache = new Map<string, string | null>()
  const purposeOf = (q: WorkQueue, g: string): string | null => {
    const k = `${q.id}|${g}`
    if (!purposeCache.has(k)) purposeCache.set(k, runGroupPurpose(q.items, g, sites))
    return purposeCache.get(k) ?? null
  }
  const purposesAt = new Map<string, Set<string>>()   // `${site}|${code}` → purposes open runs give it
  const holders = new Map<string, { run: string; site: string; purpose: string | null }[]>() // vin → open items
  for (const q of queues) {
    if (!isSequenceQueue(q)) continue
    const gs = new Set<string>()
    for (const i of q.items) {
      const g = i.group || groupOfVin(i.vin)
      if (!g) continue
      gs.add(g)
      if (!runOfGroup.has(g)) runOfGroup.set(g, q.id)
      if (!i.done && !i.gatedOut) {
        const l = holders.get(i.vin) ?? []
        l.push({ run: q.id, site: q.site ?? '', purpose: purposeOf(q, g) })
        holders.set(i.vin, l)
      }
    }
    groupsOfRun.set(q.id, gs)
    for (const g of gs) {
      const p = purposeOf(q, g)
      if (p === null) continue
      const k = `${q.site ?? ''}|${groupNo(g)}`
      const set = purposesAt.get(k) ?? new Set<string>()
      set.add(p)
      purposesAt.set(k, set)
    }
  }
  const mixedAt = (site: string | undefined, g: string) => (purposesAt.get(`${site ?? ''}|${groupNo(g)}`)?.size ?? 0) > 1
  /** this run took in a car that is the other plan's: see the rule above */
  const otherPlansCar = (q: WorkQueue, g: string, vin: string): boolean => {
    if (!mixedAt(q.site, g)) return false
    const want = purposeOf(q, g)
    const dl = (rows[vin]?.cells['Dealer Location'] ?? '').trim()
    if (want === null || !dl) return false
    const has = destPurpose(dl, sites)
    return has !== want && (holders.get(vin) ?? []).some((h) => h.run !== q.id && h.site === (q.site ?? '') && h.purpose === has)
  }
  const dirty: string[] = []
  const next = queues.map((q) => {
    // ── "รถคันนี้ออกจากลานนี้ไปแล้วหรือยัง" สำหรับคิวส่งรถ ────────────────
    // gone (ด้านบน) อ่านจาก "สถานะสด" ของชีตเท่านั้น ซึ่งใช้ไม่ได้กับการส่งรถ
    // ข้ามยาร์ด: การยิงครั้งเดียวกันนั้นเปลี่ยนแถวรถเป็น Pre Gate-in ของยาร์ด
    // ปลายทางทันที ไม่เหลือสถานะ "Gate-out" ให้ใครอ่านเลยสักวินาทีเดียว
    // หลักฐานที่เหลืออยู่คือรอยที่ประทับว่า "ออกจากยาร์ดไหน เมื่อไหร่"
    // (departedFromSite) ซึ่ง "หายได้" ทีหลัง — พอรถไปถึงปลายทางแล้วยิงเข้าลาน
    // หรือมี import เขียนทับแถว รอยนั้นก็หมดไป แล้วคิวงานที่จบไปแล้วก็เด้ง
    // กลับมาพร้อมเลข "เหลือ N" ทั้งที่รถออกไปตั้งแต่เมื่อวาน
    // จึงต้องอ่านหลักฐานนี้ด้วย "ตอนที่ยังมีอยู่" แล้วตราลงบนรายการให้ถาวร
    // since = นับเฉพาะการออกจากลาน "ตั้งแต่เวลานี้เป็นต้นไป" — คิวส่งรถถามว่า
    // "รถออกประตูของรันนี้ไปหรือยัง" คำตอบไม่มีวันหมดอายุ (since = 0) ส่วนคิว
    // สถานีถามว่า "งานที่สั่งไว้รอบนี้ยังต้องทำอยู่ไหม" การออกจากลานเมื่อรอบ
    // ก่อน (รถเคยไป แล้วกลับมาใหม่ แล้วถูกสั่งงานใหม่) ต้องไม่มาปิดงานรอบนี้
    // goneSince = สถานะ "ออกแล้ว" ในแถวต้องมาจากการยิงออกหลังเวลานี้ด้วย (ไม่มีเวลายิงออก = นับตามเดิม)
    // ล็อตรับรถของยาร์ด: สถานะ "ออกแล้ว" / "เข้าลานแล้ว" ของแถวที่ยังเป็นของยาร์ดอื่น เกิดที่ยาร์ดนั้น ไม่ใช่ที่ยาร์ดของล็อต
    // (รถ Rayong ที่ประกาศมา NYB2: Rayong ยิงออก = Pre Gate-out → เดิมล็อต NYB2 ตราว่ามาแล้วออกไปแล้ว)
    const lotSite = isPreGateInQueue(q) ? q.site : undefined
    const atLotSite = (vin: string): boolean => {
      if (!lotSite) return true
      const r = rows[vin]
      return !r || siteWorksWith(r, lotSite, sites)
    }
    const leftYard = (vin: string, since = 0, goneSince = false): boolean => {
      if (isGone(vin) && atLotSite(vin)) {
        const outAt = goneSince ? gateOutScanMs(rows[vin]?.cells ?? {}) : 0
        if (!outAt || outAt >= since) return true
      }
      if (!q.site) return false
      const cells = rows[vin]?.cells
      return !!cells && departedFromSite(cells, q.site, sites, since)
    }
    // "รถคันนี้ออกจากลานของคิวนี้ไปแล้ว" — คิวของยาร์ดนี้จึงหมดหน้าที่กับมัน
    // คิวส่งรถก็นับเฉพาะการออก "หลังรถเข้าคิว" (เผื่อนาฬิกาเครื่องต่างกัน) — รอย
    // ออกจากลานที่เก่ากว่าคิว ไม่ใช่การออกของรันนี้: 21 ต.ค. เครื่องที่ยังถือแถว
    // ก่อนแก้ (ย้ายยาร์ดผิด 20 ต.ค. 20:21 ที่ย้อนไปแล้ว) ตราคิวที่สร้าง 13:08 ว่า
    // 2 คันออกแล้วถาวร ทั้งที่รถยังจอดอยู่ หน้างานยิงออกไม่ได้ ("ไม่มีคิวงาน")
    // สถานะ Pre Gate-out/Gate-out ในแถวก็เช่นกัน: 24 ต.ค. เครื่องที่ยังถือแถวรอบก่อน (ยิงออก 22 ต.ค.)
    // ตรารถที่กลับเข้าลานแล้ว (Gate-in 10:43) ว่าออกในคิวที่สร้าง 13:10 — นับเฉพาะยิงออกหลังเข้าคิว
    const itemLeftYard = (i: QueueItem) =>
      isSequenceQueue(q) ? leftYard(i.vin, (i.addedAt ?? 0) - SEQUENCE_DEPARTURE_SLACK_MS, true) : leftYard(i.vin, i.addedAt ?? 0)
    // Pre Gate-in must be resolved the SAME way every other screen resolves it
    // (queue type first, name only as the legacy fallback). Testing the name
    // alone broke the moment an admin renamed an arrival lot to something
    // readable ("CBU SEALION 7 100u"): the Gate In board still listed it as a
    // Pre Gate-in queue and gate-in still ticked it, but this reconciler saw a
    // station queue — so it un-ticked every car the gate had just scanned and
    // the lot read 0/100 while 177 cars had really come in.
    const isPreGateIn = isPreGateInQueue(q)
    // a PM/PDI/FINAL already recorded on the sheet (e.g. a Co-Inspection file
    // upload filled the date cell) counts as done for this queue too — but an
    // item the field/admin already ticked keeps ITS record (ระบบมาก่อนไฟล์).
    // Only a date on/after this ITEM joined the queue counts: an older date is
    // last round's check, not this round's work.
    // station queues (PDI / PM / FINAL / REPAIR / SPECIAL) — their progress is
    // the station's own work, never the gate's
    const isStationQueue = !isSequenceQueue(q) && !isPreGateIn
    const ladder = isStationQueue ? LADDER_OF[queueTypeOf(q)] : undefined
    let changed = false
    let items = q.items.map((i) => {
      // ตราว่า "ออกไปแล้ว" ลงบนรายการทันทีที่เห็นหลักฐาน — คำตอบนี้ต้องถูก
      // ถอนคืนไม่ได้อีก ไม่ว่าชีตจะถูกเขียนทับหรือรถจะไปยิงเข้าลานที่ปลายทาง
      if (itemLeftYard(i) && !(i.done && i.gatedOut)) {
        changed = true
        return { ...i, gatedOut: true, done: true, doneAt: i.doneAt ?? Date.now() }
      }
      if (isPreGateIn && isGatedIn(i.vin) && atLotSite(i.vin) && !i.done) {
        changed = true
        return { ...i, done: true, doneAt: i.doneAt ?? Date.now() }
      }
      // reverse direction: the row is back to Pre Gate-in but this item still
      // reads done from before — un-tick and drop the stale scan record so the
      // card doesn't claim a Gate-in that hasn't happened this cycle.
      // EVERY device runs this reconciler off its OWN local rows copy, which
      // can briefly lag behind another device's just-written gate-in (this
      // device's realtime update for the row hasn't landed yet even though
      // the queue item was already marked done moments ago elsewhere). Only
      // trust "still Pre Gate-in" enough to un-tick when the row's own last
      // edit genuinely postdates the done mark — i.e. it was re-imported
      // AFTER, not merely a stale copy racing behind — or the count flaps
      // between two devices each reverting the other's correct write.
      if (isPreGateIn && isWaiting(i.vin) && i.done && !i.gatedOut && (rows[i.vin]?.updatedAt ?? 0) > (i.doneAt ?? 0)) {
        changed = true
        return { ...i, done: false, doneAt: undefined, doneBy: undefined, stamped: undefined }
      }
      // repair: drop a tick this station never made (see isGateInArtifact) — the
      // fabricated ladder date is ignored below too, so it stays un-ticked
      if (isStationQueue && isGateInArtifact(q, i, rows[i.vin])) {
        changed = true
        return { ...i, done: false, doneAt: undefined, doneBy: undefined, stamped: undefined, stage: undefined }
      }
      // repair: a ladder auto-close that used a date from the car's PREVIOUS
      // round (see isStaleLadderClosure) — un-tick it back to pending so this
      // round's work actually has to be scanned, same "ระบบมาก่อนไฟล์" repair
      // as the gate-in artifact above, just for the ladder's own mistake.
      if (isStationQueue && isStaleLadderClosure(q, i)) {
        changed = true
        return { ...i, done: false, doneAt: undefined, doneBy: undefined, stamped: undefined }
      }
      // repair: a PDI / PM / FINAL item closed from an imported file's date goes back to waiting, so the yard
      // scans it. manualUndoneAt: a device still on an old version then leaves it alone instead of closing it again
      if (isStationQueue && isFileClosedStation(q, i, rows[i.vin])) {
        changed = true
        return { ...i, done: false, doneAt: undefined, doneBy: undefined, stamped: undefined, manualUndoneAt: Date.now() }
      }
      // PDI / PM / FINAL: only the yard's own record closes it — a station scan line since the car joined (and
      // since any manual un-tick), with that scan's time and the scanner. A date that came from a file is left
      // on the car but closes nothing. (Until 07/11 for PM and 09/11 for PDI / Final, any date on the sheet's
      // ladder closed the item, signed 'ไฟล์ Co-Inspection' with no time.)
      const lt = ladder ? ladderTypeOf(q) : undefined
      if (lt && !i.done) {
        const r = rows[i.vin]
        // แยกยาร์ด แยกงาน: งานที่ยาร์ดอื่นบันทึกบนรถคันนี้ ไม่ปิดคิวของยาร์ดนี้
        const otherYard = !!q.site && !!r?.site && r.site !== q.site
        const s = r && !otherYard ? stationScanSince(r, lt, ladderJoinDay(q, i)) : undefined
        if (s && s.at > (i.manualUndoneAt ?? 0)) {
          changed = true
          return { ...i, done: true, doneAt: s.at, doneBy: s.by, stamped: true }
        }
      }
      return i
    })
    // delivery runs only: the run's membership IS the grouping numbers, followed
    // both ways so the counter tracks what the sheet actually says today.
    if (isSequenceQueue(q)) {
      const runGroups = groupsOfRun.get(q.id) ?? new Set<string>()
      // OUT — the car's grouping was taken off (or moved to another run). Keep a
      // car that has already gated out: it really was delivered on this run, and
      // the sequence deliberately keeps gated-out cars so progress reads 17/17
      // instead of the total shrinking. A car with no tracking row at all is left
      // alone — there is nothing to read its grouping from.
      //
      // CRITICAL removal rules — every device runs this reconciler, so removal
      // must key on EXPLICIT evidence that travels with the row, never on the
      // absence of data. A device whose rows were stale (or whose grouping cell
      // was silently reverted by another device's whole-row write) read "no
      // grouping" on every fresh car, emptied the run, and pushed 0/0 to the
      // cloud — twice. A car leaves the run only when:
      //  (a) its row, updated after the car joined, carries a DIFFERENT real
      //      grouping (re-import moved it to another run), or
      //  (b) the row's own edit history records the number being cleared /
      //      replaced with an เศษ-Mix note AFTER the car joined — the log entry
      //      is written by the actual edit and syncs with the row, so a machine
      //      that merely lacks data can never fake it.
      const clearedInHistory = (r: (typeof rows)[string], after: number) =>
        (r.history ?? []).some((h) =>
          (h.field === GROUPING_KEY || h.field === 'Grouping') &&
          h.at > after && !groupOf({ [GROUPING_KEY]: h.to ?? '' }))
      const kept = items.filter((i) => {
        if (i.gatedOut || i.done) return true
        const r = rows[i.vin]
        if (!r) return true
        const g = groupOfVin(i.vin)
        if (g && runGroups.has(g)) return !otherPlansCar(q, g, i.vin) // still carries one of this run's codes
        if (g && (r.updatedAt ?? 0) > (i.addedAt ?? 0)) return false // moved to another run
        return !clearedInHistory(r, i.addedAt ?? 0)
      })
      // circuit breaker: no single reconciliation may wipe a run to zero — a
      // whole Note losing every car at once is corruption, not planning
      if (kept.length !== items.length && !(kept.length === 0 && items.length > 1)) {
        changed = true; items = kept
      }
      // IN — a car newly stamped with one of this run's grouping codes joins it,
      // inheriting that group's loading lane + dealer. Cars that already left the
      // yard are not pulled back in. Only a car that is IN this run's yard joins:
      // one BYD group code can name cars at two Auto Tran yards, and the check used
      // to skip only a row tagged to ANOTHER yard — a row with no yard tag, or one
      // announced here but never arrived (Pre Gate-in), was pulled in anyway
      // (60 Rai run 09/10 ATL261009-037 gained LC0CE4CC4TG027909, a car that never
      // entered 60 Rai, and Gate-out listed it as still to go).
      const held = new Set(items.map((i) => i.vin))
      const added: QueueItem[] = []
      // เดิมวนทุกแถวของชีต (62k) ต่อคิวส่งรถทุกคิว — ตอนนี้ดึงเฉพาะรถที่ถือรหัสกลุ่มของรันนี้จากดัชนีกลุ่ม
      // (สร้างครั้งเดียวต่อรอบ) แล้วเรียงตามลำดับในชีตเหมือนเดิม ผลลัพธ์เหมือนวนทุกแถว
      const cands: Array<[string, number]> = []
      for (const g of runGroups) if (runOfGroup.get(g) === q.id) for (const e of groupIndex().get(g) ?? []) cands.push(e)
      cands.sort((a, b) => a[1] - b[1])
      for (const [vin] of cands) {
        const g = groupOfVin(vin)
        // รถที่ออกจากลานนี้ไปแล้ว ห้ามถูกดูดกลับเข้าคิวงานอีก — รวมถึงรถที่
        // ส่งข้ามยาร์ดไปแล้ว ซึ่งไม่เหลือสถานะ "Gate-out" ให้ gone จับได้
        if (!g || held.has(vin) || leftYard(vin)) continue
        if (runOfGroup.get(g) !== q.id) continue
        if (mixedAt(q.site, g)) continue // a code two kinds of run share here: never guess which one
        if (q.site && !rowInSite(rows[vin], q.site, sites)) continue
        if (deriveCarStatus(rows[vin].cells) === 'Pre Gate-in') continue // not here yet — joins once it gates in
        const mate = q.items.find((i) => (i.group || groupOfVin(i.vin)) === g)
        added.push({ vin, addedAt: Date.now(), done: false, group: g, laneLoad: mate?.laneLoad, dest: mate?.dest })
      }
      if (added.length) { changed = true; items = [...items, ...added] }
    }
    if (!changed) return q
    dirty.push(q.id)
    return { ...q, items }
  })
  // ── ล้าง "เอาออกจากกระดานประตู" ที่หมดอายุแล้ว ────────────────────────────
  // บันทึกนี้ผูกกับรอบการมาถึงรอบนี้เท่านั้น พอรถไม่ได้เป็น Pre Gate-in แล้ว
  // (เข้าลานจริง / ออกจากลาน / ถูกลบทิ้ง) บันทึกก็หมดหน้าที่ ต้องล้างทิ้ง
  // ไม่งั้นรอบหน้าที่รถกลับมารอที่ประตูอีก มันจะถูกซ่อนค้างไปตลอด — ธงค้าง
  // แบบเดียวกับที่ทำให้คิวงานเพี้ยนมาแล้ว
  const dis = useOps.getState().dismissed
  if (useTracking.getState().loaded) {
    const stale = Object.keys(dis).filter((v) => !isWaiting(v))
    if (stale.length) useOps.getState().undismissPreGateIn(stale)
  }
  if (!dirty.length) return
  useOps.setState({ queues: next })
  for (const id of dirty) pushQueue(useOps.getState, id)
}
function scheduleReconcile() {
  if (reconcileTimer) clearTimeout(reconcileTimer)
  reconcileTimer = setTimeout(reconcileGateOuts, 800)
}
useTracking.subscribe(scheduleReconcile) // rows changed (import / scan / realtime)
useOps.subscribe(scheduleReconcile)      // queues changed (created / loaded from cloud)

export function useQueues(): WorkQueue[] {
  return useOps((s) => s.queues)
}

/**
 * คิวงานของ "ยาร์ดที่กำลังยืนอยู่" — แยกยาร์ด แยกงาน
 *
 * กฎนี้เคยอยู่แยกกันในแต่ละหน้า ย้ายมาไว้ที่เดียวเพื่อไม่ให้เพี้ยนจากกันได้อีก
 * (หน้ารายละเอียดรถเคยใช้ useQueues ซึ่งเป็นคิวของทุกยาร์ด ประวัติของลานต้นทาง
 *  กับลานปลายทางจึงปนกันอยู่ในไทม์ไลน์เดียว)
 */
export function useSiteQueues(): WorkQueue[] {
  const all = useActiveQueues() // already excludes gated-out cars; then scope to this yard
  const currentSite = useYard((s) => s.currentSite)
  return useMemo(() => (currentSite ? all.filter((q) => !q.site || q.site === currentSite) : all), [all, currentSite])
}

/** ปลายทาง (Delivery Location) ของรถตามแผน Grouping รอบใหม่สุดที่มีรถคันนี้ ในยาร์ดนี้ —
 *  ใบ IR / DN ที่พิมพ์จากหน้าอื่น (Units) ใช้เมื่อช่อง Dealer Location ของรถว่าง */
export function latestQueueDest(vin: string, site?: string | null): string {
  let best: { at: number; dest: string } | null = null
  for (const q of useOps.getState().queues) {
    if (q.kind !== 'sequence' || (site && q.site && q.site !== site)) continue
    const dest = q.items.find((i) => i.vin === vin)?.dest?.trim()
    if (dest && (!best || q.createdAt > best.at)) best = { at: q.createdAt, dest }
  }
  return best?.dest ?? ''
}

// "this car's gate work is finished" lives in carStatus.ts (hasLeftGate) so the
// reconciler, the queue cards and the station badges cannot drift apart again.

/**
 * Has this car passed the gate outbound at ANY point in its life — even if its
 * status has since gone back to Pre Gate-in?
 *
 * Three independent traces, because no single one survives every path a car can
 * take: the gate-out stamp the sheet carries, and the row's own audit history
 * (which records the Car Status the gate wrote). Either is proof; a car that
 * has genuinely never left carries neither, so it is never mistaken for one
 * that has.
 */
function everLeftGate(r: TrackRow): boolean {
  if (isGateOutStamp(r.cells['Gate Out time stamp']) || isGateOutStamp(r.cells['Gate Out Date'])) return true
  return (r.history ?? []).some((h) => /gate\s*-?\s*out/i.test(h.to ?? ''))
}

/**
 * Queues with gated-out cars removed. A vehicle that has left the yard must
 * drop out of every ordinary queue view + count no matter how it was gated out
 * (mobile scan, Excel import, re-import). EXCEPTION: a delivery **sequence**
 * (Grouping-to-Dealer) KEEPS its gated-out cars — gate-out IS the final stage
 * of that run, so the cars stay visible (shown "Gate-out") and the progress
 * counts up 1/17 → 17/17 instead of the total shrinking. Display-only.
 */
export function useActiveQueues(): WorkQueue[] {
  const queues = useOps((s) => s.queues)
  const rows = useTracking((s) => s.rows)
  return useMemo(() => activeQueuesOf(queues, rows), [queues, rows])
}

/** useActiveQueues ฉบับฟังก์ชันล้วน (ทดสอบได้) — คิวที่ตัดรายการที่เป็นประวัติ/ออกจากลานของคิวไปแล้ว */
export function activeQueuesOf(queues: WorkQueue[], rows: Record<string, TrackRow>): WorkQueue[] {
  {
    const gone = new Set<string>()
    const waiting = new Set<string>()          // อยู่ที่ Pre Gate-in ตอนนี้
    const leftAtOf = new Map<string, number>() // vin → เวลาที่ออกจากลานครั้งล่าสุด (0 = ไม่รู้)
    const now = Date.now()
    // รถที่ "เคยถูกยิงออกจากยาร์ดใดยาร์ดหนึ่ง" — คัดหยาบ ๆ ด้วยรอยที่ประทับไว้
    // (เช็กช่องเดียว) แล้วค่อยไปถามละเอียดทีหลังว่าออกจากลานของคิวไหน จะได้ไม่
    // ต้องแกะประวัติเที่ยวรถของทุกคันในทุกครั้งที่หน้าจอรีเฟรช
    const maybeLeft = new Set<string>()
    // gone/waiting/maybeLeft/leftAtOf are only ever consulted below for a VIN
    // that appears in one of THESE queues' items (drop() always reads i.vin) —
    // scanning every row in the whole company (~57k across every yard) to
    // build them, most of which belong to no open queue at all, made every
    // scan or background sync pay for the whole company instead of just the
    // handful of VINs this screen's open work actually touches.
    const queuedVins = new Set<string>()
    for (const q of queues) for (const i of q.items) queuedVins.add(i.vin)
    for (const vin of queuedVins) {
      const r = rows[vin]
      if (!r) continue
      if (r.cells[GATE_OUT_ORIGIN_SITE_KEY]) maybeLeft.add(vin)
      if (hasLeftGate(r.cells)) { gone.add(vin); continue }
      if (deriveCarStatus(r.cells) !== 'Pre Gate-in') continue
      waiting.add(vin)
      // รถออกจากลานได้เฉพาะ "ไปแล้ว" เท่านั้น — เวลาที่ยังมาไม่ถึงไม่ใช่การออก
      // มันคือแผนรับรถ ("แผนรับวันที่ 21/09/2026") หรือวันที่ในไฟล์ที่ล่วงหน้า
      // ถ้าปล่อยไว้ leftAt จะมากกว่าเวลาสร้างล็อตเสมอ ล็อตที่เพิ่งสร้างวันนี้
      // เลยถูกตัดสินว่าเป็น "ประวัติเก่า" แล้วรถหลุดจากล็อตของตัวเองไปกอง
      // รวมที่การ์ด "(รอ Gate-in · ยังไม่มีคิวงาน)" ทั้งที่เพิ่งนำเข้ามาเมื่อกี้
      if (everLeftGate(r)) {
        const t = gateOutScanMs(r.cells)
        leftAtOf.set(vin, t > now ? 0 : t) // 0 = ไม่รู้เวลา → ใช้เกณฑ์ i.done แทน
      }
    }
    // โหมด yard_cars: เครื่องถือเฉพาะรถของยาร์ดนี้ (ระเบียนปิดแค่ 48 ชม.) — รถที่ออกไปนานแล้วไม่มีแถวให้ตัดสิน
    // ธง gatedOut ที่คิวจดไว้ตอนรถออกจึงเป็นหลักฐานเดียว (เดิมรายการพวกนี้กลับมาเป็นงานค้างของสถานี)
    // ล็อตรับรถไม่ใช้กฎนี้ — gatedOut ของล็อตคือ "มาถึงแล้ว" (gateInArrived) ความคืบหน้าล็อตต้องไม่หด
    const yardMode = db.getCarsMode() === 'yard_cars'
    const goneUnseen = (i: QueueItem) => yardMode && !!i.gatedOut && !rows[i.vin]
    if (!gone.size && !waiting.size && !maybeLeft.size && !(yardMode && queues.some((q) => q.items.some(goneUnseen)))) return queues
    /**
     * Is this car's part in THIS run already history?
     *
     * True only for a car that left the yard and has come back (sold and
     * returned, re-imported) AND for a run that was already running before it
     * left. Its arrival lot still listed it as scanned while the board also
     * showed it waiting in the "(รอ Gate-in · ยังไม่มีคิวงาน)" card — the same
     * VIN in two queues saying opposite things — and its old delivery run
     * counted backwards (6/6 → 5/6) and could never be closed.
     *
     * A run created AFTER it left is the run for THIS arrival, so it stays —
     * and so does a car PUT ON the run after it left, which is how the office
     * files a returning car back onto an old lot (right-click → ย้ายไปคิวงาน).
     * The item's own date is what says which trip it belongs to; the lot's
     * creation date only speaks for the cars that came with it.
     * When the sheet does not date the gate-out, fall back to whether this run
     * had already finished with the car.
     *
     * The run's OWN record comes first: an item flagged `gatedOut` is this run
     * watching the car leave, and that outranks anything the sheet still says —
     * the sheet's gate-out stamp can be cleared or overwritten when the car is
     * re-imported for its next arrival, and then nothing in the row remembers
     * the trip. That left the car ticked "scanned" inside its old arrival lot
     * while its status read Pre Gate-in, so the ops-scan station showed it as
     * already gated in and the gate could not scan it back into the yard.
     */
    const partIsHistory = (q: WorkQueue, i: QueueItem): boolean => {
      if (!waiting.has(i.vin)) return false
      // คิวงานส่งมอบคือ "ใบรายการ" ของเที่ยวนั้น — จำนวนคันต้องคงที่ ห้ามหด
      // รถที่ยิงออกไปแล้วคือความคืบหน้าของคิวนี้เอง (gate-out คือขั้นสุดท้าย
      // ของมัน) ไม่ใช่ประวัติเก่าที่ต้องตัดทิ้ง — เคยตัดด้วยกฎ "ห่างกันเกิน
      // 15 วิ ถือว่าเป็นคนละรอบ" ซึ่งพังทันทีที่ปลายทางแตะแถวนั้นต่อ (ยิง
      // gate-in, ลง PDI, sync) เพราะ updatedAt เดินหนี doneAt ไปเรื่อย ๆ
      // ผลคือคิว 252 คันเหลือ 187 ทั้งที่ไม่มีใครเอารถออกจากใบรายการเลย
      // รถที่ "กลับมาใหม่" จริง ๆ ถูกถอดออกตั้งแต่ตอนปิดรอบแล้ว
      // (releaseFinishedRound ใน startNewTrip) ไม่ต้องมาตัดซ้ำตรงนี้
      if (isSequenceQueue(q)) return false
      // a Self drive car waits at the destination's gate while it is on the road — that IS this queue's
      // work in progress, not an old round
      if (isSelfDriveQueue(q)) return false
      if (i.gatedOut) return true
      const leftAt = leftAtOf.get(i.vin)
      if (leftAt === undefined) return false   // ไม่เคยออกจากลาน → ไม่ใช่รถกลับเข้ามาใหม่
      if (leftAt > 0) return Math.max(q.createdAt || 0, i.addedAt || 0) <= leftAt
      return !!i.done
    }
    // แยกยาร์ด แยกงาน: รถที่ออกจากลานของคิวนี้ไปแล้ว งานของลานนี้จบไปกับมัน
    // gone (ด้านบน) อ่าน "สถานะสด" ซึ่งใช้กับการส่งข้ามยาร์ดไม่ได้เลย — พอรถ
    // ไปยิงเข้าลานที่ปลายทาง สถานะกลางกลับมาเป็น In Yard ทั้งที่ลานต้นทางจบ
    // งานไปแล้ว คิวสถานีของลานต้นทางจึงเห็นมันเป็นงานค้างขึ้นมาใหม่
    // นับเฉพาะการออกที่เกิด "หลังจาก" รถถูกสั่งงานรอบนี้ รถที่เคยออกไปเมื่อรอบ
    // ก่อนแล้วกลับเข้ามาใหม่และถูกสั่งงานใหม่ ต้องไม่ถูกตัดทิ้งไปด้วย
    const sites = useYard.getState().sites
    const leftThisYard = (q: WorkQueue, i: QueueItem) =>
      maybeLeft.has(i.vin) && !!q.site &&
      departedFromSite(rows[i.vin]?.cells ?? {}, q.site, sites, i.addedAt ?? 0)
    // ล็อตรับรถ: "ออกจากลานแล้ว" ของแถวที่ยังเป็นของยาร์ดอื่น คือ Rayong ยิงออก (รถกำลังมา NYB2) ไม่ใช่ออกจากลานของล็อต
    // เดิมรถที่ยาร์ดเดิมยิงออกแล้วหายจากล็อตของปลายทาง ล็อตขึ้น 0/2 ทั้งที่มี 3 คัน และประตูยิงรับไม่ได้
    const goneHere = (q: WorkQueue, vin: string) => {
      if (!gone.has(vin)) return false
      if (!isPreGateInQueue(q) || !q.site) return true
      const r = rows[vin]
      return !r || siteWorksWith(r, q.site, sites)
    }
    return queues.map((q) => {
      // a Self drive queue keeps its cars too: leaving IS its work, the board reads on the road / arrived
      const drop = (i: QueueItem) =>
        partIsHistory(q, i) || (!isSequenceQueue(q) && !isSelfDriveQueue(q) && (goneHere(q, i.vin) || leftThisYard(q, i) || (!isPreGateInQueue(q) && goneUnseen(i))))
      // a delivery run KEEPS its gated-out cars — gate-out is its final stage and
      // its progress must count up 1/17 → 17/17, not shrink
      return q.items.some(drop) ? { ...q, items: q.items.filter((i) => !drop(i)) } : q
    })
  }
}

/** The first not-yet-complete station task for a VIN (queues in creation order). */
/**
 * งานพิเศษ (SPECIAL) นับเฉพาะที่บันทึกจากเมนู "คิวงานพิเศษ" เท่านั้น (admin 11/11)
 *
 * คิว "ตรวจสอบรถคลุมผ้า" 2,626 คันขึ้น 4/2626 ทั้งที่หน้างานยังไม่มีใครบันทึก: รายการถูกนับว่าเสร็จจาก
 * ทางอื่น — คนขับคืนรถเข้าช่อง (returnToSlot ตั้ง done ให้คิวแรกที่รถอยู่ ซึ่งอาจเป็นคิวงานพิเศษ) หรือรถ
 * Gate-out ออกไปแล้ว (ตัวกระทบยอดตั้ง done + gatedOut) · ตอนนี้ความคืบหน้าของงานพิเศษคือการบันทึก OK/NG
 * ของเมนูนี้ (recordCheck: checkedAt + result) อย่างเดียว · รถที่ออกจากลานไปโดยยังไม่ได้บันทึก ไม่นับ
 * ทั้งเสร็จและคงเหลือ (ทำต่อไม่ได้แล้ว)
 */
export const isSpecialQueue = (q: WorkQueue): boolean => queueTypeOf(q) === 'SPECIAL'
/** recorded in the special-work menu (OK / NG with a time and a name) */
export const specialRecorded = (i: QueueItem): boolean => !!i.checkedAt && !!i.result
/** still waiting for the special-work menu: not recorded there, and the car has not left the yard */
export const specialPending = (i: QueueItem): boolean => !specialRecorded(i) && !i.gatedOut
/** is this item still open work for its queue's own station? (SPECIAL: see above · others: not done) */
export const itemPendingIn = (q: WorkQueue, i: QueueItem): boolean => (isSpecialQueue(q) ? specialPending(i) : !i.done)

export function activeProcess(vin: string, queues: WorkQueue[], pending: (q: WorkQueue, i: QueueItem) => boolean = (_q, i) => !i.done): { queue: WorkQueue; item: QueueItem } | null {
  for (const q of queues) {
    const item = q.items.find((i) => i.vin === vin && pending(q, i))
    if (item) return { queue: q, item }
  }
  return null
}

export const stageOf = (item: QueueItem): QueueStage => item.stage ?? 'queued'

/** A Grouping-to-Dealer delivery sequence. `kind` is dropped on the cloud
 *  round-trip (no column), so fall back to the per-item laneLoad which lives in
 *  the items JSONB and always survives. */
/**
 * Is this an arrival lot (the queues the gate works through)?
 *
 * Shared so the Dashboard card, the Gate In/Out board and the Ops-Scan station
 * all pick out the same queues instead of each re-deriving the rule.
 *
 * Identity is the queue's TYPE, not its name. Import names a lot
 * "(yard · date · N)" and the rule used to be "name starts with (" — so the
 * moment the office renamed a lot to something meaningful it stopped counting
 * as an arrival lot and vanished from the board and from every phone at the
 * gate. The name is a label; the type is what the lot IS. Lots created before
 * the type existed still resolve by name through queueTypeOf.
 *
 * A sequence (delivery-out) queue is excluded even if `type` reads 'GATEIN' —
 * createSequence() re-uses an existing queue's id when a re-uploaded "Grouping
 * to Dealer" sheet has the SAME NAME as an old arrival lot (so a re-import
 * doesn't fork into a duplicate), and that merge only touches `kind`/`items`,
 * never clearing a leftover `type`. The result is a queue that is now
 * genuinely a delivery run (`kind: 'sequence'`) but still carries the old
 * lot's stale `type: 'GATEIN'` — and used to keep showing on the Dashboard's
 * Pre Gate-in card forever, "461/503" and all, for a yard that was never
 * waiting on those cars to arrive. `kind` says what the queue IS NOW; a
 * leftover `type` from before the merge never gets the final say.
 */
export const isPreGateInQueue = (q: WorkQueue): boolean => !isSequenceQueue(q) && queueTypeOf(q) === 'GATEIN'

// จำผลต่อ "อาร์เรย์ items" (store สร้างอาร์เรย์ใหม่ทุกครั้งที่รายการเปลี่ยน): คิวที่ไม่ได้ติดป้าย kind ต้องไล่ทุกรายการจนครบเพื่อตอบว่า
// "ไม่ใช่คิวส่งรถ" และฟังก์ชันนี้ถูกเรียกต่อรายการในลูป (isPreGateInQueue / reconcile / selector) — โปรไฟล์หน้าแรกหลัง login:
// self time ~430ms (9.7%) ตัวเดียว
const sequenceQueueMemo = new WeakMap<QueueItem[], boolean>()
/** Delivery runs a Grouping upload named `name` joins: the run with that exact name (any kind, as
 *  before), plus every delivery run of the same yard whose title names the same plan (same yard label,
 *  same plan date — see seqPlanKey). Empty = the upload starts a new run. */
export function seqRunsFor(queues: WorkQueue[], name: string, site: string | undefined, opts?: { purpose?: string | null }): WorkQueue[] {
  const n = name.trim().toLowerCase()
  const key = seqPlanKey(name)
  const sites = useYard.getState().sites
  // a run of another kind of work (dealer vs yard move) is never the same plan; a run whose kind cannot be told is
  const sameKind = (q: WorkQueue) => opts?.purpose == null || (() => { const p = runPurpose(q.items, sites); return p == null || p === opts.purpose })()
  return queues.filter((q) => ((q.name ?? '').trim().toLowerCase() === n
    || (!!key && isSequenceQueue(q) && (!site || !q.site || q.site === site) && seqPlanKey(q.name ?? '') === key)) && sameKind(q))
}

/** The kind of work a run (or a file's cars) does: '' = to dealers · a site id = moving cars to that yard ·
 *  null = no car carries a Delivery Location. The most common kind among its cars. */
export function runPurpose(items: { dest?: string }[], sites: Site[]): string | null {
  const n = new Map<string, number>()
  for (const i of items) if ((i.dest ?? '').trim()) { const p = destPurpose(i.dest, sites); n.set(p, (n.get(p) ?? 0) + 1) }
  let best: string | null = null, top = 0
  for (const [p, c] of n) if (c > top) { best = p; top = c }
  return best
}

/** A Self drive queue made from a plan file on the Grouping page — its cars carry the file's grouping numbers. */
export const isSelfDrivePlanRun = (q: WorkQueue): boolean => isSelfDriveQueue(q) && q.items.some((i) => !!i.group)

/** The Grouping page's runs: delivery runs and Self drive plan runs. */
export const isGroupingRun = (q: WorkQueue): boolean => q.kind === 'sequence' || isSelfDrivePlanRun(q)

/** The Self drive plan run an upload joins: this yard, same destination, and the same name or the same plan day. */
export function selfDriveRunFor(queues: WorkQueue[], name: string, site: string | undefined, toSite: string): WorkQueue | undefined {
  const day = titlePlanDay(name)
  return queues.find((q) => isSelfDrivePlanRun(q) && selfDriveDest(q) === toSite && (!site || !q.site || q.site === site)
    && ((q.name ?? '').toLowerCase() === name.toLowerCase() || (!!day && titlePlanDay(q.name) === day)))
}

export const isSequenceQueue = (q: WorkQueue): boolean => {
  if (q.kind === 'sequence') return true
  let hit = sequenceQueueMemo.get(q.items)
  if (hit === undefined) {
    hit = q.items.some((i) => i.laneLoad != null || i.dest != null)
    sequenceQueueMemo.set(q.items, hit)
  }
  return hit
}

/** Delivery-sequence stage for one car: queued → wash → lane → gated-out. */
export function seqStageOf(i: QueueItem): 'queued' | 'wash' | 'lane' | 'gateout' {
  if (i.gatedOut) return 'gateout'
  if (i.atLaneAt) return 'lane'
  if (i.atWashAt) return 'wash'
  return 'queued'
}

/** Has this car actually come through the gate, per the tracking sheet?
 *  Blank status counts as still waiting; a car that has since gated out still
 *  arrived once, so it counts too. Same test the reconciler sorts rows with. */
export function hasArrived(cells: Record<string, string>): boolean {
  if (hasLeftGate(cells)) return true
  const cs = (cells['Car Status'] || '').trim()
  return !!cs && cs.toLowerCase() !== 'pre gate-in'
}

/**
 * Has this arrival-lot car actually come through the gate?
 *
 * Read from the CAR'S OWN status, never the item's tick flag. The flag is
 * written by whichever device reconciles first and can be written back by
 * another whose copy of the sheet is a minute behind, so the same lot read
 * 544/545 on the ops-scan station and 410/545 on the admin board — the station
 * counted flags, the board counted cars. The car's status cannot flap, and it
 * is the source the Dashboard headline already uses. A VIN with no sheet row
 * falls back to the flag; there is nothing else to read.
 */
export function gateInArrived(i: QueueItem, q?: WorkQueue): boolean {
  const row = useTracking.getState().rows[i.vin] ?? remoteRows.get(i.vin) // yard_cars: รถที่ยังอยู่ยาร์ดต้นทาง
  // แถวยังเป็นของยาร์ดอื่น (รถที่กำลังย้ายมา ยังไม่ผ่านประตูยาร์ดของล็อตนี้) — "In Yard" / "Pre Gate-out" ของแถวนั้น
  // เป็นสถานะที่ยาร์ดเดิม ไม่ใช่การมาถึงที่นี่ (เดิมล็อต NYB2 นับรถ Rayong 103 คันว่ามาถึงแล้วตั้งแต่สร้างล็อต)
  // มาถึงที่นี่แล้วจริงก็ต่อเมื่อมีรอยออกจากยาร์ดของล็อตนี้ (มาแล้วและไปต่อแล้ว) — หลังรถเข้าล็อต หรือรอยเก่าที่ล็อตจดไว้แล้ว
  if (row && q?.site && !siteWorksWith(row, q.site, useYard.getState().sites)) {
    const left = departureFromSite(row.cells, q.site, useYard.getState().sites)
    if (left) return left.at >= (i.addedAt ?? 0) - SEQUENCE_DEPARTURE_SLACK_MS || !!i.gatedOut
    // ไม่มีรอยออกจากยาร์ดของล็อต: ธง gatedOut ที่ล็อตจดไว้ยังเชื่อตามเดิม (ล็อตเก่าที่รอยหายไปต้องไม่เด้งกลับมาค้าง)
    // ยกเว้นแถวที่ยาร์ดเดิมยิงออกอยู่เอง (Pre Gate-out / Gate-out ของยาร์ดนั้น) — นั่นคือที่มาของธงผิดก่อนแก้ ไม่ใช่การมาถึงที่นี่
    return !!i.gatedOut && !hasLeftGate(row.cells)
  }
  // ล็อตจดไว้เองว่ารถ "มาแล้วและออกไปแล้ว" (reconcileGateOuts ตราไว้ตอนเห็นรถออกจากยาร์ดของล็อต) — แถวสดอาจเป็น
  // Pre Gate-in รอบใหม่ของยาร์ดปลายทางที่รถย้ายไป ซึ่งไม่ใช่ "ยังไม่มาถึง" ของล็อตนี้ (หน้า Gate-in ซ่อนรายการแบบนี้อยู่แล้ว
  // ส่วน Dashboard อ่านล็อตดิบ จึงเคยนับค้างเป็น "ยังไม่มาถึง" และล็อตไม่เคยจบ)
  if (i.gatedOut) return true
  return row ? hasArrived(row.cells) : i.done
}

/** รถในล็อตรับรถที่แถวยังเป็นของยาร์ดอื่น และยังไม่มาถึงยาร์ดของล็อต — รถที่กำลังย้ายเข้ามา (ยาร์ดเดิมยังไม่ยิงออก
 *  หรือยิงออกแล้วแต่ยังไม่ถึง) ประตูของยาร์ดนี้ยิงรับได้ และ Dashboard นับเป็นรถรอรับ */
export function isIncomingLotItem(i: QueueItem, q: WorkQueue): boolean {
  if (!q.site || !isPreGateInQueue(q)) return false
  const row = useTracking.getState().rows[i.vin] ?? remoteRows.get(i.vin)
  return !!row && !siteWorksWith(row, q.site, useYard.getState().sites) && !gateInArrived(i, q)
}

/** The cars of a Pre Gate-in lot still waiting at the gate (same rule). */
export function gateInPendingItems(q: WorkQueue): QueueItem[] {
  return q.items.filter((i) => !gateInArrived(i, q))
}

export function queueProgress(q: WorkQueue) {
  const total = q.items.length
  // ── Pre Gate-in lots count the CARS, not the tick flag ──
  // The flag is written by whichever device reconciles first and can be written
  // back by another whose copy of the sheet is a minute behind — the board
  // flapped between "15/100" and "100/100" on the same lot. The car's own Car
  // Status cannot flap, and it is the very source the Dashboard headline
  // ("ยังไม่เข้าลาน") already counts, so the headline and the per-lot lines
  // finally agree instead of reading 90 above and 177 below.
  // A VIN with no sheet row falls back to the flag — there is nothing to read.
  if (isPreGateInQueue(q)) {
    // same rule as gateInArrived, so every board counts a car still at another yard as NOT arrived
    const done = q.items.reduce((n, i) => n + (gateInArrived(i, q) ? 1 : 0), 0)
    return { total, done, remaining: total - done, pct: total ? Math.round((done / total) * 100) : 0 }
  }
  if (isSpecialQueue(q)) return specialProgress(q)
  if (isSelfDriveQueue(q)) {
    const rows = useTracking.getState().rows
    const destName = selfDriveDestName(q)
    const done = q.items.reduce((n, i) => n + (selfDriveItemState(i, rows[i.vin]?.cells, rows[i.vin]?.site, q.site, destName) === 'arrived' ? 1 : 0), 0)
    return { total, done, remaining: total - done, pct: total ? Math.round((done / total) * 100) : 0 }
  }
  // count the way the STATION counts (stationProgress): a car is progress the
  // moment its OK/NG is recorded ('checked'), not only after a driver returns
  // it to a slot — the admin board read 0/67 while the field read 3/67.
  const done = q.items.reduce((n, i) => n + (i.done || stageOf(i) === 'checked' ? 1 : 0), 0)
  return { total, done, remaining: total - done, pct: total ? Math.round((done / total) * 100) : 0 }
}

/** A drive left open for this long (driver closed the app mid-trip, never
 *  pressed "ถึงแล้ว") is stale — stop showing the car as being driven. */
const DRIVING_TTL_MS = 4 * 60 * 60 * 1000

/** The driver currently behind the wheel of this car, or undefined. */
export function drivingNow(i: QueueItem): string | undefined {
  if (!i.drivingBy || i.done) return undefined
  return i.drivingAt && Date.now() - i.drivingAt > DRIVING_TTL_MS ? undefined : i.drivingBy
}

/**
 * Progress of a STATION queue (PM / PDI / FINAL CHECK) as the station sees it:
 * a car counts the moment its OK/NG is recorded. `done` alone only flips when
 * the driver has taken the car back to a parking slot — a separate job — so the
 * station's own counter sat at 0/20 with cars already inspected.
 */
/** SPECIAL: recorded in its own menu / every car not gone (a car that left unrecorded drops out of both) */
function specialProgress(q: WorkQueue) {
  const total = q.items.filter((i) => specialRecorded(i) || !i.gatedOut).length
  const done = q.items.filter(specialRecorded).length
  return { total, done, remaining: total - done, pct: total ? Math.round((done / total) * 100) : 0 }
}

export function stationProgress(q: WorkQueue) {
  if (isSpecialQueue(q)) return specialProgress(q)
  const total = q.items.length
  const done = q.items.reduce((n, i) => n + (i.done || stageOf(i) === 'checked' ? 1 : 0), 0)
  return { total, done, remaining: total - done }
}

/**
 * Has this delivery-run car finished its gate work?
 *
 * Read from the LIVE sheet status first, exactly like gateInArrived does for
 * arrivals. The item's own `gatedOut`/`done` flag is written by whichever device
 * handled the car, and a device that gates a car out by another path (plain
 * Gate-out screen, an import) never sets it — so the run card, which has always
 * read the live status, showed "62/62 คัน · เหลือ 0" while the flags said
 * otherwise and the run stayed on the board with nothing left to do.
 */
export function seqCarGone(i: QueueItem, q?: WorkQueue): boolean {
  if (i.gatedOut || i.done) return true
  const cells = useTracking.getState().rows[i.vin]?.cells
  if (!cells) return false
  if (hasLeftGate(cells)) return true
  // …and a yard-to-yard departure, which leaves NO live gate-out status behind
  // to read: the same scan re-files the car as Pre Gate-in at the destination
  // (see GATE_OUT_ORIGIN_SITE_KEY). Judged against THIS run's own yard, so a
  // car that once left another yard and is now standing in this one — on this
  // run, waiting to be sent — is not mistaken for a car that has already gone.
  // Only a departure since this run began counts, the same window the reconciler
  // uses (itemLeftYard): a car that left this yard in September, came back and
  // was put on a run today read "gate out" here with nobody having scanned it,
  // while the item itself stayed open. The window starts at the RUN's creation
  // (or the item's, whichever is earlier), not the item's alone, so a run whose
  // item flags were lost (a corrected sheet re-uploaded over it) still counts
  // the cars that really left during it.
  if (!q?.site) return false
  const since = Math.min(i.addedAt || Infinity, q.createdAt || Infinity)
  return departedFromSite(cells, q.site, useYard.getState().sites, Number.isFinite(since) ? since - SEQUENCE_DEPARTURE_SLACK_MS : 0)
}

/**
 * A queue holding no cars at all — a delivery run whose cars have all been
 * delivered, an arrival lot emptied by hand, or a station queue not filled in
 * yet. It is NOT "complete" (see below): the admin boards keep showing it as
 * the day's record, which is what the office asked for. The field stations are
 * work lists, so they hide it instead — a "0/0 คัน · เหลือ 0" card there is
 * nothing anyone can scan.
 */
export const isEmptyQueue = (q: WorkQueue): boolean => q.items.length === 0

/** A queue is "complete" once every car in it is done (gated-in / gated-out).
 *  Complete queues drop off the live views and file under their creation day. */
export function isQueueComplete(q: WorkQueue): boolean {
  if (!q.items.length) return false
  // A Pre Gate-in lot is finished when its CARS are all in, not when the tick
  // flag says so — the flag is written back and forth between devices, which
  // made a finished lot flicker on and off the boards (see queueProgress).
  if (isPreGateInQueue(q)) { const { total, done } = queueProgress(q); return done >= total }
  // …and a delivery run when its cars have all LEFT, by the same reasoning
  if (isSequenceQueue(q)) return q.items.every((i) => seqCarGone(i, q))
  // …and special work when every car is recorded in its own menu or has left
  if (isSpecialQueue(q)) return q.items.every((i) => !specialPending(i))
  return q.items.every((i) => i.done)
}

/** The STATION's work on a queue is finished: every car is done or at least
 *  checked (OK/NG recorded). Such a queue reads "เหลือ 0" on the station
 *  counter but never satisfied isQueueComplete while cars sat checked-but-not-
 *  returned — so it lingered on the station and driver lists forever. */
export function isStationWorkComplete(q: WorkQueue): boolean {
  if (isSpecialQueue(q)) return q.items.length > 0 && q.items.every((i) => !specialPending(i))
  return q.items.length > 0 && q.items.every((i) => i.done || stageOf(i) === 'checked')
}

/** Aggregate across all queues — gated-out cars excluded so the stat cards
 *  match the queue rows below them. */
export function useOpsTotals() {
  const queues = useActiveQueues()
  return useMemo(() => {
    let vehicles = 0, done = 0
    for (const q of queues) { vehicles += q.items.length; done += q.items.reduce((n, i) => n + (i.done ? 1 : 0), 0) }
    return { queues: queues.length, vehicles, done, remaining: vehicles - done }
  }, [queues])
}

const sameYardName = (a?: string, b?: string) => (a ?? '').trim().toLowerCase().replace(/\s+/g, ' ') === (b ?? '').trim().toLowerCase().replace(/\s+/g, ' ')

/**
 * Where one car of a Self drive queue is, read off the car's own record (never the item's done flag — the
 * departure reconciler ticks that at Gate-out). Only a drive that belongs to THIS queue counts: it left
 * after the car joined the queue, and it went to the queue's destination (`destName`) — the car's Self
 * drive cells are shared by every Self drive it ever makes, and the next drive overwrites them, so what
 * the cells no longer say is read from the car's finished drives (Self Drive Log) and its closed rounds.
 *
 *   arrived   — a drive of this queue has its arrival recorded, or the destination took the car in some
 *               other way (an older app version, an admin edit, a file) — also long after, when the car
 *               has moved on or come back
 *   onRoad    — left, the destination still waits for it
 *   queued    — not started; or `cancelled`: this queue's drive left and the car was put back in this yard
 *               without having been received anywhere — it is to be driven again
 */
/**
 * โหมด yard_cars: เครื่องถือเฉพาะระเบียนของยาร์ดที่เลือก — รถในคิวที่ "อยู่ที่อื่น" อ่านระเบียนปัจจุบันจากคลาวด์
 * (refreshRemoteRows ทุก 2 นาที เฉพาะคันที่ต้องใช้):
 *  - Self drive: ยาร์ดต้นทางถือแค่ระเบียนปิดของตัวเอง การมาถึง (inAt) อยู่ในระเบียนของยาร์ดปลายทาง
 *  - ล็อตรับรถ (Pre Gate-in) ของยาร์ดนี้: รถที่ยังอยู่ยาร์ดต้นทางไม่มีระเบียนที่นี่ — สถานะ/รุ่น/สีอยู่ที่ต้นทาง
 * ระเบียนในเครื่องชนะเสมอเมื่อมี (ยกเว้นระเบียนปิดของ Self drive ข้างล่าง)
 */
const remoteRows = new Map<string, TrackRow>()
let remoteBusy = false
let remoteSite: string | null = null
/** เลขรุ่นของแคช — หน้าจอที่อ่าน remoteRowOf เลือกค่านี้ไว้ จะได้วาดใหม่เมื่อแคชเติม */
export const useRemoteRowsVersion = create<{ v: number }>()(() => ({ v: 0 }))
/** ระเบียนปัจจุบันของรถจากคลาวด์ (โหมด yard_cars) — undefined = ไม่รู้ */
export const remoteRowOf = (vin: string): TrackRow | undefined => remoteRows.get(vin)
export async function refreshRemoteRows(): Promise<void> {
  if (db.getCarsMode() !== 'yard_cars' || remoteBusy) return
  const rows = useTracking.getState().rows
  const here = useYard.getState().currentSite
  if (here !== remoteSite) { remoteRows.clear(); remoteSite = here } // เปลี่ยนยาร์ด = แคชของยาร์ดเดิมใช้ไม่ได้
  const vins = new Set<string>()
  for (const q of useOps.getState().queues) {
    if (isSelfDriveQueue(q)) {
      for (const i of q.items) {
        const r = rows[i.vin]
        if (!r ? i.done : (r.site === q.site && (r.cells['Car Status'] ?? '').trim() === 'Gate-out')) vins.add(i.vin)
      }
    } else if (isPreGateInQueue(q) && here && q.site === here) {
      for (const i of q.items) if (!rows[i.vin] && !i.gatedOut && !i.done) vins.add(i.vin)
    }
  }
  if (!vins.size) return
  remoteBusy = true
  try {
    const got = await db.fetchTrackingCellsByVins([...vins].slice(0, 2000))
    if (got?.length) {
      for (const r of got) remoteRows.set(r.vin, { vin: r.vin, site: r.site ?? undefined, cells: r.cells })
      useRemoteRowsVersion.setState((s) => ({ v: s.v + 1 }))
    }
  } finally { remoteBusy = false }
}
if (typeof window !== 'undefined' && import.meta.env.MODE !== 'test') {
  setTimeout(() => { void refreshRemoteRows() }, 15_000)
  setInterval(() => { void refreshRemoteRows() }, 120_000)
}

function readSelfDriveItem(
  i: QueueItem, cells: Record<string, string> | undefined, rowSite?: string | null, queueSite?: string | null, destName?: string | null,
): { state: 'queued' | 'onRoad' | 'arrived'; cancelled: boolean } {
  const is = (state: 'queued' | 'onRoad' | 'arrived') => ({ state, cancelled: false })
  if (db.getCarsMode() === 'yard_cars') {
    // ระเบียนในเครื่องเป็นระเบียนปิดของยาร์ดต้นทาง (หรือไม่มีแล้ว) → ใช้ระเบียนปัจจุบันจากคลาวด์ถ้ามี
    const rem = remoteRows.get(i.vin)
    const closedHere = !!cells && !!queueSite && rowSite === queueSite && (cells['Car Status'] ?? '').trim() === 'Gate-out'
    if (rem && (!cells || closedHere)) { cells = rem.cells; rowSite = rem.site }
    // ไม่มีระเบียนในเครื่อง ≠ ยังไม่ได้ขับ: คันที่ติ๊กแล้ว (ออกไปแล้ว) ห้ามอ่านเป็น queued (Grouping ลบออกจากแผน)
    if (!cells) return is(i.done ? 'arrived' : 'queued')
  }
  if (!cells) return is('queued')
  const SLACK = 60_000
  const since = (i.addedAt ?? 0) - SLACK
  // "to" is the yard's name at the time of the drive: a yard renamed since then matches no yard today, and
  // such a drive is not ruled out by its name
  const sites = useYard.getState().sites
  const toDest = (to: string) => !destName || sameYardName(to, destName) || !sites.some((s) => sameYardName(s.name, to))
  const mine = (d: SelfDrive | null): d is SelfDrive => !!d?.outAt && d.outAt >= since && toDest(d.to)
  if (selfDriveLog(cells).some((d) => mine(d) && !!d.inAt)) return is('arrived')

  const trips = tripsOf(cells)
  const openedAt = (k: number) => (k > 0 ? trips[k - 1].closedAt || 0 : 0) // a round opens when the one before closes
  const gotIn = (t: { gateIn?: string; cells?: Record<string, string> }) => !!(t.gateIn || t.cells?.['Gate In Time'] || t.cells?.['Car Status Set At'])
  const sd = selfDriveOf(cells)
  if (!mine(sd)) {
    // the cells hold no drive of this queue (none yet, or a later drive has overwritten it): was the car
    // received at the destination in a stay that began after it joined the queue?
    if (!destName) return is('queued')
    const before = trips.some((t, k) => openedAt(k) >= since && sameYardName(t.yard, destName) && gotIn(t))
    const now = openedAt(trips.length) >= since && sameYardName(cells['Location yard'], destName) && deriveCarStatus(cells) !== 'Pre Gate-in'
    return is(before || now ? 'arrived' : 'queued')
  }
  if (sd.inAt && sd.inAt >= sd.outAt!) return is('arrived')
  if (awaitingArrival(cells)) return is('onRoad')
  // left, no arrival recorded, and no longer on the road
  if (queueSite && rowSite && rowSite !== queueSite) return is('arrived') // the destination received it another way
  // back in this queue's yard. Any stay that began with or after this drive and was RECEIVED (whatever
  // yard name the closed round carries — a move made by editing the yard cell labels it with the new one)
  // means the trip was made and the car has since come back; none = the drive was cancelled
  if (trips.some((t, k) => openedAt(k) >= sd.outAt! - SLACK && gotIn(t))) return is('arrived')
  return { state: 'queued', cancelled: true }
}

export function selfDriveItemState(
  i: QueueItem, cells: Record<string, string> | undefined, rowSite?: string | null, queueSite?: string | null, destName?: string | null,
): 'queued' | 'onRoad' | 'arrived' {
  return readSelfDriveItem(i, cells, rowSite, queueSite, destName).state
}

/** the name of the yard a Self drive queue drives to (what the car's drive record carries as "to") */
export const selfDriveDestName = (q: WorkQueue): string | undefined => {
  const id = selfDriveDest(q)
  return id ? useYard.getState().sites.find((s) => s.id === id)?.name : undefined
}

/**
 * A car of a Self drive queue that is still to be driven. Not ticked yet — the reconciler ticks a car the
 * moment it leaves this yard, by this queue's drive or any other way. A ticked car comes back ONLY on
 * positive evidence that this queue's own drive was cancelled: its drive record is this queue's, nothing
 * received it, and it stands In Yard in the queue's yard again. (A ticked car merely reading "queued" has
 * left some other way — offering it would send a driver out with a car that is not this queue's to move.)
 * isQueueComplete / itemPendingIn read the tick alone and stay as they are — other boards depend on them.
 */
export function selfDriveToDrive(q: WorkQueue, i: QueueItem, row?: { cells: Record<string, string>; site?: string | null } | null): boolean {
  if (!i.done) return true
  if (!row || hasLeftGate(row.cells) || (!!q.site && row.site !== q.site)) return false
  if (deriveCarStatus(row.cells) === 'Pre Gate-in') return false // back, but this yard's gate has not received it yet
  return readSelfDriveItem(i, row.cells, row.site, q.site, selfDriveDestName(q)).cancelled
}

/**
 * The Self drive job to offer when a driver picks a car: an un-ticked car that has not started, or a ticked
 * one whose drive was cancelled (selfDriveToDrive). When several Self drive queues of the yard hold the car,
 * the one it was added to LAST is the plan in force — not the oldest queue, whose destination may be the
 * very one a drive was called off for.
 */
export function selfDriveOffer(
  vin: string, queues: WorkQueue[], row?: { cells: Record<string, string>; site?: string | null } | null,
): { queue: WorkQueue; item: QueueItem } | null {
  let best: { queue: WorkQueue; item: QueueItem } | null = null
  for (const q of queues) {
    if (!isSelfDriveQueue(q) || !selfDriveDest(q)) continue
    for (const i of q.items) {
      if (i.vin !== vin) continue
      const toDrive = i.done ? selfDriveToDrive(q, i, row) : selfDriveItemState(i, row?.cells, row?.site, q.site, selfDriveDestName(q)) === 'queued'
      if (toDrive && (!best || (i.addedAt ?? 0) > (best.item.addedAt ?? 0))) best = { queue: q, item: i }
    }
  }
  return best
}
