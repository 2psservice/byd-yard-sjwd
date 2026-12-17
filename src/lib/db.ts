/**
 * Supabase CRUD layer
 * All functions are no-ops when Supabase is not configured (offline mode).
 * Call patterns: fire-and-forget for mutations, await for initial data load.
 */
import { supabase, isConfigured } from './supabase'
import { deviceId } from './heartbeat'
import { sendSync } from './syncBus'
import type { AppUser, Block, Damage, Site, Trailer, Unit } from '../types'
import type { DbDamage, DbTrailer, DbUnit, DbUnitWithDamages } from './database.types'
import type { TrackRow } from './excelTracking'
import { rowToDamage, DAMAGE_LIGHT_COLS, DAMAGE_LIGHT_COLS_BASIC } from './damageRow'
import type { StationCheck } from './stationChecks'
import type { WorkQueue } from '../store/useOps'
import * as yc from './yardCarsDb'

export { isConfigured } from './supabase'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * Retry a single Supabase write a few times with backoff before giving up —
 * yard wifi/cellular is flaky, and a one-shot fire-and-forget write (the
 * pattern used for gate-in / walk-around actions) previously dropped silently
 * on a transient network blip, leaving the change stuck on that one device.
 * Throws the last error after all attempts fail (caller decides how to surface it).
 */
async function withRetry<T>(fn: () => PromiseLike<{ error: unknown } & T>, attempts = 3): Promise<T> {
  let last: unknown
  for (let i = 0; i < attempts; i++) {
    const res = await fn()
    if (!res.error) return res
    last = res.error
    if (i < attempts - 1) await sleep(500 * (i + 1))
  }
  throw last
}

/**
 * Upsert many rows in parallel chunks, retrying failed chunks up to 2× — a big
 * defect import (16k+ rows) must not silently drop a chunk on a transient error.
 */
/** Rows written so far / rows in total — drives the import screen's % bar. */
export type ChunkProgress = (done: number, total: number) => void

async function bulkUpsert(table: string, rows: any[], chunkSize: number, onConflict: string, concurrency = 5, stripFallback?: (row: any) => any, onProgress?: ChunkProgress): Promise<void> {
  if (!rows.length) return
  const chunks: any[][] = []
  for (let i = 0; i < rows.length; i += chunkSize) chunks.push(rows.slice(i, i + chunkSize))
  let written = 0
  const runChunk = async (c: any[], attempt = 0): Promise<void> => {
    const { error } = await supabase.from(table).upsert(c, { onConflict })
    if (error) {
      // optional columns not migrated yet → retry the chunk without them
      if (stripFallback && isMissingColumn(error)) {
        const { error: e2 } = await supabase.from(table).upsert(c.map(stripFallback), { onConflict })
        if (!e2) return
      }
      if (attempt < 2) { await sleep(400 * (attempt + 1)); return runChunk(c, attempt + 1) }
      console.error(`[db] bulkUpsert ${table} gave up after retries`, error)
    }
    // a chunk that exhausted its retries still counts as finished — the bar must
    // reach the end, not stall at 94% on a partial failure the caller reports
    written += c.length
    onProgress?.(written, rows.length)
  }
  for (let i = 0; i < chunks.length; i += concurrency) {
    await Promise.all(chunks.slice(i, i + concurrency).map((c) => runChunk(c)))
  }
}

// ── แยกข้อมูลรายยาร์ด ขั้นที่ 2: โหมดตารางรถบนผัง ─────────────────────────────────────────
// 'units'      = เดิม: 1 แถวต่อ VIN (ย้ายยาร์ด = เปลี่ยนป้าย site_id)
// 'yard_units' = ใหม่: 1 แถวต่อ (ยาร์ด, VIN) — รถที่ผ่านหลายยาร์ดมีหลายแถว ไม่เขียนทับกัน
// สลับด้วยสวิตช์ app_config 'units_mode' ตอน cutover (supabase-yard-units-cutover.sql) ก่อนสลับ
// ทุกอย่างทำงานเหมือนเดิมทุกบรรทัด · ดู docs/site-separation-design.md §5.1 และ docs/cutover-step2.md
export type UnitsMode = 'units' | 'yard_units'
let unitsMode: UnitsMode = 'units'
/** ยาร์ดที่เลือกอยู่ (store ตั้งให้) — โหมด yard_units ใช้เมื่อผู้เรียกไม่ได้ระบุยาร์ด */
let unitsSite: string | null = null
/** VIN ที่รู้ว่ามีแถวทะเบียนรถ (units) แล้ว — แถว yard_units ทุกแถวที่อ่านเจอบอกเป็นนัยว่ามี (FK) */
const masterKnown = new Set<string>()
export const getUnitsMode = (): UnitsMode => unitsMode
export function setUnitsMode(m: UnitsMode): void { unitsMode = m }
export function setUnitsSite(siteId: string | null): void { unitsSite = siteId }
const yardMode = () => unitsMode === 'yard_units'
/** ตารางที่เก็บรถบนผัง ณ โหมดปัจจุบัน */
export const unitsTable = () => (yardMode() ? 'yard_units' : 'units')
/**
 * ยาร์ดที่ใช้กรองการอ่าน/เขียน — โหมดเดิมกรองเฉพาะเมื่อผู้เรียกระบุ (เหมือนเดิม) · โหมด yard_units ต้องมียาร์ดเสมอ
 * (ผู้เรียกระบุ > ยาร์ดที่เลือกอยู่) ถ้าไม่มี = ไม่อ่าน/ไม่เขียนอะไร ไม่ดึง "ทุกยาร์ด" มาปนกัน
 */
function unitsScope(siteId?: string | null): { site: string | null; none: boolean } {
  if (!yardMode()) return { site: siteId ?? null, none: false }
  const site = siteId ?? unitsSite
  return { site, none: !site }
}

/** สวิตช์จากคลาวด์: 'units' | 'yard_units' · null = ยังไม่ได้ตั้ง (ใช้ 'units') · undefined = อ่านไม่ได้ (ออฟไลน์/ล้ม) */
export async function fetchUnitsModeFlag(): Promise<UnitsMode | null | undefined> {
  if (!isConfigured()) return undefined
  const { data, error } = await supabase.from('app_config').select('value').eq('id', 'units_mode').maybeSingle()
  if (error) { if (error.code !== '42P01') console.error('[db] fetchUnitsModeFlag', error); return error.code === '42P01' ? null : undefined }
  const m = (data?.value as { mode?: string } | null | undefined)?.mode
  return m === 'yard_units' ? 'yard_units' : m === 'units' ? 'units' : null
}

/**
 * โหมด yard_units: ทะเบียนรถ (units) ต้องมีแถวของ VIN ก่อนเขียน yard_units (FK) — เพิ่มเฉพาะคันที่ยังไม่มี
 * (ignore-duplicates = ON CONFLICT DO NOTHING ไม่แก้ของเดิม ไม่ชน trigger ปิดแก้ units ไม่ปล่อย realtime)
 * คันที่อ่านเจอจาก yard_units อยู่ใน masterKnown แล้ว จึงแทบไม่มีคำขอเพิ่ม
 */
async function ensureMasters(units: Unit[]): Promise<void> {
  const seen = new Set<string>()
  const rows: Record<string, unknown>[] = []
  for (const u of units) {
    if (masterKnown.has(u.vin) || seen.has(u.vin)) continue
    seen.add(u.vin)
    const r = unitToRow(u) as Record<string, unknown>
    for (const c of PLACEMENT_COLS) delete r[c] // ทะเบียนรถไม่เก็บตำแหน่ง (ของยาร์ดล้วน ๆ)
    rows.push(r)
  }
  if (!rows.length) return
  for (let i = 0; i < rows.length; i += 200) {
    await withRetry(() => supabase.from('units').upsert(rows.slice(i, i + 200), { onConflict: 'vin', ignoreDuplicates: true }))
  }
  for (const v of seen) masterKnown.add(v)
}
/** เขียน yard_units ได้เฉพาะแถวที่มียาร์ด (site_id NOT NULL) */
function yardRows(units: Unit[]): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = []
  for (const u of units) {
    const r = unitToRow(u) as Record<string, unknown>
    if (!r.site_id) { console.error('[db] yard_units skip — unit has no yard', u.vin); continue }
    out.push(r)
  }
  return out
}

// ── แยกข้อมูลรายยาร์ด ขั้นที่ 3: โหมดตารางแถวรถ (docs/site-separation-design.md §5.2) ─────────────────
// 'tracking'  = เดิม: tracking_rows 1 แถวต่อ VIN ทั้งบริษัท + visits แถวรอบ
// 'yard_cars' = ใหม่: yard_cars 1 ระเบียนต่อ (ยาร์ด, VIN, รอบ) — เครื่องอ่านเฉพาะยาร์ดที่เลือก (lib/yardCarsDb.ts)
// สลับด้วย app_config 'cars_mode' ตอน cutover · ก่อนสลับทุกอย่างทำงานเหมือนเดิมทุกบรรทัด
export type CarsMode = 'tracking' | 'yard_cars'
let carsMode: CarsMode = 'tracking'
/** ยาร์ดที่เลือกอยู่ (store ตั้งให้) — โหมด yard_cars อ่าน/ลบเฉพาะยาร์ดนี้ */
let carsSite: string | null = null
export const getCarsMode = (): CarsMode => carsMode
export function setCarsMode(m: CarsMode): void { carsMode = m }
export function setCarsSite(siteId: string | null): void { carsSite = siteId }
export const getCarsSite = (): string | null => carsSite
const carsYard = () => carsMode === 'yard_cars'
/** ตาราง + ตัวกรอง realtime ของแถวรถ ณ โหมดปัจจุบัน */
export function carsRealtimeTarget(siteId: string | null): { table: string; filter?: string } {
  if (carsYard()) return { table: yc.YARD_CARS, filter: siteId ? `site_id=eq.${siteId}` : undefined }
  return { table: 'tracking_rows', filter: siteId ? `site=eq.${siteId}` : undefined }
}
export { knownSeq, shouldApplyYardCar, yardCarToTrackRow, noteMoveFrom, noteForce, yardLocalCount } from './yardCarsDb'
/** โหมด yard_cars: ยาร์ดอื่นที่รถอยู่ในลานตอนนี้ (null = ไม่มี / โหมดเดิม) · โยน error เมื่อถามคลาวด์ไม่ได้ */
export const arrivedElsewhere = (vin: string, siteId: string): Promise<string | null> =>
  carsYard() ? yc.arrivedElsewhere(vin, siteId) : Promise.resolve(null)

/** สวิตช์จากคลาวด์: null = ยังไม่ได้ตั้ง (ใช้ 'tracking') · undefined = อ่านไม่ได้ (ออฟไลน์/ล้ม) */
export async function fetchCarsModeFlag(): Promise<CarsMode | null | undefined> {
  if (!isConfigured()) return undefined
  const { data, error } = await supabase.from('app_config').select('value').eq('id', 'cars_mode').maybeSingle()
  if (error) { if (error.code !== '42P01') console.error('[db] fetchCarsModeFlag', error); return error.code === '42P01' ? null : undefined }
  const m = (data?.value as { mode?: string } | null | undefined)?.mode
  return m === 'yard_cars' ? 'yard_cars' : m === 'tracking' ? 'tracking' : null
}

// ── domain → row ─────────────────────────────────────────────────────────

function unitToRow(u: Unit): Omit<DbUnit, 'updated_at'> {
  return {
    vin:               u.vin,
    site_id:           u.site ?? (yardMode() ? unitsSite : null),
    model:             u.model,
    model_name:        u.modelName,
    variant:           u.variant ?? null,
    color:             u.color,
    color_hex:         u.colorHex ?? null,
    trailer:           u.trailer,
    lot:               u.lot ?? null,
    category:          u.category ?? null,
    weight_kg:         u.weightKg ?? null,
    status:            u.status,
    gate_in_at:        u.gateInAt        ? new Date(u.gateInAt).toISOString()        : null,
    gate_in_by:        u.gateInBy        ?? null,
    inspected:         u.inspected       ?? false,
    block:             u.block           ?? null,
    row:               u.row             ?? null,
    slot:              u.slot            ?? null,
    plan_mode:         u.planMode        ?? null,
    assigned_at:       u.assignedAt      ? new Date(u.assignedAt).toISOString()      : null,
    driver:            u.driver          ?? null,
    driving_started_at: u.drivingStartedAt ? new Date(u.drivingStartedAt).toISOString() : null,
    parked_at:         u.parkedAt        ? new Date(u.parkedAt).toISOString()        : null,
    last_pos:          (u.lastPos as object) ?? null,
    trip_count:        u.tripCount       ?? 0,
    imported_at:       new Date(u.importedAt).toISOString(),
  }
}

function damageToRow(vin: string, d: Damage): DbDamage {
  return {
    id:             d.id,
    vin,
    area:           d.area,
    type:           d.type,
    severity:       d.severity,
    note:           d.note           ?? null,
    // only include optional bilingual/remark keys when set — keeps bulk imports
    // off columns that may not be migrated yet (writes retry without them).
    ...(d.remark ? { remark: d.remark } : {}),
    ...(d.areaTh ? { area_th: d.areaTh } : {}),
    ...(d.itemTh ? { item_th: d.itemTh } : {}),
    photo_url:      d.photo          ?? d.photos?.[0] ?? null,
    photo_urls:     d.photos?.length  ? d.photos : null,
    recorded_at:    new Date(d.at).toISOString(),
    recorded_by:    d.by,
    source:         d.source         ?? null,
    station:        d.station        ?? null,
    item:           d.item           ?? null,
    category_ng:    d.categoryNG     ?? null,
    category_repair: d.categoryRepair ?? null,
    incharge:       d.incharge       ?? null,
    status_repair:  d.statusRepair   ?? null,
    repair_date:    d.repairDate     ? new Date(d.repairDate).toISOString() : null,
    repaired_by:    d.repairedBy     ?? null,
    repair_history: d.repairHistory  ?? null,
  }
}

// ── row → domain ─────────────────────────────────────────────────────────

export { rowToDamage }

/** Convert a units row to the domain type. Damages are passed in separately so
 *  realtime payloads (which carry no joined damages) can reuse this. */
export function parseUnitRow(r: DbUnit, damages: Damage[] = []): Unit {
  if (unitsMode === 'yard_units') masterKnown.add(r.vin) // แถวยาร์ดมีได้เพราะมีทะเบียนรถ (FK)
  return {
    vin:              r.vin,
    site:             r.site_id           ?? undefined,
    model:            r.model             ?? '',
    modelName:        r.model_name        ?? '',
    variant:          r.variant           ?? undefined,
    color:            r.color             ?? '—',
    colorHex:         r.color_hex         ?? undefined,
    trailer:          r.trailer           ?? 0,
    lot:              r.lot               ?? undefined,
    category:         (r.category         as Unit['category']) ?? undefined,
    weightKg:         r.weight_kg         ?? undefined,
    status:           r.status            as Unit['status'],
    gateInAt:         r.gate_in_at        ? new Date(r.gate_in_at).getTime()        : undefined,
    gateInBy:         r.gate_in_by        ?? undefined,
    inspected:        r.inspected,
    block:            r.block             ?? undefined,
    row:              r.row               ?? undefined,
    slot:             r.slot              ?? undefined,
    planMode:         (r.plan_mode        as Unit['planMode']) ?? undefined,
    assignedAt:       r.assigned_at       ? new Date(r.assigned_at).getTime()       : undefined,
    driver:           r.driver            ?? undefined,
    drivingStartedAt: r.driving_started_at ? new Date(r.driving_started_at).getTime() : undefined,
    parkedAt:         r.parked_at         ? new Date(r.parked_at).getTime()         : undefined,
    lastPos:          r.last_pos          as Unit['lastPos'] ?? undefined,
    tripCount:        r.trip_count,
    importedAt:       new Date(r.imported_at).getTime(),
    damages,
  }
}

function rowToUnit(r: DbUnitWithDamages): Unit {
  // โหมด yard_units: damages ซ้อนอยู่ใต้ทะเบียนรถ (yard_units → units → damages) · มี units ซ้อน = มีทะเบียนแน่
  const nested = (r as { units?: { damages?: DbDamage[] } | null }).units
  return parseUnitRow(r, (r.damages ?? nested?.damages ?? []).map(rowToDamage))
}

// ── unit operations ───────────────────────────────────────────────────────

/** รถ + defect แบบเบา (ไม่มีรูป) — ชุดคอลัมน์อยู่ที่ damageRow.ts */
export const UNITS_WITH_LIGHT_DAMAGES = `*, damages(${DAMAGE_LIGHT_COLS})`
/** select ของรถ + defect แบบเบา: โหมดเดิม embed damages จาก units ตรง ๆ · โหมด yard_units ผ่านทะเบียนรถ (FK vin) */
const unitsWithDamages = (damageCols: string) => (yardMode() ? `*, units(damages(${damageCols}))` : `*, damages(${damageCols})`)
/** run a units query with light damages, falling back to the basic column set
 *  ONLY on a missing-column error (an older database) */
async function selectUnitsLight(build: (cols: string) => any): Promise<{ data: any; error: any }> {
  let res = await build(unitsWithDamages(DAMAGE_LIGHT_COLS))
  if (res.error && isMissingColumn(res.error)) res = await build(unitsWithDamages(DAMAGE_LIGHT_COLS_BASIC))
  return res
}

/** Fetch specific units (+ damages) by VIN — the lane-compaction stale-guard
 *  uses this to check a car's REAL position before overwriting it. Throws on
 *  a query error so the caller can tell "offline" apart from "not found".
 *  Damages come WITHOUT photos (see DAMAGE_LIGHT_COLS); a screen that shows a
 *  car's photos asks for them separately (fetchDamagePhotosByVins). */
export async function fetchUnitsByVins(vins: string[], siteId?: string | null): Promise<Unit[]> {
  if (!isConfigured() || !vins.length) return []
  // โหมด yard_units: เฉพาะแถวของยาร์ดที่ระบุ/ที่เลือกอยู่ (รถ VIN เดียวกันที่ยาร์ดอื่นเป็นอีกแถว ไม่ปน)
  const scope = yardMode() ? unitsScope(siteId) : null
  if (scope?.none) return []
  const out: Unit[] = []
  for (let i = 0; i < vins.length; i += 200) {
    const slice = vins.slice(i, i + 200)
    const { data, error } = await selectUnitsLight((cols) => {
      let q = supabase.from(unitsTable()).select(cols).in('vin', slice)
      if (scope?.site) q = (q as any).eq('site_id', scope.site)
      return q
    })
    if (error) { console.error('[db] fetchUnitsByVins', error); throw error }
    for (const r of (data ?? []) as DbUnitWithDamages[]) out.push(rowToUnit(r))
  }
  return out
}

/** รูปของ Defect ทุกรายการของรถตามรายการ VIN — ดึงตอนคนเปิดดูรถคันนั้น (หรือตอน
 *  ออกรายงานรูป) คืน map: damage id → รูป · เฉพาะที่หาเจอและมีรูป */
export async function fetchDamagePhotosByVins(vins: string[]): Promise<Map<string, { photo?: string; photos?: string[] }>> {
  const out = new Map<string, { photo?: string; photos?: string[] }>()
  if (!isConfigured() || !vins.length) return out
  for (let i = 0; i < vins.length; i += 50) {
    const { data, error } = await supabase.from('damages').select('id, photo_url, photo_urls').in('vin', vins.slice(i, i + 50))
    if (error) { console.error('[db] fetchDamagePhotosByVins', error); throw error }
    for (const r of (data ?? []) as { id: string; photo_url: string | null; photo_urls: string[] | null }[]) {
      if (!r.photo_url && !r.photo_urls?.length) continue
      out.set(r.id, { photo: r.photo_url ?? r.photo_urls?.[0] ?? undefined, photos: r.photo_urls ?? undefined })
    }
  }
  return out
}

/**
 * Every car the CLOUD parks in one lane (a block's column), whatever this
 * device happens to hold locally.
 *
 * Depth down a lane ("คันที่ N") is picked as the first free number, and it was
 * picked from the local units cache — which fills page by page and is simply
 * incomplete on a phone opened a minute ago. Two devices then both handed out
 * คันที่ 1, two cars ended up claiming the same square, and the yard plan (one
 * car per square) drew four cars for a lane that holds five.
 *
 * `block` is matched on the caller's side: the column holds a block TAG whose
 * spelling varies (N / N1), and blockKeyOfTag is what normalises it.
 */
export async function fetchUnitsInLane(siteId: string | null, slot: number): Promise<Unit[]> {
  if (!isConfigured() || !slot) return []
  const scope = unitsScope(siteId)
  if (scope.none) return []
  const { data, error } = await selectUnitsLight((cols) => {
    let q = supabase.from(unitsTable()).select(cols).eq('slot', slot)
    if (scope.site) q = q.eq('site_id', scope.site)
    return q
  })
  if (error) { console.error('[db] fetchUnitsInLane', error); throw error }
  return ((data ?? []) as DbUnitWithDamages[]).map(rowToUnit)
}

/** โหลดรถทุกคัน (+ ความเสียหาย) จาก Supabase; กรองตาม site หากระบุ.
 *  Paginated — PostgREST caps a single request at 1,000 rows, so a >1,000-unit
 *  yard silently lost the tail (units past the cap never loaded → their damages
 *  "vanished" after refresh even though they were safely in the cloud).
 *  Throws (after a couple of retries) instead of returning a partial/empty
 *  list on error — a swallowed page used to silently drop up to 500 cars
 *  while the caller still treated the load as "complete", so two devices
 *  hitting a transient blip on different pages ended up showing different
 *  yard counts forever. The caller must retry the whole fetch on throw. */
/**
 * The columns that answer "which car is standing where" — everything the yard
 * plan, the find-a-car search and the ops-scan position card read. No defects,
 * no driver/trip history: about 200 bytes a car instead of ~5 kB.
 */
const PLACEMENT_SELECT = 'vin, site_id, model, model_name, color, color_hex, status, block, row, slot, parked_at, gate_in_at, imported_at'

/**
 * Every in-yard car's VIN + where it stands, straight from the cloud.
 *
 * Cheap enough to run on a timer: it is the yard plan's whole truth in a few
 * hundred bytes a car. Realtime keeps screens live, but a dropped event leaves
 * one device drawing a stale plan with nothing to correct it — this pass is
 * what makes every device converge on the same picture.
 */
export async function fetchUnitPlacements(siteId?: string | null, onPage?: (units: Unit[]) => void): Promise<Unit[]> {
  if (!isConfigured()) return []
  const scope = unitsScope(siteId)
  if (scope.none) return []
  siteId = scope.site
  const PAGE = 1000
  const out: Unit[] = []
  // KEYSET pagination (vin > last seen), not OFFSET. This sweep runs every few
  // minutes on every device, and with OFFSET the database re-walks and throws
  // away everything before each page — on a 15k-car site the last page alone
  // discards 15,000 index entries, every sweep, on every device. vin is the
  // unique primary key, so "after the last vin" lands each page in O(page).
  // The loop is sequential either way, so this costs the station nothing.
  let after = ''
  for (;;) {
    let q = supabase.from(unitsTable()).select(PLACEMENT_SELECT).neq('status', 'DEPARTED')
    if (siteId) q = (q as any).eq('site_id', siteId)
    if (after) q = (q as any).gt('vin', after)
    const { data, error } = await (q as any).order('vin').limit(PAGE)
    if (error) { console.error('[db] fetchUnitPlacements', error); throw error }
    const batch = ((data ?? []) as DbUnit[]).map((r) => parseUnitRow(r))
    if (batch.length) { out.push(...batch); onPage?.(batch); after = batch[batch.length - 1].vin }
    if (batch.length < PAGE) break
  }
  return out
}

export async function fetchAllUnits(
  siteId?: string | null,
  /** called with each page THE MOMENT it lands — lets the yard plan paint cars
   *  while the rest of the pull is still in flight, instead of holding every
   *  car back until the last page arrived */
  onPage?: (units: Unit[]) => void,
  /**
   * Called with VIN + position only, from a SEPARATE lightweight pass that runs
   * alongside the full one.
   *
   * The full pull joins every car's defect rows, so the first page a cold device
   * receives is megabytes and the yard plan stays empty for seconds — on a first
   * open there is no IndexedDB cache to draw from either. The placement columns
   * are a fraction of that and land first, so the plan fills in almost at once
   * and the defects/details flow in behind it.
   *
   * Measured on a 2,200-car yard: cars on the plan at ~1.2 s instead of ~2.5 s,
   * with the full load finishing at the same moment as before. The cost is the
   * one extra pass — its rows carry no defects, so it is a small fraction of the
   * full pull, and it is the only thing this buys speed with.
   */
  onPlacements?: (units: Unit[]) => void,
): Promise<Unit[]> {
  if (!isConfigured()) return []
  const scope = unitsScope(siteId)
  if (scope.none) return []
  siteId = scope.site
  const PAGE = 500
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
  // in-yard only: the units table keeps every car that EVER passed through
  // (20k+ DEPARTED history rows) while the plan needs the ~2k still on site —
  // pulling the history multiplied the load ~10× for cars no screen paints.
  // Departed cars' data stays safely in the cloud; per-VIN lookups still find
  // them (fetchUnitsByVins has no status filter).
  let total = 0
  for (let attempt = 0; ; attempt++) {
    let head = supabase.from(unitsTable()).select('vin', { count: 'exact', head: true }).neq('status', 'DEPARTED')
    if (siteId) head = (head as any).eq('site_id', siteId)
    const { count, error: cErr } = await head
    if (!cErr) { total = count ?? 0; break }
    if (attempt >= 2) { console.error('[db] fetchAllUnits count', cErr); throw cErr }
    await sleep(400 * (attempt + 1))
  }
  if (!total) return []
  const fetchPage = async (p: number, attempt = 0): Promise<Unit[]> => {
    // light damages (no photos) — see DAMAGE_LIGHT_COLS
    const { data, error } = await selectUnitsLight((cols) => {
      let q = supabase.from(unitsTable()).select(cols).neq('status', 'DEPARTED')
      if (siteId) q = (q as any).eq('site_id', siteId)
      return (q as any).order('vin').range(p * PAGE, p * PAGE + PAGE - 1)
    })
    if (error) {
      if (attempt < 2) { await sleep(400 * (attempt + 1)); return fetchPage(p, attempt + 1) }
      console.error('[db] fetchAllUnits page', p, error)
      throw error
    }
    const units = ((data ?? []) as DbUnitWithDamages[]).map(rowToUnit)
    if (units.length) onPage?.(units)
    return units
  }
  const pageCount = Math.ceil(total / PAGE)
  // fire the light pass FIRST but do not await it — it races the heavy one and,
  // being ~25× smaller, wins by a wide margin. A failure here is cosmetic: the
  // full pull below still delivers everything.
  if (onPlacements) {
    fetchUnitPlacements(siteId, onPlacements).catch((e) => console.error('[db] fetchAllUnits placements', e))
  }
  // ALL pages at once, on purpose. Throttling them (4 in flight) was tried to
  // spare the database and turned the pull into 8 sequential rounds — the
  // ops-scan station took many times longer to become usable, which is a cost
  // the yard pays and the database doesn't. Load is reduced where it does not
  // cost the operator time (the photo-heal loop, the per-defect full-site
  // re-pull, keyset paging above); this burst stays parallel.
  const pages = await Promise.all(Array.from({ length: pageCount }, (_, p) => fetchPage(p)))
  return pages.flat()
}

/** บันทึกหรืออัปเดตรถ 1 คัน (ไม่รวม damages) — retries on transient failure, throws if it never lands */
export async function upsertUnit(u: Unit): Promise<void> {
  if (!isConfigured()) return
  try {
    if (yardMode()) {
      const [row] = yardRows([u])
      if (!row) return
      await ensureMasters([u])
      await withRetry(() => supabase.from('yard_units').upsert(row, { onConflict: 'site_id,vin' }))
      return
    }
    await withRetry(() => supabase.from('units').upsert(unitToRow(u), { onConflict: 'vin' }))
  } catch (error) {
    console.error('[db] upsertUnit', u.vin, error)
    throw error
  }
}

/** บันทึกหรืออัปเดตรถหลายคันพร้อมกัน (batch) */
export async function upsertUnits(units: Unit[], onProgress?: ChunkProgress): Promise<void> {
  if (!isConfigured() || !units.length) return
  if (yardMode()) {
    // เหมือนโหมดเดิม: ไม่ throw (บาร์นำเข้าต้องไปถึง 100%) — ทะเบียนรถล้ม = แถวยาร์ดจะล้มตาม FK และถูก log
    await ensureMasters(units).catch((e) => console.error('[db] upsertUnits masters', e))
    await bulkUpsert('yard_units', yardRows(units), 200, 'site_id,vin', 5, undefined, onProgress)
    return
  }
  await bulkUpsert('units', units.map(unitToRow), 200, 'vin', 5, undefined, onProgress)
}

/**
 * Same write as upsertUnits, but for a live action (a relocation save, not a
 * big import) whose caller needs to KNOW whether it actually landed. bulkUpsert
 * is built for the import progress bar: a chunk that exhausts its retries still
 * counts as "finished" so the bar reaches 100%, which means it never rejects —
 * a caller like updateLocations() that queues a retry (pendingPlacements) only
 * in its .catch() never saw one, so a position write that permanently failed
 * was silently treated as a success while the car's Location-history line
 * (written separately, to a different table) kept the new spot — "ตำแหน่ง
 * ปัจจุบัน" stuck on the old one forever with nothing left to reconcile it.
 */
export async function upsertUnitsStrict(units: Unit[]): Promise<void> {
  if (!isConfigured() || !units.length) return
  try {
    if (yardMode()) {
      const rows = yardRows(units)
      if (!rows.length) return
      await ensureMasters(units)
      await withRetry(() => supabase.from('yard_units').upsert(rows, { onConflict: 'site_id,vin' }))
      return
    }
    await withRetry(() => supabase.from('units').upsert(units.map(unitToRow), { onConflict: 'vin' }))
  } catch (error) {
    console.error('[db] upsertUnitsStrict', units.map((u) => u.vin), error)
    throw error
  }
}

/** Where a car physically stands, plus who/when put it there. Owned exclusively
 *  by the yard-plan flows (driver, re-location, lane import, auto-park). */
const PLACEMENT_COLS = ['block', 'row', 'slot', 'plan_mode', 'assigned_at', 'driver', 'driving_started_at', 'parked_at'] as const

/**
 * Upsert units WITHOUT touching where they stand in the yard.
 *
 * PostgREST builds its column list from the keys present in the payload, so a
 * key that no row carries is left out of the ON CONFLICT DO UPDATE entirely —
 * the stored value survives. Dropping the placement columns is therefore the
 * difference between "update these cars" and "update these cars AND move them".
 *
 * The Co-Inspection import needs this: it only ever edits defects, but it ran
 * through the ordinary upsert, which writes block/row/slot as NULL for any unit
 * the local store could not supply a position for. Units load from the cloud
 * page-by-page, and the import also invents a bare unit for a VIN it has never
 * seen — so uploading a defect sheet mid-load quietly erased the yard-plan slot
 * (N0502 → ไม่พบ) of every car it touched, on every device.
 */
export async function upsertUnitKeepPlacement(u: Unit): Promise<void> {
  return upsertUnitsKeepPlacement([u])
}

export async function upsertUnitsKeepPlacement(units: Unit[], onProgress?: ChunkProgress): Promise<void> {
  if (!isConfigured() || !units.length) return
  const yard = yardMode()
  if (yard) await ensureMasters(units).catch((e) => console.error('[db] upsertUnitsKeepPlacement masters', e))
  const rows = (yard ? yardRows(units) : units.map((u) => unitToRow(u) as Record<string, unknown>)).map((r) => {
    for (const c of PLACEMENT_COLS) delete r[c]
    return r
  })
  await bulkUpsert(unitsTable(), rows, 200, yard ? 'site_id,vin' : 'vin', 5, undefined, onProgress)
}

/** ข้อมูลรถจากไฟล์ที่การนำเข้า/ตัวซ่อมรุ่น-สี เป็นเจ้าของ — ไม่มีสถานะ/ยาร์ด/ตำแหน่ง/เวลา Gate-in */
export interface CatalogPatch {
  vin: string
  /** ยาร์ดของแถว (โหมด yard_units ใช้เลือกแถว) */
  site?: string
  fields: Partial<Record<'model' | 'model_name' | 'variant' | 'color' | 'color_hex' | 'trailer' | 'lot' | 'site_id', string | number | null>>
}

/**
 * แก้เฉพาะข้อมูลรถจากไฟล์ของรถที่มีอยู่แล้ว (UPDATE ไม่ใช่ upsert — ไม่สร้างแถวใหม่)
 *
 * เดิม importUnits ส่งทั้งแถว (ยกเว้นตำแหน่ง) จากสำเนาในเครื่อง และตัวซ่อมรุ่น/สีใน App.tsx เรียกทุก 60 วิบนทุกเครื่อง
 * สำเนาที่ค้างจึงเขียนสถานะเก่าทับคลาวด์ — 10 ต.ค. 12:42 รถ NYB2 1,066 คันถูกเขียนในวินาทีเดียว: รถที่ออกไปแล้วกลับเป็น
 * EXPECTED, รถที่ตำแหน่งหายกลายเป็น PARKED ไม่มีช่อง. รวมคันที่ค่าเหมือนกันเป็นคำสั่งเดียว (ตัวซ่อมรุ่น/สีมักแก้ค่าเดียวกันทั้งล็อต)
 * เขียนลงตารางของโหมดปัจจุบัน (units / yard_units) — หลังสลับโหมด units ถูกปิดการแก้
 */
export async function patchUnitsCatalog(patches: CatalogPatch[]): Promise<void> {
  if (!isConfigured() || !patches.length) return
  const yard = yardMode()
  const groups = new Map<string, { site: string | null; fields: CatalogPatch['fields']; vins: string[] }>()
  for (const p of patches) {
    const site = yard ? (p.site ?? unitsSite) : null
    if (yard && !site) { console.error('[db] patchUnitsCatalog skip — unit has no yard', p.vin); continue }
    const key = JSON.stringify([site, Object.entries(p.fields).sort()])
    const g = groups.get(key) ?? { site, fields: p.fields, vins: [] }
    g.vins.push(p.vin)
    groups.set(key, g)
  }
  const jobs: (() => Promise<void>)[] = []
  for (const g of groups.values()) {
    for (let i = 0; i < g.vins.length; i += 200) {
      const vins = g.vins.slice(i, i + 200)
      jobs.push(async () => {
        try {
          await withRetry(() => {
            let q: any = supabase.from(unitsTable()).update(g.fields).in('vin', vins)
            if (g.site) q = q.eq('site_id', g.site)
            return q
          })
        } catch (e) { console.error('[db] patchUnitsCatalog', e) }
      })
    }
  }
  for (let i = 0; i < jobs.length; i += 5) await Promise.all(jobs.slice(i, i + 5).map((j) => j()))
}

/**
 * ลงทะเบียนรถใหม่ "ถ้ายังไม่มี" (INSERT … ON CONFLICT DO NOTHING) — ห้ามทับแถวที่มีอยู่แล้ว
 *
 * ปุ่ม Confirm Gate-in เรียก importUnits แล้ว gateIn ต่อกันทันที สองการเขียนวิ่งพร้อมกัน: เดิม importUnits ส่ง
 * status EXPECTED + gate_in ว่าง (ไม่แตะช่อง) ถ้าถึงคลาวด์หลัง gateIn (PARKED + WCL + เวลา) ก็ทับสถานะ/เวลาทิ้ง
 * เหลือช่อง WCL กับ EXPECTED — รถไม่ขึ้น WCL บนจอ (15 ต.ค. 97 คัน, ราวครึ่งหนึ่งของ Gate-in วันนั้น)
 * แบบ insert-only: ถึงก่อน = สร้างแถว แล้ว gateIn ทับตามปกติ · ถึงทีหลัง = ไม่ทำอะไร
 */
export async function insertUnitsIfAbsent(units: Unit[]): Promise<void> {
  if (!isConfigured() || !units.length) return
  const yard = yardMode()
  if (yard) await ensureMasters(units).catch((e) => console.error('[db] insertUnitsIfAbsent masters', e))
  const rows = yard ? yardRows(units) : units.map((u) => unitToRow(u) as Record<string, unknown>)
  for (let i = 0; i < rows.length; i += 200) {
    const chunk = rows.slice(i, i + 200)
    try {
      await withRetry(() => supabase.from(unitsTable()).upsert(chunk, { onConflict: yard ? 'site_id,vin' : 'vin', ignoreDuplicates: true }))
    } catch (e) { console.error('[db] insertUnitsIfAbsent', e) }
  }
}

/** Where a car stood when a move was decided, and where it should go. */
export interface PlacementGuard {
  vin: string
  /** the spot the decision was based on — the write applies only if the car is
   *  still there. `null` fields mean "was not parked anywhere". */
  from: { block?: string | null; row?: number | null; slot?: number | null }
}

/**
 * Move a car ONLY IF it is still standing where we last saw it.
 *
 * Reading the cloud before writing (laneFromCloud) closes the big hole, but not
 * the sliver between the read and the write: two phones can each read the same
 * free depth a moment apart and both write into it, and the second one wins
 * silently. Here the condition rides along WITH the write — Postgres matches
 * the row on vin AND its current spot, so a car somebody moved in between
 * simply matches nothing and the update touches zero rows. No extra round-trip,
 * and no way for the two to interleave.
 *
 * Returns true when the move applied, false when the car had already moved on
 * (the caller re-reads and tells the operator), and true (with `transportError`
 * set) on a failed request — that is not evidence of a conflict, and the yard
 * must not be told a move was rejected because the wifi blinked. `applied` thus
 * stays truthy either way for a caller that only cares "was this a real
 * conflict?", while `transportError` tells a caller that DOES need to know
 * whether the write actually reached the cloud (updateLocations queues it for
 * retry) that it did not.
 */
export async function updatePlacementIfUnchanged(
  guard: PlacementGuard, next: Unit,
): Promise<{ applied: true; transportError?: true } | { applied: false; current: { block?: string; row?: number; slot?: number } }> {
  if (!isConfigured()) return { applied: true }
  const yard = yardMode()
  const site = yard ? (next.site ?? unitsSite) : null
  if (yard && !site) { console.error('[db] updatePlacementIfUnchanged — no yard', guard.vin); return { applied: true, transportError: true } }
  const row = unitToRow(next) as Record<string, unknown>
  // an absent spot is NULL in Postgres and `= NULL` never matches, so the two
  // cases need different operators — otherwise an unparked car could never be
  // placed at all, every write reading as a conflict
  let q = supabase.from(unitsTable()).update(row).eq('vin', guard.vin)
  if (site) q = q.eq('site_id', site)
  for (const [col, v] of [['block', guard.from.block], ['row', guard.from.row], ['slot', guard.from.slot]] as const) {
    q = (v === null || v === undefined || v === '' ? q.is(col, null) : q.eq(col, v as never))
  }
  const { data, error } = await q.select('vin')
  // a failed request is not evidence of a conflict — the yard must not be told
  // a move was rejected because the wifi blinked. updateLocations retries it.
  if (error) { console.error('[db] updatePlacementIfUnchanged', guard.vin, error); return { applied: true, transportError: true } }
  if ((data ?? []).length > 0) return { applied: true }

  // Zero rows matched — but that has TWO causes, and only one is a conflict.
  // The car may simply have no units row yet (a placement whose first upload
  // never landed); an UPDATE can't create one, and calling that a conflict
  // would strand the car forever. Ask which it is.
  let rq = supabase.from(unitsTable()).select('vin, block, row, slot').eq('vin', guard.vin)
  if (site) rq = rq.eq('site_id', site)
  const { data: cur, error: readErr } = await rq.maybeSingle()
  if (readErr) { console.error('[db] updatePlacementIfUnchanged read-back', guard.vin, readErr); return { applied: true, transportError: true } }
  if (!cur) { await upsertUnits([next]); return { applied: true } } // never existed → create it
  const c = cur as { block?: string | null; row?: number | null; slot?: number | null }
  return { applied: false, current: { block: c.block ?? undefined, row: c.row ?? undefined, slot: c.slot ?? undefined } }
}

/** ลบรถ (cascade → ลบ damages + trips อัตโนมัติ) */
export async function deleteUnit(vin: string): Promise<void> {
  if (!isConfigured()) return
  if (yardMode()) { // ลบเฉพาะแถวของยาร์ดที่เลือก — ทะเบียนรถ/defect ของรถคันนี้ยังอยู่
    if (!unitsSite) return
    const { error } = await supabase.from('yard_units').delete().eq('site_id', unitsSite).eq('vin', vin)
    if (error) console.error('[db] deleteUnit', vin, error)
    return
  }
  const { error } = await supabase.from('units').delete().eq('vin', vin)
  if (error) console.error('[db] deleteUnit', vin, error)
}

/** Delete ALL units (damages + trips cascade via FK). Used by "clear data". */
export async function deleteAllUnits(): Promise<void> {
  if (!isConfigured()) return
  const { error } = await supabase.from(unitsTable()).delete().neq('vin', '')
  if (error) console.error('[db] deleteAllUnits', error)
}

/** Delete only THIS yard's units (damages + trips cascade). Includes untagged
 *  (site_id null) units — those render in every yard's view. The global
 *  deleteAllUnits wiped all five yards from one site's "clear data" button. */
export async function deleteUnitsForSite(siteId: string): Promise<void> {
  if (!isConfigured()) return
  const { error } = yardMode()
    ? await supabase.from('yard_units').delete().eq('site_id', siteId)
    : await supabase.from('units').delete().or(`site_id.eq.${siteId},site_id.is.null`)
  if (error) console.error('[db] deleteUnitsForSite', error)
}

export async function deleteTrailersForSite(siteId: string): Promise<void> {
  if (!isConfigured()) return
  const { error } = await supabase.from('trailers').delete().eq('site_id', siteId)
  if (error) console.error('[db] deleteTrailersForSite', error)
}

// ── damage operations ─────────────────────────────────────────────────────

/** Detect a Postgres unique-violation (23505) — the row is already there. */
function isDuplicateKey(e: unknown): boolean {
  const s = JSON.stringify(e ?? '')
  return s.includes('23505') || s.includes('duplicate key')
}
/** Detect a PostgREST "column does not exist" error (schema not yet migrated). */
function isMissingColumn(e: unknown): boolean {
  const s = JSON.stringify(e ?? '')
  return s.includes('PGRST204') || s.includes('42703') || s.includes('schema cache') || s.includes('does not exist')
}
/** Drop the optional (maybe-unmigrated) damage columns so a write still succeeds. */
function stripOptionalDamageCols<T extends object>(row: T): T {
  const { remark, area_th, item_th, ...rest } = row as Record<string, unknown>
  return rest as unknown as T
}

/** Does this defect carry photos? Only those rows outgrow Supabase Realtime's
 *  max_record_bytes, and only those need announcing on the sync bus — a
 *  photo-less row reaches every device intact on the row stream already. */
export const damageHasPhotos = (d: Pick<Damage, 'photo' | 'photos'>): boolean =>
  !!(d.photo || d.photos?.length)

/**
 * รูปที่ไม่ได้อยู่ในมือ ห้ามเขียนทับด้วยค่าว่าง
 *
 * สำเนา Defect ในเครื่องมักไม่มีรูป (แคช IndexedDB ตัดรูปทิ้ง · คิวรอส่งตัดรูปทิ้ง ·
 * ต่อไปจะเลิกโหลดรูปล่วงหน้าทั้งยาร์ด) แต่ตัวแปลงแถว (damageToRow) เขียน
 * photo_url / photo_urls = null เมื่อไม่มีรูป และการ upsert ทั้งแถวจะ "ทับ" รูปจริงใน
 * คลาวด์ด้วย null — รูปของช่างหายทั้งระบบจากการนำเข้าไฟล์หรือการแก้ข้อความธรรมดา
 * กฎ: แถวที่ไม่มีรูปในมือ ไม่ส่งคอลัมน์รูปเลย (PostgREST จะไม่แตะคอลัมน์ที่ไม่ได้ส่ง)
 * ส่วนแถวที่มีรูปจริงส่งตามปกติ — และต้องแยกคำขอกัน เพราะ PostgREST ใช้ "ยูเนียนของ
 * คีย์ทั้งคำขอ" เป็นรายการคอลัมน์ แถวที่ไม่มีคีย์จะถูกเติม null ให้เอง
 */
type DamageRowLike = { photo_url?: string | null; photo_urls?: string[] | null }
function stripPhotoCols<T extends DamageRowLike>(row: T): Omit<T, 'photo_url' | 'photo_urls'> {
  const { photo_url, photo_urls, ...rest } = row
  void photo_url; void photo_urls
  return rest
}
const rowHasPhotos = (row: DamageRowLike) => !!(row.photo_url || row.photo_urls?.length)

/** รูปของ Defect ตามรายการ id — ใช้ตอนจะแก้แถวที่เครื่องไม่มีรูปในมือ (ดึงของจริง
 *  มารวมก่อน จะได้ไม่เขียนทับด้วยชุดรูปที่ไม่ครบ) คืนเฉพาะที่หาเจอ */
export async function fetchDamagePhotos(ids: string[]): Promise<Map<string, { photo?: string; photos?: string[] }>> {
  const out = new Map<string, { photo?: string; photos?: string[] }>()
  if (!isConfigured() || !ids.length) return out
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await supabase.from('damages').select('id, photo_url, photo_urls').in('id', ids.slice(i, i + 100))
    if (error) { console.error('[db] fetchDamagePhotos', error); throw error }
    for (const r of (data ?? []) as { id: string; photo_url: string | null; photo_urls: string[] | null }[]) {
      out.set(r.id, { photo: r.photo_url ?? r.photo_urls?.[0] ?? undefined, photos: r.photo_urls ?? undefined })
    }
  }
  return out
}

export async function insertDamage(vin: string, d: Damage): Promise<void> {
  if (!isConfigured()) return
  const full = damageToRow(vin, d)
  // แถวใหม่ที่ไม่มีรูป: ไม่ส่งคอลัมน์รูป — ถ้า id นี้มีอยู่แล้วในคลาวด์ (คิวรอส่งส่งซ้ำ
  // หลังรีโหลด ซึ่งรูปถูกตัดทิ้งไปแล้ว) จะได้ไม่มีทางทับรูปจริง
  const row = rowHasPhotos(full) ? full : stripPhotoCols(full)
  // announce the VIN out-of-band: a photo-bearing damage row is too big for the
  // realtime row stream (its event arrives stripped, with no vin), and the old
  // fallback — every device re-pulling the ENTIRE site WITH photos — is what
  // saturated the database every time a station filed a defect.
  const announce = () => { if (damageHasPhotos(d)) sendSync('dmg', { vins: [vin] }) }
  try {
    await withRetry(() => supabase.from('damages').insert(row))
  } catch (error) {
    // the same damage id already in the cloud = an earlier write DID land but
    // its response was lost (flaky yard network). The retry queue re-sends
    // until it sees a success — a duplicate IS that success, so report it as
    // one instead of erroring forever on a defect that is safely stored.
    if (isDuplicateKey(error)) { announce(); return }
    // optional columns (remark / area_th / item_th) may not be migrated yet —
    // retry without them so the damage still saves (extra fields stay on this
    // device until the columns exist).
    if (isMissingColumn(error)) {
      const { error: e2 } = await supabase.from('damages').insert(stripOptionalDamageCols(row))
      if (!e2 || isDuplicateKey(e2)) { announce(); return }
    }
    console.error('[db] insertDamage', vin, error)
    throw error
  }
  announce()
}

export async function patchDamage(
  id: string,
  patch: Partial<Damage>,
  /** the damage's car — pass it when the patch may carry photos, so other
   *  devices can be told WHICH car to refresh (the photo payload itself is too
   *  big for the realtime row stream, whose event arrives body-stripped). */
  vin?: string,
): Promise<void> {
  if (!isConfigured()) return
  const row: Partial<DbDamage> = {}
  // Check KEY PRESENCE ('in'), not value !== undefined: a caller clearing an
  // optional field (e.g. the Damages-tab edit form emptying Cat NG) passes
  // `{ categoryNG: undefined }` on purpose — `patch.categoryNG !== undefined`
  // can't tell that apart from the key being absent entirely, so it silently
  // skipped the clear and the field never reached the cloud (only the local
  // store updated, so other devices kept the stale value forever).
  if ('note'           in patch) row.note           = patch.note ?? null
  if ('photo'          in patch) row.photo_url      = patch.photo ?? null
  if ('photos'         in patch) row.photo_urls     = patch.photos?.length ? patch.photos : null
  if ('categoryNG'     in patch) row.category_ng    = patch.categoryNG ?? null
  if ('categoryRepair' in patch) row.category_repair = patch.categoryRepair ?? null
  if ('incharge'       in patch) row.incharge       = patch.incharge ?? null
  if ('statusRepair'   in patch) row.status_repair  = patch.statusRepair ?? null
  if ('repairDate'     in patch) row.repair_date    = patch.repairDate ? new Date(patch.repairDate).toISOString() : null
  if ('repairedBy'     in patch) row.repaired_by    = patch.repairedBy ?? null
  if ('repairHistory'  in patch) row.repair_history = patch.repairHistory ?? null
  if ('severity'       in patch) row.severity       = patch.severity
  if ('area'           in patch) row.area           = patch.area
  if ('type'           in patch) row.type           = patch.type
  if ('item'           in patch) row.item           = patch.item ?? null
  if ('source'         in patch) row.source         = patch.source ?? null
  if ('station'        in patch) row.station        = patch.station ?? null
  if ('remark'         in patch) row.remark         = patch.remark ?? null
  if ('areaTh'         in patch) row.area_th        = patch.areaTh ?? null
  if ('itemTh'         in patch) row.item_th        = patch.itemTh ?? null
  // a patch that touches photos is the one whose realtime event arrives
  // stripped — announce the vin so receivers refetch just this car
  const announce = () => {
    if (vin && ('photo' in patch || 'photos' in patch)) sendSync('dmg', { vins: [vin] })
  }
  const { error } = await supabase.from('damages').update(row).eq('id', id)
  if (error) {
    // optional columns may not be migrated yet — retry without them so the rest
    // of the patch (repair status, etc.) still lands in the cloud.
    if (isMissingColumn(error)) {
      const stripped = stripOptionalDamageCols(row)
      // a patch of ONLY optional fields strips to {} — an empty update would
      // "succeed" while saving nothing; report the failure instead
      if (Object.keys(stripped).length) {
        const { error: e2 } = await supabase.from('damages').update(stripped).eq('id', id)
        if (!e2) { announce(); return }
      }
    }
    console.error('[db] patchDamage', id, error)
    return
  }
  announce()
}

export async function deleteDamage(id: string): Promise<void> {
  if (!isConfigured()) return
  const { error } = await supabase.from('damages').delete().eq('id', id)
  if (error) console.error('[db] deleteDamage', id, error)
}

export async function deleteDamages(ids: string[], onProgress?: ChunkProgress): Promise<void> {
  if (!isConfigured() || !ids.length) return
  const CHUNK = 200
  for (let i = 0; i < ids.length; i += CHUNK) {
    const { error } = await supabase.from('damages').delete().in('id', ids.slice(i, i + CHUNK))
    if (error) console.error('[db] deleteDamages chunk', i, error)
    onProgress?.(Math.min(i + CHUNK, ids.length), ids.length)
  }
}

// ── trailer operations ────────────────────────────────────────────────────

export async function fetchTrailers(siteId: string): Promise<Trailer[]> {
  if (!isConfigured()) return []
  const { data, error } = await supabase
    .from('trailers')
    .select('*')
    .eq('site_id', siteId)
  if (error) { console.error('[db] fetchTrailers', error); return [] }
  return ((data ?? []) as DbTrailer[]).map((r) => ({
    no:        r.no,
    plate:     r.plate     ?? undefined,
    arrived:   r.arrived,
    arrivedAt: r.arrived_at ? new Date(r.arrived_at).getTime() : undefined,
    driver:    r.driver    ?? undefined,
  }))
}

export async function upsertTrailer(siteId: string, t: Trailer): Promise<void> {
  if (!isConfigured()) return
  const { error } = await supabase
    .from('trailers')
    .upsert(
      {
        no:         t.no,
        site_id:    siteId,
        plate:      t.plate     ?? null,
        arrived:    t.arrived,
        arrived_at: t.arrivedAt ? new Date(t.arrivedAt).toISOString() : null,
        driver:     t.driver    ?? null,
      },
      { onConflict: 'no,site_id' },
    )
  if (error) console.error('[db] upsertTrailer', t.no, error)
}

/** Delete ALL trailers (every site). Used by "clear data". */
export async function deleteAllTrailers(): Promise<void> {
  if (!isConfigured()) return
  const { error } = await supabase.from('trailers').delete().gte('no', 0)
  if (error) console.error('[db] deleteAllTrailers', error)
}

// ── sites (FK parent of units / trailers — MUST exist before they sync) ─────

export async function fetchSites(): Promise<Site[]> {
  if (!isConfigured()) return []
  const { data, error } = await supabase.from('sites').select('id, name, code, custom, created_at')
  if (error) { console.error('[db] fetchSites', error); return [] }
  return ((data ?? []) as { id: string; name: string; code: string | null; custom: boolean | null; created_at: string | null }[])
    .map((r) => ({ id: r.id, name: r.name, code: r.code ?? undefined, custom: r.custom ?? false, createdAt: r.created_at ? new Date(r.created_at).getTime() : 0 }))
}

export async function upsertSites(sites: Site[]): Promise<void> {
  if (!isConfigured() || !sites.length) return
  const payload = sites.map((s) => ({ id: s.id, name: s.name, code: s.code ?? null, custom: s.custom ?? false }))
  const { error } = await supabase.from('sites').upsert(payload, { onConflict: 'id' })
  if (error) console.error('[db] upsertSites', error)
}

export async function deleteSite(id: string): Promise<void> {
  if (!isConfigured()) return
  const { error } = await supabase.from('sites').delete().eq('id', id)
  if (error) console.error('[db] deleteSite', error)
}

// ── app users (login accounts) — synced so a field role created on the
// admin's computer can actually log in from their own phone; without this,
// each device kept its own isolated user list and a new account only ever
// "existed" on whichever browser created it. ────────────────────────────────

/** null = fetch FAILED (offline / error) — callers must keep their local roster.
 *  Returning [] for an error made a transient failure look like an empty cloud,
 *  which re-seeded the whole local roster upward (resurrecting deleted users). */
// รายชื่อผู้ใช้อ่านจาก view ที่ไม่มีรหัสผ่าน · ตรวจรหัสผ่าน/เพิ่ม/แก้/ลบผู้ใช้ทำที่เซิร์ฟเวอร์ (supabase-security-phase1.sql)
// เดิมแอปดึงทั้งตาราง app_users รวมรหัสผ่านมาตรวจในเบราว์เซอร์ และเขียนผู้ใช้ตรงด้วย anon key
export async function fetchAppUsers(): Promise<AppUser[] | null> {
  if (!isConfigured()) return null
  let res: any = await supabase.from('app_users_public').select('id, name, role, username, active')
  // ยังไม่ได้รัน SQL ขั้นที่ 1 (ไม่มี view) — อ่านจากตารางเดิมแต่ไม่เอาช่องรหัสผ่าน
  if (res.error && isMissingColumn(res.error)) res = await supabase.from('app_users').select('id, name, role, username, active')
  if (res.error) { console.error('[db] fetchAppUsers', res.error); return null }
  return ((res.data ?? []) as { id: string; name: string; role: string; username: string; active: boolean | null }[])
    .map((r) => ({ id: r.id, name: r.name, role: r.role as AppUser['role'], username: r.username, active: r.active ?? true }))
}

/** ล็อกอินที่เซิร์ฟเวอร์ · null = ชื่อ/รหัสผิด · throw = ติดต่อคลาวด์ไม่ได้ */
export async function loginWithPassword(username: string, password: string): Promise<{ user: AppUser; token: string } | null> {
  const { data, error } = await supabase.rpc('sjwd_login', { p_username: username, p_password: password })
  if (error) throw error
  if (!data) return null
  const r = data as { id: string; name: string; role: string; username: string; active: boolean; token: string }
  return { user: { id: r.id, name: r.name, role: r.role as AppUser['role'], username: r.username, active: r.active }, token: r.token }
}

export async function logoutSession(token: string): Promise<void> {
  if (!isConfigured() || !token) return
  await supabase.rpc('sjwd_logout', { p_token: token })
}

/** เพิ่ม/แก้ผู้ใช้ (ต้องเป็นโทเค็นของ admin) · password ว่าง = คงเดิม · คืน id · THROWS เมื่อไม่สำเร็จ */
export async function adminSaveUser(token: string, u: Omit<AppUser, 'id' | 'password'> & { id?: string }, password?: string): Promise<string> {
  const { data, error } = await supabase.rpc('sjwd_admin_save_user', {
    p_token: token, p_id: u.id ?? null, p_name: u.name, p_role: u.role, p_username: u.username,
    p_active: u.active, p_password: password || null,
  })
  if (error) throw error
  return (data as { id: string }).id
}

/** ลบผู้ใช้ (ต้องเป็นโทเค็นของ admin) · THROWS เมื่อไม่สำเร็จ */
export async function adminDeleteUser(token: string, id: string): Promise<void> {
  const { error } = await supabase.rpc('sjwd_admin_delete_user', { p_token: token, p_id: id })
  if (error) throw error
}

// ── shared app config (key/value jsonb) — e.g. the default Unit-List view ────
/** Read a shared config blob by id. null when unset, table missing, or offline. */
/** เครื่องนี้รันแอปเวอร์ชันไหน (ดู lib/heartbeat) — ไม่ throw: ยังไม่มีตาราง / ออฟไลน์ = เงียบ */
export async function reportHeartbeat(row: import('./heartbeat').HeartbeatRow): Promise<boolean> {
  if (!isConfigured()) return false
  const { error } = await supabase.from('app_heartbeats').upsert({ ...row, last_seen: new Date().toISOString() }, { onConflict: 'device_id' })
  if (error) { if (error.code !== '42P01' && error.code !== 'PGRST205') console.warn('[db] reportHeartbeat', error.message); return false }
  return true
}

/**
 * สรุปการเปิดกล้องสแกน 1 ครั้ง (ทางดึงภาพ / ตัวถอดรหัส / ภาพว่าง / error / สแกนติดไหม) ลง client_build_log
 * (tbl = 'scan') — ใช้ตามเคสกล้อง "ภาพขึ้นแต่สแกนไม่ติด" บนเครื่องจริงที่เรายืมมาลองไม่ได้ · ไม่มีข้อมูลส่วนตัว
 * รหัสเครื่องกับเวอร์ชันแอปไปกับหัวคำขออยู่แล้ว (supabase.ts) · ไม่ throw
 */
/** รายงานเครื่องวันละครั้ง (รุ่น/RAM/เวลาโหลด) — client_build_log tbl='device' · ดู lib/deviceInfo */
export async function logDeviceReport(summary: Record<string, unknown>): Promise<boolean> {
  if (!isConfigured() || import.meta.env.DEV) return false
  const { error } = await supabase.from('client_build_log').insert({
    tbl: 'device',
    op: JSON.stringify(summary).slice(0, 1500),
    build: String(__BUILD_AT__),
    ua: typeof navigator !== 'undefined' ? navigator.userAgent.slice(0, 300) : null,
    device: deviceId(),
  })
  if (error) console.warn('[db] logDeviceReport', error.message)
  return !error
}

export async function logScanSession(summary: Record<string, unknown>): Promise<void> {
  if (!isConfigured() || import.meta.env.DEV) return
  const { error } = await supabase.from('client_build_log').insert({
    tbl: 'scan',
    op: JSON.stringify(summary).slice(0, 1500),
    build: String(__BUILD_AT__),
    ua: typeof navigator !== 'undefined' ? navigator.userAgent.slice(0, 300) : null,
    device: deviceId(),
  })
  if (error) console.warn('[db] logScanSession', error.message)
}

export async function fetchAppConfig<T = unknown>(id: string): Promise<T | null> {
  if (!isConfigured()) return null
  const { data, error } = await supabase.from('app_config').select('value').eq('id', id).maybeSingle()
  if (error) { if (error.code !== '42P01') console.error('[db] fetchAppConfig', error); return null } // 42P01 = table not migrated
  return (data?.value ?? null) as T | null
}
/** Like fetchAppConfig, but tells "no such row" (value null) from "could not read" — for a writer that
 *  must not rebuild a shared row from a stale local copy when the read merely failed. */
export async function readAppConfig<T = unknown>(id: string): Promise<{ ok: true; value: T | null } | { ok: false }> {
  if (!isConfigured()) return { ok: false }
  try {
    const { data, error } = await supabase.from('app_config').select('value').eq('id', id).maybeSingle()
    if (error) { console.error('[db] readAppConfig', error); return { ok: false } }
    return { ok: true, value: (data?.value ?? null) as T | null }
  } catch (e) { console.error('[db] readAppConfig', e); return { ok: false } }
}
/** Config rows whose id starts with `prefix`, newest id first (ids ending in a ms timestamp sort by time). */
export async function fetchAppConfigPrefix<T = unknown>(prefix: string, limit = 200): Promise<{ id: string; value: T }[] | null> {
  if (!isConfigured()) return null
  const { data, error } = await supabase.from('app_config').select('id, value').like('id', `${prefix}%`)
    .order('id', { ascending: false }).limit(limit)
  if (error) { if (error.code !== '42P01') console.error('[db] fetchAppConfigPrefix', error); return null }
  return (data ?? []) as { id: string; value: T }[]
}
/** Upsert a shared config blob (admin action). Throws so the caller can toast. */
export async function saveAppConfig(id: string, value: unknown): Promise<void> {
  if (!isConfigured()) throw new Error('cloud not configured')
  const { error } = await supabase.from('app_config').upsert({ id, value, updated_at: new Date().toISOString() }, { onConflict: 'id' })
  if (error) throw error
}

// ── yard-plan blocks (layout sync across devices) ───────────────────────────

function blockToRow(siteId: string, b: Block) {
  return {
    id: b.id, site_id: siteId, name: b.name, rows: b.rows, cols: b.cols, zone: b.zone,
    x: b.x ?? null, y: b.y ?? null, w: b.w ?? null, h: b.h ?? null, rot: b.rot ?? null,
    color: b.color ?? null, kind: b.kind ?? 'park', shape: b.shape ?? null,
    transposed: b.transposed ?? false,
  }
}

function rowToBlock(r: any): Block {
  return {
    id: r.id, name: r.name ?? r.id, rows: r.rows ?? 4, cols: r.cols ?? 10,
    zone: (r.zone as Block['zone']) ?? 'Y',
    x: r.x ?? undefined, y: r.y ?? undefined, w: r.w ?? undefined, h: r.h ?? undefined,
    rot: r.rot ?? undefined, color: r.color ?? undefined,
    kind: (r.kind as Block['kind']) ?? 'park',
    shape: (r.shape as Block['shape']) ?? undefined,
    transposed: r.transposed ?? undefined,
  }
}

export async function fetchBlocks(siteId: string): Promise<Block[]> {
  if (!isConfigured()) return []
  const { data, error } = await supabase.from('blocks').select('*').eq('site_id', siteId)
  if (error) { console.error('[db] fetchBlocks', error); return [] }
  return (data ?? []).map(rowToBlock)
}

/** Mirror a site's whole layout to the cloud: upsert every block, then prune
 *  cloud rows that no longer exist locally (covers delete + id rename). */
export async function replaceBlocks(siteId: string, blocks: Block[]): Promise<void> {
  if (!isConfigured()) return
  // NEVER prune with an empty list: the block-sync debounce could fire before
  // the cloud layout loaded, and an unfiltered delete then destroyed the whole
  // shared yard plan for every device. (Deleting the final block one-by-one
  // still works — the list has ≥1 entry until the last delete syncs.)
  if (!blocks.length) return
  const { error } = await supabase.from('blocks').upsert(blocks.map((b) => blockToRow(siteId, b)), { onConflict: 'site_id,id' })
  if (error) { console.error('[db] upsertBlocks', error); return } // don't prune if the upsert failed
  const keep = blocks.map((b) => `"${b.id}"`).join(',')
  const { error: e2 } = await supabase.from('blocks').delete().eq('site_id', siteId).not('id', 'in', `(${keep})`)
  if (e2) console.error('[db] pruneBlocks', e2)
}

// ── operation work queues (Operation page / station scan) ───────────────────
// Whole queue per row (items = jsonb) — queues are small (≤ a few hundred VINs).
// All functions tolerate the ops_queues table not existing yet (log + local-only).

function rowToQueue(r: any): WorkQueue {
  return {
    id: r.id, name: r.name ?? '', createdAt: r.created_at ? new Date(r.created_at).getTime() : 0,
    createdBy: r.created_by ?? undefined, items: (r.items as WorkQueue['items']) ?? [],
    site: r.site_id ?? undefined,
    // work category + sequence flag — without these every cloud round-trip
    // degraded the queue to name-guessing, mis-routing the PM/PDI date stamps
    type: (r.type as WorkQueue['type']) ?? undefined,
    kind: (r.kind as WorkQueue['kind']) ?? undefined,
  }
}

/** null = fetch failed (table missing / offline) — caller keeps local state. */
/** คิวงาน — ทั้งหมด หรือเฉพาะที่แก้หลัง `sinceIso` / เฉพาะ id ที่ระบุ (ดึงส่วนต่าง ลด egress: ทั้งชุด ~300 KB ต่อครั้ง) */
export async function fetchOpsQueues(opts: { sinceIso?: string; ids?: string[] } = {}): Promise<WorkQueue[] | null> {
  if (!isConfigured()) return null
  let q = supabase.from('ops_queues').select('*')
  if (opts.sinceIso) q = q.gt('updated_at', opts.sinceIso)
  if (opts.ids) q = q.in('id', opts.ids)
  const { data, error } = await q.order('created_at', { ascending: true })
  if (error) { console.error('[db] fetchOpsQueues', error); return null }
  return (data ?? []).map(rowToQueue)
}

/** id ของคิวทั้งหมดในคลาวด์ (เบามาก) — ใช้หาคิวที่ถูกลบ/คิวที่เครื่องนี้ยังไม่มี ตอนดึงส่วนต่าง */
export async function fetchOpsQueueIds(): Promise<string[] | null> {
  if (!isConfigured()) return null
  const { data, error } = await supabase.from('ops_queues').select('id')
  if (error) { console.error('[db] fetchOpsQueueIds', error); return null }
  return (data ?? []).map((r: { id: string }) => r.id)
}

export async function upsertOpsQueue(q: WorkQueue): Promise<void> {
  if (!isConfigured()) return
  const row = {
    id: q.id, site_id: q.site ?? null, name: q.name,
    created_at: new Date(q.createdAt).toISOString(), created_by: q.createdBy ?? null,
    items: q.items, updated_at: new Date().toISOString(),
    type: q.type ?? null, kind: q.kind ?? null,
  }
  // Retry, then THROW — never swallow. A failed write reported as success is
  // worse than no write: the next 'ops' sync replaces local queues with the
  // cloud copy, so the change the operator just made silently rolls back on
  // screen (a VIN moved to another lot "bounces" home a second later). The
  // caller holds the change until this resolves, and warns if it never does.
  let stripped = false
  await withRetry(async () => {
    const { type: _t, kind: _k, ...bare } = row
    const res = await supabase.from('ops_queues').upsert(stripped ? bare : row, { onConflict: 'id' })
    // type/kind columns may not be migrated yet (supabase-ops-queue-type.sql) —
    // drop them so the retry still syncs the queue itself
    if (res.error && isMissingColumn(res.error)) stripped = true
    if (res.error) console.error('[db] upsertOpsQueue', res.error)
    return res
  })
}

export async function deleteOpsQueue(id: string): Promise<void> {
  if (!isConfigured()) return
  // Retry, then THROW — same reason as upsertOpsQueue. A delete that fails but
  // reports success leaves the row in the cloud, and the next 'ops' sync pulls
  // it straight back: the queue the admin just deleted reappears on every
  // phone. The caller keeps a tombstone so it stays gone until the row is.
  await withRetry(async () => {
    const res = await supabase.from('ops_queues').delete().eq('id', id)
    if (res.error) console.error('[db] deleteOpsQueue', res.error)
    return res
  })
}

export async function clearOpsQueues(): Promise<void> {
  if (!isConfigured()) return
  const { error } = await supabase.from('ops_queues').delete().neq('id', '')
  if (error) console.error('[db] clearOpsQueues', error)
}

// ── bulk damage upsert (migration / resilience — onConflict id, FK-safe) ────

export async function upsertDamages(items: { vin: string; d: Damage }[], onProgress?: ChunkProgress): Promise<void> {
  if (!isConfigured() || !items.length) return
  // parallel chunks + retry — 16k+ defect rows finish in a few seconds and no
  // chunk is silently dropped on a transient error (that stranded ~6k rows before).
  // Every row carries the SAME key set (optional cols explicitly null): PostgREST
  // builds the column list from the union of keys per request, filling absent keys
  // with NULL — heterogeneous chunks were randomly NULLing remark/area_th/item_th
  // on rows that happened to share a chunk with a row that had them.
  const rows = items.map(({ vin, d }) => ({ remark: null, area_th: null, item_th: null, ...damageToRow(vin, d) }))
  // แยกสองกลุ่ม คนละคำขอ (ดู stripPhotoCols): แถวที่มีรูปจริงส่งครบ · แถวที่ไม่มีรูปในมือ
  // ไม่ส่งคอลัมน์รูป → รูปที่มีอยู่แล้วในคลาวด์ไม่ถูกทับด้วย null
  const withPhotos = rows.filter(rowHasPhotos)
  const withoutPhotos = rows.filter((r) => !rowHasPhotos(r)).map(stripPhotoCols)
  const total = rows.length
  let doneA = 0, doneB = 0
  const progress = onProgress ? () => onProgress(doneA + doneB, total) : undefined
  await Promise.all([
    bulkUpsert('damages', withPhotos, 500, 'id', 5, stripOptionalDamageCols, progress && ((n) => { doneA = n; progress() })),
    bulkUpsert('damages', withoutPhotos, 500, 'id', 5, stripOptionalDamageCols, progress && ((n) => { doneB = n; progress() })),
  ])
  // small interactive batches (admin edit / manual add) whose rows carry photos
  // announce their VINs, so other devices refresh just those cars. A file import
  // of thousands does NOT — its receivers converge through their own site pull,
  // and a broadcast that big would have every device fetch thousands of cars.
  const vins = [...new Set(items.filter(({ d }) => damageHasPhotos(d)).map((i) => i.vin))]
  if (vins.length && vins.length <= 50) sendSync('dmg', { vins })
}

/** Adds defect rows that are not in the cloud yet, for a person's action whose screen must KNOW it landed
 *  (Damages → เทียบไฟล์ Co → เพิ่มเข้าระบบ). Throws on failure. A row whose id the cloud already has is left
 *  exactly as it is (ON CONFLICT DO NOTHING): this device may not have heard that another device imported the
 *  same file and a person has since worked on that row. */
export async function upsertDamagesStrict(items: { vin: string; d: Damage }[]): Promise<void> {
  if (!isConfigured() || !items.length) return
  const rows = items.map(({ vin, d }) => stripPhotoCols({ remark: null, area_th: null, item_th: null, ...damageToRow(vin, d) }))
  for (let i = 0; i < rows.length; i += 200) {
    const chunk = rows.slice(i, i + 200)
    const opts = { onConflict: 'id', ignoreDuplicates: true }
    const { error } = await supabase.from('damages').upsert(chunk, opts)
    if (!error) continue
    // optional columns not migrated yet → the same rows without them
    if (isMissingColumn(error)) {
      await withRetry(() => supabase.from('damages').upsert(chunk.map(stripOptionalDamageCols), opts))
      continue
    }
    await withRetry(() => supabase.from('damages').upsert(chunk, opts))
  }
}

// ── tracking rows (master vehicle list — flexible JSONB columns) ────────────

type TrackRowRow = { vin: string; cells: Record<string, string> | null; updated_at: string | null; site?: string | null; history?: TrackRow['history'] | null; deleted_at?: string | null }
const toTrackRow = (r: TrackRowRow): TrackRow => ({
  vin: r.vin,
  cells: r.cells ?? {},
  updatedAt: r.updated_at ? new Date(r.updated_at).getTime() : undefined,
  site: r.site ?? undefined,
  history: r.history ?? undefined,
  deletedAt: r.deleted_at ? new Date(r.deleted_at).getTime() : undefined,
})

/**
 * One car's tracking row, straight from the cloud, by full VIN or ท้าย ≥3 ตัว.
 *
 * Every scan station resolves a VIN against THIS DEVICE'S copy of the rows, and
 * copies age at different rates per phone (a dead realtime socket, a fresh
 * install still mid first-load). The same sticker then scans fine on one phone
 * and reads "ไม่พบ VIN" on the next. This is the escape hatch: before a station
 * declares a car not found, it asks the cloud for that one car.
 */
export async function fetchTrackingRowsByVin(q: string): Promise<TrackRow[]> {
  if (carsYard()) return yc.fetchCarsByVinQuery(q)
  if (!isConfigured() || q.length < 3) return []
  const run = (cols: string) => {
    let query = supabase.from('tracking_rows').select(cols)
    // a full VIN matches exactly; a partial matches as a suffix (เลขท้าย)
    query = (q.length >= 17 ? query.eq('vin', q) : query.like('vin', `%${q}`)) as typeof query
    return (query as any).limit(6)
  }
  // the shrinking column sets exist ONLY for a database whose newer columns
  // aren't migrated yet — so walk them only on a missing-column error. Any
  // other failure (timeout, network) would fail all four identically, and
  // firing them anyway quadrupled the load on a database already in trouble.
  let res: any = await run('vin, cells, updated_at, site, history, deleted_at')
  if (res.error && isMissingColumn(res.error)) res = await run('vin, cells, updated_at, site, history')
  if (res.error && isMissingColumn(res.error)) res = await run('vin, cells, updated_at, site')
  if (res.error && isMissingColumn(res.error)) res = await run('vin, cells, updated_at')
  if (res.error) { console.error('[db] fetchTrackingRowsByVin', res.error); throw res.error }
  return ((res.data ?? []) as TrackRowRow[]).map(toTrackRow).filter((r) => !r.deletedAt)
}

/**
 * Fetch tracking rows from Supabase.
 * - `sinceMs` set → INCREMENTAL: only rows changed after that time (small, fast).
 * - omitted → FULL: all rows, fetched with every page IN PARALLEL (≈1 round-trip
 *   instead of 8 sequential ones → ~10s becomes ~1s).
 */
export async function fetchTrackingRows(sinceMs?: number): Promise<TrackRow[]> {
  if (carsYard()) {
    // ยาร์ดเดียวเสมอ — ยังไม่ได้เลือกยาร์ด = ไม่มีอะไรให้ดึง (ไม่ดึงทั้งบริษัทมาปน)
    if (!carsSite) return []
    return sinceMs ? yc.fetchSiteCarsSince(carsSite, sinceMs) : yc.fetchSiteCars(carsSite)
  }
  if (!isConfigured()) return []
  const PAGE = 1000
  const sinceIso = sinceMs ? new Date(sinceMs).toISOString() : null

  // Retried (yard wifi/cellular drops a page mid-pull often enough that one
  // blip used to fail the whole full sync) — see withRetry. The periodic
  // minute-resync (useTracking.ts) will call this again either way, but a
  // page that can survive one retry here needs one fewer 60s round trip to
  // finally land, and on a persistently flaky device that round trip may not
  // come — every attempt failing the same way is how a device gets stuck.
  const page = (from: number): Promise<TrackRowRow[]> =>
    withRetry(async () => {
      const run = (cols: string) => {
        let q: any = supabase.from('tracking_rows').select(cols).order('vin')
        if (sinceIso) q = q.gt('updated_at', sinceIso)
        return q.range(from, from + PAGE - 1)
      }
      // fall through the shrinking column sets ONLY on a missing-column error
      // (see fetchTrackingRowsByVin) — a timeout must not fan out into 4 scans
      let res: any = await run('vin, cells, updated_at, site, history, deleted_at')
      if (res.error && isMissingColumn(res.error)) res = await run('vin, cells, updated_at, site, history') // `deleted_at` column not migrated yet
      if (res.error && isMissingColumn(res.error)) res = await run('vin, cells, updated_at, site') // `history` column not migrated yet
      if (res.error && isMissingColumn(res.error)) res = await run('vin, cells, updated_at') // `site` column not migrated yet
      // THROW on a real failure. Returning [] here read as "short page = done",
      // so a pull that failed mid-way passed for complete — the caller then
      // stamped lastSync and the minute-sync (changed-rows-only) never went back
      // for the missing thousands. That is how two browsers ended up counting
      // 8 and 280 cars in a yard whose plan draws ~2,300.
      if (res.error) console.error('[db] fetchTrackingRows', res.error)
      return res
    }).then((res: any) => (res.data ?? []) as TrackRowRow[])

  // incremental deltas are small → walk sequentially
  if (sinceIso) {
    const out: TrackRow[] = []
    for (let from = 0; ; from += PAGE) {
      const batch = await page(from)
      for (const r of batch) out.push(toTrackRow(r))
      if (batch.length < PAGE) break
    }
    return out
  }

  // ── full pull: "ต่อจาก VIN สุดท้าย" (keyset) ไม่ใช่ OFFSET ──
  // OFFSET ยิ่งลึกยิ่งช้า (ต้องข้ามแถวนำหน้าทั้งหมด) ฐานข้อมูลตัดคำขอที่เกิน ~3 วินาที (57014 statement timeout):
  // วัดจริง 8 ต.ค. offset 15,000 = 1.1 s · 22,000 = 1.7 s · 30,000 และ 61,000 = ล้ม 3.2 s แต่ keyset ที่ตำแหน่งเดียวกัน
  // 0.9–1.4 s ทุกความลึก หน้าลึกล้ม → การซิงก์ทั้งรอบถูกทิ้ง ไม่ stamp lastSync → ลองใหม่ทุกนาทีทุกเครื่อง = error เป็นพันต่อวัน
  // แบ่งตารางเป็น STREAMS ช่วงด้วย "VIN ที่ตำแหน่ง k/STREAMS" (ถามเฉพาะคอลัมน์ vin เร็ว) แล้วแต่ละช่วงเดินต่อจาก VIN ท้ายหน้า
  // เรียงตามช่วง = เรียงตาม VIN เหมือนเดิม; แถวที่เพิ่มระหว่างดึงไม่ซ้ำไม่ขาด (เทียบ VIN ไม่ใช่ตำแหน่ง)
  const keysetPage = (lo: string | null, inclusive: boolean, hi: string | null): Promise<TrackRowRow[]> =>
    withRetry(async () => {
      const run = (cols: string) => {
        let q: any = supabase.from('tracking_rows').select(cols).order('vin').limit(PAGE)
        if (lo != null) q = inclusive ? q.gte('vin', lo) : q.gt('vin', lo)
        if (hi != null) q = q.lt('vin', hi)
        return q
      }
      let res: any = await run('vin, cells, updated_at, site, history, deleted_at')
      if (res.error && isMissingColumn(res.error)) res = await run('vin, cells, updated_at, site, history')
      if (res.error && isMissingColumn(res.error)) res = await run('vin, cells, updated_at, site')
      if (res.error && isMissingColumn(res.error)) res = await run('vin, cells, updated_at')
      // THROW เหมือน page(): หน้าที่หายเงียบ ๆ ทำให้เครื่องเข้าใจว่าซิงก์ครบ
      if (res.error) console.error('[db] fetchTrackingRows keyset', res.error)
      return res
    }).then((res: any) => (res.data ?? []) as TrackRowRow[])

  const pullRange = async (lo: string | null, hi: string | null): Promise<TrackRowRow[]> => {
    const out: TrackRowRow[] = []
    let cursor = lo
    let inclusive = true
    for (;;) {
      const batch = await keysetPage(cursor, inclusive, hi)
      for (const r of batch) out.push(r)
      if (batch.length < PAGE) return out
      cursor = batch[batch.length - 1].vin
      inclusive = false
      await new Promise<void>((r) => setTimeout(r, 0)) // ปล่อยเมนเธรด (parse/วาดหน้าจอ) ก่อนหน้าถัดไป
    }
  }

  // จุดแบ่งช่วง: count ผิดพลาด/ตารางเล็ก/ถามจุดแบ่งไม่ได้ → ช่วงเดียวต่อเนื่อง (ช้ากว่าแต่ถูกต้อง ไม่เดาว่าครบ)
  let bounds: string[] = []
  const { count, error: cntErr } = await supabase.from('tracking_rows').select('vin', { count: 'exact', head: true })
  if (cntErr || count == null) {
    if (cntErr) console.error('[db] fetchTrackingRows count', cntErr)
  } else if (count > PAGE * 2) {
    try {
      const got = await Promise.all(Array.from({ length: FULL_PULL_CONCURRENCY - 1 }, (_, i) => {
        const off = Math.floor(((i + 1) * count) / FULL_PULL_CONCURRENCY)
        return withRetry(async () => {
          const res: any = await supabase.from('tracking_rows').select('vin').order('vin').range(off, off)
          if (res.error) console.error('[db] fetchTrackingRows boundary', res.error)
          return res
        }).then((res: any) => (res.data?.[0]?.vin ?? null) as string | null)
      }))
      // เรียงและตัดซ้ำ: ตารางหดระหว่างทางทำให้จุดแบ่งหายหรือซ้ำได้ → ใช้เท่าที่ได้ ช่วงที่เหลือครอบคลุมเอง
      bounds = [...new Set(got.filter((v): v is string => !!v))].sort()
    } catch { bounds = [] }
  }
  const cuts: (string | null)[] = [null, ...bounds, null]
  const ranges = Array.from({ length: cuts.length - 1 }, (_, i) => ({ lo: cuts[i], hi: cuts[i + 1] }))
  const parts = await Promise.all(ranges.map((r) => pullRange(r.lo, r.hi)))
  return parts.flat().map(toTrackRow)
}

/** full pull แบ่งตารางเป็นกี่ช่วงดึงพร้อมกัน — เดิมยิง "ทุกหน้า" พร้อมกัน (62k แถว = 63 หน้า) แล้วหน้าลึก ๆ ล้มด้วย statement timeout
 *  ตอนนี้ดึงแบบ keyset (ต่อจาก VIN) กี่ช่วงขนานกัน (ดูคอมเมนต์ใน fetchTrackingRows) */
export const FULL_PULL_CONCURRENCY = 4
/** แถวของยาร์ดเดียว (loadSiteRows) ดึงพร้อมกันกี่หน้า */
export const SITE_PULL_CONCURRENCY = 4

/**
 * How many LIVE tracking rows the cloud holds (tombstones excluded) — one HEAD
 * request. The minute-sync compares this against the rows this device holds:
 * a device whose earlier pull silently truncated believes it is current
 * (lastSync says so) while missing thousands of rows, and only a number from
 * the cloud can reveal that. Returns null when it can't answer (offline /
 * legacy schema without deleted_at) — callers must treat null as "don't know",
 * never as zero.
 */
export async function countTrackingRows(): Promise<number | null> {
  if (carsYard()) return carsSite ? yc.countSiteCars(carsSite) : null
  if (!isConfigured()) return null
  let res = await supabase.from('tracking_rows').select('vin', { count: 'exact', head: true }).is('deleted_at', null)
  if (res.error && isMissingColumn(res.error)) {
    res = await supabase.from('tracking_rows').select('vin', { count: 'exact', head: true })
  }
  if (res.error || res.count == null) return null
  return res.count
}

/**
 * Fetch only the rows for one yard, filtered SERVER-SIDE — used to reveal the
 * active site fast on a fresh device (≈2 MB vs 11 MB) before the full
 * background sync (syncCloud) reconciles every site properly. Matches by
 * `site` tag (the primary way a row belongs to a yard everywhere else in the
 * app — see rowInSite in siteScope.ts) OR by a "Location yard" cell match on
 * the site's name/code, so a tagged row whose Location-yard cell is blank or
 * stale isn't quietly left out of what looks like a complete preview.
 *
 * On a real failure this THROWS rather than returning whatever page already
 * landed — a silent partial return here used to get written to IndexedDB and
 * marked "loaded" as if it were the whole yard, e.g. 17 cars showing where
 * ~980 exist, with nothing to correct it short of the next full sync actually
 * completing. Each page also retries a few times (withRetry) before giving up,
 * since yard wifi is exactly the kind of connection this preview exists for.
 */
export async function fetchTrackingRowsForSite(
  site: { id: string; name?: string; code?: string },
  /** called with each page as it lands, so the caller can paint progressively
   *  (the full list is still returned at the end) */
  onBatch?: (batch: TrackRow[]) => void,
): Promise<TrackRow[]> {
  if (carsYard()) return yc.fetchSiteCars(site.id, onBatch)
  if (!isConfigured()) return []
  const PAGE = 1000
  const seen = new Set<string>()
  const out: TrackRow[] = []
  const collect = (batch: TrackRowRow[]) => {
    const fresh: TrackRow[] = []
    for (const r of batch) {
      const tr = toTrackRow(r)
      if (tr.deletedAt || seen.has(tr.vin)) continue // skip tombstones + cross-filter dupes
      seen.add(tr.vin); out.push(tr); fresh.push(tr)
    }
    if (fresh.length && onBatch) onBatch(fresh)
  }
  // หน้าละ PAGE แถว ดึงทีละ SITE_PULL_CONCURRENCY หน้าพร้อมกัน — เดิมรอทีละหน้า: ยาร์ด NYB2 (20,580 แถว = 21 หน้า)
  // ใช้ 19 วินาทีจากการรอเครือข่ายล้วน ๆ (วัด 1→19.0 s, 4→5.1 s, 8→3.1 s) ส่วนจำกัดไว้ที่ 4 ไม่ใช่ทุกหน้าพร้อมกัน เพราะ
  // คำขอรถของยาร์ด (units) วิ่งอยู่ขนานกัน และมือถือเก่ารับ JSON หลายหน้าซ้อนกันไม่ไหว (ดู FULL_PULL_CONCURRENCY)
  // ผลของแต่ละหน้าถูกส่งเข้า collect/onBatch "เรียงตามเลขหน้า" เสมอ แม้หน้าท้ายเสร็จก่อน
  const fetchBy = async (apply: (q: any) => any) => {
    const fetchPage = (from: number): Promise<TrackRowRow[]> => {
      const run = (cols: string) => apply(supabase.from('tracking_rows').select(cols)).order('vin').range(from, from + PAGE - 1)
      return withRetry(async () => {
        let res: any = await run('vin, cells, updated_at, site, history, deleted_at')
        if (res.error && isMissingColumn(res.error)) res = await run('vin, cells, updated_at, site, history')
        if (res.error && isMissingColumn(res.error)) res = await run('vin, cells, updated_at, site')
        if (res.error && isMissingColumn(res.error)) res = await run('vin, cells, updated_at')
        if (res.error) console.error('[db] fetchTrackingRowsForSite', res.error)
        return res
      }).then((res: any) => (res.data ?? []) as TrackRowRow[])
    }
    const landed = new Map<number, TrackRowRow[]>()
    let nextFetch = 0 // หน้าถัดไปที่ต้องไปขอ
    let nextCollect = 0 // หน้าถัดไปที่ต้องส่งเข้า collect (ต้องเรียง)
    let end = Infinity // หน้าที่ไม่ต้องขออีกแล้ว (หลังเจอหน้าสั้น)
    let failed = false
    const worker = async () => {
      while (!failed) {
        const p = nextFetch++
        if (p >= end) return
        try { landed.set(p, await fetchPage(p * PAGE)) } catch (e) { failed = true; throw e } // ล้ม = โยน ไม่กลืนเป็นหน้าว่าง
        while (nextCollect < end && landed.has(nextCollect)) {
          const batch = landed.get(nextCollect)!
          landed.delete(nextCollect)
          collect(batch)
          if (batch.length < PAGE) end = nextCollect + 1
          nextCollect++
        }
      }
    }
    await Promise.all(Array.from({ length: SITE_PULL_CONCURRENCY }, worker))
  }
  await fetchBy((q) => q.eq('site', site.id))
  // แถวเก่าที่ "ยังไม่มีป้ายไซต์" แต่ช่อง Location yard ระบุยาร์ดนี้ — ต้องกรอง site is null ให้ตรงกับตัวนับ
  // (countTrackingRowsForSite) ไม่งั้นรอบนี้ดึงแถวของยาร์ดที่ติดป้ายแล้วซ้ำอีกทั้งชุด (NYB2: 20,469 แถว มีของเก่าจริงแค่ 111)
  // แล้วถูก seen ทิ้ง = ดาวน์โหลดเกือบ 2 เท่าโดยเปล่าประโยชน์
  for (const key of [site.name, site.code].filter(Boolean) as string[]) {
    await fetchBy((q) => q.is('site', null).eq('cells->>Location yard', key))
  }
  return out
}

/**
 * How many live rows the cloud holds for ONE yard — the target of the
 * "กำลังโหลด 60 RAI … 1,000 / 3,004" progress shown after a site is picked
 * (see useTracking.loadSiteRows). Same membership as fetchTrackingRowsForSite:
 * tagged with the site, plus untagged legacy rows whose Location-yard cell
 * names it. null = could not count (offline / timeout) → progress runs
 * without a target.
 */
export async function countTrackingRowsForSite(site: { id: string; name?: string; code?: string }): Promise<number | null> {
  if (carsYard()) return yc.countSiteCars(site.id)
  if (!isConfigured()) return null
  const count = async (apply: (q: any) => any): Promise<number | null> => {
    let res: any = await apply(supabase.from('tracking_rows').select('vin', { count: 'exact', head: true }).is('deleted_at', null))
    if (res.error && isMissingColumn(res.error)) res = await apply(supabase.from('tracking_rows').select('vin', { count: 'exact', head: true }))
    if (res.error || res.count == null) return null
    return res.count as number
  }
  try {
    const tagged = await count((q) => q.eq('site', site.id))
    if (tagged == null) return null
    let total = tagged
    for (const key of [site.name, site.code].filter(Boolean) as string[]) {
      const legacy = await count((q) => q.is('site', null).eq('cells->>Location yard', key))
      if (legacy == null) return null
      total += legacy
    }
    return total
  } catch { return null }
}

/** บันทึก/อัปเดตรายการรถ (batch ทีละ 500 แถว) · คืนแถวที่ฐานข้อมูลไม่รับ (โหมด yard_cars เท่านั้น — โหมดเดิมคืน []) */
export type PutSkip = yc.PutSkip
export async function upsertTrackingRows(rows: TrackRow[]): Promise<PutSkip[]> {
  if (carsYard()) return rows.length ? yc.putYardCars(rows.map(yc.trackRowToPut)) : []
  if (!isConfigured() || !rows.length) return []
  const CHUNK = 500
  for (let i = 0; i < rows.length; i += CHUNK) {
    const slice = rows.slice(i, i + CHUNK)
    // full payload; `deleted_at` is always written (null on a live row) so any
    // normal edit/import automatically clears an old tombstone → re-importing a
    // removed VIN brings it back cleanly.
    const full = (r: TrackRow) => ({
      vin: r.vin, cells: r.cells ?? {},
      updated_at: new Date(r.updatedAt ?? Date.now()).toISOString(),
      site: r.site ?? null,
      history: r.history ?? null,
      deleted_at: r.deletedAt ? new Date(r.deletedAt).toISOString() : null,
    })
    // progressively drop columns that may not be migrated yet, newest-added first
    const variants = [
      (r: TrackRow) => full(r),
      (r: TrackRow) => { const { deleted_at, ...rest } = full(r); return rest }, // no deleted_at
      (r: TrackRow) => { const { deleted_at, history, ...rest } = full(r); return rest }, // no history
      (r: TrackRow) => { const { deleted_at, history, site, ...rest } = full(r); return rest }, // no site
    ]
    let error: any = null
    for (const build of variants) {
      ;({ error } = await supabase.from('tracking_rows').upsert(slice.map(build), { onConflict: 'vin' }))
      if (!error) break
      // the next (smaller) variant only helps when a COLUMN was the problem —
      // on any other failure it's the same doomed write 4× over
      if (!isMissingColumn(error)) break
    }
    if (error) { console.error('[db] upsertTrackingRows chunk', i, error); throw error }
  }
  return []
}

/**
 * เพิ่มแถวที่คลาวด์ "ยังไม่มี" เท่านั้น (ON CONFLICT DO NOTHING) — ทางนำเข้าไฟล์ใช้ตัวนี้แทน upsert
 * เครื่องรู้จักเฉพาะแถวของยาร์ดตัวเอง รถที่อยู่ยาร์ดอื่นจึงดูเหมือน "ใหม่" และ upsert เขียนทับทั้งแถว
 * (27 ต.ค.: 466 คันที่ 3D LCB / 3D THUNGKRAT กลายเป็นแถว NYB2 Gate-out ประวัติหาย)
 * คืน VIN ที่เพิ่มได้จริง — VIN ที่ไม่อยู่ในผลคือมีในคลาวด์แล้ว (รวมแถวที่ถูกลบ) และไม่ถูกแตะ
 */
export async function insertTrackingRowsIfAbsent(rows: TrackRow[]): Promise<Set<string>> {
  const inserted = new Set<string>()
  if (carsYard() && isConfigured() && rows.length) {
    // "ยังไม่มี" = VIN นี้ไม่มีระเบียนที่ยาร์ดไหนเลย (ความหมายเดียวกับแถวเดียวต่อ VIN ของโหมดเดิม)
    const have = await yc.existingVins(rows.map((r) => r.vin))
    const fresh = rows.filter((r) => !have.has(r.vin))
    const skipped = new Set((await yc.putYardCars(fresh.map(yc.trackRowToPut))).map((x) => x.vin))
    for (const r of fresh) if (!skipped.has(r.vin)) inserted.add(r.vin)
    return inserted
  }
  if (!isConfigured() || !rows.length) return inserted
  const CHUNK = 500
  for (let i = 0; i < rows.length; i += CHUNK) {
    const slice = rows.slice(i, i + CHUNK).map((r) => ({
      vin: r.vin, cells: r.cells ?? {},
      updated_at: new Date(r.updatedAt ?? Date.now()).toISOString(),
      site: r.site ?? null,
      history: r.history ?? null,
      deleted_at: null,
    }))
    const { data, error } = await supabase.from('tracking_rows')
      .upsert(slice, { onConflict: 'vin', ignoreDuplicates: true }).select('vin')
    if (error) { console.error('[db] insertTrackingRowsIfAbsent chunk', i, error); throw error }
    for (const r of (data ?? []) as { vin: string }[]) inserted.add(r.vin)
  }
  return inserted
}

/** แถวรถตามรายการ VIN ทั้งชุด (รวมแถวที่ถูกลบ — ผู้เรียกดู deletedAt เอง) ทีละ 200 · ล้มเหลว = โยน */
/** The cars' cells and yard only (no history) — the Driver list reads where a Self drive queue's cars are now
 *  (16/12). One light read by primary key per 200 VINs; null = could not read (keep what the list shows). */
export async function fetchTrackingCellsByVins(vins: string[]): Promise<{ vin: string; site: string | null; cells: Record<string, string> }[] | null> {
  if (carsYard()) {
    try {
      return (await yc.fetchCarsByVins(vins)).filter((r) => !r.deletedAt).map((r) => ({ vin: r.vin, site: r.site ?? null, cells: r.cells }))
    } catch { return null }
  }
  if (!isConfigured() || !vins.length) return []
  const out: { vin: string; site: string | null; cells: Record<string, string> }[] = []
  try {
    for (let i = 0; i < vins.length; i += 200) {
      const { data, error } = await supabase.from('tracking_rows').select('vin, site, cells').in('vin', vins.slice(i, i + 200)).is('deleted_at', null)
      if (error) { console.error('[db] fetchTrackingCellsByVins', error); return null }
      out.push(...((data ?? []) as { vin: string; site: string | null; cells: Record<string, string> | null }[]).map((r) => ({ vin: r.vin, site: r.site, cells: r.cells ?? {} })))
    }
  } catch { return null }
  return out
}

export async function fetchTrackingRowsByVins(vins: string[]): Promise<TrackRow[]> {
  if (carsYard()) return yc.fetchCarsByVins(vins)
  if (!isConfigured() || !vins.length) return []
  const out: TrackRow[] = []
  const CHUNK = 200
  for (let i = 0; i < vins.length; i += CHUNK) {
    const slice = vins.slice(i, i + CHUNK)
    const { data, error } = await withRetry(() => supabase.from('tracking_rows')
      .select('vin, cells, updated_at, site, history, deleted_at').in('vin', slice))
    if (error) { console.error('[db] fetchTrackingRowsByVins', error); throw error }
    out.push(...((data ?? []) as TrackRowRow[]).map(toTrackRow))
  }
  return out
}

// ── station_checks — ช่องร่วมต่อคัน (PDI/PM/FINAL/ค่าวัด) แยกยาร์ดขั้นที่ 1 (lib/stationChecks.ts) ──
export interface DbStationCheck { vin: string; key: string; value: string; at: string | null; by: string | null; src: string | null; site_id: string | null; updated_at?: string }

/** เขียนช่องร่วมที่เปลี่ยน (เรียกจาก pushRows) — ทีละ 500 ล้มเหลว = โยน ให้ผู้เรียกจำไว้ส่งใหม่ */
export async function upsertStationChecks(items: StationCheck[]): Promise<void> {
  if (!isConfigured() || !items.length) return
  const CHUNK = 500
  for (let i = 0; i < items.length; i += CHUNK) {
    const slice = items.slice(i, i + CHUNK).map((c): DbStationCheck => ({
      vin: c.vin, key: c.key, value: c.value ?? '',
      at: c.at ? new Date(c.at).toISOString() : null, by: c.by ?? null, src: c.src ?? null, site_id: c.site ?? null,
      updated_at: new Date().toISOString(),
    }))
    const { error } = await withRetry(() => supabase.from('station_checks').upsert(slice, { onConflict: 'vin,key' }))
    if (error) { console.error('[db] upsertStationChecks chunk', i, error); throw error }
  }
}

/** ค่าช่องร่วมของรถตามรายการ VIN (เครื่องมือตรวจใน Settings / ขั้นถัดไปใช้อ่าน) */
export async function fetchStationChecksByVins(vins: string[]): Promise<StationCheck[]> {
  if (!isConfigured() || !vins.length) return []
  const out: StationCheck[] = []
  // PostgREST คืนสูงสุด 1,000 แถวต่อคำขอแล้ว "ตัดเงียบ ๆ" — 200 คัน × ~10 ช่อง (ลมยาง 4 ล้อ + SOC +
  // แรงดัน + สถานะ) เกินได้ง่าย เครื่องมือตรวจเคยรายงาน "ไม่มีในตาราง 2,482" ทั้งที่ตารางครบ
  // → ชุดละ 100 คัน และไล่หน้าด้วย range จนได้น้อยกว่าหน้า
  const PAGE = 1000
  for (let i = 0; i < vins.length; i += 100) {
    const slice = vins.slice(i, i + 100)
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await supabase.from('station_checks').select('vin, key, value, at, by, src, site_id')
        .in('vin', slice).order('vin').order('key').range(from, from + PAGE - 1)
      if (error) { console.error('[db] fetchStationChecksByVins', error); throw error }
      const batch = (data ?? []) as DbStationCheck[]
      for (const r of batch) out.push({ vin: r.vin, key: r.key, value: r.value ?? '', at: r.at ? new Date(r.at).getTime() : undefined, by: r.by ?? undefined, src: r.src ?? undefined, site: r.site_id ?? undefined })
      if (batch.length < PAGE) break
    }
  }
  return out
}

/** ช่องร่วมที่เปลี่ยนหลังเวลา since (ms) — ดึงส่วนต่างตามรอบซิงก์ (ขั้น 1b) · คืนพร้อม updated_at ล่าสุด
 *  ไล่หน้าแบบ keyset (updated_at, vin, key) — SQL แก้ทีละมากทำให้หลายพันช่องมีเวลาเดียวกันได้ */
export async function fetchStationChecksSince(since: number): Promise<{ items: StationCheck[]; maxUpdated: number }> {
  if (!isConfigured()) return { items: [], maxUpdated: since }
  const items: StationCheck[] = []
  let maxUpdated = since
  let cur: { u: string; vin: string; key: string } | null = null
  const sinceIso = new Date(since).toISOString()
  for (let guard = 0; guard < 200; guard++) {
    let q: any = supabase.from('station_checks').select('vin, key, value, at, by, src, site_id, updated_at')
    if (!cur) q = q.gt('updated_at', sinceIso)
    else {
      const k = (v: string) => `"${v.replace(/"/g, '\\"')}"`
      q = q.or(`updated_at.gt.${k(cur.u)},and(updated_at.eq.${k(cur.u)},vin.gt.${k(cur.vin)}),and(updated_at.eq.${k(cur.u)},vin.eq.${k(cur.vin)},key.gt.${k(cur.key)})`)
    }
    const { data, error } = await q.order('updated_at').order('vin').order('key').limit(1000)
    if (error) { console.error('[db] fetchStationChecksSince', error); throw error }
    const batch = (data ?? []) as DbStationCheck[]
    for (const r of batch) {
      items.push({ vin: r.vin, key: r.key, value: r.value ?? '', at: r.at ? new Date(r.at).getTime() : undefined, by: r.by ?? undefined, src: r.src ?? undefined, site: r.site_id ?? undefined })
      const u = r.updated_at ? new Date(r.updated_at).getTime() : 0
      if (u > maxUpdated) maxUpdated = u
    }
    if (batch.length < 1000) break
    const last = batch[batch.length - 1]
    cur = { u: last.updated_at ?? sinceIso, vin: last.vin, key: last.key }
  }
  return { items, maxUpdated }
}

/** ลบรถออกจาก Unit List — soft-delete (tombstone): เขียน `deleted_at` แทนการลบแถวจริง
 *  เพื่อให้ทุกเครื่อง (แม้เครื่องที่ยัง cache แถวนี้ไว้ใน IndexedDB) รู้ว่าถูกลบแล้ว
 *  และจะไม่อัปโหลดกลับขึ้น cloud อีก (ต้นเหตุ "ลบแล้วเด้งกลับมา"). */
export async function deleteTrackingRows(vins: string[]): Promise<void> {
  if (carsYard()) {
    if (!isConfigured() || !vins.length) return
    if (!carsSite) throw new Error('deleteTrackingRows: no yard selected')
    return yc.tombstoneSiteCars(carsSite, vins)
  }
  if (!isConfigured() || !vins.length) return
  const nowIso = new Date().toISOString()
  const CHUNK = 500
  for (let i = 0; i < vins.length; i += CHUNK) {
    const slice = vins.slice(i, i + CHUNK)
    let res = await supabase.from('tracking_rows')
      .upsert(slice.map((vin) => ({ vin, deleted_at: nowIso, updated_at: nowIso, cells: {} })), { onConflict: 'vin' })
    // a transient failure (timeout, network) deserves a retry of the SAME
    // tombstone write — the hard delete below is not a retry, it is a
    // different, worse operation
    if (res.error && !isMissingColumn(res.error)) {
      await sleep(600)
      res = await supabase.from('tracking_rows')
        .upsert(slice.map((vin) => ({ vin, deleted_at: nowIso, updated_at: nowIso, cells: {} })), { onConflict: 'vin' })
    }
    if (res.error) {
      if (isMissingColumn(res.error)) {
        // `deleted_at` column not migrated yet → the old hard delete is the
        // only tool this schema has. ONLY then — on a timeout this used to
        // hard-delete instead, silently dropping the tombstone every cached
        // device needs to learn the row is gone (the resurrection bug).
        const { error: dErr } = await supabase.from('tracking_rows').delete().in('vin', slice)
        if (dErr) console.error('[db] deleteTrackingRows', dErr)
      } else {
        console.error('[db] deleteTrackingRows tombstone', res.error)
        throw res.error // let the caller know the delete has NOT propagated
      }
    }
  }
}

/**
 * Which of these VINs the cloud has explicitly TOMBSTONED (deleted_at set).
 *
 * Deliberately asks "which were deleted", not "which are still alive": a VIN
 * the table has never heard of is not a deleted car. Queue items are built from
 * more than the tracking sheet, so treating absence as proof of deletion would
 * quietly throw away real work. Only a tombstone — the mark an admin's delete
 * leaves behind — counts.
 *
 * Throws on a query error so a caller offline never mistakes silence for
 * "deleted".
 */
export async function fetchDeletedVins(vins: string[]): Promise<Set<string>> {
  const dead = new Set<string>()
  if (!isConfigured() || !vins.length) return dead
  if (carsYard()) return yc.deletedVins(vins)
  for (let i = 0; i < vins.length; i += 200) {
    const slice = vins.slice(i, i + 200)
    const { data, error } = await supabase
      .from('tracking_rows').select('vin').in('vin', slice).not('deleted_at', 'is', null)
    // `deleted_at` not migrated yet → nothing can be tombstoned; nothing to purge
    if (error) {
      if (isMissingColumn(error)) return dead
      console.error('[db] fetchDeletedVins', error)
      throw error
    }
    for (const r of (data ?? []) as { vin: string }[]) dead.add(r.vin)
  }
  return dead
}

/** ล้าง tombstone เก่าทิ้งถาวร (แถวที่ถูก soft-delete นานเกิน `olderThanMs`) เพื่อไม่ให้ตารางบวม */
export async function purgeTrackingTombstones(olderThanMs: number): Promise<void> {
  if (carsYard()) return yc.purgeYardCarTombstones(olderThanMs)
  if (!isConfigured()) return
  const cutoff = new Date(Date.now() - olderThanMs).toISOString()
  const { error } = await supabase.from('tracking_rows').delete().not('deleted_at', 'is', null).lt('deleted_at', cutoff)
  if (error && error.code !== '42703') console.error('[db] purgeTrackingTombstones', error) // ignore "column doesn't exist"
}

export async function clearTrackingRows(): Promise<void> {
  if (carsYard()) { console.error('[db] clearTrackingRows: not available in yard_cars mode'); return }
  if (!isConfigured()) return
  const { error } = await supabase.from('tracking_rows').delete().neq('vin', '')
  if (error) console.error('[db] clearTrackingRows', error)
}

// ── visits (แถวรอบที่ปิดแล้ว — ตาราง supabase-visits.sql) ───────────────────────

import type { Visit } from './visits'

function visitToRow(v: Visit) {
  return {
    id: v.id, vin: v.vin, round: v.round, site_id: v.site ?? null,
    cells: v.cells, history: v.history ?? [],
    closed_at: v.closedAt ? new Date(v.closedAt).toISOString() : null,
    gate_out_at: v.gateOutAt ? new Date(v.gateOutAt).toISOString() : null,
    updated_at: new Date(v.updatedAt || Date.now()).toISOString(),
  }
}
function rowToVisit(r: any): Visit {
  return {
    id: String(r.id), vin: String(r.vin), round: Number(r.round) || 1, site: r.site_id ?? undefined,
    cells: (r.cells as Record<string, string>) ?? {}, history: (r.history as Visit['history']) ?? [],
    closedAt: r.closed_at ? new Date(r.closed_at).getTime() : 0,
    gateOutAt: r.gate_out_at ? new Date(r.gate_out_at).getTime() : 0,
    updatedAt: r.updated_at ? new Date(r.updated_at).getTime() : 0,
  }
}

/** null = fetch failed (table not created yet / offline) — caller keeps local state. */
/** แถวรอบ — ทั้งหมด หรือเฉพาะที่แก้หลัง `sinceIso` / เฉพาะ id ที่ระบุ (ทั้งตาราง ~1 MB ต่อครั้ง) */
export async function fetchVisits(opts: { sinceIso?: string; ids?: string[] } = {}): Promise<Visit[] | null> {
  // โหมด yard_cars: รอบที่ปิดเป็นระเบียนของยาร์ด — รถที่เพิ่งออกมากับ fetchTrackingRows แล้ว ไม่ถือแถวรอบทั้งบริษัท
  if (carsYard()) return []
  if (!isConfigured()) return null
  const out: Visit[] = []
  const PAGE = 1000
  for (let from = 0; ; from += PAGE) {
    let q = supabase.from('visits').select('*')
    if (opts.sinceIso) q = q.gt('updated_at', opts.sinceIso)
    if (opts.ids) q = q.in('id', opts.ids)
    const { data, error } = await q.order('id').range(from, from + PAGE - 1)
    if (error) { console.error('[db] fetchVisits', error); return null }
    for (const r of data ?? []) out.push(rowToVisit(r))
    if (!data || data.length < PAGE) break
  }
  return out
}

/** id ของแถวรอบทั้งหมดในคลาวด์ (เบา) — ใช้หาแถวที่ถูกลบ/แถวที่เครื่องนี้ยังไม่มี ตอนดึงส่วนต่าง */
export async function fetchVisitIds(): Promise<string[] | null> {
  if (carsYard()) return []
  if (!isConfigured()) return null
  const out: string[] = []
  const PAGE = 1000
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase.from('visits').select('id').order('id').range(from, from + PAGE - 1)
    if (error) { console.error('[db] fetchVisitIds', error); return null }
    for (const r of (data ?? []) as { id: string }[]) out.push(r.id)
    if (!data || data.length < PAGE) break
  }
  return out
}

/** true = landed (or nothing to do) · false = table missing / failed (caller keeps local copy and retries later) */
export async function upsertVisits(visits: Visit[]): Promise<boolean> {
  if (!isConfigured() || !visits.length) return true
  if (carsYard()) {
    // แก้แถวรอบ (bulkUpdate) = เขียนระเบียนปิดตรง ๆ ไม่ใช่ close_only
    try { await yc.putYardCars(visits.map((v) => ({ ...yc.visitToPut(v), close_only: false }))); return true } catch { return false }
  }
  const rows = visits.map(visitToRow)
  for (let i = 0; i < rows.length; i += 200) {
    const chunk = rows.slice(i, i + 200)
    let landed = false
    for (let attempt = 0; attempt < 3 && !landed; attempt++) {
      const { error } = await supabase.from('visits').upsert(chunk, { onConflict: 'id' })
      if (!error) { landed = true; break }
      // ตารางยังไม่ถูกสร้าง (supabase-visits.sql) — ไม่ต้องลองซ้ำ บอกผู้เรียกให้เก็บไว้ก่อน
      if (isMissingColumn(error)) { console.warn('[db] upsertVisits: visits table missing?', error); return false }
      console.error('[db] upsertVisits', error)
      await sleep(400 * (attempt + 1))
    }
    if (!landed) return false
  }
  return true
}

/**
 * แถวรอบที่เครื่องนี้สร้าง (ปิดรอบ / ตัวแปลงย้อนหลัง) — เพิ่มเฉพาะ id ที่คลาวด์ยังไม่มี (ON CONFLICT DO NOTHING)
 * แถวที่มีอยู่แล้วคือบันทึกจริงของรอบนั้น ห้ามทับ · 29–30 ต.ค. iPhone ที่สำเนาในเครื่องว่างสร้างใหม่ทั้ง ~1,400 แถว
 * จาก __trips แล้ว upsert ทับ — แถวของรถที่ __trips ถูกนำเข้าทับ (27 ต.ค.) เสียข้อมูล
 * คืน id ที่เพิ่มจริง · null = เขียนไม่ได้ (ตารางยังไม่มี / ล้มครบ 3 ครั้ง)
 */
export async function insertVisitsIfAbsent(visits: Visit[]): Promise<Set<string> | null> {
  const inserted = new Set<string>()
  if (!isConfigured() || !visits.length) return inserted
  // โหมด yard_cars: ปิดระเบียนของรอบนั้น (close_only — ระเบียนที่ปิดแล้วไม่ถูกทับ) · ไม่มียาร์ด = เขียนไม่ได้ ไม่นับว่าถึง
  if (carsYard()) {
    try {
      const skipped = new Set((await yc.putYardCars(visits.map(yc.visitToPut))).map((x) => `${x.vin}|${x.site}`))
      for (const v of visits) if (!skipped.has(`${v.vin}|${v.site ?? null}`)) inserted.add(v.id)
      return inserted
    } catch { return null }
  }
  const rows = visits.map(visitToRow)
  for (let i = 0; i < rows.length; i += 200) {
    const chunk = rows.slice(i, i + 200)
    let landed = false
    for (let attempt = 0; attempt < 3 && !landed; attempt++) {
      const { data, error } = await supabase.from('visits')
        .upsert(chunk, { onConflict: 'id', ignoreDuplicates: true }).select('id')
      if (!error) {
        for (const r of (data ?? []) as { id: string }[]) inserted.add(String(r.id))
        landed = true; break
      }
      if (isMissingColumn(error)) { console.warn('[db] insertVisitsIfAbsent: visits table missing?', error); return null }
      console.error('[db] insertVisitsIfAbsent', error)
      await sleep(400 * (attempt + 1))
    }
    if (!landed) return null
  }
  return inserted
}

/** true = landed · false = failed (caller keeps a tombstone-free local delete; the next load re-pulls the cloud copy) */
export async function deleteVisits(ids: string[], siteOf: (id: string) => string | undefined = () => undefined): Promise<boolean> {
  if (!isConfigured() || !ids.length) return true
  if (carsYard()) return yc.tombstoneVisits(ids, siteOf)
  for (let i = 0; i < ids.length; i += 200) {
    const { error } = await supabase.from('visits').delete().in('id', ids.slice(i, i + 200))
    if (error) { console.error('[db] deleteVisits', error); return false }
  }
  return true
}

// ── ev_charges (งานชาร์จแบต EV — ตาราง supabase-ev-charging.sql) ───────────────

import type { EvCharge, EvPause } from './evCharging'

const isoOrNull = (ms: number) => (ms ? new Date(ms).toISOString() : null)
const msOf = (s: unknown) => (s ? new Date(String(s)).getTime() || 0 : 0)
const pctOf = (v: unknown) => (v == null || v === '' ? null : Number(v))

function evToRow(c: EvCharge) {
  return {
    id: c.id, site_id: c.site ?? null, vin: c.vin, model: c.model, color: c.color, from_yard: c.from, remark: c.remark,
    vin_photo: c.vinPhoto,
    before_photo: c.beforePhoto, before_pct: c.beforePct, before_at: isoOrNull(c.beforeAt), before_by: c.beforeBy,
    after_photo: c.afterPhoto, after_pct: c.afterPct, after_at: isoOrNull(c.afterAt), after_by: c.afterBy,
    // only sent once the round has a pause: a round's pauses never shrink back to none, and leaving the
    // key out keeps every pause-free round writable on a table that hasn't had the column added yet
    ...(c.pauses?.length ? { pauses: c.pauses } : {}),
    updated_at: new Date(c.updatedAt || Date.now()).toISOString(),
  }
}
const pausesOf = (v: unknown): EvPause[] =>
  Array.isArray(v) ? v.filter((p) => p && Number(p.at)).map((p) => ({
    at: Number(p.at), by: String(p.by ?? ''), ...(p.until ? { until: Number(p.until), untilBy: String(p.untilBy ?? '') } : {}),
  })) : []
function rowToEv(r: any): EvCharge {
  return {
    id: String(r.id), site: r.site_id ?? undefined, vin: String(r.vin),
    model: r.model ?? '', color: r.color ?? '', from: r.from_yard ?? '', remark: r.remark ?? '',
    vinPhoto: r.vin_photo ?? '',
    beforePhoto: r.before_photo ?? '', beforePct: pctOf(r.before_pct), beforeAt: msOf(r.before_at), beforeBy: r.before_by ?? '',
    afterPhoto: r.after_photo ?? '', afterPct: pctOf(r.after_pct), afterAt: msOf(r.after_at), afterBy: r.after_by ?? '',
    pauses: pausesOf(r.pauses),
    updatedAt: msOf(r.updated_at),
  }
}

/** ev_charges.pauses มีหรือยัง (supabase-ev-charging.sql รุ่นที่มีปุ่มหยุดพัก) — false หลังเจอว่าไม่มี จนกว่าจะเปิดแอปใหม่
 *  หรือจนกว่าการดึงรอบชาร์จครั้งถัดไปจะเห็นคอลัมน์ */
let evPausesColumn = true
/** false = ตารางยังไม่มีคอลัมน์ pauses: เครื่องอื่นไม่เห็นการหยุดพัก (รถที่พักขึ้นว่ากำลังชาร์จ เวลานับต่อ) */
export const evPausesReady = (): boolean => evPausesColumn

/** รอบชาร์จของยาร์ดนี้ ที่เริ่มตั้งแต่ `sinceMs` + รอบที่ยังชาร์จอยู่ทั้งหมด (ไม่ว่าเริ่มเมื่อไร)
 *  null = ดึงไม่ได้ (ยังไม่ได้รัน SQL / ออฟไลน์) — ผู้เรียกใช้ของในเครื่องต่อ */
export async function fetchEvCharges(siteId: string | null, sinceMs: number): Promise<EvCharge[] | null> {
  if (!isConfigured()) return null
  const out = new Map<string, EvCharge>()
  const PAGE = 500
  const pull = async (open: boolean): Promise<boolean> => {
    for (let from = 0; ; from += PAGE) {
      let q = supabase.from('ev_charges').select('*')
      if (siteId) q = q.eq('site_id', siteId)
      q = open ? q.is('after_at', null) : q.gte('before_at', new Date(sinceMs).toISOString())
      const { data, error } = await q.order('before_at', { ascending: false }).range(from, from + PAGE - 1)
      if (error) { console.error('[db] fetchEvCharges', error); return false }
      for (const r of data ?? []) {
        // select('*') returns every column the table has — a row without the key means the column was never added,
        // so a pause saved on one phone can't reach any other device (it read as still charging there)
        evPausesColumn = 'pauses' in r
        out.set(String(r.id), rowToEv(r))
      }
      if (!data || data.length < PAGE) return true
    }
  }
  if (!(await pull(false)) || !(await pull(true))) return null
  return [...out.values()]
}

/** รอบชาร์จตาม id (รอบที่เครื่องนี้ยังเห็นว่าชาร์จอยู่ แต่คลาวด์ไม่ส่งมาในรายการ "ยังชาร์จ" แล้ว) —
 *  null = ดึงไม่ได้ · id ที่ไม่อยู่ในผล = ถูกลบจากคลาวด์ */
export async function fetchEvChargesByIds(ids: string[]): Promise<EvCharge[] | null> {
  if (!isConfigured()) return null
  if (!ids.length) return []
  const out: EvCharge[] = []
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await supabase.from('ev_charges').select('*').in('id', ids.slice(i, i + 100))
    if (error) { console.error('[db] fetchEvChargesByIds', error); return null }
    for (const r of data ?? []) out.push(rowToEv(r))
  }
  return out
}

/** 'ok' = ขึ้นคลาวด์ครบ · 'no-pauses' = ขึ้นแล้วทุกช่อง ยกเว้นช่วงหยุดพัก (ตารางยังไม่มีคอลัมน์ pauses —
 *  ผู้เรียกเก็บรอบนี้ไว้ในเครื่องแล้วส่งใหม่หลังรัน SQL) · 'fail' = ตารางยังไม่มี / เน็ตหลุด */
export async function upsertEvCharge(c: EvCharge): Promise<'ok' | 'no-pauses' | 'fail'> {
  if (!isConfigured()) return 'ok'
  let row: Record<string, unknown> = evToRow(c)
  let dropped = false
  for (let attempt = 0; attempt < 3; attempt++) {
    const { error } = await supabase.from('ev_charges').upsert(row, { onConflict: 'id' })
    if (!error) return dropped ? 'no-pauses' : 'ok'
    if (isMissingColumn(error)) {
      // the pauses column may be the only thing missing — land the rest of the round (photos, %, times)
      // now, and say so, instead of holding the whole round off the cloud
      if ('pauses' in row && !dropped) {
        console.warn('[db] upsertEvCharge: ev_charges.pauses missing — run supabase-ev-charging.sql', error)
        const { pauses: _drop, ...rest } = row
        row = rest; dropped = true; attempt--
        continue
      }
      console.warn('[db] upsertEvCharge: ev_charges table missing?', error); return 'fail'
    }
    console.error('[db] upsertEvCharge', error)
    await sleep(400 * (attempt + 1))
  }
  return 'fail'
}

/** รอบชาร์จที่เริ่มหรือจบในช่วง [fromMs, toMs) — เฉพาะเวลาและ % (ไม่ดึงรูป) สำหรับยอดรายเดือนย้อนหลัง
 *  null = ดึงไม่ได้ (ยังไม่ได้รัน SQL / ออฟไลน์) */
export async function fetchEvTimes(siteId: string | null, fromMs: number, toMs: number): Promise<EvCharge[] | null> {
  if (!isConfigured()) return null
  const a = new Date(fromMs).toISOString(), b = new Date(toMs).toISOString()
  const out: EvCharge[] = []
  const PAGE = 1000
  for (let from = 0; ; from += PAGE) {
    const cols = `id,site_id,vin,model,before_pct,before_at,after_pct,after_at,updated_at${evPausesColumn ? ',pauses' : ''}`
    let q = supabase.from('ev_charges').select(cols)
    if (siteId) q = q.eq('site_id', siteId)
    q = q.or(`and(before_at.gte."${a}",before_at.lt."${b}"),and(after_at.gte."${a}",after_at.lt."${b}")`)
    const { data, error } = await q.order('id').range(from, from + PAGE - 1)
    // table not yet given the pauses column: read the times without it (no paused time to take off)
    if (error && evPausesColumn && isMissingColumn(error)) { evPausesColumn = false; out.length = 0; from = -PAGE; continue }
    if (error) { console.error('[db] fetchEvTimes', error); return null }
    for (const r of data ?? []) out.push(rowToEv(r))
    if (!data || data.length < PAGE) break
  }
  return out
}

// ── driver_trips (เที่ยวขับของ Driver — supabase-driver-trips.sql) ─────────────────────────────
import { tripToRow, rowToTrip, markTripsSynced, type DriverTripRow } from './driverTrips'
import type { Trip } from '../types'
let driverTripsMissing = false
const tripTableMissing = (e: { code?: string; message?: string } | null) =>
  !!e && (e.code === '42P01' || e.code === 'PGRST205' || /driver_trips/.test(e.message ?? ''))

/** Save one finished drive. false = not saved (table not created yet, or the write failed). */
export async function upsertDriverTrip(t: Trip, site?: string | null): Promise<boolean> {
  return upsertDriverTrips([{ trip: t, site }])
}

/** Save finished drives (one batch). Marks them synced on this device when the cloud accepts them. */
export async function upsertDriverTrips(items: { trip: Trip; site?: string | null }[]): Promise<boolean> {
  if (!isConfigured() || driverTripsMissing || !items.length) return false
  const rows = items.map(({ trip, site }) => tripToRow(trip, site))
  for (let attempt = 0; attempt < 3; attempt++) {
    const { error } = await supabase.from('driver_trips').upsert(rows, { onConflict: 'id' })
    if (!error) { markTripsSynced(rows.map((r) => r.id)); return true }
    if (tripTableMissing(error)) { driverTripsMissing = true; console.warn('[db] driver_trips table missing — run supabase-driver-trips.sql'); return false }
    console.error('[db] upsertDriverTrip', error)
    await sleep(400 * (attempt + 1))
  }
  return false
}

/** One car's drives, oldest first. null = cloud unavailable (table missing / offline). */
export async function fetchDriverTrips(vin: string): Promise<Trip[] | null> {
  if (!isConfigured() || driverTripsMissing) return null
  const { data, error } = await supabase.from('driver_trips').select('*').eq('vin', vin).order('started_at').limit(200)
  if (error) {
    if (tripTableMissing(error)) driverTripsMissing = true
    else console.error('[db] fetchDriverTrips', error)
    return null
  }
  return (data as DriverTripRow[]).map(rowToTrip)
}

/** A yard's drives since `sinceIso`, oldest first (Tracking page). null = cloud unavailable. */
export async function fetchSiteDriverTrips(siteId: string, sinceIso: string): Promise<Trip[] | null> {
  if (!isConfigured() || driverTripsMissing) return null
  const { data, error } = await supabase.from('driver_trips').select('*')
    .eq('site_id', siteId).gte('started_at', sinceIso).order('started_at').limit(2000)
  if (error) {
    if (tripTableMissing(error)) driverTripsMissing = true
    else console.error('[db] fetchSiteDriverTrips', error)
    return null
  }
  return (data as DriverTripRow[]).map(rowToTrip)
}
