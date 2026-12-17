import { loadMark } from '../lib/loadMarks'
import { useMemo } from 'react'
import { create } from 'zustand'
import { persist, type PersistStorage, type StorageValue } from 'zustand/middleware'
import type {
  AppUser, Block, Damage, DamageInput, GpsPoint, Lang, ParkingPolicy, Site, SlotCandidate, Trailer, Trip, Unit, UserRole, VehicleModel, View,
} from '../types'
import { BLOCKS, DEFAULT_POLICIES, MODELS, generateSample, matchModel, paintHex } from '../lib/sampleData'
import { autoAssign, nextFreeSlotInBlock } from '../lib/parkingEngine'
import { haversineM, makeDemoTrip, mulberry32, slotToLatLng } from '../lib/geo'
import { IN_YARD_STATUSES } from '../lib/carStatus'
import type { RawRow } from '../lib/excel'
import type { DefectRow, TrackRow } from '../lib/excelTracking'
import * as db from '../lib/db'
import { useUnitsView } from './useUnitsView'
import { REHEARSING, REHEARSE_TOGGLED } from '../lib/rehearse'
import { idbGetAllUnits, idbPutUnits, idbDeleteUnits, idbClearUnits, idbClear, idbClearVisits } from '../lib/idb'
import { onSync, sendSync, type MoveMsg, type MovesPayload } from '../lib/syncBus'
import { verifyPassword } from '../lib/password'
import { resolvePart, resolveDefect } from '../lib/masterDefect'
import { supabase } from '../lib/supabase'
import { blockKeyOfTag, pos as posCode } from '../lib/format'
import { clearPlacementInFlight, laneFromCloud, markPlacementInFlight } from '../lib/laneCloud'
import type { DbDamage, DbUnit } from '../lib/database.types'
import type { RealtimeChannel, RealtimePostgresChangesPayload } from '@supabase/supabase-js'
import { setPhotoSessionToken } from '../lib/photoStore'
import { setDashSessionToken } from '../lib/dashRead'
import { setTtsSessionToken } from '../lib/tts'
import { adoptFromFile, carryOver, closeByLatestRow, defectToDamage, FILE_DEFECT_SOURCES, fileWoundKey, isOpenStatus, parseDefDate, touchedByPerson, twinKeys } from '../lib/coDefectMerge'

export interface Toast { id: number; kind: 'ok' | 'err' | 'info'; msg: string }
let tid = 0

/** Put the Unit List in a state where a drill-down's cars are actually visible:
 *  the Units tab, with the leftover search / grouping / per-column filters
 *  cleared so nothing silently ANDs the result down to zero rows. */
const revealUnitList = () => {
  useUnitsView.getState().patch({ tab: 'units', q: '', fGroup: '', colFilters: {} })
}

/** Append a move line to the car's tracking-row history (same trail ops scan and
 *  the admin Event tab read). Lazy import — useTracking reads useYard. */
function logMoveEvent(vin: string, by: string, from: string, to: string): void {
  import('./useTracking')
    .then((m) => m.useTracking.getState().appendHistory(vin, { at: Date.now(), by, field: 'Location', from, to }))
    .catch(() => {})
}

// ── แยกข้อมูลรายยาร์ด ขั้นที่ 2: โหมดตารางรถบนผัง (สวิตช์ app_config 'units_mode') ───────────────
// 'units' (เดิม) หรือ 'yard_units' (1 แถวต่อ ยาร์ด+VIN) — ตั้งจากค่าที่จำไว้ในเครื่องตั้งแต่โหลดโมดูล (ก่อนอ่าน/เขียนรถใด ๆ)
// แล้วเทียบกับคลาวด์ตอนเริ่มและทุก ~30 วิ: ต่างกัน = จำโหมดใหม่ + ล้างแคชรถ + รีโหลดแอป (ไม่สลับสดกลางทาง)
const UNITS_MODE_KEY = 'sjwd-units-mode'
function persistedUnitsMode(): db.UnitsMode {
  try { return localStorage.getItem(UNITS_MODE_KEY) === 'yard_units' ? 'yard_units' : 'units' } catch { return 'units' }
}
db.setUnitsMode(persistedUnitsMode())
// ขั้นที่ 3: โหมดตารางแถวรถ (สวิตช์ app_config 'cars_mode') — กติกาเดียวกัน ตรวจพร้อมกันใน checkUnitsMode
const CARS_MODE_KEY = 'sjwd-cars-mode'
if (REHEARSE_TOGGLED && typeof window !== 'undefined') {
  // สลับเข้า/ออกโหมดซ้อม = แคชรถในเครื่องเป็นของอีกโหมด → ล้าง แล้วโหลดใหม่ (ไม่มีพารามิเตอร์)
  try {
    const raw = localStorage.getItem('sjwd-tracking')
    if (raw) { const j = JSON.parse(raw); if (j?.state) { j.state.lastSync = 0; localStorage.setItem('sjwd-tracking', JSON.stringify(j)) } }
  } catch { /* ไม่มีสำเนา */ }
  const url = new URL(window.location.href); url.searchParams.delete('rehearse')
  // ออกจากโหมดซ้อม: งานค้างส่งของทุก store (คิว ช่องจอด ตำหนิ …) ถูกกันไว้ระหว่างซ้อม — ห้ามหลุดขึ้นฐานจริงทีหลัง → ล้างเครื่องทั้งหมด
  const wipeAll = async () => {
    if (REHEARSING) return
    try { localStorage.clear(); sessionStorage.clear() } catch { /* */ }
    const dbs = await indexedDB.databases?.().catch(() => []) ?? []
    await Promise.all(dbs.map((d) => d.name ? new Promise((r) => { const q = indexedDB.deleteDatabase(d.name!); q.onsuccess = q.onerror = q.onblocked = () => r(null) }) : null))
  }
  Promise.all([idbClear().catch(() => {}), idbClearVisits().catch(() => {})]).then(wipeAll).finally(() => window.location.replace(url.toString()))
}
function persistedCarsMode(): db.CarsMode {
  if (REHEARSING) return 'yard_cars'
  try { return localStorage.getItem(CARS_MODE_KEY) === 'yard_cars' ? 'yard_cars' : 'tracking' } catch { return 'tracking' }
}
db.setCarsMode(persistedCarsMode())
if (REHEARSING && typeof document !== 'undefined') {
  const b = document.createElement('div')
  b.textContent = 'ซ้อม yard_cars (เครื่องนี้เครื่องเดียว) · ปิด: ?rehearse=off'
  b.setAttribute('style', 'position:fixed;left:8px;bottom:8px;z-index:99999;background:#dc2626;color:#fff;font:600 12px sans-serif;padding:4px 8px;border-radius:6px;pointer-events:none')
  document.addEventListener('DOMContentLoaded', () => document.body.appendChild(b))
  if (document.body) document.body.appendChild(b)
}
let unitsModeChecked = false
/**
 * เทียบโหมดกับสวิตช์บนคลาวด์ — 'same' ตรงกัน · 'changed' ต่างกัน (จำโหมดใหม่ + ล้างแคชรถแล้ว รอรีโหลด) ·
 * 'unknown' อ่านไม่ได้ (ออฟไลน์/ล้ม — ใช้โหมดที่จำไว้ต่อ ไม่เดา)
 */
export async function checkUnitsMode(): Promise<'same' | 'changed' | 'unknown'> {
  const [flag, carsFlag] = await Promise.all([db.fetchUnitsModeFlag(), db.fetchCarsModeFlag()])
  if (flag === undefined || carsFlag === undefined) return 'unknown'
  unitsModeChecked = true
  const cloud: db.UnitsMode = flag ?? 'units'
  const cloudCars: db.CarsMode = REHEARSING ? 'yard_cars' : carsFlag ?? 'tracking'
  let changed = false
  if (cloud !== db.getUnitsMode()) {
    try { localStorage.setItem(UNITS_MODE_KEY, cloud) } catch { /* เก็บไม่ได้ — ตัวกันรีโหลดวนอยู่ใน reloadForUnitsMode */ }
    await idbClearUnits().catch(() => {})
    changed = true
  }
  if (cloudCars !== db.getCarsMode()) {
    // แถวรถในเครื่องเป็นของโหมดเก่า (ทั้งบริษัท / ไม่มี seq) — ล้าง + ให้รอบแรกหลังรีโหลดดึงเต็ม
    try { localStorage.setItem(CARS_MODE_KEY, cloudCars) } catch { /* เหมือนข้างบน */ }
    await Promise.all([idbClear().catch(() => {}), idbClearVisits().catch(() => {})])
    try {
      const k = 'sjwd-tracking'
      const raw = localStorage.getItem(k)
      if (raw) { const j = JSON.parse(raw); if (j?.state) { j.state.lastSync = 0; localStorage.setItem(k, JSON.stringify(j)) } }
    } catch { /* ไม่มีสำเนาในเครื่อง = ดึงเต็มอยู่แล้ว */ }
    changed = true
  }
  return changed ? 'changed' : 'same'
}
/** รีโหลดแอปเพื่อใช้โหมดใหม่ — ครั้งเดียวต่อเซสชัน (ถ้าเครื่องจำโหมดไม่ได้ จะไม่รีโหลดวน) คืน false = รีโหลดไม่ได้ (ให้แสดงป้ายแทน) */
export function reloadForUnitsMode(): boolean {
  try {
    if (sessionStorage.getItem('sjwd-units-mode-reload')) return false
    sessionStorage.setItem('sjwd-units-mode-reload', '1')
  } catch { return false }
  if (typeof window !== 'undefined') window.location.reload()
  return true
}

/** Append a damage audit line to the car's tracking-row history so it shows in
 *  the admin Unit → Event tab and survives the damage being deleted. Loaded
 *  lazily to avoid a static import cycle with useTracking (which reads useYard). */
function logDamageEvent(vin: string, text: string, by: string): void {
  import('./useTracking')
    .then((m) => m.useTracking.getState().appendHistory(vin, { at: Date.now(), by, field: '__damage', from: '', to: text }))
    .catch(() => {})
}

// live channel + per-vin last-applied timestamp (echo / stale-write guard)
let unitsChannel: RealtimeChannel | null = null
// the units websocket can silently die on a long-open screen (admin's yard
// plan) — remember a drop so the re-subscribe catches up on missed moves
let unitsHadDrop = false
const unitTs = new Map<string, number>()

// How many times loadFromSupabase has failed in a row, and the pending retry.
// Module scope so concurrent callers share one backoff and one timer instead of
// each starting its own retry loop against an already-struggling database.
let loadRetry = 0
let loadRetryTimer: ReturnType<typeof setTimeout> | null = null

/** A unit whose `model` is the CANONICAL policy id. The stored model can be
 *  empty (placeholder unit) or non-canonical ("BYD ATTO 2" vs "ATTO2"), which
 *  makes the parking policy fall back to "any block". Always re-derive it via
 *  matchModel (the same keying the Rules page uses) so allowed-blocks holds. */
function withModelId(u: Unit): Unit {
  const model = matchModel(u.modelName || u.model || '').id
  return model === u.model ? u : { ...u, model }
}

/** Deepest lane the parking engine may fill. The setting is a global ceiling —
 *  each block is still limited by its OWN row count (`block.rows`), so raising
 *  this alone does not make a 8-row block stack 20 deep. */
export const MAX_LANE_DEPTH = 20

/** How one car's position write in updateLocations() ended up — see onSettled. */
export type PlacementResult = {
  vin: string
  status: 'ok' | 'queued' | 'lost'
  /** `lost` only: where the cloud says the car actually stands */
  current?: { block?: string; row?: number; slot?: number }
}

// ── ตำแหน่งรถ: ระบบห้ามแตะ ────────────────────────────────────────────────────
// เดิมมี "lane compaction" คอยเลื่อนรถขึ้นมาปิดช่องว่างในเลนเองอัตโนมัติ (คันที่
// 3 เลื่อนขึ้นเป็นคันที่ 2 เมื่อคันหน้าออกไป) แล้วเขียนตำแหน่งใหม่ขึ้น cloud
// โดยไม่บันทึกประวัติ — หน้างานตั้ง R7 ไว้ กลับมาดูอีกทีรถไปอยู่ R9 หารถไม่เจอ
// ตอนนี้เอาออกทั้งหมด: ตำแหน่งรถเปลี่ยนได้ทางเดียวคือพนักงาน / ops scan / admin
// สั่งเอง ช่องว่างที่รถออกไปแล้วปล่อยไว้ตามจริง แล้วให้ nextFreeSlotInBlock มา
// เติมเองตอนจอดคันใหม่

// Defect-Yard / Defect-Factory → Damage: defectToDamage in lib/coDefectMerge (the Co file compare reads rows the same way)

interface YardState {
  // --- settings ---
  lang: Lang
  planMode: 'AUTO' | 'SEMI'
  currentUser: string
  currentDriver: string
  groupModelsInRow: boolean
  laneDepth: number // max cars stacked per lane (ช่อง) before the engine opens the next lane, 1…MAX_LANE_DEPTH
  appUsers: AppUser[]
  view: View
  unitPreset: string | null // dashboard → Unit List quick filter ('inYard'|'parked'|'gatein'|'expected'|'damage')
  unitVinFilter: { label: string; vins: string[] } | null // drill-down → Unit List filtered to an explicit VIN set (e.g. a PM-plan cell)

  // --- sites ---
  sites: Site[]
  currentSite: string | null
  siteModalOpen: boolean
  /** Site NAMES ensureUnitSites' old round-robin bug once dumped a random
   *  share of every untagged car onto — cleared by runPendingSiteCleanup as
   *  soon as a device with real unit data next boots (see the v7 migration). */
  pendingSiteCleanup: string[]

  // --- data ---
  units: Record<string, Unit>
  trailers: Trailer[]
  models: VehicleModel[]
  blocksBySite: Record<string, Block[]>
  policies: ParkingPolicy[]
  trips: Trip[]

  // --- transient ---
  toasts: Toast[]
  focus: string | null

  // --- setters ---
  setLang: (l: Lang) => void
  setView: (v: View) => void
  setUnitPreset: (p: string | null) => void
  setUnitVinFilter: (f: { label: string; vins: string[] } | null) => void
  setPlanMode: (m: 'AUTO' | 'SEMI') => void
  setUser: (u: string) => void
  setDriver: (d: string) => void
  loggedInUserId: string | null
  loginAt: number | null // session start — day-change auto-logout compares this to "today"
  /** โทเค็นเซสชันจากเซิร์ฟเวอร์ (sjwd_login) — ใช้กับงานจัดการผู้ใช้ของ admin */
  sessionToken: string | null
  addAppUser: (name: string, role: UserRole, username: string, password: string) => void
  updateAppUser: (id: string, patch: Partial<Pick<AppUser, 'name' | 'role' | 'active' | 'username' | 'password'>>) => void
  removeAppUser: (id: string) => void
  loadAppUsersFromCloud: () => Promise<void>
  login: (username: string, password: string) => Promise<boolean>
  logout: () => void
  setGroupModels: (b: boolean) => void
  setLaneDepth: (n: number) => void
  /** ms: อยู่บนจอนานกว่าปกติ (3.2 วิ) สำหรับข้อความสรุปที่ต้องอ่านหลายตัวเลข */
  toast: (kind: Toast['kind'], msg: string, ms?: number) => void
  dismissToast: (id: number) => void
  setFocus: (vin: string | null) => void

  // --- sites ---
  addSite: (name: string, code?: string) => void
  updateSite: (id: string, patch: { name?: string; code?: string }) => void
  removeSite: (id: string) => void
  setCurrentSite: (id: string) => void
  openSiteModal: () => void
  closeSiteModal: () => void

  // --- data ops ---
  importUnits: (rows: RawRow[]) => { added: number; updated: number }
  loadSample: () => void
  clearAll: () => void
  removeUnit: (vin: string) => void
  /** Gate-out: mark the car DEPARTED and release its parking slot. */
  markDeparted: (vin: string) => void
  /** Gate-out a whole DN in one shot — same as markDeparted per car, but ONE
   *  state update + ONE cloud write, so a 124-car delivery run does not fire
   *  124 renders and 124 upserts. */
  markDepartedMany: (vins: string[]) => void
  markTrailerArrived: (no: number, arrived?: boolean) => void
  gateIn: (vin: string) => void
  setInspected: (vin: string, v: boolean) => void
  addDamage: (vin: string, d: DamageInput) => void
  /** Defects whose cloud write never landed (retries exhausted — dead network,
   *  backgrounded mid-save). Kept until flushPendingDamages() confirms them, so
   *  a full units re-pull (visibilitychange / online / next login) doesn't
   *  silently overwrite the local-only defect and make it look "never saved". */
  pendingDamages: Record<string, { vin: string; dmg: Damage }>
  /** Retry every still-unconfirmed defect write. Safe to call anytime — a no-op
   *  when the queue is empty or a flush is already in flight. */
  flushPendingDamages: () => Promise<void>
  /** สถานะการดึงรูป Defect ของรถแต่ละคัน (ไม่ persist) — ใช้โชว์ "กำลังโหลดรูป…" / ปุ่มลองใหม่ */
  photoLoad: Record<string, 'loading' | 'ok' | 'err'>
  /** ดึงรูป Defect ของรถคันนี้มาใส่สำเนาในเครื่อง — ครั้งเดียวต่อคัน (force = ดึงใหม่)
   *  และจำไว้แค่ PHOTO_LRU_MAX คันล่าสุด (ดู photoLru) */
  loadPhotosFor: (vin: string, opts?: { force?: boolean }) => Promise<void>
  /** หลายคันสำหรับออกรายงานรูป — คืนสำเนา unit ที่มีรูปครบ "โดยไม่เก็บลง store"
   *  (ชุดรายงานใหญ่กว่าที่หน่วยความจำมือถือควรถือค้าง) */
  loadPhotosForVins: (vins: string[]) => Promise<Record<string, Unit>>
  /** Placements whose cloud write never landed (retries exhausted — dead
   *  network, backgrounded mid-save). Kept until flushPendingPlacements()
   *  confirms them, so a full units re-pull (visibilitychange / online /
   *  reconnect) doesn't silently revert this device's move back to the car's
   *  OLD slot while its Location history line still says the move landed. */
  pendingPlacements: Record<string, { vin: string; block?: string; row?: number; slot?: number }>
  /** Retry every still-unconfirmed placement write. Safe to call anytime. */
  flushPendingPlacements: () => Promise<void>
  removeDamage: (vin: string, id: string) => void
  updateDamage: (vin: string, id: string, patch: Partial<import('../types').Damage>) => void
  updateRepairStatus: (vin: string, id: string, status: string) => void
  /** Damages → เทียบไฟล์ Co → "แก้ไขระบบให้ตรงไฟล์": close the given defects with the file's status and repair date */
  applyFileStatus: (fixes: import('../lib/coCompare').FileFix[]) => Promise<number>
  /** Damages → เทียบไฟล์ Co → "เพิ่มเข้าระบบ": the file's rows of wounds the system does not have, added as the
   *  import adds them (same ids, so importing that file later does not double them). Waits for the cloud;
   *  throws when it could not be written (nothing is added then). Returns the records added. */
  addFileWounds: (wounds: { vin: string; records: Damage[] }[]) => Promise<number>
  addManualDamage: (vin: string, f: { position?: string; defect?: string; categoryNG?: string; categoryRepair?: string; incharge?: string; note?: string; date?: string; statusRepair?: string; repairDate?: string; severity?: 'minor' | 'major'; photos?: string[] }) => void
  /** Add the SAME manual defect to many VINs at once (Unit List bulk action).
   *  `source` routes it to the right Report sheet (yardDefect → Defect-Yard,
   *  factoryDefect → Defect-Factory); defaults to 'manual' (→ Defect-Yard). */
  addManualDamageBulk: (vins: string[], f: { position?: string; defect?: string; categoryNG?: string; categoryRepair?: string; incharge?: string; note?: string; date?: string; statusRepair?: string; repairDate?: string; severity?: 'minor' | 'major'; source?: import('../types').DamageSource }) => number
  suggest: (vin: string) => SlotCandidate | null
  /** วางรถลงช่อง (ASSIGNED) — คืน true เมื่อ "รับคำสั่ง" แล้ว (ปรับในเครื่องแล้ว) / false เมื่อไม่มีรถหรือช่องชนกับรถคันอื่น (แจ้ง toast แล้ว ไม่มีอะไรถูกเขียน)
   *  `onSettled` ถูกเรียกครั้งเดียวหลังเขียนคลาวด์: 'ok' = ลงแล้ว · 'queued' = เขียนไม่สำเร็จ เข้าคิวรอลองใหม่ (flushPendingPlacements)
   *  หน้าจอที่จะบันทึกประวัติ/อ้างว่าเสร็จต้องรอ onSettled ไม่ใช่ค่าที่คืนทันที */
  assign: (vin: string, slot: { block: string; row: number; slot: number }, driver?: string, mode?: 'AUTO' | 'SEMI',
    onSettled?: (status: 'ok' | 'queued') => void) => boolean
  confirmParked: (vin: string) => void
  resetParking: (vin: string) => void
  /** Move cars to another yard: re-tag the unit, release the slot it held in the
   *  old yard, and set it back to EXPECTED (waiting for the new yard's gate).
   *  Driven by an admin editing the row's Location-yard cell. */
  moveUnitsToSite: (vins: string[], siteId: string) => void
  /** Update Location import — bulk place cars into block/row/slot as PARKED. */
  /** Move cars. `from` (where the caller SAW the car when it decided) turns the
   *  write into a compare-and-set: the move lands only if the car is still
   *  there, so two phones acting on the same lane a moment apart cannot
   *  overwrite each other. Omit it and the write is unconditional, as before. */
  /** `onSettled` fires once, after EVERY write in the batch has either landed,
   *  been queued for retry (`queued` — wifi; flushPendingPlacements will land
   *  it), or lost its compare-and-set (`lost` — only possible for an item
   *  that carried `from`). A screen that tells the worker "บันทึกแล้ว" must
   *  wait for it, not for the optimistic local update this call returns on. */
  updateLocations: (items: {
    vin: string; block: string; row: number; slot: number
    modelName?: string; color?: string; gateInAt?: number
    from?: { block?: string; row?: number; slot?: number }
  }[], onSettled?: (results: PlacementResult[]) => void) => number
  setPolicy: (model: string, patch: Partial<ParkingPolicy>) => void
  loadPolicies: () => Promise<void>
  // --- yard layout editor ---
  addBlock: (b?: Partial<Block>) => string
  updateBlock: (id: string, patch: Partial<Block>) => void
  removeBlock: (id: string) => void
  /** Rename a block's internal id (badge letter). Returns the applied id, or null when empty/duplicate. */
  // --- gps ---
  startTrip: (vin: string, driver: string, from: string, to: string) => void
  appendGps: (vin: string, p: GpsPoint, sim?: boolean) => void
  /** close the car's open drive; `to` = where it actually ended up (a free drive learns it only at จอด) */
  endTrip: (vin: string, to?: string) => void
  purgeNonTracking: (realVins: Set<string>) => void
  ensureUnitSites: () => void
  /** One-time correction for sites named in `pendingSiteCleanup`: clears the
   *  site tag off every unit currently assigned to them, undoing the old
   *  round-robin bug's damage. No-op once the list is empty. */
  runPendingSiteCleanup: () => void
  /** Give every car on a shared square its own คันที่ — same lane only, never a
   *  different ช่อง. Returns how many cars were re-numbered. */
  dedupeSlots: () => Promise<number>
  /** Re-read VIN + position for this yard from the cloud and adopt what it says,
   *  so every device converges on the same plan even if a realtime event dropped. */
  refreshPlacements: () => Promise<number>
  // --- supabase ---
  loadFromSupabase: () => Promise<void>
  /** boot cache: fill the yard plan from IndexedDB before the network answers */
  loadUnitsFromIdb: () => Promise<void>
  /** true once the cloud's units for the active site have fully landed —
   *  the Yard Plan shows its "ไม่แสดงบนผัง" number only when it's FINAL */
  unitsCloudDone: boolean
  /** true only while the units Realtime channel is actually SUBSCRIBED — the
   *  header's "Connected" pill used to be a hardcoded label with no relation
   *  to the real websocket, so a device whose socket silently died (flaky
   *  yard wifi) kept showing "Connected" forever with no cue to refresh,
   *  while its yard-plan positions quietly drifted out of sync with other
   *  devices. */
  unitsRealtimeConnected: boolean
  /** สวิตช์ units_mode บนคลาวด์เปลี่ยนแล้ว (ตอน cutover) — ต้องรีเฟรชแอป ห้ามสแกนต่อด้วยโหมดเก่า */
  unitsModeChanged: boolean
  subscribeRealtime: () => void
  unsubscribeRealtime: () => void
  // --- co-inspection defects ---
  /** @param onProgress 0–100 with a Thai phase label, for the import screen's bar */
  importDefects: (defects: DefectRow[], trackingRows: Record<string, TrackRow>, onProgress?: (pct: number, label: string) => void) => Promise<{ units: number; damages: number; unreachable: number; closedInApp: number; keptRepaired: number; closedByLatest: number; keptTouched: number }>
}

/** Next free block id — single letters A–Z, then B1, B2… */
function nextBlockId(blocks: Block[]): string {
  const used = new Set(blocks.map((b) => b.id))
  for (let i = 0; i < 26; i++) { const c = String.fromCharCode(65 + i); if (!used.has(c)) return c }
  let n = 1; while (used.has('Z' + n)) n++; return 'Z' + n
}

const siteKey = (site: string | null) => site ?? '_global'
const curBlocks = (s: { blocksBySite: Record<string, Block[]>; currentSite: string | null }): Block[] =>
  s.blocksBySite[siteKey(s.currentSite)] ?? []

/** Universal Gate-in staging block — every model auto-parks here first, then
 *  moves to its real slot later via Re-location. A car sitting here is waiting
 *  in preload, NOT parked in a real yard slot, so counts of "cars in a slot"
 *  must exclude it (see the Yard Plan headline). */
export const WCL_STAGING_BLOCK = 'WCL'

// ── yard-plan layout → cloud (debounced: updateBlock fires per drag-frame) ──
let blockSyncTimer: ReturnType<typeof setTimeout> | null = null
function scheduleBlockSync(get: () => { currentSite: string | null; blocksBySite: Record<string, Block[]> }) {
  if (blockSyncTimer) clearTimeout(blockSyncTimer)
  blockSyncTimer = setTimeout(() => {
    blockSyncTimer = null
    const s = get()
    const sid = s.currentSite
    if (!sid || !db.isConfigured()) return // '_global' layout (no site picked) stays local
    db.replaceBlocks(sid, s.blocksBySite[siteKey(sid)] ?? [])
      .then(() => sendSync('blocks', { siteId: sid })) // other clients refetch this yard's layout
      .catch((e) => console.error('[db] syncBlocks', e))
  }, 1200)
}

// ── pending-defect retry (self-rescheduling, backs off while offline) ──────
let pendingDamagesTimer: ReturnType<typeof setTimeout> | null = null
/**
 * Re-attach this device's not-yet-synced defects onto a unit fetched from the
 * cloud. Every "adopt the cloud copy wholesale" merge must pass through here:
 * a defect still waiting in pendingDamages exists ONLY in local state, so a
 * bare `units[u.vin] = cloudCopy` erased it from the screen — and the flusher
 * then read that absence as "already landed" and dropped it from the queue
 * too. That pair is how a station saw "บันทึก Defect แล้ว" and minutes later
 * the defect (photos and all) was gone everywhere.
 */
export function attachPendingDamages(
  pending: Record<string, { vin: string; dmg: Damage }>, u: Unit,
): Unit {
  const extra = Object.values(pending)
    .filter((p) => p.vin === u.vin && !u.damages.some((x) => x.id === p.dmg.id))
    .map((p) => p.dmg)
  return extra.length ? { ...u, damages: [...u.damages, ...extra] } : u
}

/**
 * รูปที่เครื่องมีอยู่แล้ว ไม่หายเพราะสำเนาใหม่จากคลาวด์มาแบบ "ไม่มีรูป"
 *
 * ทุกการดึงเป็นก้อน (เข้ายาร์ด · เลน · รายคัน · realtime) ไม่เอารูปมาด้วยแล้ว (ดู
 * DAMAGE_LIGHT_COLS ใน db.ts) รูปจะมาเฉพาะคันที่คนเปิดดู (loadPhotosFor) — การรับ
 * สำเนาใหม่ของคันนั้นจึงต้องพกรูปที่โหลดไว้แล้วติดไปด้วย ไม่งั้นรูปกะพริบหายทุกครั้ง
 * ที่มีการซิงก์ Defect ที่ "มีรูปมาเอง" (เพิ่งถ่ายบนเครื่องนี้ / payload เล็ก) ชนะเสมอ
 */
export function keepLocalPhotos(local: Unit | undefined, incoming: Unit): Unit {
  if (!local?.damages.length || !incoming.damages.length) return incoming
  let changed = false
  const damages = incoming.damages.map((d) => {
    if (d.photo || d.photos?.length) return d
    const prev = local.damages.find((x) => x.id === d.id)
    if (!prev || (!prev.photo && !prev.photos?.length)) return d
    changed = true
    return { ...d, photo: prev.photo, photos: prev.photos }
  })
  return changed ? { ...incoming, damages } : incoming
}

/** รถที่โหลดรูปไว้แล้ว เรียงจากเก่าสุด — เกิน PHOTO_LRU_MAX คัน ปล่อยรูปของคันเก่าสุด
 *  ออกจากหน่วยความจำ (ยกเว้น Defect ที่ยังรอส่งขึ้นคลาวด์ — รูปมีแค่ในเครื่อง) */
const PHOTO_LRU_MAX = 50
const photoLru: string[] = []
/** vin → id ของ Defect ที่มีอยู่ตอนดึงรูปรอบล่าสุด (รูปของ Defect ที่ใหม่กว่านี้ยังไม่ได้ดึง) */
const photoIdsLoaded = new Map<string, Set<string>>()

let pendingDamagesFlushing = false
function scheduleFlushPendingDamages(get: () => { flushPendingDamages: () => Promise<void>; pendingDamages: Record<string, unknown> }, delay = 15_000) {
  if (pendingDamagesTimer) clearTimeout(pendingDamagesTimer)
  pendingDamagesTimer = setTimeout(() => {
    pendingDamagesTimer = null
    get().flushPendingDamages().finally(() => {
      // still something left (offline / retry failed again) — keep trying
      if (Object.keys(get().pendingDamages).length) scheduleFlushPendingDamages(get, Math.min(delay * 1.5, 60_000))
    })
  }, delay)
}

// ── pending-placement retry (self-rescheduling, backs off while offline) ───
let pendingPlacementsTimer: ReturnType<typeof setTimeout> | null = null
/**
 * Re-apply this device's not-yet-synced MOVE onto a unit fetched from the
 * cloud. Every "adopt the cloud copy wholesale" merge must pass through here:
 * `updateLocations` sets the local slot optimistically and a Relocation save
 * logs the move into the car's Location history the same instant — both
 * happen whether or not the cloud write actually lands. If the write to the
 * `units` table then fails (weak yard wifi) and only a console.error records
 * it, a later full re-pull (tab backgrounded / reconnect / next login) adopts
 * the cloud's still-OLD slot and the car silently slides back to it — while
 * the history line already written keeps claiming the move succeeded,
 * forever. Re-stamping the pending slot here is what stops that regression.
 */
export function attachPendingPlacement(
  pending: Record<string, { vin: string; block?: string; row?: number; slot?: number }>, u: Unit,
): Unit {
  const p = pending[u.vin]
  return p ? { ...u, block: p.block, row: p.row, slot: p.slot } : u
}

/**
 * ตำแหน่งที่ "คนยิงทีหลัง" ชนะ — ไม่ใช่ตำแหน่งที่ฐานข้อมูลรับทีหลัง
 *
 * ทุกการวางรถประทับ parkedAt ด้วยนาฬิกาของเครื่องที่ยิง การยิงรัวหลายคัน (หรือ
 * 2 เครื่อง) ทำให้ชุดเขียนหลายชุดวิ่งขึ้นคลาวด์พร้อมกัน และชุดเก่าที่มาถึงทีหลัง
 * ได้ updated_at ใหม่กว่า — realtime/การดึงซ้ำจึงส่ง "ตำแหน่งเก่า" กลับมาทับ
 * ตำแหน่งที่คนเพิ่งยิง (ตำแหน่งเปลี่ยนเอง/หายเองใน 2-3 วินาที) กฎนี้: ถ้าเครื่องนี้มี
 * ตำแหน่งที่ยิงใหม่กว่า (ภายในไม่กี่นาทีนี้) และสำเนาที่มาถึงยังมีตำแหน่ง แต่
 * ประทับเวลาเก่ากว่า → เก็บตำแหน่งของเรา รับส่วนอื่นของสำเนาตามปกติ
 * สำเนาที่ "ไม่มีตำแหน่ง" (Gate-out / ย้ายยาร์ด / รีเซ็ต) รับเสมอ — นั่นคือรถออกจริง
 * ยกเว้น EXPECTED ของยาร์ดเดียวกัน: คือสำเนาก่อน Gate-in ที่ดึงมาก่อนเราจอด (ไม่มีทางปกติไหนเขียน
 * รถที่จอดแล้วกลับเป็น EXPECTED ที่ยาร์ดเดิม — ตัวกันในฐานข้อมูลก็ปฏิเสธ) 31 ต.ค. ช่วง "Loading 99%"
 * หน้าที่ดึงค้างมาถึงหลัง Gate-in แล้วลบช่อง WCL ในเครื่อง → Gate-in คันถัดไปได้ช่องเดิมซ้ำ (WCL ซ้อน 6 ช่อง)
 */
const PLACEMENT_PROTECT_MS = 10 * 60_000
export function keepNewerPlacement(local: Unit | undefined, incoming: Unit): Unit {
  if (local?.block && local.parkedAt && !incoming.block && incoming.status === 'EXPECTED' && local.status === 'PARKED'
    && incoming.site === local.site && Date.now() - local.parkedAt <= PLACEMENT_PROTECT_MS) {
    return { ...incoming, block: local.block, row: local.row, slot: local.slot, parkedAt: local.parkedAt, status: local.status,
      gateInAt: local.gateInAt ?? incoming.gateInAt, gateInBy: local.gateInBy ?? incoming.gateInBy, inspected: local.inspected || incoming.inspected }
  }
  if (!local?.block || !local.parkedAt || !incoming.block) return incoming
  if (Date.now() - local.parkedAt > PLACEMENT_PROTECT_MS) return incoming
  if ((incoming.parkedAt ?? 0) >= local.parkedAt) return incoming
  if (incoming.block === local.block && incoming.row === local.row && incoming.slot === local.slot) return incoming
  return { ...incoming, block: local.block, row: local.row, slot: local.slot, parkedAt: local.parkedAt, status: local.status }
}

/**
 * คิวเขียนตำแหน่ง — ทีละชุด ตามลำดับที่คนยิง และส่งเฉพาะ "ความตั้งใจล่าสุด" ของแต่ละคัน
 *
 * ยิงตามแถวสร้างเลนใหม่ทั้งเลนทุกครั้งที่ยิง ชุดเขียนของคันที่ 3, 4, 5 เคยวิ่งขึ้น
 * คลาวด์พร้อมกัน แต่ละชุดมี retry ของตัวเอง ลำดับที่ถึงฐานข้อมูลจึงไม่ใช่ลำดับที่ส่ง
 * ชุดเก่าที่ถึงทีหลังทับชุดใหม่ → 2 คันในช่องเดียว + ช่องว่าง (ยิง 5 เห็น 4)
 * คิวนี้ให้ชุดถัดไปรอชุดก่อนเสร็จ และถ้าคันไหนมีคำสั่งใหม่กว่ารออยู่แล้ว ชุดเก่า
 * ข้ามคันนั้นไปเลย (ชุดใหม่พาตำแหน่งล่าสุดขึ้นไปเอง) หน้าจอยังตอบทันทีเหมือนเดิม
 */
let placementChain: Promise<void> = Promise.resolve()
let placementSeq = 0
/** vin → คำสั่งวางล่าสุด (seq) และเป็นแบบ compare-and-set ไหม (guarded = ขึ้นกับว่าคำสั่งก่อนหน้าถึงคลาวด์แล้ว) */
const placementIntent = new Map<string, { seq: number; guarded: boolean }>()
function enqueuePlacementWrite(job: () => Promise<void>): void {
  placementChain = placementChain.then(job).catch((e) => console.error('[yard] placement write', e))
}

/**
 * รถที่เครื่องนี้ยังไม่มีในเครื่อง (เพิ่งเปิดแอป ข้อมูลรถยังโหลดไม่ครบ) → ดึงจากคลาวด์ (ยาร์ดที่เลือกอยู่) ใส่ store แล้วคืน VIN ที่ได้
 * markDeparted / moveUnitsToSite เดิมข้ามรถที่ไม่อยู่ในเครื่องไปเงียบ ๆ — Gate-out ข้ามยาร์ดจึงไม่ปิดแถวยาร์ดต้นทาง
 * รถที่ออกไปแล้วค้างบนผังเป็นรถผี (NYB2 → 3D THUNGKRAT 9 คัน 19 ต.ค. 13:32–13:40 เครื่องที่เพิ่งเปิดหลังพักเที่ยง)
 */
async function loadMissingUnits(
  get: () => { units: Record<string, Unit> },
  set: (fn: (s: { units: Record<string, Unit> }) => { units: Record<string, Unit> }) => void,
  vins: string[],
): Promise<string[]> {
  const missing = vins.filter((v) => !get().units[v])
  if (!missing.length || !db.isConfigured()) return []
  const got = await db.fetchUnitsByVins(missing).catch((e) => { console.error('[yard] loadMissingUnits', e); return [] as Unit[] })
  if (!got.length) return []
  set((s) => {
    const units = { ...s.units }
    for (const u of got) if (!units[u.vin]) units[u.vin] = u
    return { units }
  })
  return got.map((u) => u.vin)
}

/** เขียน "รถออกแล้ว" ขึ้นคลาวด์ไม่สำเร็จ → ลองใหม่ (หน่วงเพิ่มขึ้น สูงสุด 5 ครั้ง) — เดิม markDeparted ใช้ upsertUnits ที่ไม่เคย reject
 *  เขียนพลาดเงียบ ๆ: คลาวด์ยังถือช่องจอดของรถที่ออกไปแล้ว (รถผีกินช่อง) และตัวกวางานรอบถัดไปก็ไม่เห็นเพราะสำเนาในเครื่องถูกล้างไปแล้ว
 *  ลองใหม่เฉพาะรถที่ยังเป็น DEPARTED ไม่มีช่องในเครื่อง (ถ้าเพิ่งถูกวางใหม่ ไม่ทับ) */
function retryDepartedWrite(get: () => { units: Record<string, Unit> }, vins: string[], attempt = 1) {
  if (attempt > 5) return
  setTimeout(async () => {
    const live = vins.map((v) => get().units[v]).filter((u): u is Unit => !!u && u.status === 'DEPARTED' && !u.block)
    if (!live.length) return
    try { await db.upsertUnitsStrict(live) } catch (e) { console.error('[db] departed retry', attempt, e); retryDepartedWrite(get, vins, attempt + 1) }
  }, Math.min(15_000 * 1.5 ** (attempt - 1), 60_000))
}

/** เขียน Gate-in ขึ้นคลาวด์ไม่สำเร็จ → ลองใหม่ (หน่วงเพิ่มขึ้น สูงสุด 10 ครั้ง ~8 นาที) — เดิม gateIn เขียนครั้งเดียวแล้วเงียบ
 *  29 ต.ค. เช้า (ฐานข้อมูลช้า) รถ 2 คันยิง Gate-in แล้วแถวรถเป็น In Yard แต่ไม่มีแถวในผังเลย ยิงตำแหน่งไม่ได้ (ไม่มีทะเบียนรถด้วย)
 *  ลองใหม่จากสำเนาในเครื่องปัจจุบัน เฉพาะเมื่อยังเป็น Gate-in ครั้งเดียวกัน (เวลา Gate-in เดิม) — ถูก Gate-in ใหม่/ลบไปแล้ว = หยุด */
function retryGateInWrite(get: () => { units: Record<string, Unit> }, vin: string, gateInAt: number | undefined, attempt = 1) {
  if (attempt > 10) return
  setTimeout(async () => {
    const u = get().units[vin]
    if (!u || u.gateInAt !== gateInAt) return
    try { await db.upsertUnitsStrict([u]) } catch (e) { console.error('[db] gateIn retry', attempt, e); retryGateInWrite(get, vin, gateInAt, attempt + 1) }
  }, Math.min(15_000 * 1.5 ** (attempt - 1), 60_000))
}

let pendingPlacementsFlushing = false
function scheduleFlushPendingPlacements(get: () => { flushPendingPlacements: () => Promise<void>; pendingPlacements: Record<string, unknown> }, delay = 15_000) {
  if (pendingPlacementsTimer) clearTimeout(pendingPlacementsTimer)
  pendingPlacementsTimer = setTimeout(() => {
    pendingPlacementsTimer = null
    get().flushPendingPlacements().finally(() => {
      // still something left (offline / retry failed again) — keep trying
      if (Object.keys(get().pendingPlacements).length) scheduleFlushPendingPlacements(get, Math.min(delay * 1.5, 60_000))
    })
  }, delay)
}

// zustand's persist middleware JSON.stringifies + writes the ENTIRE persisted
// slice to localStorage synchronously on every single `set()` call. This store's
// slice includes `units` (all damages across the yard, several MB) — so typing
// one character anywhere that dispatches a `set()` (e.g. the block-name field in
// Yard Plan) froze the main thread for the full serialize+write before the next
// keystroke could register. Deferring the actual stringify+write to a short idle
// window collapses a burst of keystrokes into one write, without changing what
// ends up persisted (a `beforeunload` flush covers refresh/close right after typing).
function debouncedLocalStorage<S>(delay = 500): PersistStorage<S> {
  let timer: ReturnType<typeof setTimeout> | null = null
  let pendingName: string | null = null
  let pendingValue: StorageValue<S> | null = null
  const flush = () => {
    if (timer) { clearTimeout(timer); timer = null }
    if (pendingName !== null) {
      try {
        // Damage photos are multi-hundred-KB base64 strings — persisting them
        // blows past the ~5-10MB localStorage quota, and a QuotaExceededError
        // here silently loses EVERY state change since the last good flush.
        // The cloud owns the photos (damages.photo_url/photo_urls); strip them
        // from the local snapshot and let loadFromSupabase restore them on boot.
        const json = JSON.stringify(pendingValue, (k, v) => (k === 'photo' || k === 'photos' ? undefined : v))
        localStorage.setItem(pendingName, json)
      } catch (e) { console.error('[persist] flush failed', e) }
      pendingName = null; pendingValue = null
    }
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('beforeunload', flush)
    // mobile PWAs are usually discarded WITHOUT beforeunload — pagehide /
    // visibilitychange:hidden are the reliable pair on iOS/Android
    window.addEventListener('pagehide', flush)
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush() })
  }
  return {
    getItem: (name) => {
      const str = localStorage.getItem(name)
      return str ? (JSON.parse(str) as StorageValue<S>) : null
    },
    setItem: (name, value) => {
      pendingName = name; pendingValue = value
      if (timer) clearTimeout(timer)
      timer = setTimeout(flush, delay)
    },
    removeItem: (name) => {
      if (timer) { clearTimeout(timer); timer = null }
      pendingName = null; pendingValue = null
      localStorage.removeItem(name)
    },
  }
}

/** ข้อความผิดพลาดของงานจัดการผู้ใช้ (ฟังก์ชันฝั่งเซิร์ฟเวอร์) */
function userAdminError(e: unknown, fallback: string): string {
  const msg = String((e as { message?: string })?.message ?? '')
  if (msg.includes('SJWD_NOT_ADMIN')) return 'สิทธิ์หมดอายุ — กรุณาออกจากระบบแล้วเข้าใหม่ด้วยบัญชี admin'
  if (msg.includes('SJWD_CANNOT_DELETE_SELF')) return 'ลบบัญชีของตัวเองไม่ได้'
  if (msg.includes('SJWD_PASSWORD_REQUIRED')) return 'กรุณาตั้งรหัสผ่าน'
  return fallback
}

export const useYard = create<YardState>()(
  persist(
    (set, get) => ({
      lang: 'en', // default UI language — English (users can switch to TH in the top bar)
      planMode: 'AUTO',
      currentUser: 'สมชาย ป.',
      currentDriver: 'ก้องภพ',
      groupModelsInRow: true,
      laneDepth: 7,
      loggedInUserId: null,
      loginAt: null,
      sessionToken: null,
      // ไม่มีบัญชีเริ่มต้นในโค้ด — รายชื่อมาจากคลาวด์ (เดิมฝัง admin/admin และอัปโหลดขึ้นเองเมื่อคลาวด์ว่าง)
      appUsers: [],
      view: 'dashboard',
      unitPreset: null,
      unitVinFilter: null,

      sites: [
        { id: 'a5', name: 'A5', createdAt: 0 },
        { id: 'c0', name: 'C0', createdAt: 0 },
        { id: 'a1', name: 'A1', createdAt: 0 },
        { id: 'sjwd-rayong', name: 'sjwd rayong', createdAt: 0 },
      ],
      currentSite: null,
      siteModalOpen: false,
      pendingSiteCleanup: [],

      units: {},
      trailers: [],
      models: MODELS,
      blocksBySite: { _global: BLOCKS },
      policies: DEFAULT_POLICIES,
      trips: [],

      toasts: [],
      focus: null,

      setFocus: (focus) => set({ focus }),
      setLang: (lang) => set({ lang }),
      // changing view clears any dashboard quick-filter; the dashboard re-sets it
      // right after navigating (StrictMode-safe — no mount-effect consumption).
      setView: (view) => set({ view, unitPreset: null, unitVinFilter: null }),
      // ── drill-down = "show me EXACTLY these cars" ────────────────────────
      // The Unit List keeps its filter state (tab / search / grouping box /
      // per-column pickers) in a PERSISTED store, so whatever the operator
      // last used is still armed when a dashboard card sends them over — and
      // it ANDs with the drill-down. A stale "Car Status = In Yard" column
      // filter therefore made "Pre Gate-in 302" open an EMPTY table (the In
      // Yard card looked fine only because that leftover filter agreed with
      // it). A left-over Grouping/Mylist tab hid the result the same way.
      // Clearing here covers every drill-down source at once (KPI cards,
      // Summary + Vin-Of-Status pivot cells, PM-plan VIN sets).
      setUnitPreset: (unitPreset) => {
        if (unitPreset) { revealUnitList(); set({ unitVinFilter: null }) }
        set({ unitPreset })
      },
      setUnitVinFilter: (unitVinFilter) => {
        if (unitVinFilter) { revealUnitList(); set({ unitPreset: null }) }
        set({ unitVinFilter })
      },
      setPlanMode: (planMode) => set({ planMode }),
      setUser: (currentUser) => set({ currentUser }),
      setDriver: (currentDriver) => set({ currentDriver }),
      // จัดการผู้ใช้ผ่านฟังก์ชันที่เซิร์ฟเวอร์ตรวจว่าเป็น admin (โทเค็นจากการล็อกอิน) — ส่งรหัสผ่านจริง เซิร์ฟเวอร์ hash เอง
      addAppUser: (name, role, username, password) => {
        const token = get().sessionToken
        const base = { name: name.trim(), role, active: true, username: username.trim() }
        if (!db.isConfigured()) {
          const user: AppUser = { id: `u${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`, ...base, password }
          set(s => ({ appUsers: [...s.appUsers, user] }))
          return
        }
        db.adminSaveUser(token ?? '', base, password).then(
          (id) => set(s => ({ appUsers: [...s.appUsers.filter(u => u.id !== id), { id, ...base }] })),
          (e) => { console.error('[db] addAppUser', e); get().toast('err', userAdminError(e, `สร้างผู้ใช้ "${base.name}" ไม่สำเร็จ`)) },
        )
      },
      updateAppUser: (id, patch) => {
        const cur = get().appUsers.find(u => u.id === id)
        if (!cur) return
        const { password, ...fields } = patch
        const next = { ...cur, ...fields }
        if (!db.isConfigured()) {
          set(s => ({ appUsers: s.appUsers.map(u => u.id === id ? { ...next, ...(password ? { password } : {}) } : u) }))
          return
        }
        db.adminSaveUser(get().sessionToken ?? '', { id, name: next.name, role: next.role, username: next.username, active: next.active }, password).then(
          () => set(s => ({ appUsers: s.appUsers.map(u => u.id === id ? { ...u, ...fields } : u) })),
          (e) => { console.error('[db] updateAppUser', e); get().toast('err', userAdminError(e, `บันทึกการแก้ไขผู้ใช้ "${cur.name}" ไม่สำเร็จ`)) },
        )
      },
      removeAppUser: (id) => {
        if (!db.isConfigured()) { set(s => ({ appUsers: s.appUsers.filter(u => u.id !== id) })); return }
        db.adminDeleteUser(get().sessionToken ?? '', id).then(
          () => set(s => ({ appUsers: s.appUsers.filter(u => u.id !== id) })),
          (e) => { console.error('[db] removeAppUser', e); get().toast('err', userAdminError(e, 'ลบผู้ใช้ไม่สำเร็จ')) },
        )
      },
      // รายชื่อผู้ใช้จากคลาวด์คือตัวจริง (ไม่มีรหัสผ่าน) — ไม่อัปโหลดรายชื่อจากเครื่องขึ้นไปอีก
      // (เดิมคลาวด์ว่าง = อัปโหลดรายชื่อในเครื่อง รวมบัญชีเริ่มต้น admin/admin)
      loadAppUsersFromCloud: async () => {
        if (!db.isConfigured()) return
        const cloud = await db.fetchAppUsers()
        if (cloud === null) return // fetch failed (offline) — keep the local roster untouched
        set({ appUsers: cloud })
        // fail-closed: if the signed-in account was deleted or deactivated,
        // end this session instead of leaving it running (or worse, letting a
        // null role fall through to the full admin shell).
        const uid = get().loggedInUserId
        if (uid) {
          const me = cloud.find((u) => u.id === uid)
          if (!me || !me.active) {
            get().logout()
            get().toast('info', 'บัญชีนี้ถูกปิดการใช้งานหรือถูกลบ — กรุณาติดต่อแอดมิน')
          }
        }
      },
      login: async (username, password) => {
        const s = get()
        let user: AppUser | undefined
        let token: string | null = null
        if (db.isConfigured()) {
          // ตรวจรหัสผ่านที่เซิร์ฟเวอร์ (sjwd_login) — เบราว์เซอร์ไม่ได้ถือรหัสผ่าน/hash ของใครอีก
          let res: Awaited<ReturnType<typeof db.loginWithPassword>>
          try { res = await db.loginWithPassword(username.trim(), password) }
          catch (e) {
            console.error('[db] login', e)
            get().toast('err', 'เชื่อมต่อระบบไม่ได้ — ตรวจสัญญาณอินเทอร์เน็ตแล้วลองใหม่')
            return false
          }
          if (!res) return false
          user = res.user; token = res.token
          set((st) => ({ appUsers: [...st.appUsers.filter((u) => u.id !== res!.user.id), res!.user] }))
        } else {
          // โหมดออฟไลน์ (ไม่ได้ตั้งค่าคลาวด์ — เดโม/พัฒนา) ตรวจกับรายชื่อในเครื่อง
          const norm = (v: string) => v.trim().toLowerCase()
          user = s.appUsers.find(u => norm(u.username) === norm(username) && u.active)
          if (!user || !user.password || !(await verifyPassword(password, user.password))) return false
        }
        // every login: stamp the session day (auto-logout on day change) and
        // clear the site so the operator must pick their yard again — prevents
        // recording work into another site left selected by the previous shift
        set({
          loggedInUserId: user.id, currentUser: user.name, loginAt: Date.now(), sessionToken: token,
          currentSite: null, siteModalOpen: true,
          view: user.role === 'admin' ? s.view : 'yardops',
        })
        return true
      },
      logout: () => {
        const token = get().sessionToken
        if (token) db.logoutSession(token).catch(() => {})
        set({ loggedInUserId: null, loginAt: null, sessionToken: null, currentSite: null, siteModalOpen: false })
      },
      setGroupModels: (groupModelsInRow) => set({ groupModelsInRow }),
      setLaneDepth: (n) => {
        const laneDepth = Math.max(1, Math.min(MAX_LANE_DEPTH, Math.round(n || 0)))
        set({ laneDepth })
        // lane depth is shared across every device/yard — persist to the cloud
        // and broadcast so open phones/tablets reload it right away.
        db.saveAppConfig('lane_depth', { laneDepth }).catch((e) => console.error('[db] saveLaneDepth', e))
        sendSync('policies', {})
      },

      // ── sites ──────────────────────────────────────────────────────────────
      addSite: (name, code) => {
        const s = get()
        const trimmed = name.trim()
        if (!trimmed) return
        if (s.sites.some((x) => x.name.toLowerCase() === trimmed.toLowerCase())) return
        const site: Site = {
          id: `site-${++tid}-${trimmed.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
          name: trimmed, code: code?.trim() || undefined, createdAt: Date.now(), custom: true,
        }
        set({ sites: [...s.sites, site] })
        db.upsertSites([site]).catch((e) => console.error('[db] addSite', e))
      },
      updateSite: (id, patch) => {
        const s = get()
        const name = patch.name?.trim()
        if (patch.name !== undefined && !name) return
        if (name && s.sites.some((x) => x.id !== id && x.name.toLowerCase() === name.toLowerCase())) return
        const sites = s.sites.map((x) =>
          x.id === id
            ? { ...x, ...(name ? { name } : {}), ...(patch.code !== undefined ? { code: patch.code.trim() || undefined } : {}) }
            : x,
        )
        set({ sites })
        const updated = sites.find((x) => x.id === id)
        if (updated) db.upsertSites([updated]).catch((e) => console.error('[db] updateSite', e))
      },
      removeSite: (id) => {
        set((s) => ({
          sites: s.sites.filter((x) => x.id !== id),
          currentSite: s.currentSite === id ? null : s.currentSite,
        }))
        db.deleteSite(id).catch((e) => console.error('[db] removeSite', e))
      },
      setCurrentSite: (id) => {
        // โหมด yard_units: รถ VIN เดียวกันอยู่ได้หลายยาร์ด (คนละแถว) แต่ในเครื่องคีย์ด้วย VIN อย่างเดียว — ทิ้งรถของยาร์ดอื่นก่อนโหลดยาร์ดใหม่
        // ไม่งั้นตำแหน่งสดของยาร์ดเก่าอาจถูกเก็บไว้ทับรถคันเดียวกันของยาร์ดใหม่ (keepNewerPlacement)
        if (db.getUnitsMode() === 'yard_units' && get().currentSite !== id) {
          set((s) => ({ units: Object.fromEntries(Object.entries(s.units).filter(([, u]) => !u.site || u.site === id)) }))
        }
        set({ currentSite: id, siteModalOpen: false })
        // units/trailers are loaded per-site → fetch the newly selected yard
        get().loadFromSupabase().catch((e) => console.error('[db] setCurrentSite load', e))
        // …and this yard's tracking rows, server-side filtered, with progress —
        // the screen waits on them (SiteLoadGate) instead of showing a partial
        // count from the cache. Lazy import: useTracking imports this store.
        import('./useTracking')
          .then((m) => m.useTracking.getState().loadSiteRows(id))
          .catch((e) => console.error('[db] setCurrentSite rows', e))
      },
      openSiteModal: () => set({ siteModalOpen: true }),
      closeSiteModal: () => set({ siteModalOpen: false }),

      toast: (kind, msg, ms = 3200) => {
        const id = ++tid
        set((s) => ({ toasts: [...s.toasts, { id, kind, msg }] }))
        setTimeout(() => get().dismissToast(id), ms)
      },
      dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),

      // ── data ops ────────────────────────────────────────────────────────────

      importUnits: (rows) => {
        const units = { ...get().units }
        const trailers = [...get().trailers]
        const trailerNos = new Set(trailers.map((t) => t.no))
        const siteId = get().currentSite
        let added = 0
        let updated = 0
        const changedUnits: Unit[] = []
        // รถที่มีอยู่แล้ว (และมียาร์ดแล้ว) → ส่งแค่ข้อมูลรถจากไฟล์ ห้ามส่งสถานะจากสำเนาในเครื่องทับคลาวด์
        const catalogOnly: db.CatalogPatch[] = []
        const newTrailers: Trailer[] = []
        for (const r of rows) {
          if (!r.vin) continue
          const m = matchModel(r.model || '')
          const existed = units[r.vin]
          const u: Unit = existed
            ? { ...existed }
            : { vin: r.vin, model: m.id, modelName: m.name, color: r.color || '—', category: 'EXPORT', status: 'EXPECTED', trailer: r.trailer ?? 0, damages: [], importedAt: Date.now() }
          u.model = m.id
          u.modelName = m.name
          if (r.color) { u.color = r.color; u.colorHex = paintHex(r.color) }
          if (r.variant) u.variant = r.variant
          if (r.lot) u.lot = r.lot
          if (r.trailer) u.trailer = r.trailer
          const siteWasSet = !!u.site
          if (siteId && !u.site) u.site = siteId
          units[r.vin] = u
          // ส่งเฉพาะช่องที่ไฟล์/ตัวซ่อมให้มาจริง — ล็อต/เทรลเลอร์ที่ไม่ได้ระบุไม่ถูกเขียนทับด้วยสำเนาในเครื่อง
          const fields: db.CatalogPatch['fields'] = { model: u.model, model_name: u.modelName }
          if (r.color) { fields.color = u.color; fields.color_hex = u.colorHex ?? null }
          if (r.variant) fields.variant = u.variant ?? null
          if (r.lot) fields.lot = u.lot ?? null
          if (r.trailer) fields.trailer = u.trailer
          if (!siteWasSet && u.site) fields.site_id = u.site
          catalogOnly.push({ vin: u.vin, site: u.site, fields })
          // รถใหม่ (หรือยังไม่มียาร์ด): สร้างแถว "ถ้ายังไม่มี" เท่านั้น — ไม่ทับ gateIn ที่ยิงตามมาติด ๆ (ดู db.insertUnitsIfAbsent)
          if (!(existed && siteWasSet)) changedUnits.push(u)
          existed ? updated++ : added++
          if (r.trailer && !trailerNos.has(r.trailer)) {
            trailerNos.add(r.trailer)
            const t: Trailer = { no: r.trailer, arrived: false }
            trailers.push(t)
            newTrailers.push(t)
          }
        }
        trailers.sort((a, b) => a.no - b.no)
        set({ units, trailers })
        // sync to Supabase — WITHOUT the placement columns. This runs on every
        // file import AND on App.tsx's minute-by-minute model heal, from this
        // device's copy of the yard. That copy goes stale the moment another
        // phone re-locates a car, so writing block/row/slot here pushed the OLD
        // position back over the new one — the "ops ตั้ง R7 แล้วรถไปโผล่ R9"
        // report. Model/colour/lot are what this call owns; position is not.
        // สถานะก็เช่นกัน: สำเนาในเครื่องที่ค้างเคยเขียนรถที่ออกไปแล้วกลับเป็น EXPECTED — รถที่มีอยู่แล้วส่งแค่รุ่น/สี/ล็อต/เทรลเลอร์
        // ลำดับ: สร้างแถวก่อน แล้วค่อยแก้รุ่น/สี (UPDATE ต้องมีแถวให้แก้) — ทั้งสองไม่ส่งสถานะ/เวลา Gate-in/ตำแหน่ง
        db.insertUnitsIfAbsent(changedUnits)
          .then(() => db.patchUnitsCatalog(catalogOnly))
          .catch((e) => console.error('[db] importUnits', e))
        if (siteId && newTrailers.length) {
          Promise.all(newTrailers.map((t) => db.upsertTrailer(siteId, t)))
            .then(() => sendSync('trailers', { siteId }))
            .catch((e) => console.error('[db] importTrailers', e))
        }
        return { added, updated }
      },

      loadSample: () => {
        const { units, trailers } = generateSample()
        const siteIds = get().sites.map((s) => s.id)
        if (siteIds.length) Object.values(units).forEach((u, i) => { u.site = siteIds[i % siteIds.length] })
        const trips = seedTrips(units)
        const bySite: Record<string, Block[]> = { _global: BLOCKS }
        for (const id of siteIds) bySite[id] = BLOCKS
        set({ units, trailers, trips, policies: DEFAULT_POLICIES, blocksBySite: bySite, models: MODELS })
      },

      clearAll: () => {
        // scoped to the ACTIVE yard only — the old global delete wiped every
        // site's units/damages (~15k rows) from one yard's "clear data" button.
        const sid = get().currentSite
        if (!sid) return
        set((s) => {
          const units: Record<string, Unit> = {}
          for (const [vin, u] of Object.entries(s.units)) if (u.site && u.site !== sid) units[vin] = u
          return { units, trailers: [], trips: [] }
        })
        // damages + trips cascade automatically (FK on delete cascade)
        db.deleteUnitsForSite(sid).catch((e) => console.error('[db] clearAll units', e))
        db.deleteTrailersForSite(sid).catch((e) => console.error('[db] clearAll trailers', e))
      },

      removeUnit: (vin) => {
        const before = get().units
        if (!before[vin]) return
        const units = { ...before }
        delete units[vin]
        // the lane keeps its hole — no other car may be moved by this
        set((s) => ({ units, trips: s.trips.filter((t) => t.vin !== vin) }))
        db.deleteUnit(vin).catch((e) => console.error('[db] removeUnit', e))
      },

      markDeparted: (vin) => {
        // Nothing ever set DEPARTED before, so a gated-out car kept PARKED with
        // its block/row/slot — the engine counted the slot occupied forever and
        // after enough gate-outs the auto-plan reported a full yard.
        const before = get().units
        const u = before[vin]
        if (!u) {
          // ไม่มีในเครื่อง: อาจเป็นรถที่ไม่มีแถวตำแหน่งจริง หรือเครื่องยังโหลดไม่ถึง → ถามคลาวด์ก่อน เจอแล้วทำต่อ (ดู loadMissingUnits)
          void loadMissingUnits(get, set, [vin]).then((found) => { if (found.includes(vin)) get().markDeparted(vin) })
          return
        }
        const units = { ...before }
        units[vin] = { ...u, status: 'DEPARTED', block: undefined, row: undefined, slot: undefined }
        // the car that leaves frees ONLY its own place — every other car in the
        // lane stays exactly where the yard put it
        // และทิ้งตำแหน่งที่ค้างรอส่งของคันนี้ด้วย — ไม่งั้น attachPendingPlacement/flushPendingPlacements ใส่ช่องเก่ากลับให้รถที่ออกไปแล้ว
        // (รถ gate-out ได้ช่องคืนมา กิน/ชนช่องของรถคันอื่น และตัวกวางานจับว่า "รถออกแล้วแต่มีช่อง" วนซ้ำ)
        set((s) => {
          if (!s.pendingPlacements[vin]) return { units }
          const pendingPlacements = { ...s.pendingPlacements }; delete pendingPlacements[vin]
          return { units, pendingPlacements }
        })
        db.upsertUnitsStrict([units[vin]]).catch((e) => { console.error('[db] markDeparted', e); retryDepartedWrite(get, [vin]) })
      },

      markDepartedMany: (vins) => {
        const before = get().units
        const absent = vins.filter((v) => !before[v])
        if (absent.length) void loadMissingUnits(get, set, absent).then((found) => { if (found.length) get().markDepartedMany(found) })
        const units = { ...before }
        const cleared: Unit[] = []
        for (const vin of vins) {
          const u = units[vin]
          if (!u) continue // sheet-only car (no yard unit) — nothing to release
          const updated: Unit = { ...u, status: 'DEPARTED', block: undefined, row: undefined, slot: undefined }
          units[vin] = updated
          cleared.push(updated)
        }
        if (!cleared.length) return
        set((s) => {
          if (!cleared.some((u) => s.pendingPlacements[u.vin])) return { units }
          const pendingPlacements = { ...s.pendingPlacements }
          for (const u of cleared) delete pendingPlacements[u.vin]
          return { units, pendingPlacements }
        })
        db.upsertUnitsStrict(cleared).catch((e) => { console.error('[db] markDepartedMany', e); retryDepartedWrite(get, cleared.map((u) => u.vin)) })
      },

      markTrailerArrived: (no, arrived = true) => {
        const siteId = get().currentSite
        set((s) => ({
          trailers: s.trailers.map((t) =>
            t.no === no ? { ...t, arrived, arrivedAt: arrived ? Date.now() : undefined } : t,
          ),
        }))
        if (siteId) {
          const trailer = get().trailers.find((t) => t.no === no)
          if (trailer) db.upsertTrailer(siteId, trailer).then(() => sendSync('trailers', { siteId })).catch((e) => console.error('[db] markTrailerArrived', e))
        }
      },

      gateIn: (vin) =>
        set((s) => {
          const u = s.units[vin]
          if (!u) return s
          const now = Date.now()
          // a fresh gate-in auto-parks straight into the universal WCL staging
          // block — Car Status reads "In Yard" immediately, no separate
          // "Gate-in" stage and no Driver hand-off; the real final slot comes
          // later via Re-location. Falls back to the old GATE_IN stage (blank
          // location) only if WCL isn't configured for this site or is full.
          // occupancy must be scoped to THIS site — s.units mixes every site's
          // cars, and another yard's WCL block (same name) would otherwise
          // look occupied by cars that were never anywhere near this one
          const siteUnits = Object.values(s.units).filter((x) => !x.site || x.site === s.currentSite)
          // A car coming back after a gate-out is a FRESH arrival, exactly like
          // one that never left: its unit is DEPARTED (markDeparted freed the
          // slot but kept the record), and only 'EXPECTED' used to earn a
          // staging slot — so a returning car passed the gate on the sheet
          // while its yard record stayed DEPARTED with no place at all. It
          // showed nowhere on the plan and no driver could move it.
          // รถที่ shuttle มาจากยาร์ดอื่น ก็คือ "มาถึงใหม่" เหมือนกัน — ตัวเก็บกวาด
          // ย้ายมันมาเป็น EXPECTED ให้ก็จริง แต่ถ้าเครื่องที่ยิงยังเก็บกวาดไม่ทัน
          // unit จะยังเป็น PARKED ของยาร์ดต้นทางอยู่ ต้องดูที่ "ยาร์ดไม่ตรงกัน"
          // ด้วย ไม่งั้นจะนับเป็นการสแกนซ้ำของรถที่จอดอยู่แล้ว
          const elsewhere = !!s.currentSite && !!u.site && u.site !== s.currentSite
          const returning = u.status === 'DEPARTED' || elsewhere
          const arriving = u.status === 'EXPECTED' || returning
          const slot = arriving ? nextFreeSlotInBlock(WCL_STAGING_BLOCK, curBlocks(s), siteUnits) : null
          const updated: Unit = {
            ...u,
            status: slot ? 'PARKED' : (arriving ? 'GATE_IN' : u.status),
            ...(slot ? { block: slot.block, row: slot.row, slot: slot.slot, parkedAt: now } : {}),
            // ช่องจอดของยาร์ดต้นทางต้องไม่ติดตัวมาด้วย — ไม่งั้นรถจะไปโผล่ในช่อง
            // ที่มีชื่อเดียวกันของลานนี้ ทั้งที่ไม่เคยถูกจัดที่ให้ที่นี่เลย
            ...(elsewhere && !slot ? { block: undefined, row: undefined, slot: undefined, parkedAt: undefined } : {}),
            // the previous stay's driver hand-off must not follow the car back
            // in — it would show as already assigned to someone who is long done
            ...(returning ? { driver: undefined, assignedAt: undefined, drivingStartedAt: undefined } : {}),
            // ผู้ตรวจ + เวลา = "ใครรับรถเข้าลานนี้ เมื่อไหร่" จึงต้องประทับใหม่ทุกครั้ง
            // ที่รถมาถึงจริง ของเดิมประทับเวลาใหม่เฉพาะตอน DEPARTED เท่านั้น รถที่
            // shuttle มาจากยาร์ดอื่น (EXPECTED) จึงแบกเวลาของการ gate-in ที่ลาน
            // ต้นทางติดมาด้วย — การ์ดที่ปลายทางเลยขึ้นวันที่เก่าหลายวัน
            // ส่วนการสแกนซ้ำรถที่จอดอยู่แล้ว ต้องไม่ไปทับของเดิม (ทั้งเวลาและชื่อ)
            gateInAt: arriving ? now : (u.gateInAt ?? now),
            gateInBy: arriving ? s.currentUser : (u.gateInBy ?? s.currentUser),
            inspected: true, site: s.currentSite ?? u.site,
          }
          db.upsertUnit(updated).catch((e) => {
            console.error('[db] gateIn', e)
            get().toast('err', `Gate-in ${vin.slice(-6)} ยังไม่ขึ้นระบบ (สัญญาณไม่ดี?) — กำลังลองใหม่อัตโนมัติ อย่าเพิ่งปิดแอป`)
            retryGateInWrite(get, vin, updated.gateInAt)
          })
          return { units: { ...s.units, [vin]: updated } }
        }),

      setInspected: (vin, v) =>
        set((s) => {
          if (!s.units[vin]) return s
          const updated: Unit = { ...s.units[vin], inspected: v }
          db.upsertUnitKeepPlacement(updated).catch((e) => console.error('[db] setInspected', e))
          return { units: { ...s.units, [vin]: updated } }
        }),

      addDamage: (vin, d) =>
        set((s) => {
          const u = s.units[vin]
          if (!u) return s
          // id must be globally unique — damages.id is the cloud PK across ALL
          // vehicles and devices. The old `d${++tid}` counter reset to 0 on every
          // page load, so a fresh session's first damage collided with an existing
          // cloud row (23505) and the insert failed on every retry.
          const dmg = { id: `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`, at: Date.now(), by: s.currentUser, ...d, photo: d.photo ?? d.photos?.[0] }
          // FK-safe: ensure the parent unit row is in the cloud before the damage.
          // Retries a few times on its own (weak yard wifi/cellular); if it still
          // fails, queue it for flushPendingDamages() to retry later instead of
          // dropping it — otherwise the next full units re-pull (backgrounding
          // the app to take a photo, reconnecting) silently overwrites this
          // local-only defect and it looks like the save never happened.
          db.upsertUnitKeepPlacement(u).then(() => db.insertDamage(vin, dmg)).catch((e) => {
            console.error('[db] addDamage', e)
            get().toast('err', `บันทึก Defect ไว้ในเครื่องนี้ แต่ยังไม่ขึ้น cloud (เน็ตหลุด?) — กำลังลองใหม่อัตโนมัติ — ${vin.slice(-6)}`)
            set((s2) => ({ pendingDamages: { ...s2.pendingDamages, [dmg.id]: { vin, dmg } } }))
            scheduleFlushPendingDamages(get)
          })
          return { units: { ...s.units, [vin]: { ...u, damages: [...u.damages, dmg] } } }
        }),

      pendingDamages: {},
      photoLoad: {},
      loadPhotosFor: async (vin, opts) => {
        if (!db.isConfigured() || !vin) return
        const cur = get().photoLoad[vin]
        const ids = (get().units[vin]?.damages ?? []).map((d) => d.id)
        // 'ok' ครอบเฉพาะ Defect ที่มีอยู่ตอนดึง — Defect ใหม่จากเครื่องอื่น (ถ่ายรูปมา) ที่มา
        // ทางซิงก์แบบไม่มีรูป ต้องดึงอีกรอบ ไม่งั้นรูปไม่ขึ้นจนกว่าจะปิดแอป (22 ต.ค. ไฟท้าย 11:35)
        const covered = cur === 'ok' && ids.every((id) => photoIdsLoaded.get(vin)?.has(id))
        if (!opts?.force && (cur === 'loading' || covered)) {
          // ใช้งานล่าสุด → ไปท้ายคิว (ไม่ถูกปล่อยก่อน)
          const i = photoLru.indexOf(vin); if (i >= 0) { photoLru.splice(i, 1); photoLru.push(vin) }
          return
        }
        set((s) => ({ photoLoad: { ...s.photoLoad, [vin]: 'loading' } }))
        try {
          const photos = await db.fetchDamagePhotosByVins([vin])
          photoIdsLoaded.set(vin, new Set(ids))
          set((s) => {
            const u = s.units[vin]
            const units = u
              ? { ...s.units, [vin]: { ...u, damages: u.damages.map((d) => { const p = photos.get(d.id); return p ? { ...d, ...p } : d }) } }
              : s.units
            return { units, photoLoad: { ...s.photoLoad, [vin]: 'ok' } }
          })
          const i = photoLru.indexOf(vin); if (i >= 0) photoLru.splice(i, 1)
          photoLru.push(vin)
          // ปล่อยรูปของคันที่เก่าสุดเกินโควตา — เฉพาะรูปที่คลาวด์มีอยู่แล้ว (ดึงใหม่ได้)
          while (photoLru.length > PHOTO_LRU_MAX) {
            const old = photoLru.shift()!
            photoIdsLoaded.delete(old)
            set((s) => {
              const u = s.units[old]
              const pendingIds = new Set(Object.values(s.pendingDamages).filter((p) => p.vin === old).map((p) => p.dmg.id))
              const photoLoad = { ...s.photoLoad }; delete photoLoad[old]
              if (!u) return { photoLoad }
              const damages = u.damages.map((d) => (pendingIds.has(d.id) || (!d.photo && !d.photos?.length) ? d : { ...d, photo: undefined, photos: undefined }))
              return { units: { ...s.units, [old]: { ...u, damages } }, photoLoad }
            })
          }
          // Defect ที่มาถึงระหว่างดึง (ไม่อยู่ในชุดที่ดึง) → ดึงต่ออีกรอบ
          if ((get().units[vin]?.damages ?? []).some((d) => !photoIdsLoaded.get(vin)?.has(d.id))) get().loadPhotosFor(vin).catch(() => {})
        } catch (e) {
          console.error('[db] loadPhotosFor', vin, e)
          set((s) => ({ photoLoad: { ...s.photoLoad, [vin]: 'err' } }))
        }
      },
      loadPhotosForVins: async (vins) => {
        const out: Record<string, Unit> = {}
        const units = get().units
        for (const v of vins) if (units[v]) out[v] = units[v]
        if (!db.isConfigured() || !vins.length) return out
        const photos = await db.fetchDamagePhotosByVins(vins)
        for (const v of Object.keys(out)) {
          const u = out[v]
          out[v] = { ...u, damages: u.damages.map((d) => { const p = photos.get(d.id); return p && !(d.photo || d.photos?.length) ? { ...d, ...p } : d }) }
        }
        return out
      },
      flushPendingDamages: async () => {
        if (pendingDamagesFlushing) return
        const pending = get().pendingDamages
        const entries = Object.entries(pending)
        if (!entries.length) return
        pendingDamagesFlushing = true
        try {
          const done: string[] = []
          for (const [id, { vin, dmg }] of entries) {
            const u = get().units[vin]
            // NOTE: a damage missing from the LOCAL unit proves nothing — a
            // cloud merge may have overwritten the unit while this entry was
            // still queued. Reading that absence as "already landed" (the old
            // logic) silently dropped the queue entry, and the defect — photos
            // and all — was gone everywhere. The queue itself is the truth:
            // push until the CLOUD write succeeds (insertDamage treats a
            // duplicate id as success, so a landed-but-unconfirmed write from
            // an earlier round converges instead of erroring forever).
            try {
              // FK-safe: parent unit row first. A car merged away locally can
              // still exist in the cloud — then the insert rides on that row.
              if (u) await db.upsertUnitKeepPlacement(u)
              await db.insertDamage(vin, dmg)
              done.push(id)
              // it is in the cloud now — if a merge stripped it from the local
              // copy meanwhile, put it back so the screen agrees again
              set((s) => {
                const cu = s.units[vin]
                if (!cu || cu.damages.some((x) => x.id === id)) return s
                return { units: { ...s.units, [vin]: { ...cu, damages: [...cu.damages, dmg] } } }
              })
            } catch (e) {
              // no local unit AND the cloud insert failed → the car is gone
              // everywhere (deleted / never registered); the defect has no home
              if (!u) { done.push(id); continue }
              console.error('[db] flushPendingDamages', vin, e)
            }
          }
          if (done.length) {
            set((s) => {
              const next = { ...s.pendingDamages }
              for (const id of done) delete next[id]
              return { pendingDamages: next }
            })
          }
        } finally { pendingDamagesFlushing = false }
      },

      pendingPlacements: {},
      flushPendingPlacements: async () => {
        if (pendingPlacementsFlushing) return
        const pending = get().pendingPlacements
        const entries = Object.entries(pending)
        if (!entries.length) return
        pendingPlacementsFlushing = true
        try {
          const done: [string, typeof entries[number][1]][] = []
          for (const [vin, p] of entries) {
            const u = get().units[vin]
            if (!u) { done.push([vin, p]); continue } // car gone locally — nothing left to place
            if (u.status === 'DEPARTED') { done.push([vin, p]); continue } // รถออกไปแล้ว — ห้ามใส่ช่องกลับให้ (ทิ้งรายการนี้)
            try {
              // Strict, not upsertUnits: bulkUpsert never rejects (a chunk that
              // gives up still "finishes"), so a retry that failed again was
              // dropped from the queue as if it had landed — the cloud kept the
              // old slot and the next refresh slid the car back (ตำแหน่งไม่ตรง
              // กับที่ยิงล่าสุด). A throw here keeps the entry; the scheduler retries.
              await db.upsertUnitsStrict([{ ...u, block: p.block, row: p.row, slot: p.slot }])
              done.push([vin, p])
            } catch (e) { console.error('[db] flushPendingPlacements', vin, e) }
          }
          if (done.length) {
            set((s) => {
              const next = { ...s.pendingPlacements }
              // only the entry we actually wrote — a newer move queued for the
              // same car while this write was in flight must survive
              for (const [vin, p] of done) if (next[vin] === p) delete next[vin]
              return { pendingPlacements: next }
            })
          }
        } finally { pendingPlacementsFlushing = false }
      },

      removeDamage: (vin, id) =>
        set((s) => {
          const u = s.units[vin]
          if (!u) return s
          const gone = u.damages.find((x) => x.id === id)
          // a photo-bearing row's realtime DELETE can arrive key-less, and the
          // old fallback for that case (re-pull the whole site on every device)
          // is exactly the load storm this replaces — name the car instead
          db.deleteDamage(id)
            .then(() => { if (gone && db.damageHasPhotos(gone)) sendSync('dmg', { vins: [vin] }) })
            .catch((e) => console.error('[db] removeDamage', e))
          // permanent audit line in the admin Event tab (survives the delete)
          if (gone) {
            const what = gone.item || gone.note || gone.type || 'Defect'
            logDamageEvent(vin, `ลบ Defect · ${gone.area || '—'} · ${what}`, s.currentUser)
          }
          return { units: { ...s.units, [vin]: { ...u, damages: u.damages.filter((x) => x.id !== id) } } }
        }),

      // Admin-added damage from the Damages tab. Creates a minimal unit if the car
      // doesn't have one yet. source 'manual' → co-inspection re-import never deletes it.
      addManualDamage: (vin, f) => {
        const s = get()
        const now = Date.now()
        const dmg: Damage = {
          id: `man${now.toString(36)}${Math.random().toString(36).slice(2, 8)}`,
          // resolve against the master Part/Defect lists so the admin form stores
          // English in area/item and Thai in areaTh/itemTh — exactly like the
          // Gate-in capture. Without this a Thai pick leaked into the
          // English-only Defect export.
          area: resolvePart(f.position?.trim() ?? '').en || '—',
          areaTh: resolvePart(f.position?.trim() ?? '').th || undefined,
          type: f.defect?.trim() || '—',
          item: resolveDefect(f.defect?.trim() ?? '').en || undefined,
          itemTh: resolveDefect(f.defect?.trim() ?? '').th || undefined,
          severity: f.severity ?? (/heavy/i.test(f.categoryNG ?? '') ? 'major' : 'minor'),
          at: parseDefDate(f.date) ?? now,
          by: s.currentUser,
          source: 'manual',
          note: f.note?.trim() || undefined,
          categoryNG: (f.categoryNG?.trim() as Damage['categoryNG']) || undefined,
          categoryRepair: (f.categoryRepair?.trim() as Damage['categoryRepair']) || undefined,
          incharge: (f.incharge?.trim() as Damage['incharge']) || undefined,
          statusRepair: (f.statusRepair?.trim() as Damage['statusRepair']) || undefined,
          repairDate: parseDefDate(f.repairDate),
          repairHistory: f.statusRepair?.trim() ? [{ status: f.statusRepair.trim(), at: now, by: s.currentUser }] : undefined,
          photos: f.photos?.length ? f.photos : undefined,
          photo: f.photos?.[0],
        }
        const existing = s.units[vin]
        const m = existing ?? {
          vin, model: '', modelName: '', color: '—', trailer: 0,
          status: 'GATE_IN' as const, damages: [], importedAt: now, site: s.currentSite ?? undefined,
        }
        const u: Unit = { ...m, damages: [...m.damages, dmg] }
        set({ units: { ...s.units, [vin]: u } })
        // FK-safe: parent unit first, then the damage
        db.upsertUnitKeepPlacement(u).then(() => db.upsertDamages([{ vin, d: dmg }])).catch((e) => console.error('[db] addManualDamage', e))
      },

      addManualDamageBulk: (vins, f) => {
        const s = get()
        const now = Date.now()
        const units = { ...s.units }
        const changedUnits: Unit[] = []
        const dmgItems: { vin: string; d: Damage }[] = []
        const severity = f.severity ?? (/heavy/i.test(f.categoryNG ?? '') ? 'major' : 'minor')
        const at = parseDefDate(f.date) ?? now
        for (const vin of new Set(vins)) {
          const dmg: Damage = {
            id: `man${now.toString(36)}${Math.random().toString(36).slice(2, 8)}`,
            area: f.position?.trim() || '—',
            type: f.defect?.trim() || '—',
            item: f.defect?.trim() || undefined,
            severity,
            at,
            by: s.currentUser,
            source: f.source ?? 'manual',
            note: f.note?.trim() || undefined,
            categoryNG: (f.categoryNG?.trim() as Damage['categoryNG']) || undefined,
            categoryRepair: (f.categoryRepair?.trim() as Damage['categoryRepair']) || undefined,
            incharge: (f.incharge?.trim() as Damage['incharge']) || undefined,
            statusRepair: (f.statusRepair?.trim() as Damage['statusRepair']) || undefined,
            repairDate: parseDefDate(f.repairDate),
            repairHistory: f.statusRepair?.trim() ? [{ status: f.statusRepair.trim(), at: now, by: s.currentUser }] : undefined,
          }
          const existing = units[vin]
          const m = existing ?? {
            vin, model: '', modelName: '', color: '—', trailer: 0,
            status: 'GATE_IN' as const, damages: [], importedAt: now, site: s.currentSite ?? undefined,
          }
          const u: Unit = { ...m, damages: [...m.damages, dmg] }
          units[vin] = u; changedUnits.push(u); dmgItems.push({ vin, d: dmg })
        }
        if (!changedUnits.length) return 0
        set({ units })
        // FK-safe: parent units first (batch), then the damages (batch)
        db.upsertUnitsKeepPlacement(changedUnits).then(() => db.upsertDamages(dmgItems)).catch((e) => console.error('[db] addManualDamageBulk', e))
        return changedUnits.length
      },

      updateDamage: (vin, id, patch) =>
        set((s) => {
          const u = s.units[vin]
          if (!u) return s
          db.patchDamage(id, patch, vin).catch((e) => console.error('[db] updateDamage', e))
          return { units: { ...s.units, [vin]: { ...u, damages: u.damages.map((x) => x.id === id ? { ...x, ...patch } : x) } } }
        }),

      // Change a defect's Status Repair + append to its history (who / when).
      updateRepairStatus: (vin, id, status) =>
        set((s) => {
          const u = s.units[vin]
          if (!u) return s
          const now = Date.now()
          const by = s.currentUser
          let patched: import('../types').Damage | null = null
          const damages = u.damages.map((d) => {
            if (d.id !== id || d.statusRepair === status) return d
            const repairHistory = [...(d.repairHistory ?? []), { status, from: d.statusRepair, at: now, by }]
            // any status other than "Waiting Repair" resolves the Defect (leaves the
            // repair queue); reopening to Waiting Repair clears the resolve stamp.
            const resolved = status !== 'Waiting Repair'
            const next = {
              ...d,
              statusRepair: status as import('../types').DamageStatusRepair,
              repairHistory,
              ...(resolved
                ? (d.repairDate ? {} : { repairDate: now, repairedBy: by })
                : { repairDate: undefined, repairedBy: undefined }),
            }
            patched = next
            return next
          })
          if (!patched) return s
          const p = patched as import('../types').Damage
          db.patchDamage(id, {
            statusRepair: p.statusRepair, repairHistory: p.repairHistory,
            repairDate: p.repairDate, repairedBy: p.repairedBy,
          }).catch((e) => console.error('[db] updateRepairStatus', e))
          return { units: { ...s.units, [vin]: { ...u, damages } } }
        }),

      applyFileStatus: async (fixes) => {
        const s = get()
        const now = Date.now()
        const by = s.currentUser
        const units = { ...s.units }
        const patches: { id: string; patch: Partial<Damage> }[] = []
        for (const f of fixes) {
          const u = units[f.vin]
          if (!u) continue
          const ids = new Set(f.ids)
          units[f.vin] = {
            ...u,
            damages: u.damages.map((d) => {
              if (!ids.has(d.id)) return d
              // the person who pressed the button is who changed it — the trail says it followed the Co file
              const patch: Partial<Damage> = {
                statusRepair: f.status as Damage['statusRepair'],
                repairDate: f.repairDate ?? now,
                repairedBy: by,
                repairHistory: [...(d.repairHistory ?? []), { status: f.status, from: d.statusRepair, at: now, by: `${by} · ตามไฟล์ Co` }],
              }
              patches.push({ id: d.id, patch })
              return { ...d, ...patch }
            }),
          }
        }
        set({ units })
        for (let i = 0; i < patches.length; i += 8) {
          await Promise.all(patches.slice(i, i + 8).map((p) => db.patchDamage(p.id, p.patch).catch((e) => console.error('[db] applyFileStatus', e))))
        }
        return patches.length
      },

      addFileWounds: async (wounds) => {
        const now = Date.now()
        const items: { vin: string; d: Damage }[] = []
        const byVin = new Map<string, Damage[]>()
        for (const w of wounds) { const l = byVin.get(w.vin); if (l) l.push(...w.records); else byVin.set(w.vin, [...w.records]) }
        for (const [vin, recs] of byVin) {
          const u = get().units[vin]
          if (!u) continue
          const have = new Set(u.damages.map((d) => d.id))
          // a row the import would take for a copy of a wound recorded in the app is not added: the import
          // skips such a row and deletes an earlier copy of it — adding it showed the wound twice, then lost it
          const inAppKeys = new Set(u.damages.filter((d) => !d.source || !FILE_DEFECT_SOURCES.has(d.source)).flatMap(twinKeys))
          // byte-identical file rows share an id: suffixed by order, the way the import does it
          const seen = new Map<string, number>()
          const all: Damage[] = []
          for (const r of recs) {
            if (twinKeys(r).some((k) => inAppKeys.has(k))) continue
            const k = seen.get(r.id) ?? 0
            seen.set(r.id, k + 1)
            all.push({ ...r, id: k ? `${r.id}~${k}` : r.id })
          }
          // one wound on several rows, only the latest closed → the older rows close too (as the import does) —
          // judged over every row of the wound, also the ones the car already has (a retry after a partial write)
          closeByLatestRow(all, now)
          for (const d of all) if (!have.has(d.id)) items.push({ vin, d })
        }
        if (!items.length) return 0
        await db.upsertDamagesStrict(items) // throws → nothing added here (rows of chunks that landed arrive by sync)
        const units = { ...get().units }
        for (const [vin] of byVin) {
          const u = units[vin]
          if (!u) continue
          const have = new Set(u.damages.map((d) => d.id))
          const add = items.filter((i) => i.vin === vin && !have.has(i.d.id)).map((i) => i.d)
          if (add.length) units[vin] = { ...u, damages: [...u.damages, ...add] }
        }
        set({ units })
        return items.length
      },

      suggest: (vin) => {
        const u = get().units[vin]
        if (!u) return null
        return autoAssign(withModelId(u), curBlocks(get()), get().policies, Object.values(get().units), get().groupModelsInRow, get().laneDepth)
      },

      assign: (vin, slot, driver, mode, onSettled) => {
        const s0 = get()
        const u0 = s0.units[vin]
        if (!u0) return false
        // สองคนขับ (หรือ auto-suggest บนสองเครื่อง) อาจได้ช่องเดียวกันถ้าข้อมูล
        // ยังไม่ทันซิงก์ระหว่างกัน — เช็คจากสิ่งที่เครื่องนี้รู้ล่าสุดก่อนเขียน
        // ทับ ไม่ใช่ lock ข้ามเครื่องแบบสมบูรณ์ (ยังมีช่องที่สองเครื่องกดห่างกัน
        // เสี้ยววินาทีจนไม่ทันเห็นกัน) แต่ปิดกรณีปกติที่ข้อมูลตามทันอยู่แล้ว
        const clash = Object.values(s0.units).find((o) =>
          o.vin !== vin && o.site === u0.site && o.block === slot.block && o.row === slot.row && o.slot === slot.slot &&
          (o.status === 'PARKED' || o.status === 'ASSIGNED'))
        if (clash) {
          s0.toast('err', `ช่องนี้มีรถคันอื่นจอดอยู่แล้ว (...${clash.vin.slice(-6)}) — เลือกช่องใหม่`)
          return false
        }
        set((s) => {
          const u = s.units[vin]
          if (!u) return s
          const now = Date.now()
          const updated: Unit = {
            ...u,
            block: slot.block, row: slot.row, slot: slot.slot,
            status: 'ASSIGNED', planMode: mode ?? s.planMode,
            assignedAt: now, drivingStartedAt: now,
            driver: driver || s.currentDriver,
          }
          // เข้าคิวเขียนตำแหน่งเดียวกับ updateLocations/confirmParked (ทีละชุดตามลำดับที่คนยิง): เดิมเขียนเองนอกคิว
          // arriveProc เรียก assign แล้ว confirmParked ต่อกัน → 2 คำขอเต็มแถววิ่งขึ้นคลาวด์พร้อมกัน ถึงสลับลำดับได้
          // (ASSIGNED ทับ PARKED)
          enqueuePlacementWrite(async () => {
            try {
              await db.upsertUnit(updated)
            } catch (e) {
              console.error('[db] assign', e)
              // same gap updateLocations already guards against (see attachPendingPlacement): the slot already shows on
              // screen — if this write never lands, refreshPlacements' next 3-minute pull silently slides the car back to
              // its OLD slot. Queue it so flushPendingPlacements keeps retrying instead of losing the move.
              set((s2) => ({
                pendingPlacements: { ...s2.pendingPlacements, [vin]: { vin, block: slot.block, row: slot.row, slot: slot.slot } },
              }))
              scheduleFlushPendingPlacements(get)
              try { onSettled?.('queued') } catch (e2) { console.error('[assign] onSettled', e2) }
              return
            }
            // this write just landed, so it IS the current truth — drop any stale pendingPlacements[vin] an EARLIER failed
            // move left queued, or flushPendingPlacements' retry would overwrite it back to the stale slot
            if (get().pendingPlacements[vin]) {
              set((s2) => { const next = { ...s2.pendingPlacements }; delete next[vin]; return { pendingPlacements: next } })
            }
            try { onSettled?.('ok') } catch (e) { console.error('[assign] onSettled', e) }
          })
          return { units: { ...s.units, [vin]: updated } }
        })
        return true
      },

      confirmParked: (vin) =>
        set((s) => {
          const u = s.units[vin]
          if (!u || !u.block) return s
          const updated: Unit = { ...u, status: 'PARKED', parkedAt: Date.now() }
          // ผ่านคิวเขียนตำแหน่งเดียวกับ assign (ลำดับ ASSIGNED → PARKED ถูกต้องเสมอ) และถ้าเขียนไม่สำเร็จเข้าคิวรอลองใหม่เหมือน assign
          // — เดิมแค่ log error แล้ว refresh รอบถัดไปดึงสถานะ/ตำแหน่งเก่ากลับ
          enqueuePlacementWrite(async () => {
            try {
              await db.upsertUnit(updated)
            } catch (e) {
              console.error('[db] confirmParked', e)
              set((s2) => ({
                pendingPlacements: { ...s2.pendingPlacements, [vin]: { vin, block: updated.block, row: updated.row, slot: updated.slot } },
              }))
              scheduleFlushPendingPlacements(get)
            }
          })
          return { units: { ...s.units, [vin]: updated } }
        }),

      /** Hand these cars over to another yard: the unit follows its tracking row
       *  to the new site, gives up the slot it held in the old one (it is not
       *  standing in that lane any more — the plan must stop drawing it there),
       *  and goes back to EXPECTED, waiting for the new yard's gate. */
      moveUnitsToSite: (vins, siteId) => {
        const before = get().units
        // รถที่ยังไม่อยู่ในเครื่อง: ดึงจากคลาวด์แล้วย้ายต่อ (ไม่งั้นแถวยาร์ดต้นทางไม่ถูกปิด — ดู loadMissingUnits)
        const absent = vins.filter((v) => !before[v])
        if (absent.length) void loadMissingUnits(get, set, absent).then((found) => { if (found.length) get().moveUnitsToSite(found, siteId) })
        const units = { ...before }
        const changed: Unit[] = []
        // โหมด yard_units: ไม่เปลี่ยนป้ายแถวเดิม — ปิดแถวของยาร์ดต้นทาง (DEPARTED ล้างช่อง ครั้งเดียวแล้วไม่มีใครเขียนอีก)
        // แล้วเปิดแถวใหม่ที่ยาร์ดปลายทาง (EXPECTED) เป็นสองแถวของ (ยาร์ด, VIN) คนละแถว ไม่เขียนทับกัน
        const yardRows = db.getUnitsMode() === 'yard_units'
        const closed: Unit[] = []
        for (const vin of vins) {
          const u = before[vin]
          if (!u || u.site === siteId) continue
          // แยกข้อมูลยาร์ดใครยาร์ดมัน: ทุกอย่างที่ยาร์ดเดิมบันทึกไว้กับคันรถ (เวลา/ผู้ยิง
          // Gate-in, ตรวจรอบเดินแล้ว, ล็อต/หาง, แผนจอด, พิกัดล่าสุด) จบที่ยาร์ดเดิม —
          // ยาร์ดใหม่เริ่มใหม่ทั้งหมด เหลือไว้แค่ตัวรถ (รุ่น สี) และ defect ที่ใช้ร่วมกัน
          const { block, row, slot, assignedAt, drivingStartedAt, parkedAt, driver,
            gateInAt, gateInBy, inspected, planMode, lot, lastPos, ...rest } = u
          void block; void row; void slot; void assignedAt; void drivingStartedAt; void parkedAt; void driver
          void gateInAt; void gateInBy; void inspected; void planMode; void lot; void lastPos
          const next: Unit = { ...rest, site: siteId, status: 'EXPECTED', trailer: 0 }
          if (yardRows) {
            const left: Unit = { ...u, status: 'DEPARTED', block: undefined, row: undefined, slot: undefined, assignedAt: undefined, drivingStartedAt: undefined, driver: undefined }
            if (u.site) closed.push(left)
            // สำเนาในเครื่องตามยาร์ดที่เครื่องนี้ดูอยู่: ดูต้นทางอยู่ = รถออกแล้ว · นอกนั้น = รถของปลายทางที่รอรับ
            units[vin] = u.site && get().currentSite === u.site ? left : next
          } else {
            units[vin] = next
          }
          changed.push(next)
        }
        if (!changed.length) return
        // a parking write still queued for the OLD yard must not land the car
        // back in that lane after it has left (pendingPlacements retry queue)
        set((s) => {
          const pendingPlacements = { ...s.pendingPlacements }
          let dropped = false
          for (const c of changed) if (pendingPlacements[c.vin]) { delete pendingPlacements[c.vin]; dropped = true }
          return dropped ? { units, pendingPlacements } : { units }
        })
        db.upsertUnits(yardRows ? [...closed, ...changed] : changed).catch((e) => console.error('[db] moveUnitsToSite', e))
      },

      resetParking: (vin) => {
        const before = get().units
        const u = before[vin]
        if (!u) return
        const { block, row, slot, assignedAt, drivingStartedAt, parkedAt, ...rest } = u
        const units = { ...before }
        units[vin] = { ...rest, status: 'GATE_IN' }
        set({ units })
        db.upsertUnits([units[vin]]).catch((e) => console.error('[db] resetParking', e))
      },

      // Update Location import: place each car into its lane's block/row at the
      // given slot. Creates a minimal unit for VINs not in the system yet.
      updateLocations: (items, onSettled) => {
        const s = get()
        const units = { ...s.units }
        const changed: Unit[] = []
        const now = Date.now()
        for (const it of items) {
          const existed = units[it.vin]
          const m = matchModel(it.modelName || existed?.modelName || '')
          const base: Unit = existed ?? {
            vin: it.vin, model: m.id, modelName: m.name,
            color: it.color || '—', colorHex: it.color ? paintHex(it.color) : undefined,
            category: 'EXPORT', status: 'PARKED', trailer: 0, damages: [], importedAt: now,
          }
          const u: Unit = {
            ...base,
            ...(existed && !existed.modelName && it.modelName ? { model: m.id, modelName: m.name } : {}),
            block: it.block, row: it.row, slot: it.slot,
            status: 'PARKED', parkedAt: now,
            gateInAt: base.gateInAt ?? it.gateInAt,
            // Blocks are per-yard (blocksBySite) and several yards own a block of the
            // SAME name (e.g. every yard has a "WCL"). Parking a car into the ACTIVE
            // yard's block means it is physically in THAT yard, so re-tag it — keeping
            // `base.site` would file it under the yard it came from and make it surface
            // in that yard's WCL instead of this one's.
            site: s.currentSite ?? base.site ?? undefined,
          }
          units[it.vin] = u
          changed.push(u)
        }
        if (!changed.length) return 0
        // ONLY the cars named in this request move — the lane a car leaves keeps
        // its hole, and no bystander is ever re-numbered behind the user's back
        set({ units })
        const intentional = new Set(changed.map((u) => u.vin))
        const guarded = items.filter((it) => it.from && intentional.has(it.vin))
        const plain = [...intentional].filter((v) => !guarded.some((g) => g.vin === v))
        const results: PlacementResult[] = []
        let open = (plain.length ? 1 : 0) + (guarded.length ? 1 : 0)
        const settle = () => { if (--open === 0) onSettled?.(results) }
        // ลำดับที่คนยิงคือลำดับที่เขียน (ดู enqueuePlacementWrite): คันไหนมีคำสั่งวาง
        // ใหม่กว่าเข้าคิวมาแล้ว ชุดนี้ไม่ต้องเขียนคันนั้น — ชุดใหม่พาตำแหน่งล่าสุดไปเอง
        // ยกเว้นคำสั่งใหม่เป็น compare-and-set: `from` ของมันคือตำแหน่งที่เครื่องนี้คาดว่าชุดนี้จะเขียน (laneFromCloud
        // ใช้ค่าในเครื่องของคันที่ยัง in-flight) — ถ้าชุดนี้ข้าม คลาวด์ยังเป็นตำแหน่งเดิม ชุดใหม่ถูกปฏิเสธ คันเดิมไม่ขยับ
        // แต่ประวัติบอกว่าเลื่อนแล้ว = ช่องซ้อน (ยิงตามแถวรัว ๆ P05 NYB2 17 ต.ค. 11:22) → ต้องเขียนชุดนี้ให้ถึงก่อน
        const seq = ++placementSeq
        const guardedVins = new Set(guarded.map((g) => g.vin))
        for (const v of intentional) placementIntent.set(v, { seq, guarded: guardedVins.has(v) })
        // จนกว่าการเขียนจะถึงคลาวด์ ตำแหน่งใหม่ในเครื่องต้องชนะค่าคลาวด์ตอนแจกคันที่ในเลน (ดู laneCloud inFlight)
        markPlacementInFlight(intentional, seq)
        const superseded = (v: string) => { const i = placementIntent.get(v); return !!i && i.seq !== seq && !i.guarded }
        // คันที่ถูกเลื่อน (guarded) เขียนก่อนคันที่ยิง (plain) — คิวเขียนวิ่งตามลำดับ ถ้าขาดตอนกลางทาง (สัญญาณหลุด/ปิดแอป)
        // จะเหลือ "คันเดิมเลื่อนลงแล้ว คันที่ยิงยังไม่ลง" (ยิงใหม่ได้) แทน "คันที่ยิงลงแล้ว คันเดิมยังอยู่ช่องเดิม" = 2 คันช่องเดียว (D2202 16 ต.ค.)
        // ลำดับคันใน guarded = ลำดับใน items (ยิงตามแถวส่งคันท้ายสุดก่อน ดู planLaneUpdates)
        if (guarded.length) {
          // compare-and-set: a car somebody else moved between our read and this
          // write is left exactly where THEY put it, and the operator is told —
          // silently winning the race is how a car ends up back in a lane it left
          enqueuePlacementWrite(async () => {
            const lost: { vin: string; at: string }[] = []
            const failed: string[] = []
            for (const it of guarded) {
              if (superseded(it.vin)) { results.push({ vin: it.vin, status: 'ok' }); continue }
              const res = await db.updatePlacementIfUnchanged({ vin: it.vin, from: it.from! }, units[it.vin])
                .catch(() => ({ applied: true as const, transportError: true as const }))
              if (res.applied) {
                // "applied" here can mean a genuinely confirmed write OR a
                // request that never reached the cloud at all (transportError)
                // — the latter is exactly the desync that let a car's Location
                // history say "moved" while its slot silently stayed the OLD
                // one after the next full re-pull. Queue it the same way the
                // plain (unguarded) path above does, instead of trusting a
                // write we never actually confirmed.
                if (res.transportError) { failed.push(it.vin); results.push({ vin: it.vin, status: 'queued' }) }
                else {
                  results.push({ vin: it.vin, status: 'ok' })
                  clearPlacementInFlight([it.vin], seq)
                  // genuinely confirmed — drop any stale pendingPlacements an
                  // earlier failed move left queued (see assign() for the scenario)
                  if (get().pendingPlacements[it.vin]) {
                    set((s2) => { const next = { ...s2.pendingPlacements }; delete next[it.vin]; return { pendingPlacements: next } })
                  }
                }
                continue
              }
              clearPlacementInFlight([it.vin], seq) // ไม่ได้ย้าย — ค่าคลาวด์คือความจริง
              lost.push({ vin: it.vin, at: posCode(res.current) || '—' })
              results.push({ vin: it.vin, status: 'lost', current: res.current })
              // adopt what the cloud says rather than keeping our rejected guess
              // — and drop any stale pending entry, so it doesn't later overwrite
              // this just-reconciled truth either
              set((st) => {
                const cur = st.units[it.vin]
                const units2 = cur ? { ...st.units, [it.vin]: { ...cur, ...res.current } } : st.units
                if (!st.pendingPlacements[it.vin]) return { units: units2 }
                const pendingPlacements = { ...st.pendingPlacements }; delete pendingPlacements[it.vin]
                return { units: units2, pendingPlacements }
              })
            }
            if (failed.length) {
              set((s2) => {
                const next = { ...s2.pendingPlacements }
                for (const v of failed) { const u = units[v]; next[v] = { vin: v, block: u.block, row: u.row, slot: u.slot } }
                return { pendingPlacements: next }
              })
              scheduleFlushPendingPlacements(get)
            }
            if (lost.length) {
              get().toast('err', lost.length === 1
                ? `รถ ${lost[0].vin.slice(-6)} เพิ่งถูกย้ายไป ${lost[0].at} โดยเครื่องอื่น — ตำแหน่งนี้ไม่ถูกบันทึก กรุณาสแกนใหม่`
                : `${lost.length} คันเพิ่งถูกย้ายโดยเครื่องอื่น — ไม่ได้บันทึกทับ กรุณาสแกนใหม่`)
            }
            settle()
          })
        }
        if (plain.length) {
          // upsertUnits/bulkUpsert is built for the import progress bar and never
          // rejects — a chunk that exhausts its retries still "finishes" so the
          // bar reaches 100%. That made the .catch() below (and its pendingPlacements
          // retry-queue) unreachable for a position write that genuinely, permanently
          // failed: the write was silently treated as a success while the car's
          // Location-history line (a separate table, written separately) kept the
          // real new spot. upsertUnitsStrict reports failure honestly instead.
          enqueuePlacementWrite(async () => {
            const live = plain.filter((v) => !superseded(v))
            for (const v of plain) if (superseded(v)) results.push({ vin: v, status: 'ok' })
            if (!live.length) { settle(); return }
            try {
              await db.upsertUnitsStrict(live.map((v) => units[v]))
              clearPlacementInFlight(live, seq)
              // landed — drop any STALE pendingPlacements an earlier failed move
              // for one of these vins left queued, or flushPendingPlacements'
              // later retry would overwrite this fresh position with that old
              // one (see assign() for the full scenario this guards against).
              set((s2) => {
                const next = { ...s2.pendingPlacements }
                let changed = false
                for (const v of live) if (next[v]) { delete next[v]; changed = true }
                return changed ? { pendingPlacements: next } : s2
              })
              for (const v of live) results.push({ vin: v, status: 'ok' })
            } catch (e) {
              console.error('[db] updateLocations', e)
              // the optimistic move above already shows on screen, and the caller
              // (e.g. RelocationView) already wrote a Location-history line
              // claiming it succeeded — if this write never lands, a later full
              // units re-pull silently reverts the car back to its OLD slot while
              // the history line stays, permanently contradicting it. Queue it so
              // flushPendingPlacements keeps retrying instead of losing the move.
              set((s2) => {
                const next = { ...s2.pendingPlacements }
                for (const v of live) { const u = units[v]; next[v] = { vin: v, block: u.block, row: u.row, slot: u.slot } }
                return { pendingPlacements: next }
              })
              scheduleFlushPendingPlacements(get)
              for (const v of live) results.push({ vin: v, status: 'queued' })
            }
            settle()
          })
        }
        return changed.length
      },

      setPolicy: (model, patch) => {
        set((s) => ({
          policies: s.policies.some((p) => p.model === model)
            ? s.policies.map((p) => (p.model === model ? { ...p, ...patch } : p))
            : [...s.policies, { model, enabled: true, allowedBlocks: 'ALL', exclusiveRow: false, ...patch }],
        }))
        // parking rules are shared across devices — persist to the cloud AND
        // broadcast so every open phone/tablet applies the new rule immediately
        // (previously rules lived only in the device where they were set).
        const policies = get().policies
        db.saveAppConfig('parking_policies', policies).catch((e) => console.error('[db] savePolicies', e))
        sendSync('policies', { policies })
      },

      loadPolicies: async () => {
        const cloud = await db.fetchAppConfig<ParkingPolicy[]>('parking_policies').catch(() => null)
        if (Array.isArray(cloud) && cloud.length) set({ policies: cloud })
        const depth = await db.fetchAppConfig<{ laneDepth?: number }>('lane_depth').catch(() => null)
        if (depth && typeof depth.laneDepth === 'number') set({ laneDepth: Math.max(1, Math.min(MAX_LANE_DEPTH, depth.laneDepth)) })
      },

      // ── yard layout editor ─────────────────────────────────────────────────
      addBlock: (b) => {
        const s0 = get(); const key = siteKey(s0.currentSite); const cur = s0.blocksBySite[key] ?? []
        const id = b?.id || nextBlockId(cur)
        const blk: Block = {
          id, name: b?.name ?? `Block ${id}`, rows: b?.rows ?? 4, cols: b?.cols ?? 10, zone: b?.zone ?? 'Y',
          x: b?.x ?? 40, y: b?.y ?? 40, w: b?.w ?? 260, h: b?.h ?? 130, rot: b?.rot ?? 0,
          color: b?.color, kind: b?.kind ?? 'park',
        }
        set((s) => ({ blocksBySite: { ...s.blocksBySite, [key]: [...(s.blocksBySite[key] ?? []), blk] } }))
        scheduleBlockSync(get)
        return id
      },
      updateBlock: (id, patch) => {
        set((s) => { const key = siteKey(s.currentSite); const cur = s.blocksBySite[key] ?? []
          return { blocksBySite: { ...s.blocksBySite, [key]: cur.map((b) => (b.id === id ? { ...b, ...patch } : b)) } } })
        scheduleBlockSync(get)
      },
      removeBlock: (id) => {
        set((s) => { const key = siteKey(s.currentSite); const cur = s.blocksBySite[key] ?? []
          return { blocksBySite: { ...s.blocksBySite, [key]: cur.filter((b) => b.id !== id) } } })
        scheduleBlockSync(get)
      },


      // ── gps ──────────────────────────────────────────────────────────────
      startTrip: (vin, driver, from, to) =>
        set((s) => {
          // close any stale open trip at its LAST FIX time, not "now" — a phone
          // that died mid-drive days ago must not record a multi-day duration
          const trips = s.trips.map((t) =>
            t.vin === vin && !t.endedAt ? { ...t, endedAt: t.path[t.path.length - 1]?.t ?? t.startedAt } : t,
          )
          const trip: Trip = { id: `t${++tid}${Date.now()}`, vin, driver, startedAt: Date.now(), from, to, path: [] }
          const u = s.units[vin]
          return {
            trips: [...trips, trip],
            units: u ? { ...s.units, [vin]: { ...u, tripCount: (u.tripCount ?? 0) + 1 } } : s.units,
          }
        }),

      appendGps: (vin, p, sim) =>
        set((s) => {
          let idx = -1
          for (let i = s.trips.length - 1; i >= 0; i--) {
            if (s.trips[i].vin === vin && !s.trips[i].endedAt) { idx = i; break }
          }
          if (idx < 0) return s
          const trip = s.trips[idx]
          const last = trip.path[trip.path.length - 1]
          if (last && haversineM(last, p) < 0.8 && p.t - last.t < 4000) return s
          const path = [...trip.path, p]
          const trips = s.trips.slice()
          // sim flag: fabricated (permission-denied / no-fix fallback) points must
          // not masquerade as a real GPS trace in Tracking / trip playback
          trips[idx] = { ...trip, path, sim: trip.sim || sim || undefined }
          const u = s.units[vin]
          return {
            trips,
            units: u ? { ...s.units, [vin]: { ...u, lastPos: p } } : s.units,
          }
        }),

      endTrip: (vin, to) => {
        let done: Trip | null = null
        set((s) => {
          let idx = -1
          for (let i = s.trips.length - 1; i >= 0; i--) {
            if (s.trips[i].vin === vin && !s.trips[i].endedAt) { idx = i; break }
          }
          if (idx < 0) return s
          const trip = s.trips[idx]
          let dist = 0
          for (let i = 1; i < trip.path.length; i++) dist += haversineM(trip.path[i - 1], trip.path[i])
          const trips = s.trips.slice()
          done = { ...trip, endedAt: Date.now(), distanceM: Math.round(dist), ...(to ? { to } : {}) }
          trips[idx] = done
          return { trips }
        })
        // every other device (the car popup's Driver tab, Tracking) reads the drive from the cloud (01/12)
        const t = done as Trip | null
        if (t) void db.upsertDriverTrip(t, get().units[vin]?.site ?? get().currentSite)
      },

      purgeNonTracking: (realVins) =>
        set((s) => ({
          units: Object.fromEntries(Object.entries(s.units).filter(([vin]) => realVins.has(vin))),
          trailers: [],
          trips: s.trips.filter((tr) => realVins.has(tr.vin)),
        })),

      /**
       * รถซ้อนช่องกัน → เลื่อนเติมให้เต็มในแถวเดิม ห้ามข้ามแถว
       *
       * A square can end up claimed by two cars (two devices handing out the
       * same คันที่ down one lane). The plan draws one car per square, so the
       * other one simply is not on the plan — staff walk to a lane and find a
       * car the system says is somewhere else.
       *
       * The repair is deliberately the narrowest one possible: the car that has
       * stood there longest keeps the square, the others take the free คันที่
       * numbers left in THE SAME ช่อง (block + slot never change), and a car
       * that already has a square to itself is never touched. Every device
       * computes the identical answer from the identical data — longest-parked
       * first, VIN as the tie-break — so they all converge instead of fighting.
       *
       * Runs only once this device holds the whole yard (unitsCloudDone): fixing
       * against a half-loaded copy is how the duplicates got created in the
       * first place.
       */
      // ── รถซ้อนช่องกัน → จัดคันที่ใหม่ในแถวเดิม (กดเองจาก Settings เท่านั้น) ──
      // ตำแหน่ง/โลเคชั่นต้องมาจากข้อมูลที่กรอกเข้าไปจริงเท่านั้น (สแกน / แอดมิน
      // แก้เอง) — เคยรันเองอัตโนมัติทุกครั้งที่ units เปลี่ยน (ดีบาวซ์ 1.2 วิ) แต่
      // ส่วนใหญ่ที่ "ดูเหมือน" ชนกันไม่ใช่การชนกันจริง เครื่องแค่ยังไม่รู้ว่ารถ
      // ถูกย้ายไปที่อื่นแล้ว — รันเองเงียบๆ จึงเขียนรถกลับเข้าเลนที่มันออกไปแล้ว
      // จริง ตอนนี้ต้องมีคนกดเท่านั้น (ดู StackedSlotRepair ใน Settings.tsx) —
      // logic ยืนยันกับคลาวด์ก่อนขยับ (pass 2 ด้านล่าง) ยังเหมือนเดิมทุกประการ
      dedupeSlots: async () => {
        const s0 = get()
        if (!s0.unitsCloudDone) return 0
        const blocks = curBlocks(s0)
        const depthOf = (blockTag?: string) => {
          const b = blocks.find((x) => blockKeyOfTag(x.name) === blockKeyOfTag(blockTag) || blockKeyOfTag(x.id) === blockKeyOfTag(blockTag))
          return b?.rows ?? MAX_LANE_DEPTH
        }
        const parked = (u: Unit) => !!u.block && !!u.row && !!u.slot
          && (u.status === 'PARKED' || u.status === 'ASSIGNED' || u.status === 'LOADED')
        // lane identity: block + ช่อง + yard
        const laneKey = (u: Unit) => `${blockKeyOfTag(u.block)}|${u.site ?? ''}|${u.slot}`

        // ── pass 1: does anything even LOOK like a clash? (local, costs nothing)
        const lanes = new Map<string, Unit[]>()
        for (const u of Object.values(s0.units)) {
          if (!parked(u)) continue
          const k = laneKey(u)
          const arr = lanes.get(k)
          if (arr) arr.push(u); else lanes.set(k, [u])
        }
        const looksClashed = (lane: Unit[]) => {
          const seen = new Set<number>()
          for (const u of lane) { if (seen.has(u.row!)) return true; seen.add(u.row!) }
          return false
        }
        const suspects = [...lanes.entries()].filter(([, lane]) => looksClashed(lane))
        if (!suspects.length) return 0 // the overwhelmingly common case — no query at all

        // ── pass 2: ask the cloud who is REALLY in those lanes, before moving anyone.
        // This runs by itself, with nobody watching, so it must never act on a
        // hunch. Most "clashes" this device sees are not clashes at all: it is
        // still holding a car somebody drove elsewhere, and the pile is imaginary.
        // Acting on that wrote the car back into the lane it had left — the same
        // fault as the row scan's, but silent and on a timer. Only lanes that
        // still look clashed once the cloud has spoken get touched.
        const verified = new Map<string, Unit[]>()
        const healed: Unit[] = []
        for (const [k, lane] of suspects) {
          const [blockId, site, slotStr] = k.split('|')
          const slot = Number(slotStr)
          const scope = Object.values(s0.units).filter((u) => (u.site ?? '') === site)
          const fresh = await laneFromCloud(scope, site || null, blockId, slot)
          const byVin = new Map(fresh.map((u) => [u.vin, u] as const))
          // whatever the cloud corrected, adopt — this device was simply wrong
          for (const u of lane) {
            const now = byVin.get(u.vin)
            if (now && (now.block !== u.block || now.row !== u.row || now.slot !== u.slot)) healed.push(now)
          }
          verified.set(k, fresh.filter((u) => parked(u) && laneKey(u) === k))
        }

        const moved: Unit[] = []
        const guards: db.PlacementGuard[] = []
        const units = { ...get().units }
        // `healed` cars come straight from a cloud lane fetch (laneFromCloud) —
        // real damages, but not this device's own not-yet-synced defect if the
        // insert hasn't landed yet. A bare overwrite here would erase it, so
        // reattach whatever this device still has queued before adopting.
        const pendingNow = get().pendingDamages
        for (const u of healed) units[u.vin] = attachPendingDamages(pendingNow, keepLocalPhotos(units[u.vin], u))
        for (const lane of verified.values()) {
          const byDepth = new Map<number, Unit[]>()
          for (const u of lane) {
            const arr = byDepth.get(u.row!)
            if (arr) arr.push(u); else byDepth.set(u.row!, [u])
          }
          if (![...byDepth.values()].some((a) => a.length > 1)) continue // ไม่ได้ซ้อนจริง
          const taken = new Set(byDepth.keys())
          const depth = depthOf(lane[0].block)
          for (const [, cars] of [...byDepth.entries()].sort((a, b) => a[0] - b[0])) {
            if (cars.length < 2) continue
            // longest-parked keeps the square; VIN breaks a tie so every device
            // picks the same winner
            const order = [...cars].sort((a, b) =>
              (a.parkedAt ?? a.importedAt ?? 0) - (b.parkedAt ?? b.importedAt ?? 0) || a.vin.localeCompare(b.vin))
            for (const u of order.slice(1)) {
              let free = 0
              for (let r = 1; r <= depth; r++) if (!taken.has(r)) { free = r; break }
              if (!free) break // แถวเต็มจริงๆ — ปล่อยไว้ให้คนตัดสิน ห้ามย้ายไปแถวอื่น
              taken.add(free)
              const next = { ...u, row: free }
              units[u.vin] = next
              moved.push(next)
              guards.push({ vin: u.vin, from: { block: u.block, row: u.row, slot: u.slot } })
              logMoveEvent(u.vin, 'แก้ตำแหน่งซ้ำ (แถวเดิม)', posCode(u), posCode(next))
            }
          }
        }
        if (healed.length && !moved.length) { set({ units }); return 0 }
        if (!moved.length) return 0
        set({ units })
        // compare-and-set here too: this runs unattended, so a car somebody is
        // parking at this very moment must win over the tidy-up, not lose to it
        let applied = 0
        for (let i = 0; i < moved.length; i++) {
          const res = await db.updatePlacementIfUnchanged(guards[i], moved[i]).catch(() => ({ applied: true as const }))
          if (res.applied) { applied++; continue }
          set((st) => {
            const cur = st.units[guards[i].vin]
            return cur ? { units: { ...st.units, [guards[i].vin]: { ...cur, ...res.current } } } : st
          })
        }
        if (applied) get().toast('info', `พบรถซ้อนช่องกัน — จัดคันที่ใหม่ในแถวเดิม ${applied} คัน`)
        return applied
      },

      /**
       * ทุกเครื่องเห็นผังเหมือนกัน: re-read VIN + position for this yard and adopt
       * what the cloud says. Realtime keeps screens live, but an event that never
       * arrives leaves one device drawing a stale plan forever — nothing else
       * re-checks. This pass is cheap (position columns only, no defects), so it
       * can run on a timer and whenever the screen comes back into view.
       */
      refreshPlacements: async () => {
        const siteId = get().currentSite
        if (!db.isConfigured() || !siteId) return 0
        let cloud: Unit[]
        try { cloud = await db.fetchUnitPlacements(siteId) } catch { return 0 }
        if (!cloud.length) return 0
        let changed = 0
        set((s) => {
          const units = { ...s.units }
          const seen = new Set<string>()
          for (const raw of cloud) {
            // a move THIS device made hasn't been confirmed on the cloud yet
            // (see attachPendingPlacement) — this light pass still reads the
            // cloud's OLD slot for it, and used to adopt that wholesale,
            // sliding the car straight back while its Location-history line
            // kept claiming the move succeeded. Every "adopt cloud wholesale"
            // merge has to re-stamp the pending slot; this one didn't.
            const c = attachPendingPlacement(s.pendingPlacements, keepNewerPlacement(units[raw.vin], raw))
            seen.add(c.vin)
            const cur = units[c.vin]
            if (cur && cur.block === c.block && cur.row === c.row && cur.slot === c.slot && cur.status === c.status) continue
            // keep everything this device knows that the light pass does not carry
            units[c.vin] = cur ? { ...cur, block: c.block, row: c.row, slot: c.slot, status: c.status, site: c.site } : c
            markAdopted(units[c.vin]) // มาจากคลาวด์ ไม่ใช่การย้ายของเครื่องนี้ — ห้ามกระจายต่อเป็น moves
            changed++
          }
          // a car this device still parks here but the cloud no longer lists is
          // one that left through another device — free its square
          // …ยกเว้นคันที่ยังเขียนไม่ถึงคลาวด์ (มีย้ายรอส่ง) หรือเพิ่งจอด/ย้ายในไม่กี่นาทีนี้ — คลาวด์ยัง
          // ไม่รู้จักมันเพราะงานเขียนยังเดินทางอยู่ ไม่ใช่เพราะรถออก (loadFromSupabase ข้ามสองกรณีนี้แล้ว)
          const recent = Date.now() - PLACEMENT_PROTECT_MS
          for (const u of Object.values(units)) {
            if (u.site !== siteId || !u.block || seen.has(u.vin)) continue
            if (s.pendingPlacements[u.vin] || (u.parkedAt ?? 0) > recent) continue
            units[u.vin] = { ...u, status: 'DEPARTED', block: undefined, row: undefined, slot: undefined }
            markAdopted(units[u.vin])
            changed++
          }
          return changed ? { units } : s
        })
        return changed
      },

      // Only safe while there is exactly ONE site — a single-site → multi-site
      // transition can unambiguously stamp every legacy untagged car with the
      // one site it was always at. With 2+ sites there is no way to tell which
      // yard an untagged car actually belongs to, so round-robin-ing them
      // across "whatever sites currently exist" is a straight-up mistake — a
      // brand-new, still-empty site would instantly "inherit" a share of every
      // other yard's fleet the moment it was created (see runPendingSiteCleanup
      // for the one-time correction of sites this already happened to).
      ensureUnitSites: () =>
        set((s) => {
          if (s.sites.length !== 1) return s
          const onlySite = s.sites[0].id
          const vals = Object.values(s.units)
          if (vals.every((u) => u.site)) return s
          const units = { ...s.units }
          for (const u of vals) {
            if (!u.site) units[u.vin] = { ...u, site: onlySite }
          }
          return { units }
        }),

      runPendingSiteCleanup: () =>
        set((s) => {
          if (!s.pendingSiteCleanup.length) return s
          // a name this device's site list doesn't have YET (still syncing
          // from cloud) stays pending rather than being given up on — it just
          // retries, for free, on the next boot that has units loaded
          const remaining: string[] = []
          const badIds = new Set<string>()
          for (const name of s.pendingSiteCleanup) {
            const hit = s.sites.find((x) => x.name.trim().toLowerCase() === name.trim().toLowerCase())
            if (hit) badIds.add(hit.id)
            else remaining.push(name)
          }
          if (!badIds.size) return remaining.length === s.pendingSiteCleanup.length ? s : { pendingSiteCleanup: remaining }
          const units = { ...s.units }
          let changed = false
          for (const [vin, u] of Object.entries(units)) {
            if (u.site && badIds.has(u.site)) { units[vin] = { ...u, site: undefined }; changed = true }
          }
          return { pendingSiteCleanup: remaining, ...(changed ? { units } : {}) }
        }),

      unitsCloudDone: false,
      unitsRealtimeConnected: false,
      unitsModeChanged: false,

      // ── boot cache: the yard plan's cars, straight from IndexedDB ─────────
      // Fills only VINs the store doesn't hold yet (an in-memory copy — a
      // fresher localStorage hydration or a write this session — always wins).
      loadUnitsFromIdb: async () => {
        try {
          const cached = await idbGetAllUnits()
          if (!cached.length) return
          set((s) => {
            const units = { ...s.units }
            let added = 0
            // departed cars are history, not the yard — keep them out of memory
            for (const u of cached) if (u?.vin && u.status !== 'DEPARTED' && !units[u.vin]) { units[u.vin] = u; added++ }
            return added ? { units } : s
          })
          // sweep departed entries written before the in-yard-only rule out of
          // the store, so the next boot doesn't read 18k history rows again
          const departed = cached.filter((u) => u?.vin && u.status === 'DEPARTED').map((u) => u.vin)
          if (departed.length) idbDeleteUnits(departed).catch(() => {})
        } catch { /* IndexedDB unavailable — the cloud load fills in as before */ }
      },

      // ── Supabase ───────────────────────────────────────────────────────────
      loadFromSupabase: async () => {
        if (!db.isConfigured()) return
        // ครั้งแรกของเซสชัน: เทียบสวิตช์ units_mode ก่อนโหลดรถ — ต่างจากที่เครื่องจำไว้ (เพิ่งผ่าน cutover) = รีโหลดให้ใช้โหมดใหม่
        if (!unitsModeChecked && (await checkUnitsMode()) === 'changed') {
          if (!reloadForUnitsMode()) set({ unitsModeChanged: true })
          return
        }
        // 1) sites: the cloud is the source of truth so add / edit / delete on one
        //    device propagates to the others. Seed local defaults only on first run.
        const cloudSites = await db.fetchSites()
        if (cloudSites.length === 0) {
          await db.upsertSites(get().sites).catch((e) => console.error('[db] seed sites', e))
        } else {
          set((s) => {
            const ids = new Set(cloudSites.map((x) => x.id))
            return { sites: cloudSites, currentSite: s.currentSite && ids.has(s.currentSite) ? s.currentSite : null }
          })
        }
        // 2) pull units + trailers for the ACTIVE site only — units carry ~15k
        //    damage rows across all yards (~8 MB); scoping to one site keeps this
        //    light, and switching sites re-fetches. Merge per-vin, never drop local.
        const siteId = get().currentSite
        if (!siteId) return // no yard picked yet → wait; setCurrentSite re-runs this
        // the cars are ABOUT to refresh from the cloud — while that runs the
        // "ไม่แสดงบนผัง" math is transient, so the plan shows a loading chip
        // instead of a shrinking number (re-armed on every site switch too)
        set({ unitsCloudDone: false })
        loadMark('units-start')
        try {
        // 3) yard-plan layout FIRST, on its own: the block list is a few KB and
        //    comes back in a blink, while fetchAllUnits pages through ~800 cars
        //    WITH their damages (seconds). Awaiting them together held the
        //    layout hostage, so a device with a cold cache stared at an empty
        //    grid ("ยังไม่มีบล็อกในผัง") for the whole units fetch. Painting it
        //    the moment it lands means the yard's shape is on screen straight
        //    away and the cars fill into it behind.
        //    Cloud is the source of truth (any device's edit pushed there);
        //    when the cloud has none, seed it from this device so an existing
        //    local layout propagates to other machines.
        const blocksDone = db.fetchBlocks(siteId).then((cloudBlocks) => {
          if (cloudBlocks.length) {
            set((s) => ({ blocksBySite: { ...s.blocksBySite, [siteKey(siteId)]: cloudBlocks } }))
          } else {
            const local = get().blocksBySite[siteKey(siteId)] ?? []
            if (local.length) db.replaceBlocks(siteId, local).catch((e) => console.error('[db] seedBlocks', e))
          }
        }).catch((e) => console.error('[db] fetchBlocks', e))
        // a defect this device queued in pendingDamages hasn't reached the cloud
        // yet — a plain per-vin overwrite below would silently erase it (looks
        // like the save never happened). Re-attach it onto the incoming cloud
        // row until flushPendingDamages() confirms it landed.
        const pendingByVin = new Map<string, Damage[]>()
        for (const p of Object.values(get().pendingDamages)) {
          const arr = pendingByVin.get(p.vin) ?? []
          arr.push(p.dmg)
          pendingByVin.set(p.vin, arr)
        }
        // a move this device queued in pendingPlacements hasn't reached the
        // cloud yet either — the same "adopt the cloud copy wholesale" merges
        // that need to keep an unconfirmed defect need to keep an unconfirmed
        // MOVE too, or the car silently slides back to its old slot while its
        // Location history line still claims the move landed.
        const pendingPlacementsNow = get().pendingPlacements
        const withPending = (u: Unit): Unit => {
          const extra = pendingByVin.get(u.vin)?.filter((d) => !u.damages.some((x) => x.id === d.id))
          const withDmg = extra?.length ? { ...u, damages: [...u.damages, ...extra] } : u
          return attachPendingPlacement(pendingPlacementsNow, withDmg)
        }
        // stream: paint cars into the yard plan page by page — a cold device
        // used to stare at an empty plan until the LAST page of ~2,000 cars
        // (+ damages) had arrived; now they flow in with the layout
        const streamUnits = (batch: Unit[]) => set((s) => {
          const units = { ...s.units }
          for (const u of batch) { units[u.vin] = withPending(keepLocalPhotos(units[u.vin], keepNewerPlacement(units[u.vin], u))); markAdopted(units[u.vin]) }
          return { units }
        })
        // VIN + ตำแหน่ง มาก่อน: the placement-only pass runs alongside the full
        // one and lands first, so the plan shows where every car stands while the
        // defects and the rest of each record are still downloading. It carries no
        // defects, so a car this device already has keeps the ones it has.
        const streamPlacements = (batch: Unit[]) => set((s) => {
          const units = { ...s.units }
          for (const u of batch) {
            const cur = units[u.vin]
            const fresh = keepNewerPlacement(cur, u)
            units[u.vin] = attachPendingPlacement(pendingPlacementsNow, cur ? { ...fresh, damages: cur.damages } : withPending(fresh))
            markAdopted(units[u.vin])
          }
          return { units }
        })
        const [cloud, trailers] = await Promise.all([
          db.fetchAllUnits(siteId, streamUnits, streamPlacements),
          db.fetchTrailers(siteId),
        ])
        await blocksDone // callers may assume the layout is settled on return
        if (cloud.length || trailers.length) {
          set((s) => {
            const merged: Record<string, Unit> = { ...s.units }
            for (const u of cloud) { merged[u.vin] = withPending(keepLocalPhotos(merged[u.vin], keepNewerPlacement(merged[u.vin], u))); markAdopted(merged[u.vin]) }
            // ── สำเนาค้าง: เครื่องยังจำว่ารถจอดอยู่ แต่คลาวด์ไม่มีรถคันนั้นในยาร์ดแล้ว ──
            // การดึงนี้กรองรถที่ออกแล้ว (DEPARTED) ทิ้งเพื่อความเบา เครื่องที่พลาด realtime
            // ตอนหลับจึงไม่เคยรู้ว่ารถออกไปแล้ว ถือ "รถผี" ไว้เป็นวัน ๆ: ขึ้นบนผังจอด นับใน
            // การ์ด และตัวเก็บกวาดของทุกเครื่องผลัดกันเขียนช่องจอดสุดท้ายคนละค่าทับกัน
            // (N05 → N08 → N05 …) ทั้งที่ไม่มีใครย้ายรถ — ตอนนี้เรารู้รายชื่อรถที่ยังอยู่
            // จริงทั้งยาร์ดแล้ว (การดึงครบ ไม่ครบจะ throw ก่อนถึงบรรทัดนี้) จึงทำสำเนา
            // ให้ตรงกับคลาวด์ "เฉพาะในเครื่อง" ไม่เขียนอะไรขึ้นคลาวด์ ข้าม: คันที่มีการ
            // ย้ายรอส่ง (คลาวด์ยังไม่รู้) และคันที่เพิ่งจอด/เข้าลานภายในไม่กี่นาที (เขียน
            // อาจยังเดินทางไม่ถึง) — realtime จะแก้คืนเองถ้าทายผิด (สำเนาที่มีตำแหน่งชนะ)
            if (cloud.length) {
              const here = new Set(cloud.map((u) => u.vin))
              const recent = Date.now() - 10 * 60_000
              for (const vin in merged) {
                const u = merged[vin]
                if (u.site !== siteId || here.has(vin) || u.status === 'DEPARTED') continue
                if (!(u.block || u.row || u.slot)) continue
                if (s.pendingPlacements[vin]) continue
                if ((u.parkedAt ?? 0) > recent || (u.gateInAt ?? 0) > recent || (u.importedAt ?? 0) > recent) continue
                merged[vin] = { ...u, status: 'DEPARTED', block: undefined, row: undefined, slot: undefined }
                markAdopted(merged[vin])
              }
            }
            return { units: merged, trailers: trailers.length ? trailers : s.trailers }
          })
        }
        set({ unitsCloudDone: true })
        loadMark('units-done')
          loadRetry = 0 // landed — the next failure starts from the short delay again
        } catch (e) {
          // a partial/failed fetch must NOT flip unitsCloudDone — that would
          // show the "ไม่แสดงบนผัง" count as final while this device is
          // actually still missing a chunk of cars (the cross-device count
          // mismatch this used to cause). Keep the loading chip up and retry.
          //
          // BACK OFF. This retried every 3s forever, and each attempt re-pulls
          // the whole site's units. When the database slows down, ~35 devices
          // all land in that loop at once — ~700 full-table pulls a minute — so
          // a brief wobble became a self-sustaining storm that kept the database
          // saturated and every station failing. Doubling up to a minute (with
          // jitter, so the fleet doesn't retry in lockstep) still recovers on
          // its own but lets the database out from under the load.
          console.error('[db] loadFromSupabase units', e)
          const wait = Math.min(3000 * 2 ** loadRetry, 60_000) * (0.75 + Math.random() * 0.5)
          loadRetry++
          if (loadRetryTimer) clearTimeout(loadRetryTimer)
          loadRetryTimer = setTimeout(() => {
            loadRetryTimer = null
            // a backgrounded tab is nobody's screen — retrying from it only adds
            // load. App.tsx re-pulls on visibilitychange, so it catches up anyway.
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
            if (get().currentSite === siteId) get().loadFromSupabase()
          }, wait)
        }
      },

      // Live yard-plan updates: assign / park / gate-in on any device broadcasts
      // through Supabase Realtime so every admin screen moves cars without a refresh.
      subscribeRealtime: () => {
        if (!db.isConfigured() || unitsChannel) return
        const onUnit = (payload: RealtimePostgresChangesPayload<Record<string, unknown>>) => {
              const yardRows = db.getUnitsMode() === 'yard_units'
              if (payload.eventType === 'DELETE') {
                const vin = (payload.old as { vin?: string })?.vin
                if (!vin) return
                // โหมด yard_units: การลบแถวของยาร์ดอื่น ไม่ใช่ของเรา (รถ VIN เดียวกันที่ยาร์ดนี้เป็นอีกแถว)
                const oldSite = (payload.old as { site_id?: string })?.site_id
                if (yardRows && oldSite && get().currentSite && oldSite !== get().currentSite) return
                unitTs.delete(vin)
                set((s) => { if (!s.units[vin]) return s; const units = { ...s.units }; delete units[vin]; return { units } })
                return
              }
              const r = payload.new as unknown as DbUnit
              if (!r?.vin) return
              // site-scope: loadFromSupabase deliberately loads one yard, but this
              // channel received every yard's events — injecting other sites' units
              // (each with damages:[]) bloated localStorage toward its quota
              const sid = get().currentSite
              // โหมด yard_units: แถวของยาร์ดอื่นไม่ใช่รถของยาร์ดนี้เสมอ — แม้ VIN เดียวกันจะอยู่ในเครื่อง (ห้ามเขียนทับ)
              if (yardRows && sid && r.site_id !== sid) return
              if (sid && r.site_id && r.site_id !== sid && !get().units[r.vin]) return
              const ts = r.updated_at ? new Date(r.updated_at).getTime() : Date.now()
              if ((unitTs.get(r.vin) ?? 0) >= ts) return // stale / self-echo
              unitTs.set(r.vin, ts)
              set((s) => {
                const cur = s.units[r.vin]
                // ตำแหน่งที่คนยิงทีหลังชนะ + การย้ายที่ยังรอส่ง — เหมือนทุกจุดที่รับสำเนาจากคลาวด์
                const next = attachPendingPlacement(s.pendingPlacements, keepNewerPlacement(cur, db.parseUnitRow(r, cur?.damages ?? [])))
                markAdopted(next)
                return { units: { ...s.units, [r.vin]: next } }
              })
        }
        // Realtime is billed per message delivered to each device. Unfiltered,
        // every device got every yard's position changes and threw the other
        // yards' away (the handler above) — Nov 2026 hit 7.48M messages against
        // the 5M Pro quota. yard_units rows belong to one yard, so ask the server
        // for this yard's inserts / updates only. DELETE can't be filtered by a
        // non-key column, so it stays unfiltered (rare; the handler skips other yards).
        // Re-subscribed on every yard switch (App.tsx), so the filter follows the yard.
        const sid = get().currentSite
        const unitsTable = db.unitsTable()
        let ch = supabase.channel('units_changes')
        if (db.getUnitsMode() === 'yard_units' && sid) {
          const filter = `site_id=eq.${sid}`
          ch = ch
            .on('postgres_changes', { event: 'INSERT', schema: 'public', table: unitsTable, filter }, onUnit)
            .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: unitsTable, filter }, onUnit)
            .on('postgres_changes', { event: 'DELETE', schema: 'public', table: unitsTable }, onUnit)
        } else {
          ch = ch.on('postgres_changes', { event: '*', schema: 'public', table: unitsTable }, onUnit)
        }
        unitsChannel = ch
          .on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'damages' },
            (payload) => {
              if (payload.eventType === 'DELETE') {
                const id = (payload.old as { id?: string })?.id
                if (!id) {
                  // key-less DELETE payload — the deleting device announces the
                  // car on the 'dmg' broadcast (see removeDamage) and this
                  // client refreshes JUST that car there. The old fallback —
                  // re-pulling the ENTIRE site with photos, on every device —
                  // was a major source of the database's timeout storms and of
                  // the ops-scan station going unresponsive mid-shift.
                  return
                }
                set((s) => {
                  for (const vin in s.units) {
                    const u = s.units[vin]
                    if (u.damages.some((d) => d.id === id))
                      return { units: { ...s.units, [vin]: { ...u, damages: u.damages.filter((d) => d.id !== id) } } }
                  }
                  return s
                })
                return
              }
              const r = payload.new as DbDamage
              if (!r?.vin) {
                // truncated INSERT/UPDATE (base64 photos > realtime max) — the
                // record body was dropped, so this event cannot even say WHICH
                // car changed. The writer announces the VIN on the 'dmg'
                // broadcast instead (insertDamage / patchDamage / upsertDamages)
                // and the onSync('dmg') receiver below refreshes just that car.
                // The old fallback — every device re-pulling the ENTIRE site
                // with photos for every defect saved — was the single biggest
                // load storm on the database (the afternoon 57014 floods).
                return
              }
              const dmg = db.rowToDamage(r)
              set((s) => {
                const u = s.units[r.vin]
                if (!u) return s // unit not loaded here yet — fetchAllUnits will include it
                const exists = u.damages.some((d) => d.id === dmg.id)
                const damages = exists ? u.damages.map((d) => (d.id === dmg.id ? dmg : d)) : [...u.damages, dmg]
                return { units: { ...s.units, [r.vin]: { ...u, damages } } }
              })
            },
          )
          .on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'sites' },
            (payload) => {
              if (payload.eventType === 'DELETE') {
                const id = (payload.old as { id?: string })?.id
                if (!id) return
                set((s) => ({ sites: s.sites.filter((x) => x.id !== id), currentSite: s.currentSite === id ? null : s.currentSite }))
                return
              }
              const r = payload.new as { id?: string; name?: string; code?: string | null; custom?: boolean | null; created_at?: string | null }
              if (!r?.id) return
              const site: Site = { id: r.id, name: r.name ?? '', code: r.code ?? undefined, custom: r.custom ?? false, createdAt: r.created_at ? new Date(r.created_at).getTime() : 0 }
              set((s) => {
                const exists = s.sites.some((x) => x.id === site.id)
                return { sites: exists ? s.sites.map((x) => (x.id === site.id ? site : x)) : [...s.sites, site] }
              })
            },
          )
          // self-healing subscription: an admin screen left open for hours loses
          // the websocket and the yard plan silently freezes — reconnect with a
          // short backoff and re-pull the site's units to catch up on every
          // relocation missed while the socket was down
          .subscribe((status) => {
            if (status === 'SUBSCRIBED') {
              set({ unitsRealtimeConnected: true })
              if (!unitsHadDrop) return
              unitsHadDrop = false
              const sid = get().currentSite
              if (!sid) return
              db.fetchAllUnits(sid).then((cloud) => {
                if (!cloud.length) return
                set((s) => {
                  const merged: Record<string, Unit> = { ...s.units }
                  // never let the cloud copy erase a defect, or revert a move,
                  // still queued locally — หรือที่เพิ่งย้ายและกำลังเดินทางขึ้นคลาวด์ (keepNewerPlacement เหมือนทุกจุดรับสำเนาจากคลาวด์)
                  // และไม่กระจายตำแหน่งที่เพิ่งรับมาต่อเป็น moves (markAdopted)
                  for (const u of cloud) {
                    merged[u.vin] = attachPendingPlacement(s.pendingPlacements, attachPendingDamages(s.pendingDamages, keepNewerPlacement(merged[u.vin], u)))
                    markAdopted(merged[u.vin])
                  }
                  return { units: merged }
                })
              }).catch(() => {})
              return
            }
            if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
              set({ unitsRealtimeConnected: false })
              unitsHadDrop = true
              // ปล่อยตัวแปรก่อนลบ — removeChannel ยิง CLOSED กลับมาที่ callback นี้ทันที เดิมวนลบซ้ำจน stack ล้น
              // (เห็นตอนซ้อม 17 ธ.ค.: RangeError ทุกครั้งที่สลับยาร์ด)
              if (unitsChannel) { const ch = unitsChannel; unitsChannel = null; supabase.removeChannel(ch) }
              setTimeout(() => {
                // still logged in and nobody resubscribed already (site switch)?
                if (!unitsChannel && get().loggedInUserId) get().subscribeRealtime()
              }, 4000)
            }
          })
      },

      unsubscribeRealtime: () => {
        if (unitsChannel) { const ch = unitsChannel; unitsChannel = null; unitTs.clear(); supabase.removeChannel(ch) }
        set({ unitsRealtimeConnected: false })
      },

      // Defect-Yard / Defect-Factory rows → Damage records on each VIN's unit.
      // Creates a minimal unit (from the tracking row) when one doesn't exist yet,
      // so imported defects display in the Unit List / Check views. Deterministic
      // damage ids mean re-importing the same file updates rather than duplicates.
      importDefects: async (defects, trackingRows, onProgress) => {
        if (!defects.length) return { units: 0, damages: 0, unreachable: 0, closedInApp: 0, keptRepaired: 0, closedByLatest: 0, keptTouched: 0 }
        // phase weights across the whole run — the cloud writes dominate the
        // wall clock (10k+ rows), so they own most of the bar
        const phase = (from: number, to: number, label: string) => (done: number, total: number) =>
          onProgress?.(from + (to - from) * (total ? done / total : 1), label)
        onProgress?.(0, 'กำลังรวมข้อมูล Defect…')
        const units = { ...get().units }
        const site = get().currentSite ?? undefined
        const byVin = new Map<string, DefectRow[]>()
        for (const d of defects) { const a = byVin.get(d.vin); if (a) a.push(d); else byVin.set(d.vin, [d]) }

        // A car this device hasn't loaded yet (the yard still loading in the background, or never
        // opened here) has a record in the cloud all the same. Writing a fresh stub for it replaced
        // that record's status, lot and Gate-in with blanks (05/11 08:58: 114 cars rewritten as
        // EXPECTED). Fetch this yard's copy first and merge into it; a car that truly has none is
        // registered as before. If the cloud can't be read we can't tell the two apart — those cars
        // are left alone and counted, so the import can be run again.
        const unreachable = new Set<string>()
        const missing = [...byVin.keys()].filter((v) => !units[v])
        if (missing.length && db.isConfigured()) {
          onProgress?.(2, 'กำลังดึงข้อมูลรถที่ยังไม่ได้โหลด…')
          try {
            for (const u of await db.fetchUnitsByVins(missing)) units[u.vin] = u
          } catch (e) {
            console.error('[yard] importDefects: fetch missing units', e)
            for (const v of missing) unreachable.add(v)
          }
        }

        let newUnits = 0
        let dmgCount = 0
        const now = Date.now()
        const changedUnits: Unit[] = []
        const dmgItems: { vin: string; d: Damage }[] = []
        const removedIds: string[] = []
        // wounds recorded in the app that the file also lists: what they take from the file (status …)
        const inAppPatches: { id: string; patch: Partial<Damage> }[] = []
        let closedInApp = 0
        let keptRepaired = 0
        let closedByLatest = 0 // older rows of a wound closed like its latest row
        let keptTouched = 0    // rows gone from the file, kept because a person worked on them
        const DEF_SRC = new Set(['yardDefect', 'factoryDefect', 'whaleDefect'])
        for (const [vin, defs] of byVin) {
          if (unreachable.has(vin)) continue
          let u = units[vin]
          if (!u) {
            const tr = trackingRows[vin]
            const cs = tr?.cells['Car Status'] ?? ''
            const m = matchModel(tr?.cells['Model name'] ?? tr?.cells['Model'] ?? defs[0].model ?? '')
            u = {
              vin, model: m.id, modelName: m.name,
              // never the defect's MODEL text as a stand-in — that painted
              // "SEALION 7" into the Color line of every car this registered
              color: tr?.cells['Color'] || '—', colorHex: paintHex(tr?.cells['Color'] ?? ''),
              trailer: parseInt(tr?.cells['Grouping  Number'] ?? '0') || 0,
              status: IN_YARD_STATUSES.has(cs.trim()) ? 'GATE_IN' : 'EXPECTED',
              damages: [], importedAt: Date.now(), site,
            }
            newUnits++
          } else {
            u = { ...u, damages: [...u.damages] }
          }
          // REPLACE semantics: the latest file is authoritative for this VIN's
          // imported defects. Keep in-app damages (walk-around/PDI/mechanic/update)
          // untouched; drop any old file-defect that isn't in the new file; inherit
          // the audit trail for defects that carry over (same id, or a healed twin).
          const dayKey = (src: string | undefined, area: string, at: number) => `${src}|${area}|${new Date(at).toDateString()}`
          const fileById = new Map<string, Damage>()
          // A VIN can legitimately carry many identical-looking defect rows (same
          // position/defect/date). Their base id collides, so suffix repeats by
          // occurrence order (deterministic → re-import of the same file is still
          // idempotent). Without this, N identical rows collapsed into ONE and the
          // rest silently vanished from the export.
          const seenBase = new Map<string, number>()
          for (const def of defs) {
            const d = defectToDamage(def)
            const k = seenBase.get(d.id) ?? 0
            seenBase.set(d.id, k + 1)
            if (k > 0) d.id = `${d.id}~${k}`
            fileById.set(d.id, d)
          }
          const newIds = new Set(fileById.keys())
          // one wound on several rows, only the latest closed → the older rows close too (lib/coDefectMerge)
          const closedOlder = closeByLatestRow([...fileById.values()], now)

          const inApp: Damage[] = []              // in-app damages — always preserved
          const oldById = new Map<string, Damage>()   // carry-over file defects (inherit history)
          const healedTwin = new Map<string, Damage>() // pre-fix 'defect' artifacts (inherit by pos+day)
          // file defects whose row changed in the file (its id hashes every cell, the status too): the same
          // wound is matched by sheet + position + defect + day found, and keeps its id, photos and trail.
          // Before, a status change in the file deleted the record and wrote a bare new one.
          const changedRow = new Map<string, Damage[]>()
          for (const d of u.damages) {
            if (!d.source || !DEF_SRC.has(d.source)) { inApp.push(d); continue }
            if (d.type === 'defect' && !d.item) { healedTwin.set(dayKey(d.source, d.area, d.at), d); removedIds.push(d.id); continue }
            if (newIds.has(d.id)) { oldById.set(d.id, d); continue }
            const k = fileWoundKey(d), l = changedRow.get(k)
            if (l) l.push(d); else changedRow.set(k, [d])
          }

          const result: Damage[] = [...inApp]
          // duplicate-wound rule: the SAME wound recorded both at the station
          // (walk-around / PDI / mechanic) and in the Co-Inspection file must
          // show as ONE defect. The in-app record wins — it carries photos and
          // the mechanic's trail — so the file's copy is skipped; if an earlier
          // import already added that copy, it is removed now. Matching is by
          // normalized position + defect text across EN/TH labels.
          const normTxt = (s?: string) => (s ?? '').toLowerCase().replace(/\s+/g, '')
          const inAppByKey = new Map<string, Damage[]>()
          for (const d of inApp) {
            for (const a of [d.area, d.areaTh]) for (const t of [d.type, d.item, d.itemTh]) {
              const na = normTxt(a), nt = normTxt(t)
              if (!na || !nt || na === '—' || nt === '—') continue
              const k = `${na}|${nt}`, list = inAppByKey.get(k)
              if (!list) inAppByKey.set(k, [d]); else if (!list.includes(d)) list.push(d)
            }
          }
          /** the in-app records of the same wound as this file row */
          const inAppTwins = (d: Damage): Damage[] => {
            const hit = new Set<Damage>()
            for (const a of [d.area, d.areaTh]) for (const t of [d.type, d.item, d.itemTh]) {
              const na = normTxt(a), nt = normTxt(t)
              if (na && nt) for (const x of inAppByKey.get(`${na}|${nt}`) ?? []) hit.add(x)
            }
            return [...hit]
          }
          // the file's rows of each in-app wound — skipped as rows, but their status still counts (below)
          const fileRowsOf = new Map<Damage, Damage[]>()
          for (let dmg of fileById.values()) {
            const twins = inAppByKey.size ? inAppTwins(dmg) : []
            if (twins.length) {
              if (oldById.has(dmg.id)) removedIds.push(dmg.id)
              for (const x of twins) { const l = fileRowsOf.get(x); if (l) l.push(dmg); else fileRowsOf.set(x, [dmg]) }
              continue
            }
            const fileId = dmg.id
            let base = oldById.get(dmg.id)
            if (!base) {
              const same = changedRow.get(fileWoundKey(dmg))
              if (same?.length) { base = same.shift()!; dmg = { ...dmg, id: base.id } } // update that record in place
            }
            base ??= healedTwin.get(dayKey(dmg.source, dmg.area, dmg.at))
            if (base) {
              // keep evidence captured in-app that the workbook can't carry — photos, remark/note, Thai labels
              // (a weekly re-import used to wipe the mechanic's photos) — and a repaired status the file has
              // not caught up with yet (lib/coDefectMerge carryOver)
              const c = carryOver(dmg, base, now)
              dmg = c.dmg
              if (c.keptRepaired) keptRepaired++
            }
            if (closedOlder.has(fileId) && (!base || isOpenStatus(base))) closedByLatest++
            result.push(dmg)
            dmgItems.push({ vin, d: dmg })
            dmgCount++
          }
          // no longer in the file → removed, unless a person worked on it in the app (status, photo, remark)
          for (const rest of changedRow.values()) for (const d of rest) {
            if (touchedByPerson(d)) { result.push(d); keptTouched++ } else removedIds.push(d.id)
          }
          // The app's record wins as the ROW (photos, mechanic's trail) — but the file's Status Repair
          // must still land on it. It never did: a wound the file had as Accept stayed "Waiting Repair"
          // here for good (07/12, a Hood / Discolored found at PM). See lib/coDefectMerge.
          // `result` starts with the in-app damages, in the same order.
          for (let i = 0; i < inApp.length; i++) {
            const rows = fileRowsOf.get(inApp[i])
            const patch = rows && adoptFromFile(inApp[i], rows, now)
            if (!patch) continue
            result[i] = { ...inApp[i], ...patch }
            inAppPatches.push({ id: inApp[i].id, patch })
            if ('statusRepair' in patch) closedInApp++
          }
          u.damages = result
          units[vin] = u
          changedUnits.push(u)
        }
        set({ units }) // reveal locally at once; AWAIT the cloud writes so the caller
        // can keep a "saving…" state up and the user won't reload mid-upload (that
        // was silently truncating the 16k-row damage push → units synced, damages lost)
        try {
          onProgress?.(12, 'กำลังลบ Defect เดิมที่ไม่มีในไฟล์…')
          if (removedIds.length) await db.deleteDamages(removedIds, phase(12, 25, 'กำลังลบ Defect เดิมที่ไม่มีในไฟล์…'))
          // KEEP PLACEMENT: a defect sheet says nothing about where a car stands,
          // so this write must never carry block/row/slot (see db.ts) — otherwise
          // it wipes the yard-plan slot of every VIN whose unit this device has
          // not loaded from the cloud yet.
          await db.upsertUnitsKeepPlacement(changedUnits, phase(25, 45, 'กำลังบันทึกข้อมูลรถ…')) // FK parents first
          await db.upsertDamages(dmgItems, phase(45, inAppPatches.length ? 92 : 100, 'กำลังบันทึก Defect ขึ้น cloud…'))
          // in-app wounds: only the fields taken from the file — never the whole row (its photos stay as they are)
          const patchProg = phase(92, 100, 'กำลังอัปเดตสถานะแผลที่บันทึกในแอป…')
          for (let i = 0; i < inAppPatches.length; i += 8) {
            await Promise.all(inAppPatches.slice(i, i + 8).map((p) => db.patchDamage(p.id, p.patch)))
            patchProg(Math.min(i + 8, inAppPatches.length), inAppPatches.length)
          }
        } catch (e) { console.error('[db] importDefects', e) }
        onProgress?.(100, 'เสร็จแล้ว')
        return { units: newUnits, damages: dmgCount, unreachable: unreachable.size, closedInApp, keptRepaired, closedByLatest, keptTouched }
      },
    }),
    {
      name: 'byd-yard-control',
      version: 7,
      storage: debouncedLocalStorage(),
      migrate: (state: any, fromVersion: number) => {
        let s = state
        if (fromVersion < 2) {
          s = { ...s, units: {}, trailers: [], trips: [] }
        }
        if (fromVersion < 3) {
          const old: Block[] = Array.isArray(s.blocks) ? s.blocks : BLOCKS
          const bySite: Record<string, Block[]> = { _global: old }
          for (const site of (Array.isArray(s.sites) ? s.sites : [])) bySite[site.id] = old
          s = { ...s, blocksBySite: bySite }
          delete s.blocks
        }
        if (fromVersion < 4) {
          const fixed = (Array.isArray(s.appUsers) ? s.appUsers : []).map((u: any) => ({
            ...u,
            username: u.username || '',
            password: u.password || '',
          }))
          // ไม่เติมบัญชีเริ่มต้น admin/admin อีก — รายชื่อมาจากคลาวด์
          s = { ...s, loggedInUserId: null, appUsers: fixed }
        }
        if (fromVersion < 5) {
          // site is no longer remembered across sessions — every entry re-picks
          s = { ...s, currentSite: null, loginAt: null }
        }
        if (fromVersion < 6) {
          // default UI language is now English — flip the stale persisted 'th'
          // (the OLD default, not a deliberate choice) to English once. Users can
          // switch back to TH any time in the top bar; the choice then persists.
          s = { ...s, lang: 'en' }
        }
        if (fromVersion < 7) {
          // ensureUnitSites used to round-robin every untagged car across
          // whatever sites existed — a brand-new, still-empty site instantly
          // "inherited" a random share of every other yard's fleet the moment
          // it was created. "60 RAI" is the one reported so far; runPendingSiteCleanup
          // clears the site tag off every unit it wrongly picked up as soon as
          // this device's units are loaded (see App.tsx).
          s = { ...s, pendingSiteCleanup: [...(Array.isArray(s.pendingSiteCleanup) ? s.pendingSiteCleanup : []), '60 RAI'] }
        }
        return s
      },
      // NOTE: currentSite IS persisted, but only within a login session. Field
      // tablets reload the page every time the operator switches apps (LINE →
      // back), and re-picking the yard mid-shift lost the screen they were on.
      // The previous-shift safety still holds: sessions expire at midnight and
      // logout() clears currentSite, so every LOGIN still re-picks the yard.
      partialize: (s) => ({
        lang: s.lang, planMode: s.planMode, currentUser: s.currentUser, currentDriver: s.currentDriver,
        groupModelsInRow: s.groupModelsInRow, laneDepth: s.laneDepth, view: s.view,
        // รายชื่อในเครื่องไม่เก็บรหัสผ่าน/hash (ยกเว้นโหมดออฟไลน์ที่ไม่มีคลาวด์)
        appUsers: db.isConfigured() ? s.appUsers.map(({ password: _pw, ...u }) => u) : s.appUsers,
        loggedInUserId: s.loggedInUserId, loginAt: s.loginAt, sessionToken: s.sessionToken, currentSite: s.currentSite,
        // units moved to IndexedDB (see the write-through above): the snapshot
        // here regularly outgrew localStorage's ~5 MB cap and the whole save
        // then failed silently — losing not just units but EVERYTHING in this
        // key. {} keeps the shape for hydration; loadUnitsFromIdb refills.
        units: {}, trailers: s.trailers, policies: s.policies, blocksBySite: s.blocksBySite, models: s.models,
        // trips grew forever (full GPS path per drive) until localStorage hit its
        // quota and EVERY state change silently stopped persisting. Keep the 30
        // most recent, each capped to its last 600 fixes (~10 min at 1 Hz).
        trips: s.trips.slice(-30).map((t) => (t.path.length > 600 ? { ...t, path: t.path.slice(-600) } : t)),
        sites: s.sites,
        pendingSiteCleanup: s.pendingSiteCleanup,
        // survive a killed app / reload before the retry landed — otherwise a
        // defect that failed to sync and then got the tab closed on it is lost
        // for good instead of being retried on the next launch
        pendingDamages: s.pendingDamages,
        // same reason, for a move: a slot save that failed to reach the cloud
        // and then got the tab closed on it must still retry next launch, not
        // quietly let the car settle back onto its old spot
        pendingPlacements: s.pendingPlacements,
      }),
    },
  ),
)

// อัปโหลดรูปแนบโทเค็นเซสชันของผู้ที่ล็อกอิน (functions/api/photos ตรวจ)
setPhotoSessionToken(() => useYard.getState().sessionToken)
setDashSessionToken(() => useYard.getState().sessionToken)
setTtsSessionToken(() => useYard.getState().sessionToken)

// ── units → IndexedDB write-through (yard-plan boot cache) ──────────────────
// localStorage caps at ~5 MB and fails SILENTLY past it — with ~2,000 cars +
// damages the units snapshot stopped saving on heavier devices, so the plan
// opened empty and re-downloaded everything every time. IndexedDB has no such
// cap. Debounced; photos stripped (multi-hundred-KB base64 — cloud owns them);
// flushed when the tab hides (mobile PWAs die without beforeunload).
let unitsIdbTimer: ReturnType<typeof setTimeout> | null = null
let unitsIdbLastRef: Record<string, Unit> | null = null
let unitsIdbLastKeys: Set<string> | null = null
function flushUnitsIdb() {
  if (unitsIdbTimer) { clearTimeout(unitsIdbTimer); unitsIdbTimer = null }
  // สวิตช์โหมดตารางรถเปลี่ยนแล้ว (รอรีเฟรช): สำเนารถในเครื่องเป็นของโหมดเก่า ห้ามเขียนกลับลงแคชหลังล้างไปแล้ว
  if (useYard.getState().unitsModeChanged) return
  const units = useYard.getState().units
  // in-yard only: DEPARTED cars are excluded from the cache — and by leaving
  // them out of `keys`, any departed car still sitting in the IDB store from
  // an earlier version is deleted by the gone-diff below
  const live = Object.values(units).filter((u) => u.status !== 'DEPARTED')
  const vals = live.map((u) => (u.damages.length
    ? { ...u, damages: u.damages.map((d) => ({ ...d, photo: undefined, photos: undefined })) }
    : u))
  idbPutUnits(vals).catch((e) => console.error('[idb] units put', e))
  const keys = new Set(live.map((u) => u.vin))
  if (unitsIdbLastKeys) {
    const gone = [...unitsIdbLastKeys].filter((k) => !keys.has(k))
    if (gone.length) idbDeleteUnits(gone).catch(() => {})
  }
  unitsIdbLastKeys = keys
}
// ยาร์ดที่เลือกอยู่ → db (โหมด yard_units ใช้กรอง/เขียนแถวของยาร์ดนี้เมื่อผู้เรียกไม่ได้ระบุ)
db.setUnitsSite(useYard.getState().currentSite)
db.setCarsSite(useYard.getState().currentSite)
useYard.subscribe((s, prev) => { if (s.currentSite !== prev.currentSite) { db.setUnitsSite(s.currentSite); db.setCarsSite(s.currentSite) } })
useYard.subscribe((s) => {
  if (s.units === unitsIdbLastRef) return
  unitsIdbLastRef = s.units
  if (unitsIdbTimer) clearTimeout(unitsIdbTimer)
  unitsIdbTimer = setTimeout(flushUnitsIdb, 1500)
})
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => { if (unitsIdbTimer) flushUnitsIdb() })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && unitsIdbTimer) flushUnitsIdb()
  })
}

// ── ตำแหน่งรถ → ทุกเครื่องเห็นทันที ──────────────────────────────────────────
// The units table streams row-level changes, and when that stream is healthy
// every screen follows along. But it is one mechanism with one failure mode:
// if those events do not arrive — the table is not in the realtime publication,
// the socket is wedged, a proxy ate the frames — the yard plan simply stops
// changing and NOTHING in the app can tell. Ops re-locates a car, the admin's
// plan keeps showing the old spot, and only a page refresh puts it right.
//
// So every position this device writes is also ANNOUNCED on the broadcast bus,
// which needs no publication membership, and every client applies what it hears
// straight to its own plan. Two independent paths for the one thing the whole
// yard is looking at.
const posSig = (u?: Unit) =>
  u ? `${u.block ?? '-'}|${u.slot ?? 0}|${u.row ?? 0}|${u.status}` : ''
/** Last position known to be shared with the other clients — sent OR received.
 *  Comparing against it is what stops a received move being echoed straight
 *  back out again. */
const posShared = new Map<string, string>()
/** ตำแหน่งที่เพิ่งรับมาจากคลาวด์ (realtime / refresh / โหลด) ไม่ใช่การย้ายของเครื่องนี้ — ทำเครื่องหมายว่า
 *  "แชร์แล้ว" เพื่อไม่ให้ตัวกระจาย moves ประกาศมันซ้ำ: เครื่องที่ถือสำเนาเก่าเคยกระจายตำแหน่งเก่า
 *  (ที่เพิ่งดึงมา) ในนาม "การย้ายใหม่" ไปทับตำแหน่งที่คนเพิ่งยิงบนทุกเครื่อง (ตำแหน่งเด้งกลับ) */
function markAdopted(u: Unit | undefined) { if (u) posShared.set(u.vin, posSig(u)) }
const pendingMoves = new Map<string, MoveMsg>()
let movesTimer: ReturnType<typeof setTimeout> | null = null
/** More than a handful of cars changing at once is a bulk load / re-sync, not
 *  someone moving a car — those devices reconcile on their own. */
const MOVES_BROADCAST_MAX = 200

function flushMoves() {
  movesTimer = null
  if (!pendingMoves.size) return
  const moves = [...pendingMoves.values()]
  pendingMoves.clear()
  if (moves.length > MOVES_BROADCAST_MAX) return
  sendSync('moves', { siteId: useYard.getState().currentSite, moves } satisfies MovesPayload)
}

useYard.subscribe((s, prev) => {
  if (s.units === prev.units) return
  for (const vin in s.units) {
    const u = s.units[vin]
    const sig = posSig(u)
    if (posShared.get(vin) === sig) continue
    const first = prev.units[vin] === undefined
    posShared.set(vin, sig)
    if (first) continue // a car arriving from the initial load is not a move
    pendingMoves.set(vin, { vin, block: u.block, row: u.row, slot: u.slot, status: u.status, at: Date.now() })
  }
  if (pendingMoves.size && !movesTimer) movesTimer = setTimeout(flushMoves, 250)
})

onSync('moves', (p: MovesPayload) => {
  const moves = p?.moves
  if (!Array.isArray(moves) || !moves.length) return
  const sid = useYard.getState().currentSite
  if (p.siteId && sid && p.siteId !== sid) return // another yard's move
  useYard.setState((s) => {
    const units = { ...s.units }
    let hit = 0
    for (const m of moves) {
      const cur = units[m.vin]
      if (!cur) continue // this device does not hold the car — its own load will bring it
      // เหมือน realtime/refresh: ตำแหน่งที่เครื่องนี้เพิ่งยิง (ใหม่กว่า m.at) หรือยังรอส่งขึ้นคลาวด์ ต้องไม่ถูก
      // ประกาศเก่าทับ — ที่ผ่านมาช่องทางนี้รับทุกอย่างทันที จึงเป็นทางที่ตำแหน่งเด้งกลับได้
      const incoming: Unit = { ...cur, block: m.block, row: m.row, slot: m.slot, status: (m.status as Unit['status']) ?? cur.status, parkedAt: m.at }
      const next = attachPendingPlacement(s.pendingPlacements, keepNewerPlacement(cur, incoming))
      const sig = posSig(next)
      if (posSig(cur) === sig) { posShared.set(m.vin, sig); continue }
      posShared.set(m.vin, sig) // mark as shared BEFORE the set() so it is not echoed back
      units[m.vin] = next
      hit++
    }
    return hit ? { units } : s
  })
})

// ── รถซ้อนช่องกัน → จัดคันที่ใหม่ในแถวเดิม ────────────────────────────────────
// dedupeSlots() used to run on its own (a timer off this very subscription),
// silently re-numbering a car's depth whenever it LOOKED like two cars shared
// a square. ตำแหน่ง/โลเคชั่นต้องมาจากข้อมูลที่กรอกเข้าไปเท่านั้น (สแกนจริง /
// แอดมินแก้เอง) เท่านั้น — ระบบห้ามปรับเปลี่ยนเอง แม้ตอน "ดูเหมือน" ชนกันก็ตาม
// (ของเดิมก็เคยยอมรับเองว่าส่วนใหญ่ที่เห็นว่าชนกันไม่ใช่การชนกันจริง เครื่อง
// แค่ยังไม่รู้ว่ารถถูกย้ายไปที่อื่นแล้ว — เงียบๆ เขียนรถกลับเข้าเลนที่มันออก
// ไปแล้วจริง) เหลือไว้เป็นเครื่องมือกดเองเท่านั้น ดู StackedSlotRepair ใน
// Settings — ยังมี logic ยืนยันกับคลาวด์ก่อนขยับเหมือนเดิม แค่ต้องมีคนกดก่อน

// ── ทุกเครื่องเห็นผังเดียวกัน: นาฬิกากระทบยอดตำแหน่ง ──────────────────────────
// Realtime carries every move the moment it happens, but a websocket that drops
// an event — or a phone that was asleep — leaves that device drawing a plan
// nobody else sees, with nothing to correct it until someone reloads. Re-reading
// VIN + position is cheap (no defects), so do it on a timer and whenever the
// screen comes back, and adopt whatever the cloud says.
const PLACEMENT_RESYNC_MS = 3 * 60_000
if (typeof window !== 'undefined') {
  const resync = () => {
    // a backgrounded tab is nobody's screen — its full placement sweep every 3
    // minutes was pure database load with no one looking. The visibilitychange
    // listener below re-syncs the moment it comes back, so nothing is missed.
    if (document.visibilityState === 'hidden') return
    const s = useYard.getState()
    if (!s.loggedInUserId || !s.currentSite || !s.unitsCloudDone) return
    s.refreshPlacements().catch(() => {})
  }
  setInterval(resync, PLACEMENT_RESYNC_MS)
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') resync() })
  window.addEventListener('online', resync)
}

// ── syncBus receivers: another device changed the layout / trailers → refetch ──
onSync('blocks', async (p: { siteId?: string }) => {
  const siteId = p?.siteId
  if (!siteId) return
  const blocks = await db.fetchBlocks(siteId)
  useYard.setState((s) => ({ blocksBySite: { ...s.blocksBySite, [siteId]: blocks } }))
})
onSync('trailers', async (p: { siteId?: string }) => {
  const siteId = p?.siteId
  if (!siteId || useYard.getState().currentSite !== siteId) return
  const trailers = await db.fetchTrailers(siteId)
  useYard.setState({ trailers })
})
// another device changed a parking rule → adopt it. The broadcast carries the
// full policy list so online devices update instantly even without app_config;
// loadPolicies() (from the cloud) is the fallback for devices that reconnect.
onSync('policies', (p: { policies?: ParkingPolicy[] }) => {
  if (Array.isArray(p?.policies) && p.policies.length) useYard.setState({ policies: p.policies })
  else useYard.getState().loadPolicies().catch(() => {})
})
// another device saved / edited / removed a defect whose photos are too big for
// the realtime row stream — it names the cars here, and this client refreshes
// JUST those (one small per-VIN fetch) instead of the old full-site re-pull.
onSync('dmg', (p: { vins?: string[] }) => {
  const vins = (p?.vins ?? []).filter((v) => typeof v === 'string' && v)
  if (!vins.length || vins.length > 50) return
  db.fetchUnitsByVins(vins).then((cloud) => {
    if (!cloud.length) return
    useYard.setState((s) => {
      const units = { ...s.units }
      // never let the cloud copy erase a defect, or revert a move, still queued locally — หรือที่เพิ่งย้ายและกำลังเดินทางขึ้นคลาวด์
      // (keepNewerPlacement) และไม่กระจายตำแหน่งที่เพิ่งรับมาต่อเป็น moves (markAdopted)
      for (const u of cloud) {
        units[u.vin] = attachPendingPlacement(s.pendingPlacements, attachPendingDamages(s.pendingDamages, keepLocalPhotos(units[u.vin], keepNewerPlacement(units[u.vin], u))))
        markAdopted(units[u.vin])
      }
      return { units }
    })
    // คันที่หน้าจอนี้โหลดรูปไว้แล้ว → ดึงรูปชุดใหม่ด้วย (อีกเครื่องเพิ่งถ่าย/ลบรูป)
    const st = useYard.getState()
    for (const u of cloud) if (st.photoLoad[u.vin] === 'ok') st.loadPhotosFor(u.vin, { force: true }).catch(() => {})
  }).catch((e) => console.error('[db] dmg sync pull', e))
})

// ---------- demo GPS seeding ----------
const DEMO_DRIVERS = ['ก้องภพ', 'ณัฐวุฒิ', 'สุริยา', 'จิรายุ', 'พีรพล', 'อรรถพล', 'ชัยวัฒน์', 'วีรชัย', 'ธนกร', 'อนุชา']

function seedTrips(units: Record<string, Unit>): Trip[] {
  const rand = mulberry32(0x42d)
  const trips: Trip[] = []
  const list = Object.values(units).filter((u) => u.status === 'PARKED' || u.status === 'ASSIGNED')
  const now = Date.now()
  list.forEach((u, i) => {
    const dest = slotToLatLng(u.block, u.row, u.slot)
    const label = u.block ? `${u.block}${u.slot}.${u.row}` : 'Yard'
    const n = 1 + Math.floor(rand() * 3)
    let last: GpsPoint | undefined
    for (let k = 0; k < n; k++) {
      const daysAgo = (n - k) * (1 + Math.floor(rand() * 2))
      const startedAt = now - daysAgo * 86400000 - Math.floor(rand() * 6 * 3600000)
      const driver = DEMO_DRIVERS[(i + k) % DEMO_DRIVERS.length]
      const trip = makeDemoTrip(u.vin, driver, dest, label, startedAt, rand)
      trips.push(trip)
      last = trip.path[trip.path.length - 1]
    }
    if (last) { u.lastPos = last; u.tripCount = n }
  })
  trips.sort((a, b) => a.startedAt - b.startedAt)
  return trips
}

// ---------- derived selectors ----------
export function useUnits(): Unit[] {
  const units = useYard((s) => s.units)
  return useMemo(() => Object.values(units), [units])
}

/** The logged-in app user (null when logged out). */
export function useMe(): AppUser | null {
  return useYard((s) => s.appUsers.find((u) => u.id === s.loggedInUserId) ?? null)
}

/** Roles other than admin are field stations — they only ever see Yard Ops. */
export const isOpsOnlyRole = (role: UserRole | undefined | null): boolean => !!role && role !== 'admin'

export function useBlocks(): Block[] {
  const bySite = useYard((s) => s.blocksBySite)
  const site = useYard((s) => s.currentSite)
  return useMemo(() => bySite[site ?? '_global'] ?? [], [bySite, site])
}

export function useTrips(): Trip[] {
  return useYard((s) => s.trips)
}

export function tripsForVin(trips: Trip[], vin: string): Trip[] {
  return trips.filter((t) => t.vin === vin).sort((a, b) => b.startedAt - a.startedAt)
}
