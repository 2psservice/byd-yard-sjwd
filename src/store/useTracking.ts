import { useMemo } from 'react'
import { create } from 'zustand'
import { quotaSafeStorage } from '../lib/persistStorage'
import { persist } from 'zustand/middleware'
import type { Column } from '../lib/trackingColumns'
import { defaultColumns, reconcileColumns, columnNameKey, duplicatesBuiltIn, MAX_FILTERS, DEFAULT_FILTER_COLS, LOCATION_KEY } from '../lib/trackingColumns'
import type { ParseResult, RowEvent, TrackRow } from '../lib/excelTracking'
import { parseTrackingWorkbook, isScanLocationEntry } from '../lib/excelTracking'
import { parseYardLocCode, yardLocFull, LAST_LOCATION_KEY } from '../lib/groupingImport'
import { blockKeyOfTag, blockTag } from '../lib/format'

/** ผลของ restorePositionsInBlocks — นับแยกเหตุที่คืนไม่ได้ เพื่อให้แอดมินรู้ว่าคันไหนต้องยิงใหม่ */
export interface RestorePositionsResult {
  fixed: number
  /** ช่องตามประวัติมีรถอื่นจอดอยู่แล้ว — ไม่ทับ */
  collided: { vin: string; want: string }[]
  /** ไม่มี unit ทั้งในเครื่องและคลาวด์ — ไม่สร้างใหม่จากความว่างเปล่า */
  skipped: number
  /** ไม่มีบรรทัดยิงตำแหน่งในรอบนี้เลย — ไม่เดา ต้องยิงใหม่ */
  noHistory: number
  /** บรรทัดยิงล่าสุดชี้ไปบล็อกที่ไม่อยู่ในรายการที่ขอคืน (หรือผังไม่ได้วาด) */
  otherBlock: number
  /** unit เป็น GATE_IN ไม่มีช่อง แต่มีบรรทัดยิง = คนขับรับงานไปช่องนั้นแล้วยกเลิก รถไม่เคยถึงช่อง — ไม่คืน */
  unreached: number
  /** unit ยังถือช่องอื่นอยู่ (ยาร์ดอื่น/บล็อกนอกผัง) ที่ไม่ได้เก่ากว่าการยิงครั้งนั้นชัดเจน — วางทีหลัง /
   *  วางพร้อมกัน (ยิงครั้งเดียวกันจากเครื่องที่เลือกยาร์ดไม่ตรงป้าย) / ไม่มีเวลาวาง — ไม่ทับ ให้คนตัดสิน */
  movedSince: { vin: string; at: string }[]
  /** เฉพาะเมื่อสั่งด้วยรายการ VIN (onlyVins) — ให้ยอดรวมทุกคันในรายการอธิบายได้ครบ: */
  /** แถวอ่านสถานะที่ไม่ใช่ In Yard (เช่น Gate-out) — ไม่คืน: ช่องที่คืนจะถูกตัวปล่อยช่อง Gate-out ล้างทิ้งใน 60 วิ · สถานะ → จำนวน */
  notInYard: Record<string, number>
  /** VIN ในรายการที่ไม่มีแถวชีตของยาร์ดนี้บนเครื่องนี้ (ไม่พบ/ป้ายยาร์ดอื่น/ถูกลบ) */
  notFound: number
  /** เฉพาะเมื่อสั่งด้วยรายการ VIN — เหตุที่ไม่คืนรายคัน (ให้แอดมินเห็นว่าคันไหนติดเพราะอะไร) */
  reasons: { vin: string; why: string }[]
  /** คันในรายการที่มีช่องบนผังแล้ว (มีคนยิงใหม่ไปแล้ว) — ไม่แตะ */
  alreadyPlaced: number
}
import { idbBulkPut, idbClear, idbDelete, idbGetAllRows, idbPut } from '../lib/idb'
import * as db from '../lib/db'
import { yardOutOfScope } from '../lib/yardCarsDb'
import { createKeyedQueue } from '../lib/keyedQueue'
import { supabase } from '../lib/supabase'
import { loadMark } from '../lib/loadMarks'
import { chooseSyncMode, isLowMemDevice } from '../lib/deviceInfo'
import { mergeWithCloud } from '../lib/rowMerge'
import { onSync, sendSync, type RowMsg, type RowsPayload } from '../lib/syncBus'
import { useYard, WCL_STAGING_BLOCK } from './useYard'
import { siteForRow, siteIdForLocation, coInspectionAccepts, departedFromSite, siteWorksWith, rowYardName, rowInSite, CANDIDATE_SITES_KEY } from '../lib/siteScope'
import { CAR_COVER_KEY } from '../lib/carCover'
import { TRIPS_CELL, TRIP_SCOPED_KEYS, ROUND_COPIED_KEYS, tripsOf, roundHistory, type TripSnapshot } from '../lib/tripHistory'
import { sharedCellsOf, sharedDelta, auditStationChecks, type StationChecksAudit } from '../lib/stationChecks'
import { useVisits } from './useVisits'
import { visitFromTrip, type Visit } from '../lib/visits'
import { CAR_STATUS_ORDER, CAR_STATUS_KEY, CAR_STATUS_SET_AT_KEY, CAR_STATUS_SET_SITE_KEY, GATE_OUT_ORIGIN_SITE_KEY, GATE_OUT_ORIGIN_AT_KEY, RELEASED_STATUSES, IN_YARD_STATUSES, deriveCarStatus, isGateOutStamp, gateOutScanMs, gateInEvidenceAt, inYardAssertedAt, fmtGateOutStamp } from '../lib/carStatus'
import type { Site, Unit } from '../types'
import { hasOpenBodyDefect } from '../lib/damageLabel'
import { overlayInspection } from '../lib/inspectionStatus'
import { useSharedChecks, ensureSharedFor, pullSharedChanges } from './useSharedChecks'
import { overlayShared } from '../lib/stationChecks'
import type { RealtimeChannel, RealtimePostgresChangesPayload } from '@supabase/supabase-js'

// รถ 24 คันที่ 60 RAI ถูกบั๊ก "ไฟล์ประกาศ Gate-out เอง" ย้ายไปเป็น Pre Gate-in
// ที่ 3D LCB ผิดๆ ก่อนบั๊กนั้นจะถูกแก้ — ดู repairWrongTransfer ด้านล่าง
const WRONGLY_TRANSFERRED_VINS = [
  'LGXCE4CC0T2266500', 'LGXCE4CC1T2265310', 'LGXCE4CC2T2265333', 'LGXCE4CC3T2265339',
  'LGXCE4CC3T2265387', 'LGXCE4CC3T2266474', 'LGXCE4CC4T2265334', 'LGXCE4CC4T2266399',
  'LGXCE4CC5T2265360', 'LGXCE4CC5T2266394', 'LGXCE4CC5T2266461', 'LGXCE4CC5T2266475',
  'LGXCE4CC6T2266467', 'LGXCE4CC7T2266462', 'LGXCE4CC7T2266493', 'LGXCE4CC8T2265255',
  'LGXCE4CC8T2266504', 'LGXCE4CC9T2265233', 'LGXCE4CC9T2265345', 'LGXCE4CC9T2265359',
  'LGXCE4CCXT2265256', 'LGXCE4CCXT2265371', 'LGXCE4CCXT2266388', 'LGXCE4CCXT2266472',
]

// live channel (module-scoped — never persisted)
let trackingChannel: RealtimeChannel | null = null
// remember a websocket drop so the re-subscribe runs an incremental syncCloud
// to catch up on rows changed while the socket was down
let trackingHadDrop = false
// one sync at a time: the reconcile clock, the tab-visible catch-up and a
// reconnect can all fire within the same second, and two runs racing would both
// read the same `lastSync` and push the same rows twice
let syncInFlight = false
// last time this session ran the cloud row COUNT (self-heal check in syncCloud)
let lastCloudCountAt = 0
// has THIS session's syncCloud completed at least once? `lastSync` alone
// can't answer that — it is persisted, so a fresh boot loading yesterday's
// IndexedDB snapshot already sees a non-zero `lastSync` before the first
// network round trip lands. An automatic reconciler that ran on that stale
// snapshot (see reconcileVinOfStatus below) used to re-stamp it as the
// newest copy and push/broadcast it whole, letting an old "Pre Gate-in" (or
// a blank) Car Status beat the real "In Yard" everywhere — session-only, so
// it always starts false on a fresh load regardless of what was persisted.
let cloudSyncedOnce = false
/** เซสชันนี้ซิงก์กับคลาวด์สำเร็จอย่างน้อยหนึ่งรอบแล้วหรือยัง — งานเบื้องหลังที่ "เขียนจากสำเนาในเครื่อง" ต้องรอก่อน (สำเนาจาก IndexedDB อาจเก่าเป็นชั่วโมง) */
export const cloudSyncedThisSession = () => cloudSyncedOnce

/** รอ "หน้าแรกพร้อม" (รถของยาร์ดโหลดเสร็จ = unitsCloudDone) ก่อนเริ่มซิงก์ทั้งบริษัท — ไม่เกิน SYNC_AFTER_FIRST_SCREEN_MS เผื่อโหลดรถล้ม/ช้ามาก
 *  ไม่มียาร์ดที่เลือก (หน้าเลือกยาร์ดยังเปิดอยู่) หรือไม่ได้ตั้งค่าคลาวด์ → เริ่มทันทีเหมือนเดิม; เรียกซ้ำระหว่างรอ = รวมเป็นครั้งเดียว */
/** server-side realtime filter for one yard's tracking rows (PostgREST filter syntax) */
export function trackingRealtimeFilter(siteId: string): string {
  return `site=eq.${siteId}`
}
/** syncCloud's self-heal row count runs at most this often per session (first sync always counts) */
export const CLOUD_COUNT_INTERVAL_MS = 30 * 60_000
export function shouldCheckCloudCount(now: number, lastAt: number): boolean {
  return lastAt === 0 || now - lastAt >= CLOUD_COUNT_INTERVAL_MS
}
export const SYNC_AFTER_FIRST_SCREEN_MS = 20_000
let syncWaiting = false
export function syncCloudWhenReady(run: () => void, siteId: string | null, waitMs = SYNC_AFTER_FIRST_SCREEN_MS): void {
  if (!siteId || useYard.getState().unitsCloudDone) { run(); return }
  if (syncWaiting) return
  syncWaiting = true
  let off: (() => void) | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  const go = () => {
    if (!syncWaiting) return
    syncWaiting = false
    off?.(); if (timer) clearTimeout(timer)
    run()
  }
  off = useYard.subscribe((s) => { if (s.unitsCloudDone) go() })
  timer = setTimeout(go, waitMs)
}
// a realtime payload can arrive with the record body stripped (Supabase drops it
// when the row exceeds the channel's max_record_bytes — a car with a long cell
// set + audit history reaches that). The event then carries no VIN, so nothing
// can be applied from it; remember that SOMETHING changed and reconcile shortly.
let truncatedSyncTimer: ReturnType<typeof setTimeout> | null = null
function scheduleTruncatedSync(run: () => void) {
  if (truncatedSyncTimer) clearTimeout(truncatedSyncTimer)
  truncatedSyncTimer = setTimeout(() => { truncatedSyncTimer = null; run() }, 1500)
}

// VINs whose direct push to the cloud failed (database down / timing out).
// Every fire-and-forget write below lands here on failure, and the next
// syncCloud pushes their CURRENT copy again until one lands. Without this, an
// edit made while the database was struggling stayed local-only until the
// 6-hour full sync — the operator saw "saved", every other device saw the old
// value for half a day.
const failedPush = new Set<string>()
// แถวของรถคันเดียวกันส่งตามลำดับที่สั่ง — การส่งเป็น upsert ทั้งแถว ส่งพร้อมกันบนสัญญาณช้าแล้วครั้งเก่าถึงทีหลังจะทับครั้งใหม่
// (ประวัติการเลื่อนตามแถวหาย: F18 NYB2 19 ต.ค. — ดู keyedQueue)
const pushQueue = createKeyedQueue()
/** Fire-and-forget row push that REMEMBERS failures for syncCloud to retry. */
function pushRows(rows: TrackRow[]): void {
  if (!rows.length) return
  let skips: db.PutSkip[] = []
  pushQueue(rows.map((r) => r.vin), async () => { skips = (await db.upsertTrackingRows(await mergeBeforePush(rows))) ?? [] })
    .then(() => {
      for (const r of rows) failedPush.delete(r.vin)
      if (skips.length) void handleRefusedWrites(rows, skips)
    })
    .catch(() => { for (const r of rows) failedPush.add(r.vin) })
  pushSharedCells(rows)
}

/** ข้อความภาษาไทยของเหตุที่ฐานข้อมูลไม่รับแถว (yard_cars_put) */
export function refusedReasonText(reason: string, yardName?: string): string {
  switch (reason) {
    case 'arrived_elsewhere': return `รถยังอยู่ในลาน${yardName ? ` ${yardName}` : 'อื่น'} — ต้องยิง Gate-out ที่ลานนั้นก่อน (หรือให้แอดมินบังคับรับ)`
    case 'stale_round': return 'ข้อมูลในเครื่องเป็นรอบเก่าของรถคันนี้'
    case 'conflict': return 'มีเครื่องอื่นบันทึกรถคันนี้พร้อมกัน'
    case 'no_site': return 'ไม่รู้ว่ารถคันนี้เป็นของลานไหน'
    default: return 'ฐานข้อมูลไม่รับ'
  }
}

/**
 * โหมด yard_cars: แถวที่ฐานข้อมูลไม่รับ (ส่งซ้ำก็ได้ผลเดิม) ห้ามเงียบ — เครื่องนี้จะเห็นรถเข้าลาน/จอดแล้ว
 * ทั้งที่ไม่มีเครื่องไหนเห็น (อาการเดียวกับ "ยิงขึ้นผังแต่ไม่ถึงระบบ") → แจ้งคนยิงทันที แล้วแทนฉบับในเครื่อง
 * ด้วยฉบับคลาวด์ (ถ้ายังไม่ได้แก้ใหม่ระหว่างนั้น) ให้หน้าจอตรงกับที่ระบบมีจริง · ไม่เข้า failedPush (ไม่ส่งซ้ำวน)
 */
async function handleRefusedWrites(sent: TrackRow[], skips: db.PutSkip[]): Promise<void> {
  const { toast, sites } = useYard.getState()
  const vins = [...new Set(skips.map((x) => x.vin))]
  let cloud: TrackRow[] = []
  try { cloud = await db.fetchTrackingRowsByVins(vins) } catch { /* ยังแจ้งได้ — แถวในเครื่องค้างไว้จนซิงก์รอบหน้า */ }
  const byVin = new Map(cloud.map((r) => [r.vin, r] as const))
  const first = skips[0]
  const where = byVin.get(first.vin)?.site
  const yardName = where ? sites.find((x) => x.id === where)?.name : undefined
  toast('err', `ไม่ได้บันทึก …${first.vin.slice(-8)}: ${refusedReasonText(first.reason, yardName)}${vins.length > 1 ? ` (และอีก ${vins.length - 1} คัน)` : ''}`)
  console.error('[sync] refused by database', skips)
  const sentBy = new Map(sent.map((r) => [r.vin, r] as const))
  const replaced: TrackRow[] = []
  const removed: string[] = []
  useTracking.setState((s) => {
    const next = { ...s.rows }
    for (const vin of vins) {
      const cur = next[vin]
      if (cur && cur !== sentBy.get(vin) && (cur.updatedAt ?? 0) > (sentBy.get(vin)?.updatedAt ?? 0)) continue // แก้ใหม่ระหว่างนี้
      const c = byVin.get(vin)
      if (c && !c.deletedAt) { next[vin] = c; replaced.push(c) }
      else if (cur) { delete next[vin]; removed.push(vin) }
    }
    return replaced.length || removed.length ? { rows: next } : {}
  })
  for (const r of replaced) adoptedAt.set(r.vin, Date.now()) // ฉบับยาร์ดอื่น — ให้อยู่ช่วงหนึ่งให้คนเห็นว่าอยู่ไหน
  if (replaced.length) idbBulkPut(replaced).catch(() => {})
  if (removed.length) idbDelete(removed).catch(() => {})
}

/**
 * ก่อนส่ง: ดึงฉบับคลาวด์แล้วรวม (lib/rowMerge) — การส่งเขียนทั้งแถว เครื่องที่ถือแถวเก่า
 * (เพิ่งเปิดแอป ยังซิงก์ไม่เสร็จ) จะลบเลข Grouping / DN Printed / ประวัติที่คนอื่นเขียน (14 + 16 พ.ย.)
 * แถวที่รวมแล้วเข้าเครื่องด้วย (ถ้าระหว่างนั้นยังไม่มีการแก้ใหม่) · ดึงคลาวด์ไม่ได้ = ส่งแบบเดิม ไม่ขวางงาน
 */
async function mergeBeforePush(rows: TrackRow[]): Promise<TrackRow[]> {
  let cloud: TrackRow[]
  try { cloud = await db.fetchTrackingRowsByVins(rows.map((r) => r.vin)) } catch { return rows }
  // โหมด yard_cars: ฉบับคลาวด์คือ "ระเบียนปัจจุบัน" ของรถ ซึ่งอาจเป็นของยาร์ด/รอบอื่น — รวมได้เฉพาะระเบียนเดียวกัน
  const yard = db.getCarsMode() === 'yard_cars'
  const sameRecord = (r: TrackRow, c: TrackRow) => !yard || (c.site === r.site && (r.seq == null || c.seq === r.seq))
  const sentBy = new Map(rows.map((r) => [r.vin, r] as const))
  const byVin = new Map(cloud.filter((c) => { const r = sentBy.get(c.vin); return !r || sameRecord(r, c) }).map((r) => [r.vin, r] as const))
  const labelToKey = new Map(useTracking.getState().columns.map((c) => [c.label, c.key] as const))
  const keyOf = (field: string) => labelToKey.get(field) ?? field
  const changed: TrackRow[] = []
  const out = rows.map((r) => {
    const m = mergeWithCloud(r, byVin.get(r.vin), keyOf, MAX_ROW_HISTORY)
    if (m !== r) changed.push(m)
    return m
  })
  if (changed.length) {
    const landed: TrackRow[] = []
    useTracking.setState((s) => {
      const next = { ...s.rows }
      for (const m of changed) {
        const cur = next[m.vin]
        const sent = rows.find((r) => r.vin === m.vin)
        if (cur && cur === sent) { next[m.vin] = m; landed.push(m) } // แก้ใหม่ระหว่างนี้ = รอบส่งถัดไปรวมเอง
      }
      return landed.length ? { rows: next } : {}
    })
    if (landed.length) { seedShared(landed); idbBulkPut(landed).catch(() => {}) }
  }
  return out
}

// แถวจากการนำเข้าไฟล์ที่ยังรอ "เพิ่มเฉพาะถ้าคลาวด์ยังไม่มี" สำเร็จ — syncCloud ต้องไม่ส่งแถวเหล่านี้ด้วย upsert ปกติ
// (ฉบับในเครื่องเป็นของไฟล์ ถ้าคลาวด์มีรถคันนั้นอยู่แล้ว upsert จะเขียนทับ) แต่ส่งซ้ำทาง pushNewRows แทน
const pendingInsert = new Map<string, TrackRow>()
/**
 * โหมด yard_cars: แถวของยาร์ดอื่นที่ดึงมาจากคลาวด์ (adoptCloudRows — สแกนไม่เจอ / เช็คก่อนนำเข้า / DN)
 * เป็นแถวนอกขอบเขตของยาร์ดนี้ ถ้าไม่กันไว้ yardOutOfScope ทิ้งตั้งแต่รอบซิงก์ถัดไป — การ์ดรับรถ/หน้ายืนยันนำเข้า
 * ที่กำลังเปิดอยู่จะเสียแถวกลางทาง จึงให้อยู่ได้ ADOPT_GRACE_MS นับจากที่ดึงมา
 */
const adoptedAt = new Map<string, number>()
const ADOPT_GRACE_MS = 15 * 60_000
function yardKeep(vin: string): boolean {
  if (failedPush.has(vin) || pendingInsert.has(vin)) return true
  const at = adoptedAt.get(vin)
  if (at == null) return false
  if (Date.now() - at < ADOPT_GRACE_MS) return true
  adoptedAt.delete(vin)
  return false
}
/**
 * ทางส่งของการนำเข้าไฟล์: "ใหม่" ในเครื่องไม่ได้แปลว่าใหม่ในคลาวด์ — เครื่องโหลดแถวเฉพาะยาร์ดตัวเอง
 * (27 ต.ค.: นำเข้าที่เครื่อง NYB2 เขียนทับ 466 คันที่อยู่ 3D LCB / 3D THUNGKRAT) จึงเพิ่มแบบไม่ทับ
 * ผู้เรียกต้อง "ไม่" ใส่แถวเหล่านี้ลงเครื่องเอง — แถวเข้าเครื่อง/IDB เมื่อคลาวด์ตอบแล้วเท่านั้น: VIN ที่เพิ่มได้ = ฉบับไฟล์
 * VIN ที่คลาวด์มีอยู่แล้ว = ฉบับคลาวด์ · VIN ที่ถูกลบในคลาวด์ = นำเข้าใหม่ได้ตามเดิม
 * (ฉบับไฟล์ค้างในเครื่องแม้ไม่กี่วินาที ตัวกระทบยอดก็อ่านเป็น Gate-out แล้วปลดช่องในผังได้ — 27 ต.ค. 14:21)
 */
function pushNewRows(rows: TrackRow[]): void {
  if (!rows.length) return
  for (const r of rows) pendingInsert.set(r.vin, r)
  pushQueue(rows.map((r) => r.vin), async () => {
    const inserted = await db.insertTrackingRowsIfAbsent(rows)
    const skipped = rows.filter((r) => !inserted.has(r.vin))
    const cloud = skipped.length ? await db.fetchTrackingRowsByVins(skipped.map((r) => r.vin)) : []
    const byVin = new Map(cloud.map((r) => [r.vin, r] as const))
    const revive = skipped.filter((r) => { const c = byVin.get(r.vin); return !c || c.deletedAt })
    if (revive.length) await db.upsertTrackingRows(revive)
    const written = rows.filter((r) => inserted.has(r.vin) || revive.includes(r))
    const keep = cloud.filter((c) => !c.deletedAt).map(stripSystemHistory)
    const land = [...written, ...keep]
    if (land.length) {
      useTracking.setState((s) => {
        const next = { ...s.rows }
        for (const r of written) if (!next[r.vin]) next[r.vin] = r
        for (const c of keep) next[c.vin] = c
        return { rows: next, loaded: true }
      })
      seedShared(keep)
      idbBulkPut(land).catch(() => {})
    }
    pushSharedCells(written)
  })
    .then(() => { for (const r of rows) pendingInsert.delete(r.vin) })
    .catch(() => { /* ค้างใน pendingInsert — syncCloud ส่งซ้ำทางเดียวกันนี้ */ })
}

// ── แยกยาร์ดขั้นที่ 1: เขียนสองทาง — ช่องร่วมต่อคัน (PDI/PM/FINAL/ค่าวัด) ไปตาราง station_checks ──
// pushRows คือทางเดียวที่ทุกการแก้/นำเข้าไฟล์ผ่าน จึงเทียบที่นี่: ค่าช่องร่วมที่เครื่องนี้รู้ครั้งก่อน
// (sharedKnown — seed ตอนแถวเข้ามาจาก IDB/คลาวด์) vs ค่าในแถวที่ส่ง → ส่งเฉพาะที่เปลี่ยน
// ส่งไม่สำเร็จจำไว้ (failedShared) ให้ syncCloud ส่งซ้ำ · cache อัปเดตเมื่อส่งสำเร็จเท่านั้น
const sharedKnown = new Map<string, Record<string, string>>()
const failedShared = new Set<string>()
/** จำค่าช่องร่วมของแถวที่ "มาจากคลาวด์/IDB" (ไม่ต้องส่ง — คลาวด์มีแล้ว) */
function seedShared(rows: Iterable<TrackRow>): void {
  for (const r of rows) if (r?.vin) sharedKnown.set(r.vin, sharedCellsOf(r))
}
function pushSharedCells(rows: TrackRow[]): void {
  if (!db.isConfigured()) return
  const by = useYard.getState().currentUser
  const site = useYard.getState().currentSite ?? undefined
  const delta = rows.flatMap((r) => sharedDelta(sharedKnown.get(r.vin), r, by, site))
  if (!delta.length) return
  const touched = new Set(delta.map((d) => d.vin))
  const snapshot = new Map<string, Record<string, string>>()
  for (const r of rows) if (touched.has(r.vin)) snapshot.set(r.vin, sharedCellsOf(r))
  db.upsertStationChecks(delta)
    .then(() => { for (const [vin, sig] of snapshot) { sharedKnown.set(vin, sig); failedShared.delete(vin) } })
    .catch(() => { for (const vin of touched) failedShared.add(vin) })
  if (import.meta.env.DEV) {
    const w = window as unknown as { __stationChecksSent?: { vin: string; key: string; value: string }[] }
    ;(w.__stationChecksSent ??= []).push(...delta.map((d) => ({ vin: d.vin, key: d.key, value: d.value })))
  }
}

/** ขั้น 1b: ขอค่าช่องร่วมจาก station_checks ของรถที่ยังอยู่ในยาร์ดนี้ (ไม่รวม Gate-out) — เบื้องหลัง */
function loadSharedForSite(siteId: string): void {
  const { sites } = useYard.getState()
  const vins: string[] = []
  for (const r of Object.values(useTracking.getState().rows)) {
    if (siteWorksWith(r, siteId, sites) && deriveCarStatus(r.cells) !== 'Gate-out') vins.push(r.vin)
  }
  void ensureSharedFor(vins).then(() => loadMark(`shared-done ${vins.length}`))
}
/** แถวที่เพิ่งมาจากคลาวด์: ขอค่าตารางเฉพาะคันที่อยู่ยาร์ดที่เลือกและยังไม่ออก (คันที่ขอแล้วถูกข้ามใน ensureSharedFor) */
function loadSharedForRows(rows: TrackRow[]): void {
  const siteId = useYard.getState().currentSite
  if (!siteId || !rows.length) return
  const { sites } = useYard.getState()
  const vins = rows.filter((r) => siteWorksWith(r, siteId, sites) && deriveCarStatus(r.cells) !== 'Gate-out').map((r) => r.vin)
  if (vins.length) void ensureSharedFor(vins)
}

/** A car that no longer exists must not keep sitting in a station's work queue.
 *  Lazy import — useOps reads useYard, which reads back this way. */
function purgeFromQueues(vins: string[]): void {
  if (!vins.length) return
  import('./useOps')
    .then((m) => m.useOps.getState().purgeVins(vins))
    .catch(() => {})
}

/** A car put back to Pre Gate-in is arriving AGAIN, so the arrival lot that
 *  already gated it in has to let it go — otherwise that finished shipment
 *  re-opens and the board reads "249/291" instead of showing the new batch as
 *  its own lot. Lazy import — same reason as purgeFromQueues. */
/** Did this edit turn a car that was already in the yard back into an expected
 *  arrival? Only the TRANSITION counts — a car that was Pre Gate-in before the
 *  edit and still is has not been re-announced, and its live lot keeps it. */
const reannouncedArrival = (before: TrackRow, after: TrackRow): boolean =>
  deriveCarStatus(after.cells) === 'Pre Gate-in' && deriveCarStatus(before.cells) !== 'Pre Gate-in'

function releaseArrivalLots(vins: string[]): void {
  if (!vins.length) return
  import('./useOps')
    .then((m) => m.useOps.getState().releaseArrivedFromLots(vins))
    .catch(() => {})
}

/**
 * รถที่ประตูปล่อยไปแล้ว (Pre Gate-out / Gate-out) ถูกแอดมินดึงกลับเป็นสถานะในลาน (In Yard …)
 * — "ยกเลิก Gate-out" หรือแก้ Car Status กลับ: ตอนปล่อย ช่องจอดบนผังถูกล้าง (ตั้งใจ รถที่ออกจริงต้องคืนช่อง)
 * แต่ตอนดึงกลับ เดิมไม่มีใครคืนช่อง → แถวชีตเป็น In Yard แต่รถบนผังไม่มีตำแหน่ง (เหตุ "Location หาย" ชุด
 * NYB2 / 3D LCB / 60 RAI) ทำให้คืนตำแหน่งให้เองจากบรรทัดยิง Location ล่าสุดของรอบนี้ — การกระทำของคน
 * (กดยกเลิก/แก้สถานะ) เป็นตัวสั่ง ใช้ตัวคืนเดียวกับงานคืนครั้งเดียว: ซิงก์ก่อน · ไม่ทับช่องที่มีรถอื่น/วางใหม่กว่า ·
 * ไม่เดาคันที่ไม่มีประวัติยิง · Preload ไม่นับ (รถจอดอยู่ลานพรีโหลด ไม่ใช่ช่องเดิม)
 */
const cameBackFromRelease = (before: TrackRow, after: TrackRow): boolean =>
  RELEASED_STATUSES.has(deriveCarStatus(before.cells)) && IN_YARD_STATUSES.has(deriveCarStatus(after.cells))

let reseatQueue = new Set<string>()
let reseatTimer: ReturnType<typeof setTimeout> | null = null
/** รวมหลายคัน/หลายการแก้ (แก้สถานะทีละช่อง · ยกเลิกทั้งรายการ) เป็นรอบเดียว */
function queueReseat(vins: string[]): void {
  if (!vins.length || !useYard.getState().currentSite) return
  for (const v of vins) reseatQueue.add(v)
  if (reseatTimer) clearTimeout(reseatTimer)
  reseatTimer = setTimeout(async () => {
    reseatTimer = null
    const batch = [...reseatQueue]
    reseatQueue = new Set()
    const toast = useYard.getState().toast
    try {
      const res = await useTracking.getState().restorePositionsInBlocks(['*'], { offMap: true, onlyVins: batch })
      if (res.fixed) toast('ok', `คืนตำแหน่งรถที่ดึงกลับจาก Gate-out ${res.fixed} คัน`, 8000)
      const blocked = res.collided.length + res.movedSince.length
      if (blocked) toast('info', `คืนตำแหน่งไม่ได้ ${blocked} คัน (ช่องเดิมมีรถอื่นหรือถูกวางใหม่แล้ว) ให้ยิง Relocation`, 10000)
    } catch (e) {
      console.error('[reseat]', e)
      toast('info', 'ยังคืนตำแหน่งให้รถที่ดึงกลับจาก Gate-out ไม่สำเร็จ (ซิงก์/คลาวด์ไม่พร้อม) ให้ยิง Relocation หรือแจ้งผู้ดูแล', 10000)
    }
  }, 800)
}

/**
 * Clear queue items left behind by a car deleted BEFORE this ran.
 *
 * Catching the delete as it happens only helps from now on; a car removed last
 * week is already gone from every row set, and its tombstone has long fallen
 * out of the incremental sync window — so the stranded queue line would sit
 * there for good. Here the queue itself names the suspects: any VIN it holds
 * that this device has no row for. That alone proves nothing — the row may
 * simply not have synced yet, and not every queued car comes from the tracking
 * sheet at all — so the cloud is asked which of them carry a TOMBSTONE, and
 * only those are removed. A failed query removes nothing.
 */
let orphanSweepAt = 0
async function sweepOrphanQueueItems(rows: Record<string, TrackRow>): Promise<void> {
  if (!db.isConfigured() || Date.now() - orphanSweepAt < 5 * 60_000) return
  const { useOps } = await import('./useOps').catch(() => ({ useOps: null as never }))
  if (!useOps) return
  const suspects = [...new Set(
    useOps.getState().queues.flatMap((q) => q.items.map((i) => i.vin)).filter((v) => !rows[v]),
  )]
  if (!suspects.length) return
  orphanSweepAt = Date.now()
  const dead = await db.fetchDeletedVins(suspects).catch(() => null)
  if (!dead?.size) return // offline, or nothing actually deleted → drop nothing
  useOps.getState().purgeVins([...dead])
}

/** Migrate the filter config from its old standalone localStorage key (pre-store). */
function initialFilterCols(): string[] {
  try {
    const saved = JSON.parse(localStorage.getItem('sjwd-filter-cols') || 'null')
    if (Array.isArray(saved) && saved.every((k) => typeof k === 'string')) return saved.slice(0, MAX_FILTERS)
  } catch { /* ignore */ }
  return DEFAULT_FILTER_COLS
}

export interface SiteLoad {
  siteId: string
  /** loading = ยังดึงอยู่ · done = แถวของยาร์ดครบแล้ว · offline = ถามคลาวด์ไม่ได้ (ใช้ของในเครื่องไปก่อน) */
  status: 'loading' | 'done' | 'offline'
  /** แถวของยาร์ดนี้ที่มีในเครื่องตอนนี้ */
  have: number
  /** แถวของยาร์ดนี้ในคลาวด์ (null = นับไม่ได้) */
  total: number | null
  startedAt: number
  /** ครั้งล่าสุดที่มีแถวใหม่มาถึง — ใช้ตัดสินว่า "ค้าง" หรือยังเดินอยู่ */
  progressAt: number
}
// one site load at a time — picking another yard mid-way abandons the old one
let siteLoadToken = 0

const VIEW_DEFAULT_KEY = 'unit_view_default' // shared cloud config id
interface ViewDefault { columns?: Column[]; filterCols?: string[]; updatedAt?: number }

interface TrackingState {
  rows: Record<string, TrackRow>   // keyed by VIN (in memory; persisted in IndexedDB)
  columns: Column[]
  filterCols: string[]             // Unit-List filter bar: which columns are filters (ordered)
  defaultSeeded: boolean           // has this device ever adopted a shared default?
  viewDefaultVersion: number       // updatedAt of the last shared default this device adopted (0 = none)
  loaded: boolean
  importing: boolean
  lastImport: { inYard: number; total: number; gatedOut: number; at: number } | null
  lastSync: number // epoch ms of the last successful cloud sync (0 = never → full pull)
  /** true only while the tracking-rows Realtime channel is actually
   *  SUBSCRIBED — see useYard's unitsRealtimeConnected for why this matters
   *  (the header's "Connected" pill used to be a hardcoded label). */
  realtimeConnected: boolean
  /** การโหลดแถวของ "ยาร์ดที่เลือกอยู่" (ดู loadSiteRows) — หน้าจอใช้ค้างหน้า loading
   *  จนแถวของยาร์ดครบ แทนที่จะโชว์ตัวเลขจากแคชบางส่วน (15 แล้วค่อยเด้งเป็น 3,004) */
  siteLoad: SiteLoad | null

  loadFromIdb: () => Promise<void>
  /** ดึงแถวของยาร์ดนี้จากคลาวด์ก่อนใคร (กรองฝั่งเซิร์ฟเวอร์ ~2 MB) ทยอยใส่ทีละหน้า
   *  พร้อมความคืบหน้า — เรียกตอนเปิดแอป (ยาร์ดที่จำไว้) และทุกครั้งที่เลือก site */
  loadSiteRows: (siteId: string) => Promise<void>
  syncCloud: () => Promise<void>
  subscribeRealtime: () => void
  unsubscribeRealtime: () => void
  importFile: (file: File) => Promise<ParseResult>
  commitImport: (res: ParseResult) => { added: number; otherYard: number }
  /** A "shared shuttle" manifest — VINs headed toward 2+ candidate yards with
   *  no way yet to say which one each lands at. Rows land as Pre Gate-in with
   *  NO site tag (see CANDIDATE_SITES_KEY) — Gate-in at any candidate site
   *  claims them for real. VINs already in the system are skipped, same as
   *  commitImport. */
  commitPreGateInCandidates: (rows: { vin: string; cells: Record<string, string> }[], candidateSiteIds: string[]) => { added: number; skipped: number }
  /** A shared-shuttle row (commitPreGateInCandidates) whose destination is now
   *  known for real — a car actually gate-in'd HERE. Locks the row to this
   *  site for good; every other candidate site's Gate-in board drops it the
   *  instant `site` is no longer blank (see isPreGateInCandidate). No-op once
   *  the row already has a site. */
  claimPreGateInCandidate: (vin: string, siteId: string) => void
  /** A car that gated out has come back: file this visit away as a closed
   *  round and start the next one on an empty sheet (see tripHistory.ts).
   *  Returns the new round number, or 0 when the VIN is unknown.
   *  `keepQueueProgress`: skip releaseFinishedRound — for a yard-to-yard
   *  transfer (gate-out and round-close happen in the SAME action), the
   *  delivery run this car just left on is not an old, already-reported
   *  round; it is the run whose progress ("X/Y คัน") the office is watching
   *  RIGHT NOW, so this car's just-set done/gatedOut flag must stay put
   *  there instead of being stripped out (see App.tsx / YardOps.tsx). */
  startNewTrip: (vin: string, next: { yard?: string; gateInDate?: string; movingDate?: string; lot?: string; keepQueueProgress?: boolean }) => number
  /** ย้ายรถไปยาร์ดอื่น: ปิดรอบที่ยาร์ดเดิม (อ่านเป็น Gate-out ที่นั่น) แล้วเปิด
   *  รอบใหม่ที่ปลายทาง — ดู transferRow. `at` = เวลาที่ออก ถ้าแถวไม่มีรอยยิงออก
   *  คืน true เมื่อย้ายจริง (false = อยู่ที่นั่นอยู่แล้ว / ไม่รู้จักยาร์ด) */
  transferToYard: (vin: string, destSiteId: string, opts?: {
    at?: number; queue?: boolean
    /** Gate-out ที่ประตู (YardOps.doGateOut) — ลงค่า Gate-out + เวลาออก + ช่องจอดสุดท้าย + ประวัติ แล้วปิดรอบ/ย้ายป้ายในแถวเดียวกัน
     *  เขียนขึ้นคลาวด์ครั้งเดียว (เดิมเป็น updateCell หลายครั้ง + startNewTrip แต่ละครั้งส่งแยกกัน → แถวกลางทางที่ป้ายยังเป็นยาร์ดต้นทางหลุดไปทับได้) */
    gateOut?: { stampText: string; at: number; lastLocation?: string }
    /** more cells written together with the Gate-out, in the same single push (Self drive departure) */
    cells?: Record<string, string>
    /** cells put on the NEW round at the destination, in the same push — what belongs to this stay only
     *  (round-scoped cells written before the transfer would be closed away with the old round) */
    after?: Record<string, string>
  }) => boolean
  /** แอดมินยืนยันว่ารถ "ไม่เคยอยู่" ยาร์ด purgeSiteId (ข้อมูลมั่ว): ล้างทุกร่องรอยของยาร์ดนั้น
   *  (ป้ายออก · รอบที่ปิด · แถวรอบ) แล้วให้แถวสดเป็นของ destSiteId — ไม่ปิดรอบ ไม่สร้างประวัติปลอม
   *  คืนจำนวนแถวที่แตะ */
  reassignToYard: (vins: string[], destSiteId: string, purgeSiteId: string) => number
  /** แอดมินยืนยันว่ารถ "ยังจอดอยู่ยาร์ดนี้" ทั้งที่อ่านเป็น Gate-out → ยกเลิกการออก
   *  ล้างหลักฐานการออกของรอบนี้แล้วตั้งเป็น In Yard (ดู undoGateOut ด้านล่าง) */
  undoGateOut: (vins: string[], siteId: string) => { restored: number; elsewhere: string[]; missing: string[] }
  /** ล้างค่า Final Status / Vin Of Status ที่ตัวเติมอัตโนมัติ (#518 ถอยไปแล้ว) เขียนไว้
   *  ในรถของยาร์ดนี้ — คืนค่าก่อนหน้า (ส่วนใหญ่คือว่าง) ดู revertAutoInspectionWrites */
  revertAutoInspectionWrites: (siteId: string) => Promise<number>
  /** ซ่อมข้อมูลรถ 24 คันที่ 60 RAI ถูกไฟล์ระบบกลางบีบเป็น Gate-out เอง (ก่อน
   *  บั๊กนี้จะถูกแก้ — ดู promote() ด้านล่าง) แล้วโดนตัวย้ายยาร์ดอัตโนมัติ
   *  (App.tsx) ย้ายไปเป็น Pre Gate-in ที่ 3D LCB ทั้งที่ไม่เคยขยับจริง แอดมิน
   *  กดจากหน้าตั้งค่าครั้งเดียว ปลอดภัยแม้กดซ้ำ (เช็คสภาพก่อนแก้ทุกครั้ง) */
  repairWrongTransfer: () => Promise<{ fixed: number; skipped: number }>
  /** แบบเดียวกับ repairWrongTransfer แต่รับรายชื่อ VIN + ยาร์ดต้นทางที่รถ "ยังจอดอยู่
   *  จริง" จากแอดมิน (วางรายชื่อที่หน้าตั้งค่า) — คืนรอบของยาร์ดต้นทางจาก __trips
   *  ลบรอบปลอม/คิวผีที่ยาร์ดปลายทาง ตั้งเป็น In Yard ที่ต้นทาง ปลอดภัยแม้กดซ้ำ
   *  ตำแหน่งจอดคืนแยกด้วย repairOrphanPositions (จากประวัติการสแกนล่าสุด) */
  repairTransfersFor: (vins: string[], originSiteId: string) => Promise<{ fixed: number; skipped: number }>
  /** ซ่อมรถที่ตำแหน่งปัจจุบันในผัง (block/row/slot) ไม่ตรงกับบรรทัดประวัติ
   *  "Location" ล่าสุดของคันนั้น (ไม่นับบล็อกพักรถ WCL ซึ่งจอดอัตโนมัติตอน
   *  Gate-in โดยไม่บันทึกประวัติเป็นปกติอยู่แล้ว) — ถอยตำแหน่งกลับไปที่บรรทัด
   *  ประวัติล่าสุดบอกไว้ ถ้าช่องนั้นว่างจริง ถ้ามีรถคันอื่นจอดอยู่แล้ว (กันชนกัน)
   *  หรือไม่มีประวัติ Location เลยให้ถอยไป จะข้ามไปเฉยๆ ไม่แตะ — กดจากหน้า
   *  ตั้งค่าซ้ำได้ปลอดภัย (เช็คสภาพก่อนแก้ทุกครั้ง) */
  repairOrphanPositions: () => { fixed: number; collided: { vin: string; want: string }[]; skipped: number }
  /** แยกยาร์ดขั้นที่ 1: ตรวจว่าตาราง station_checks ตรงกับช่องร่วมในชีตของยาร์ดที่เลือก (อ่านอย่างเดียว) */
  auditStationChecks: () => Promise<StationChecksAudit>
  /** คืนตำแหน่งที่ถูกล้าง "เฉพาะบล็อกที่ระบุ" ของยาร์ดที่เลือกอยู่ จากบรรทัดประวัติ
   *  Location ล่าสุดของรอบนี้ (ที่คน/ops scan บันทึกไว้) — รถที่แถวชีตอยู่ยาร์ดนี้
   *  และ unit ไม่มีช่อง (หรือไม่มี unit ในเครื่องเลย เช่นถูกตั้ง DEPARTED/EXPECTED
   *  ไปแล้ว ดึงจากคลาวด์มาต่อ · หรือ unit ยังค้างช่องของยาร์ดอื่นอยู่) · ช่องที่มีรถอื่น
   *  จอดอยู่ไม่ทับ · รถที่ชีตอ่านเป็น Gate-out ไม่แตะ · เขียนประวัติทุกคันที่คืน · กดซ้ำได้ปลอดภัย
   *  opts.offMap: unit ที่มีช่องแต่บล็อกไม่ได้วาดบนผังของยาร์ดนี้ (Yard Plan นับเป็น "ยังไม่มี
   *  ตำแหน่ง" เหมือนกัน) ถือว่าไม่มีช่อง คืนให้ด้วย — เฉพาะเมื่อการยิงครั้งนั้นใหม่กว่าการวาง
   *  ช่องปัจจุบันของ unit (ถูกวางที่อื่นทีหลัง = ของใหม่กว่า ไม่ทับ → movedSince)
   *  opts.anyBlock: ไม่จำกัดบล็อก — ใส่ตามบรรทัดล่าสุดแม้บล็อกนั้นผังไม่ได้วาด (แอดมินสั่งเฉพาะชุด VIN)
   *  opts.onlyVins: คืนเฉพาะ VIN ในรายการ (แอดมินระบุชุดที่ต้องการ) — คันนอกรายการไม่แตะ · ผลรายงานครบทุกคันในรายการ
   *  (คืน/ชน/ไม่มีประวัติ/สถานะไม่ใช่ In Yard/ไม่พบแถว/มีช่องแล้ว) */
  restorePositionsInBlocks: (blocks: string[], opts?: { offMap?: boolean; onlyVins?: string[]; anyBlock?: boolean; backupKey?: string }) => Promise<RestorePositionsResult>
  commitCoInspection: (res: ParseResult) => { updated: number; added: number; skipped: number; gateOut: number; moved: number; otherYard: number; heldInYard: number }
  /** Set a cell and log it. `src: 'scan'` marks the write as a FIELD STATION
   *  action (ops-scan), which is what lets a report tell a real recording apart
   *  from an import or an office edit — the only thing that may be printed as
   *  "the time the yard recorded this". */
  updateCell: (vin: string, key: string, value: string, src?: 'scan') => void
  /** Several cells of ONE row in ONE store write. A station sheet saving six
   *  readings through updateCell paid six full row-set updates — every screen
   *  subscribed to `rows` recomputed over the whole yard six times over, and on
   *  a phone that read as the app freezing after Save. Same per-cell history
   *  and yard-move rules as updateCell, one set / one IndexedDB put / one push. */
  /** `atSite`: write as THAT yard instead of the one this phone is on — a Self drive driver receiving the
   *  car at the destination with a phone of the origin (lib/yardMove). Only for a row already tagged there. */
  updateCells: (vin: string, patch: Record<string, string>, src?: 'scan', atSite?: string) => void
  /** Set a cell WITHOUT writing a history line — for system/media cells (e.g. the
   *  per-car "Vin Photo" label shot) whose value may be a huge data-URL that must
   *  never be copied into the row's Event history. */
  setCellNoHistory: (vin: string, key: string, value: string) => void
  /** `by` defaults to the current user — pass it explicitly for a write a
   *  reconciler makes on nobody's behalf (see the Vin Of Status auto-fix
   *  below), so the Event tab attributes it honestly instead of to whoever
   *  happens to be logged in on the device that ran the reconciler. */
  bulkUpdate: (vins: string[], key: string, value: string, by?: string) => void
  /** Append a free-form audit entry to a row's history (no cell change) — used to
   *  log damage add/remove so the admin Event tab keeps a permanent record. */
  appendHistory: (vin: string, entry: RowEvent) => void
  /** Merge rows fetched straight from the cloud (per-VIN scan fallback) into
   *  this device's copy — newer wins, never clobbers fresher local edits. */
  adoptCloudRows: (rows: TrackRow[]) => number
  /** Version of the system-history purge this device has already run cloud-side.
   *  Bumping SYS_HISTORY_PURGE_V forces one full sync that cleans every row. */
  sysHistoryPurged: number
  addRow: (vin: string, cells?: Record<string, string>) => boolean
  deleteRows: (vins: string[]) => void
  clearRows: () => void

  // column ops
  setColumns: (cols: Column[]) => void
  toggleColumn: (key: string) => void
  showAll: (visible: boolean) => void
  moveColumn: (key: string, dir: -1 | 1) => void
  reorderColumn: (dragKey: string, dropKey: string) => void
  addColumn: (label: string) => void
  removeColumn: (key: string) => void
  resetColumns: () => void

  // filter config + shared "default view" (columns + filters) preset
  setFilterCols: (cols: string[] | ((c: string[]) => string[])) => void
  seedViewDefault: () => Promise<void>     // one-time: pull the shared default onto a fresh device
  saveViewDefault: () => Promise<void>     // admin: publish current columns + filters as the shared default
  resetToViewDefault: () => Promise<boolean> // pull the shared default on demand (overrides local)
  saveMyView: () => Promise<void>          // บันทึก: save THIS USER's columns + filters to the cloud
  loadMyView: () => Promise<void>          // login: restore the user's saved view (newer than the shared default wins)
}

// merge live select-options discovered during import into the column defs
function applyOptions(columns: Column[], options: Record<string, string[]>): Column[] {
  return columns.map((c) => {
    const live = options[c.key]
    if (!live || !live.length) return c
    const merged = [...new Set([...(c.options ?? []), ...live])].sort()
    return { ...c, type: 'select', options: merged }
  })
}

/** Add a plain text column for every imported header not already in the config,
 *  so EVERY uploaded column shows up in the Unit List (data is already stored in
 *  each row's cells + synced to cloud; this just makes it visible/usable).
 *
 *  A header that only re-spells a column we already have gets no column of its
 *  own: the file's "LOCATION" used to sit beside the computed "Location" as a
 *  second, permanently empty column, and that empty one is what people read. */
function mergeImportedColumns(columns: Column[], headers: string[] | undefined): Column[] {
  if (!headers?.length) return columns
  const have = new Set(columns.flatMap((c) => [columnNameKey(c.key), columnNameKey(c.label)]))
  const extra: Column[] = []
  for (const h of headers) {
    const key = (h ?? '').trim()
    const name = columnNameKey(key)
    if (!key || have.has(name)) continue
    have.add(name)
    extra.push({ key, label: key, group: 'vehicle', type: 'text', width: 150, visible: true, editable: true, custom: true })
  }
  return extra.length ? [...columns, ...extra] : columns
}

// Every station's cell writes (Gate-in, Driver, PDI/PM/FC, Gate-out, Relocation)
// and admin edits from the Unit List context menu funnel through updateCell/
// bulkUpdate — logging there gives the RowDetail "Event" tab full coverage for
// free, with no per-caller wiring. Capped so a long-lived VIN's history can't
// grow unbounded.
// A legitimate tracking row always carries its VIN in cells['Vin'] (every create
// path sets it). A row with a blank Vin cell is a phantom — a malformed insert
// that shows as an empty line in the Unit List. Drop these on ingest and purge
// them from the cloud so they disappear on every device.
const hasVin = (r: { cells?: Record<string, string> | null } | null | undefined) =>
  !!(r?.cells?.['Vin'] ?? '').trim()

// ── เก็บกวาดประวัติการย้ายที่ "ระบบ" เขียนเอง ─────────────────────────────────
// เดิมระบบมีกลไกจัดตำแหน่งรถให้อัตโนมัติ แล้วบันทึกลงประวัติการย้ายในนาม "ระบบ"
// ตอนนี้เลิกใช้แล้ว (ตำแหน่งรถเปลี่ยนได้ทางเดียวคือพนักงาน / ops scan / admin)
// แต่บรรทัดเก่ายังค้างอยู่ในฐานข้อมูล กินพื้นที่และทำให้อ่านประวัติแล้วไม่รู้ว่า
// ใครย้ายรถจริง จึงลบทิ้งทุกจุดที่แถวไหลเข้าเครื่อง แล้วเขียนกลับขึ้น cloud ให้
// หายถาวรทุกเครื่อง — เหลือแต่ประวัติของพนักงานและแอดมิน
// `\b` is an ASCII word boundary — it never matches after Thai letters, so the
// test has to be a plain prefix. No staff account is called "ระบบ" / "system".
const isSystemEvent = (h: RowEvent) => {
  const by = (h.by ?? '').trim()
  return by.startsWith('ระบบ') || /^system\b/i.test(by)
}

/** Bump to re-run the cloud-side sweep on every device (one full sync each). */
const SYS_HISTORY_PURGE_V = 1

/** The row without its system-authored entries — returns the SAME object when
 *  there is nothing to drop, so callers can use identity to spot rows to save. */
function stripSystemHistory(r: TrackRow): TrackRow {
  const h = r.history
  if (!h?.length) return r
  const kept = h.filter((e) => !isSystemEvent(e))
  return kept.length === h.length ? r : { ...r, history: kept }
}

const MAX_ROW_HISTORY = 100
// how close together two Location moves on the SAME car by the SAME actor
// have to land to count as one physical cascade rather than two real moves
const LOCATION_BURST_MS = 90_000
function withHistoryEntry(r: TrackRow, key: string, value: string, columns: Column[], by: string, src?: 'scan' | 'admin', atSite?: string): TrackRow {
  const from = r.cells[key] ?? ''
  // ── กฎเด็ดขาด: ยาร์ดที่บันทึกว่ารถออกไปแล้ว ห้ามเปลี่ยนสถานะรถคันนั้นกลับเป็น
  // "อยู่ในลาน" เอง — แถวสดเป็นของยาร์ดที่รถไปอยู่ (ปลายทางยิงรับ Pre Gate-in →
  // In Yard ที่นั่น) การเขียนสถานะในลานจากสถานี/ตัวช่วยบนเครื่องที่เลือก Site เป็น
  // ต้นทาง ถูกทิ้งเฉย ๆ ไม่แตะแถว — ก่อนหน้านี้การเขียนแบบนี้ "ดึง" รถกลับต้นทาง
  // (กฎ #504) ทำให้ต้นทางกลายเป็น In Yard ตามปลายทาง ทางแอดมิน (bulkUpdate) เท่านั้น
  // ที่ยังดึงกลับได้
  // the yard this write speaks for — this phone's, or the destination a Self drive driver is standing in
  const here = atSite && r.site === atSite ? atSite : useYard.getState().currentSite
  if (key === CAR_STATUS_KEY && !RELEASED_STATUSES.has(value) && src !== 'admin') {
    const { sites } = useYard.getState()
    const currentSite = here
    if (currentSite && r.site !== currentSite && departedFromSite(r.cells, currentSite, sites)) return r
  }
  const cells = { ...r.cells, [key]: value }
  // จดไว้ว่า "มีคนในแอปยืนยันสถานะของรถคันนี้เมื่อไหร่" — ทุกทางที่เขียนช่องนี้
  // ผ่านแอป (แอดมินแก้เอง · ยิงที่ประตู · สถานีบันทึกงาน) ลงมาที่จุดนี้ทั้งหมด
  // ส่วนการนำเข้าไฟล์ประกอบแถวขึ้นมาเองไม่ผ่านทางนี้ จึงแยกได้ว่าค่ามาจากคนหรือไฟล์
  // ใช้ให้คำยืนยันของคนชนะการเดาจาก "แผนรับที่เลยกำหนด" (ดู deriveCarStatus)
  // …และจดด้วยว่ายืนยันจาก "ลานไหน" — คำยืนยันเป็นของลานนั้นลานเดียว
  let site = r.site
  if (key === CAR_STATUS_KEY && RELEASED_STATUSES.has(value)) {
    // "ออกไปแล้ว" ไม่ใช่คำยืนยันว่ารถอยู่ในลาน — ล้างรอยยืนยันทิ้ง จะได้ถือเป็น
    // กฎได้ว่า "ถ้ายังมีรอยยืนยัน = ค่าล่าสุดที่แอปเขียนคือสถานะในลาน" ไฟล์ที่มา
    // เขียน Gate-out ทับทีหลัง (ไม่ผ่านทางนี้) จึงถูกจับได้ (ดูตัวเก็บกวาดใน App)
    delete cells[CAR_STATUS_SET_AT_KEY]
    delete cells[CAR_STATUS_SET_SITE_KEY]
  } else if (key === CAR_STATUS_KEY) {
    cells[CAR_STATUS_SET_AT_KEY] = String(Date.now())
    const { sites } = useYard.getState()
    const currentSite = here
    if (currentSite) {
      cells[CAR_STATUS_SET_SITE_KEY] = currentSite
      // ลานนี้บันทึกไว้ว่ารถออกไปแล้ว แต่คนที่ยืนอยู่ตรงนี้ยืนยันว่ารถยังอยู่
      // ⇒ บันทึกเก่าผิด ลานนี้รับรถกลับเข้าลาน ถ้าไม่ย้ายแถวกลับมาด้วย แถวยัง
      // ค้างอยู่ลานอื่น รถจะหายไปจากทุกหน้าจอของลานนี้แทนที่จะกลับมาเป็น In Yard
      if (src === 'admin' && !RELEASED_STATUSES.has(value) && r.site !== currentSite
          && departedFromSite(r.cells, currentSite, sites)) site = currentSite
    }
  }
  if (from === value) return { ...r, cells, site } // unchanged value — still write, skip the log entry
  const label = columns.find((c) => c.key === key)?.label ?? key
  const entry: RowEvent = { at: Date.now(), by, field: label, from, to: value, ...(src === 'scan' ? { src } : {}) }
  return { ...r, cells, site, history: [...(r.history ?? []), entry].slice(-MAX_ROW_HISTORY) }
}

/** The sheet column that says which yard a car belongs to. */
const LOCATION_YARD_KEY = 'Location yard'

/**
 * Editing a row's Location-yard MOVES the car to that yard.
 *
 * The Unit List, the yard plan and every station read a row's `site` tag, not
 * its Location-yard text — so changing the cell alone left the car listed in
 * the yard it had just left, and invisible in the one it was going to. An admin
 * bringing a car over from 38 ไร่ had no way to make NYB2 see it at all.
 *
 * A moved car has not passed the NEW yard's gate yet, so it lands as Pre
 * Gate-in and shows up on that yard's Gate-in board waiting to be scanned in.
 * Its placement in the OLD yard is released (see useYard.moveUnitsToSite) —
 * the car is not standing in that lane any more.
 */
function applyYardMove(next: TrackRow, key: string, columns: Column[], by: string): TrackRow {
  if (key !== LOCATION_YARD_KEY) return next
  const { sites } = useYard.getState()
  const target = siteIdForLocation(next.cells, sites)
  if (!target || target === next.site) return next
  // รถที่ "เคยอยู่" ยาร์ดเดิมจริง (ยิงเข้าแล้ว / มีงานแล้ว) การย้ายคือรถออกจาก
  // ยาร์ดเดิม → ปิดรอบที่นั่นให้อ่านเป็น Gate-out แล้วเปิดรอบใหม่ที่ปลายทาง
  // (ของเดิมแค่เปลี่ยนป้าย ยาร์ดเดิมจึง "หาย" ไม่ใช่ "ออกไปแล้ว" และรอบใหม่
  // ยังแบกข้อมูลรอบเก่าไปด้วย) — ส่วนรถที่ยังไม่เคยเข้ายาร์ดเดิมเลย (แค่รอรับ
  // แล้วป้ายผิด) แก้ป้ายเฉย ๆ เหมือนเดิม ไม่ต้องทิ้งบันทึกปลอมว่าเคยออกจากที่นั่น
  const neverHere = deriveCarStatus(next.cells) === 'Pre Gate-in' && !gateInEvidenceAt(next.cells)
  if (!neverHere) {
    const moved = transferRow(next, target, by, sites)
    if (moved) {
      useVisits.getState().add([moved.visit])
      useYard.getState().moveUnitsToSite([next.vin], target)
      if (!moved.arrived) queueArrivalAt(next.vin, target, next.site ?? siteIdForLocation(next.cells, sites))
      return moved.out
    }
  }
  let out: TrackRow = { ...next, site: target }
  // an explicit Car Status wins over every derived signal, so a car that gated
  // out of its old yard reads as Pre Gate-in here without erasing its history
  if (deriveCarStatus(out.cells) !== 'Pre Gate-in') out = withHistoryEntry(out, 'Car Status', 'Pre Gate-in', columns, by)
  useYard.getState().moveUnitsToSite([out.vin], target)
  return out
}

/**
 * ปิดรอบปัจจุบันของแถวลงประวัติ (__trips) แล้วเปิดรอบถัดไป — ส่วนที่เป็น
 * "การคำนวณล้วน" ของ startNewTrip ให้ตัวย้ายยาร์ด (transferRow) ใช้ร่วมกัน
 * คืนแถวใหม่ · เลขรอบที่ปิด · และยาร์ดที่รอบใหม่ย้ายไป (ถ้าย้าย)
 */
function closeRoundRow(
  r: TrackRow, next: { yard?: string; gateInDate?: string; movingDate?: string; lot?: string }, by: string, sites: Site[],
): { out: TrackRow; closing: number; movedTo?: string; visit: Visit } {
  const trips = tripsOf(r.cells)
  // โหมด yard_cars: เลขรอบมากับระเบียน (seq) — ไม่มีก้อน __trips ให้นับ
  const knownRound = r.seq ?? db.knownSeq(r.site, r.vin)
  const closing = knownRound ?? trips.length + 1 // the round that ends here
  // ยาร์ดเจ้าของรอบที่กำลังปิด — ป้ายยาร์ดของแถว ณ ตอนนี้ (ก่อนที่แถวจะย้ายไปปลายทาง)
  const originSite = r.site ?? siteIdForLocation(r.cells, sites)
  // lift every cell of the round being closed OFF the row, so the next
  // round cannot read one of them as its own
  const cells = { ...r.cells }
  const cleared: Record<string, string> = {}
  for (const k of TRIP_SCOPED_KEYS) {
    const v = (cells[k] ?? '').trim()
    if (v) { cleared[k] = v; delete cells[k] }
  }
  // งานตรวจที่ใช้ร่วมกัน (PDI / PM / Final / VOS / ค่าที่วัด) อยู่บนแถวสดต่อ — ยาร์ด
  // ใหม่นับว่าทำแล้วและทำต่อ — แต่คัดลอกลงก้อนรอบด้วย แถวรอบของยาร์ดเดิมจะได้
  // แสดงงาน ณ วันที่รถออก ไม่ขยับตามงานที่ยาร์ดใหม่ทำต่อ (ดู ROUND_COPIED_KEYS)
  for (const k of ROUND_COPIED_KEYS) {
    const v = (cells[k] ?? '').trim()
    // รูปที่ยังอัปโหลดไม่ขึ้น (data:) ไม่คัดลอกลงก้อนรอบ — ใหญ่เกินไปสำหรับแถวที่ต้องซิงก์ทุกเครื่อง
    if (v && !v.startsWith('data:')) cleared[k] = v
  }
  const snap: TripSnapshot = {
    round: closing,
    gateIn: cleared['Gate In (Rayong yard)'] || cleared['Gate In Date'] || '',
    gateOut: cleared['Gate Out time stamp'] || cleared['Gate Out Date'] || '',
    yard: (r.cells['Location yard'] ?? '').trim(),
    lot: cleared['Lot transfer'] || '',
    grouping: cleared['Grouping  Number'] || '',
    closedAt: Date.now(),
    cells: cleared,
  }
  // โหมด yard_cars: รอบที่ปิดคือระเบียนของยาร์ดต้นทาง (แถวรอบ → close_only) — ไม่สะสมก้อน __trips ในแถวสด
  if (knownRound == null) cells[TRIPS_CELL] = JSON.stringify([...trips, snap])
  // …and the new round begins, waiting at the gate like any other arrival
  cells['Car Status'] = 'Pre Gate-in'
  if (next.yard) cells['Location yard'] = next.yard
  if (next.gateInDate) cells['Gate In Date'] = next.gateInDate
  if (next.movingDate) cells['moving date'] = next.movingDate
  if (next.lot) cells['Lot transfer'] = next.lot
  const entry: RowEvent = { at: Date.now(), by, field: 'รอบที่', from: String(closing), to: String(closing + 1) }
  let out: TrackRow = { ...r, cells, history: [...(r.history ?? []), entry].slice(-MAX_ROW_HISTORY), updatedAt: Date.now() }
  // รอบใหม่ = ระเบียนใหม่ (yard_cars) · โหมดเดิมไม่มี seq
  if (knownRound != null) out.seq = closing + 1
  // coming back to a DIFFERENT yard moves the car there (same rule as
  // applyYardMove, which this path bypasses by writing cells directly)
  const target = siteIdForLocation(cells, sites)
  let movedTo: string | undefined
  if (target && target !== out.site) { out = { ...out, site: target }; movedTo = target }
  if (knownRound != null) {
    out.seqSite = out.site
    db.noteMoveFrom(r.vin, originSite, out.site) // ปลายทางบอกให้ปิดระเบียนของยาร์ดต้นทาง (close_from)
  }
  // แถวรอบของยาร์ดต้นทาง (แยกยาร์ด แยกงาน ขั้นที่ 1 — ดู lib/visits): เป็นแถวจริง
  // ของยาร์ดนั้น ตั้งแต่วินาทีที่รอบปิด ไม่ต้องประกอบย้อนหลังจากก้อน __trips อีก
  const visit = visitFromTrip(r.vin, snap, r.cells, r.history, sites, originSite)
  return { out, closing, movedTo, visit }
}

/** ช่องที่ "การยิงรับรถ" เขียน — ถ้าปลายทางยิงรับไปแล้วก่อนที่แถวจะย้ายตาม
 *  ช่องพวกนี้เป็นของรอบใหม่ ต้องยกตามไป ไม่ใช่ถูกปิดลงประวัติรอบเก่า */
const ARRIVAL_KEYS = ['Gate In Time', 'Gate In Inspector', 'Gate In (Rayong yard)', 'Gate In Date',
  CAR_COVER_KEY, // รถคลุมผ้า ติ๊กพร้อมการยิงรับ — เป็นของรอบใหม่เหมือนกัน
  CAR_STATUS_KEY, CAR_STATUS_SET_AT_KEY, CAR_STATUS_SET_SITE_KEY]

/**
 * ย้ายรถไปยาร์ดอื่น = รถ "ออก" จากยาร์ดเดิมและ "เริ่มรอบใหม่" ที่ปลายทาง
 *
 * หลักการ "แยกยาร์ด แยกงาน": รถหนึ่งคันอยู่ได้ทีละยาร์ด ยาร์ดเดิมต้องเห็น
 * Gate-out และข้อมูลของรอบที่ปิดไป (ไม่ขยับตามปลายทางอีก) ส่วนปลายทางเริ่มนับ
 * ใหม่ทั้งหมด ทางเข้าทุกทางที่ทำให้รถย้ายยาร์ด (ยิงรับที่ปลายทาง · แอดมินแก้
 * ช่องยาร์ด · ตัวเก็บกวาดเจอรถที่ยาร์ดอื่นรับไปแล้ว) ลงมาที่ตัวนี้ตัวเดียว
 *
 *  · จดไว้ที่แถวว่าออกจากยาร์ดไหนเมื่อไหร่ (ป้ายต้นทาง) ถ้ายังไม่มีรอยยิงออก
 *    จริง ใช้เวลาตอนนี้ — รถอยู่ที่อื่นแล้ว แปลว่าออกไปแล้วโดยนิยาม
 *  · ถ้าปลายทางยิงรับรถไปแล้ว "ก่อน" แถวจะย้ายตาม (คือกรณีที่ปลายทางรับรถ
 *    ของยาร์ดอื่นเข้ามาโดยแถวยังค้างเป็นของยาร์ดเดิม) การยิงรับนั้นเป็นของ
 *    รอบใหม่ — ยกช่องพวกนั้นข้ามมาให้รอบใหม่ ไม่ให้ตกไปอยู่ในประวัติรอบเก่า
 *    ของยาร์ดเดิม (ยาร์ดเดิมไม่เคยยิงรับรถในวันนั้น)
 * คืน null ถ้ารถอยู่ยาร์ดนั้นอยู่แล้ว หรือไม่รู้จักยาร์ดปลายทาง
 */
function transferRow(
  r: TrackRow, destSiteId: string, by: string, sites: Site[], at?: number,
): { out: TrackRow; arrived: boolean; visit: Visit } | null {
  const dest = sites.find((s) => s.id === destSiteId)
  if (!dest) return null
  const origin = r.site ?? siteIdForLocation(r.cells, sites)
  if (origin === destSiteId) return null
  const cells = { ...r.cells }
  const departAt = gateOutScanMs(cells) || at || Date.now()
  const arrived = inYardAssertedAt(cells, destSiteId) > 0 || gateInEvidenceAt(cells) > departAt
  const carry: Record<string, string> = {}
  if (arrived) for (const k of ARRIVAL_KEYS) { const v = cells[k]; if (v) { carry[k] = v; delete cells[k] } }
  if (!isGateOutStamp(cells['Gate Out time stamp'])) {
    cells['Gate Out time stamp'] = fmtGateOutStamp(departAt)
    cells['Gate Out Time'] = String(departAt)
  }
  if (origin) {
    cells[GATE_OUT_ORIGIN_SITE_KEY] = origin
    cells[GATE_OUT_ORIGIN_AT_KEY] = String(departAt)
  }
  const { out: closed, visit } = closeRoundRow({ ...r, cells }, { yard: dest.name }, by, sites)
  let out: TrackRow = closed.site === destSiteId ? closed : { ...closed, site: destSiteId }
  if (arrived) {
    const c = { ...out.cells, ...carry }
    const cs = (c[CAR_STATUS_KEY] || '').trim()
    if (!cs || cs === 'Pre Gate-in' || RELEASED_STATUSES.has(cs)) c[CAR_STATUS_KEY] = 'In Yard'
    out = { ...out, cells: c }
  }
  return { out: { ...out, updatedAt: Date.now() }, arrived, visit }
}

/** แปะรถเข้าล็อตรับรถ "(ปลายทาง · shuttle · จาก ต้นทาง)" ของยาร์ดปลายทาง —
 *  ชื่อเดียวกับที่ doGateOut / ตัวเก็บกวาดใช้ จึงรวมอยู่ล็อตเดียวกัน ไม่แตกคิว */
function queueArrivalAt(vin: string, destSiteId: string, originSiteId?: string): void {
  const sites = useYard.getState().sites
  const dest = sites.find((s) => s.id === destSiteId)
  if (!dest) return
  const originName = sites.find((s) => s.id === originSiteId)?.name ?? originSiteId ?? ''
  import('./useOps')
    .then((m) => m.useOps.getState().createGateInQueue(`(${dest.name} · shuttle · จาก ${originName})`, [vin], undefined, destSiteId))
    .catch(() => {})
}

export const useTracking = create<TrackingState>()(
  persist(
    (set, get) => ({
      rows: {},
      columns: defaultColumns(),
      filterCols: initialFilterCols(),
      defaultSeeded: false,
      viewDefaultVersion: 0,
      loaded: false,
      importing: false,
      lastImport: null,
      lastSync: 0,
      realtimeConnected: false,
      sysHistoryPurged: 0,
      siteLoad: null,

      loadSiteRows: async (siteId) => {
        const token = ++siteLoadToken
        loadMark('site-load-start')
        const live = () => siteLoadToken === token
        // โหมด yard_cars: เครื่องถือยาร์ดเดียว — เปลี่ยนยาร์ดแล้วทิ้งแถวของยาร์ดเดิม (ยกเว้นที่ยังมีงานเขียนค้าง)
        if (db.getCarsMode() === 'yard_cars') {
          const gone = yardOutOfScope(get().rows, null, siteId, get().lastSync ?? 0, yardKeep)
          if (gone.length) {
            set((s) => { const rows = { ...s.rows }; for (const v of gone) delete rows[v]; return { rows } })
            idbDelete(gone).catch(() => {})
          }
        }
        const { sites } = useYard.getState()
        const site = sites.find((s) => s.id === siteId)
        const countHere = () => {
          let n = 0
          for (const r of Object.values(get().rows)) if (siteWorksWith(r, siteId, sites)) n++
          return n
        }
        const now = Date.now()
        const base: SiteLoad = { siteId, status: 'loading', have: countHere(), total: null, startedAt: now, progressAt: now }
        if (!site || !db.isConfigured()) { set({ siteLoad: { ...base, status: 'done' } }); return }
        set({ siteLoad: base })
        // เป้าหมาย: ยาร์ดนี้มีกี่แถวในคลาวด์ (นับอย่างเดียว เร็ว) — ถ้าในเครื่องมีครบแล้ว
        // ไม่ต้องรอ เปิดหน้าได้เลย ส่วนความสดใหม่ปล่อยให้ sync ส่วนต่างตามปกติ
        const total = await db.countTrackingRowsForSite(site)
        loadMark('site-count')
        if (!live()) return
        // นับไม่ได้ ≠ ติดต่อคลาวด์ไม่ได้ (มักเป็นแค่คำขอนับหมดเวลาตอนฐานข้อมูลช้า): เครื่องที่ยังไม่มีแถวของยาร์ดเลยต้องดึงต่อ (ไม่มีเป้าหมาย
        // ก็แสดงจำนวนที่ได้แล้ว) เดิมหยุดตรงนี้ → ไม่ดึงแถวของยาร์ดเลย รอซิงก์ทั้งบริษัท · ถ้ามีแถวในเครื่องอยู่แล้ว ใช้ไปก่อนไม่ดึงซ้ำทั้งก้อนโดยไม่รู้จำนวน
        if (total == null && base.have > 0) { set({ siteLoad: { ...base, status: 'offline' } }); loadSharedForSite(siteId); return }
        if (total != null && base.have >= total) { loadMark('site-rows-cached'); set({ siteLoad: { ...base, total, status: 'done' } }); loadSharedForSite(siteId); return }
        set({ siteLoad: { ...base, total } })
        try {
          await db.fetchTrackingRowsForSite(site, (batch) => {
            if (!live()) return
            // same merge rule as syncCloud: the newer copy wins per VIN, so an edit
            // made on this device moments ago is never overwritten by an older cloud copy
            const pull: TrackRow[] = []
            set((s) => {
              const rows = { ...s.rows }
              for (const cr of batch) {
                if (!hasVin(cr)) continue
                const lr = rows[cr.vin]
                if (!lr || (cr.updatedAt ?? 0) > (lr.updatedAt ?? 0)) {
                  const clean = stripSystemHistory(cr)
                  rows[cr.vin] = clean; pull.push(clean)
                  broadcastOnly.delete(cr.vin)
                  rowShared.set(cr.vin, clean.updatedAt ?? 0)
                }
              }
              seedShared(pull) // แถวจากคลาวด์ — ช่องร่วมอยู่ในตารางแล้ว ไม่ต้องส่งซ้ำ
              return { rows }
            })
            if (pull.length) idbBulkPut(pull).catch((e) => console.error('[idb] loadSiteRows put', e))
            const t = Date.now()
            set((s) => s.siteLoad && s.siteLoad.siteId === siteId
              ? { siteLoad: { ...s.siteLoad, have: countHere(), total: total == null ? null : Math.max(total, countHere()), progressAt: t } }
              : s)
          })
          loadMark('site-rows-done')
          if (!live()) return
          loadSharedForSite(siteId)
          set((s) => s.siteLoad && s.siteLoad.siteId === siteId
            ? { siteLoad: { ...s.siteLoad, have: countHere(), status: 'done', progressAt: Date.now() } }
            : s)
        } catch (e) {
          console.error('[db] loadSiteRows', e)
          if (!live()) return
          set((s) => s.siteLoad && s.siteLoad.siteId === siteId ? { siteLoad: { ...s.siteLoad, status: 'offline' } } : s)
        }
      },

      loadFromIdb: async () => {
        if (get().loaded) return
        let rows: Record<string, TrackRow> = {}
        try {
          loadMark('idb-start')
          const all = await idbGetAllRows()
          loadMark(`idb-done ${all.length}`)
          // backfill rows imported before "Last update" existed → use the import time
          const fallback = get().lastImport?.at ?? Date.now()
          const fixed: TrackRow[] = []
          const phantom: string[] = [] // blank-Vin rows → purge locally + in the cloud
          for (const raw of all) {
            if (!hasVin(raw)) { phantom.push(raw.vin); continue }
            const r = stripSystemHistory(raw)
            if (r.updatedAt == null) r.updatedAt = fallback
            if (r !== raw || raw.updatedAt == null) fixed.push(r)
            rows[r.vin] = r
          }
          if (fixed.length) idbBulkPut(fixed).catch(() => {})
          if (phantom.length) {
            idbDelete(phantom).catch(() => {})
            db.deleteTrackingRows(phantom).catch(() => {}) // soft-delete → propagates to every device
          }
        } catch { /* IndexedDB unavailable — fall through with empty rows */ }

        // reveal the UI immediately — never block the splash on the network
        seedShared(Object.values(rows))
        set({ rows, loaded: true })

        // the ACTIVE yard first — server-side filtered (~2 MB, not the whole
        // company's 11 MB+), paged in with progress, and the screen waits on it
        // (see loadSiteRows + SiteLoadGate). This used to run only on a device
        // with an EMPTY cache: a device holding a handful of rows for the yard
        // skipped it and sat on the full sync for 1–2 minutes, so the Dashboard
        // read 15 In Yard and then jumped to 3,004.
        const siteId = useYard.getState().currentSite
        if (siteId) await get().loadSiteRows(siteId).catch(() => {})
        // reconcile every yard in the background (incremental after the first run)
        // — แต่ไม่แข่งกับหน้าแรก: ซิงก์ทั้งบริษัท (full pull ~62k แถว/114 MB JSON เกือบทุกเช้า) เคยเริ่มทันทีหลังแถวของยาร์ดมาถึง
        // ขนานกับการโหลดรถของยาร์ด (ช่วง "Loading 99%") วัดจริง 1.7 s → 10.7 s; รอรถโหลดเสร็จก่อน (เพดาน SYNC_AFTER_FIRST_SCREEN_MS)
        syncCloudWhenReady(() => get().syncCloud(), siteId)
      },

      // Two-way merge between this device (IndexedDB) and Supabase, keyed by VIN
      // with last-write-wins on updatedAt. INCREMENTAL after the first sync: only
      // rows changed since `lastSync` are pulled/pushed, so repeat loads are near
      // instant instead of re-downloading all ~11 MB every time.
      syncCloud: async () => {
        if (!db.isConfigured() || syncInFlight) return
        syncInFlight = true
        try {
        const startedAt = Date.now()
        loadMark('sync-start')
        const lastSync = get().lastSync ?? 0
        const local = get().rows
        const hasLocal = Object.keys(local).length > 0
        // full pull the first time; a copy not synced for over 7 days or the retired
        // system-history sweep also force one (never on a low-RAM device). Otherwise
        // fetch only what changed since last sync (minus a 2-min skew margin) —
        // the old 6-hour rule re-pulled ~114 MB every morning and froze phones for minutes
        let incremental = chooseSyncMode({
          lastSync, hasLocal, now: startedAt,
          purged: get().sysHistoryPurged === SYS_HISTORY_PURGE_V,
          lowMem: isLowMemDevice(),
        }) === 'incremental'
        // ── self-heal for a silently-truncated copy ──
        // A pull that failed mid-way used to pass for complete, so lastSync got
        // stamped over a fraction of the sheet — and from then on the minute-
        // sync only asked "what changed since", which can never restore rows it
        // never had. Each device froze at a different fraction: one browser
        // counted 8 cars In Yard, another 280, in a yard really holding ~2,300.
        // One HEAD count exposes the deficit; being clearly short → full pull.
        // (Margin absorbs writes racing this check; null = can't tell → skip.)
        // The count is an exact COUNT over ~62k rows (~0.7 s on the server): run on
        // every device's minute-sync it was 63% of all database time and drained the
        // Disk IO budget. A truncated copy is rare — checking once per session start
        // and then every CLOUD_COUNT_INTERVAL_MS is plenty.
        if (incremental && shouldCheckCloudCount(startedAt, lastCloudCountAt)) {
          lastCloudCountAt = startedAt
          const cloudLive = await db.countTrackingRows().catch(() => null)
          // โหมด yard_cars: นับเฉพาะแถวในขอบเขตเดียวกับคลาวด์ (แถวที่ออกเกิน 48 ชม. ค้างในเครื่องจะบังการขาด)
          const ys = db.getCarsMode() === 'yard_cars' ? db.getCarsSite() : null
          const localN = ys ? db.yardLocalCount(local, ys) : Object.keys(local).length
          if (cloudLive != null && cloudLive - localN > 20) incremental = false
        }
        const since = incremental ? lastSync - 120_000 : undefined

        let cloud: TrackRow[] = []
        try { cloud = await db.fetchTrackingRows(since) } catch { return }
        // โหมด yard_cars (ยาร์ดเดียว): ส่วนต่างอาจมีการแก้ระเบียนรอบเก่าที่ปิดแล้ว — ไม่ทับแถวปัจจุบันของ VIN
        const yardSite = db.getCarsMode() === 'yard_cars' ? db.getCarsSite() : null
        if (yardSite && incremental) cloud = cloud.filter((cr) => db.shouldApplyYardCar(get().rows[cr.vin], cr, (cr.cells['Car Status'] ?? '').trim() === 'Gate-out'))
        const cloudByVin = new Map(cloud.map((r) => [r.vin, r]))

        // cloud → local: apply tombstones (remove) and pull rows missing locally
        // or newer in the cloud. A tombstone (deletedAt set) always wins over a
        // stale local copy → the delete propagates to every device.
        const merged: Record<string, TrackRow> = { ...local }
        // rows whose CLOUD copy still carries the retired "ระบบ" move history —
        // they need re-writing even when this device's own copy is already clean
        // (loadFromIdb strips on read, so `local` alone can never reveal them)
        const dirty: TrackRow[] = []
        const pull: TrackRow[] = []
        const drop: string[] = []
        const phantom: string[] = [] // blank-Vin rows in the cloud → tombstone them
        // every VIN the cloud says is gone — INCLUDING ones this device dropped
        // on an earlier run. A queue item can outlive the row it points at, and
        // then only the tombstone can tell us to clear it out.
        const gone: string[] = []
        for (const cr of cloud) {
          if (!cr.deletedAt && stripSystemHistory(cr) !== cr) dirty.push(cr)
          const lr = local[cr.vin]
          if (cr.deletedAt) {
            gone.push(cr.vin)
            if (lr) { delete merged[cr.vin]; drop.push(cr.vin) }
          } else if (!hasVin(cr)) {
            gone.push(cr.vin)
            if (lr) { delete merged[cr.vin]; drop.push(cr.vin) }
            phantom.push(cr.vin)
          } else if (!lr || (cr.updatedAt ?? 0) > (lr.updatedAt ?? 0)) {
            const clean = stripSystemHistory(cr)
            merged[cr.vin] = clean; pull.push(clean)
            broadcastOnly.delete(cr.vin) // the authoritative row (with history) is here now
          }
        }
        // also sweep any blank-Vin rows already sitting in local state
        for (const lr of Object.values(local)) if (!hasVin(lr) && !drop.includes(lr.vin)) { delete merged[lr.vin]; drop.push(lr.vin) }
        const outOfScope = new Set<string>()
        // โหมด yard_cars: แถวที่ไม่ใช่ของยาร์ดนี้แล้วทิ้งจากเครื่อง (ไม่ส่งขึ้น — ดู yardOutOfScope)
        if (yardSite) {
          const aged = yardOutOfScope(local, incremental ? null : new Set(cloudByVin.keys()), yardSite, lastSync,
            yardKeep)
          for (const vin of aged) if (merged[vin] && !pull.some((r) => r.vin === vin)) { delete merged[vin]; drop.push(vin); outOfScope.add(vin) }
        }
        if (phantom.length) db.deleteTrackingRows(phantom).catch(() => {})
        purgeFromQueues(gone)

        // local → cloud: on a full run, anything the cloud lacks or is older on;
        // incrementally, just local edits since last sync (covers offline changes).
        // Never re-push a VIN the cloud has tombstoned — that was the resurrection bug.
        // `local` is the pre-merge snapshot, so a row the pull just replaced is
        // still sitting in it with its OLD contents — pushing that writes the
        // stale copy straight back over the fresher one we just accepted.
        const pulled = new Set(pull.map((r) => r.vin))
        const push: TrackRow[] = []
        for (const lr of Object.values(local)) {
          if (!hasVin(lr)) continue // never re-push phantom rows
          if (outOfScope.has(lr.vin)) continue // โหมด yard_cars: ไม่ใช่ของยาร์ดนี้แล้ว
          if (pulled.has(lr.vin)) continue // superseded a moment ago — not ours to write
          // a row this device only heard ABOUT (broadcast, no history on the
          // wire) is not ours to write back — pushing it would erase the
          // sender's new audit line for everyone
          if (broadcastOnly.has(lr.vin)) continue
          // ฉบับไฟล์ที่ยังรอเพิ่มแบบไม่ทับ (pushNewRows) — upsert ตรงนี้คือการเขียนทับแบบ 27 ต.ค.
          if (pendingInsert.has(lr.vin)) continue
          const cr = cloudByVin.get(lr.vin)
          if (cr?.deletedAt) continue
          if (incremental) {
            if ((lr.updatedAt ?? 0) > lastSync) push.push(lr)
          } else {
            if (!cr || (lr.updatedAt ?? 0) > (cr.updatedAt ?? 0)) push.push(lr)
          }
        }

        // sweep the retired system-authored move history out of every row this
        // device holds, and push the cleaned rows so the cloud copy shrinks too
        const pruned: TrackRow[] = []
        for (const vin in merged) {
          const clean = stripSystemHistory(merged[vin])
          if (clean !== merged[vin]) { merged[vin] = clean; pruned.push(clean) }
        }
        // …plus the ones only the cloud still holds dirty. Keep OUR history when
        // this device has the fresher row — the cloud's is the stale copy then.
        for (const cr of dirty) {
          if (merged[cr.vin] && pruned.every((r) => r.vin !== cr.vin)) pruned.push(merged[cr.vin])
        }

        // a row that arrived FROM the cloud is already common knowledge — record
        // it as shared so the announcer below doesn't relay it back out again
        for (const r of pull) rowShared.set(r.vin, r.updatedAt ?? 0)
        if (pull.length) seedShared(pull)
        if (pull.length || drop.length || pruned.length) { set({ rows: merged }) }
        if (pull.length || pruned.length) idbBulkPut([...pull, ...pruned]).catch((e) => console.error('[idb] syncCloud put', e))
        if (drop.length) idbDelete(drop).catch(() => {})
        // one write per VIN — Postgres rejects a batch that names the same
        // conflict target twice (a pruned row may also be in `push`)
        const outgoing = new Map(push.map((r) => [r.vin, r] as const))
        for (const r of pruned) outgoing.set(r.vin, merged[r.vin])
        // rows whose direct push failed earlier (database was down) — resend
        // their CURRENT copy. Their updatedAt predates lastSync by now, so the
        // incremental condition above would never pick them up again.
        for (const vin of failedPush) {
          if (outgoing.has(vin)) continue
          const r = merged[vin]
          // row gone (deleted meanwhile) → nothing left to deliver, stop tracking it
          if (!r || !hasVin(r) || cloudByVin.get(vin)?.deletedAt) { failedPush.delete(vin); continue }
          if (!broadcastOnly.has(vin)) outgoing.set(vin, r)
        }
        // ช่องร่วมที่ส่งไม่สำเร็จ — ส่งซ้ำ (เทียบกับค่าที่รู้ครั้งก่อนอีกครั้ง)
        if (failedShared.size) {
          const retry = [...failedShared].map((vin) => get().rows[vin]).filter((r): r is TrackRow => !!r)
          failedShared.clear()
          pushSharedCells(retry)
        }
        if (outgoing.size) pushRows([...outgoing.values()])
        // การนำเข้าที่ส่งไม่สำเร็จ — ส่งซ้ำแบบเพิ่มเฉพาะที่คลาวด์ยังไม่มี
        const retryNew = [...pendingInsert.values()].filter(hasVin)
        if (retryNew.length) pushNewRows(retryNew)
        set({ lastSync: startedAt })
        loadMark('sync-done')
        cloudSyncedOnce = true
        void pullSharedChanges() // ช่องร่วมที่ยาร์ดอื่น/เครื่องอื่นเขียนตั้งแต่รอบก่อน
        loadSharedForRows(pull) // รถที่เพิ่งเข้ายาร์ด/เพิ่งเปลี่ยน (ขอเฉพาะคันใหม่)
        // a full run has now seen — and cleaned — every row; don't force another
        if (!incremental) set({ sysHistoryPurged: SYS_HISTORY_PURGE_V })
        // occasionally clear tombstones older than 30 days so the table stays lean
        if (!incremental) db.purgeTrackingTombstones(30 * 24 * 3600_000).catch(() => {})
        sweepOrphanQueueItems(merged).catch(() => {})
        } finally { syncInFlight = false }
      },

      // Live updates: any device that changes a car's status / cells broadcasts
      // through Supabase Realtime → every other client merges it instantly (no
      // refresh). last-write-wins on updatedAt also blocks the self-echo.
      subscribeRealtime: () => {
        if (!db.isConfigured() || trackingChannel) return
        const onRow = (payload: RealtimePostgresChangesPayload<Record<string, unknown>>) => {
              if (payload.eventType === 'DELETE') {
                const vin = (payload.old as { vin?: string })?.vin
                // key-only / truncated DELETE — nothing to apply, but something
                // DID change: reconcile rather than drop the event on the floor
                if (!vin) { scheduleTruncatedSync(() => get().syncCloud().catch(() => {})); return }
                set((s) => { if (!s.rows[vin]) return s; const rows = { ...s.rows }; delete rows[vin]; return { rows } })
                idbDelete([vin]).catch(() => {})
                purgeFromQueues([vin])
                return
              }
              const r = payload.new as { vin?: string; cells?: Record<string, string> | null; updated_at?: string | null; site?: string | null; deleted_at?: string | null; history?: TrackRow['history'] | null; site_id?: string | null; seq?: number | null; departed_at?: string | null }
              // โหมด yard_cars: ระเบียน (ยาร์ด, VIN, รอบ) — แก้ระเบียนรอบเก่าที่ปิดแล้วไม่ทับแถวปัจจุบันของ VIN
              const yard = db.getCarsMode() === 'yard_cars'
              if (yard && r?.vin) {
                const cur = get().rows[r.vin]
                const inc = db.yardCarToTrackRow(r as Parameters<typeof db.yardCarToTrackRow>[0])
                if (!db.shouldApplyYardCar(cur, inc, !!r.departed_at)) return
                if (r.deleted_at && cur?.seq != null && r.seq != null && cur.seq !== r.seq) return
              }
              // body stripped by the server (row over max_record_bytes): the VIN
              // is gone, so this device cannot know WHICH car changed. Silently
              // returning is what left one browser reading 2,200 In Yard while
              // another read 2,198 — pull the delta instead.
              if (!r?.vin) { scheduleTruncatedSync(() => get().syncCloud().catch(() => {})); return }
              // soft-delete arrives here as an UPDATE with deleted_at set → drop locally
              if (r.deleted_at) {
                const vin = r.vin
                set((s) => { if (!s.rows[vin]) return s; const rows = { ...s.rows }; delete rows[vin]; return { rows } })
                idbDelete([vin]).catch(() => {})
                purgeFromQueues([vin])
                return
              }
              if (!(r.cells?.['Vin'] ?? '').trim()) return // ignore phantom blank-Vin inserts
              const incoming: TrackRow = stripSystemHistory({
                vin: r.vin,
                cells: r.cells ?? {},
                updatedAt: r.updated_at ? new Date(r.updated_at).getTime() : Date.now(),
                site: (yard ? r.site_id : r.site) ?? undefined,
                history: r.history ?? undefined,
                ...(yard && r.seq != null ? { seq: r.seq } : {}),
              })
              set((s) => {
                const cur = s.rows[incoming.vin]
                if (cur && (cur.updatedAt ?? 0) >= (incoming.updatedAt ?? 0)) return s // stale / self-echo
                // payload without history (column omitted / truncated) must NOT wipe
                // the local audit trail — a later updateCell on this device would then
                // upsert history:null to the cloud, destroying it everywhere.
                if (!incoming.history?.length && cur?.history?.length) incoming.history = cur.history
                idbPut(incoming).catch(() => {})
                return { rows: { ...s.rows, [incoming.vin]: incoming } }
              })
        }
        // Realtime is billed per message per device. Changes are filtered on the server
        // to this device's yard (tracking_rows.site). Cars that LEAVE this yard (the
        // UPDATE now names the other yard) still reach it through the unfiltered
        // sync_bus 'status' broadcast and the company-wide minute syncCloud, as do edits
        // to the few untagged legacy rows. DELETE carries only the key → never filtered.
        const sid = useYard.getState().currentSite
        let ch = supabase.channel('tracking_rows_changes')
        if (db.getCarsMode() === 'yard_cars') {
          // ยาร์ดเดียวเสมอ: ไม่มียาร์ดที่เลือก = ไม่ฟัง (ไม่รับทั้งบริษัท) · ไม่ฟัง DELETE — ลบจริงมีแค่ล้าง tombstone เก่า
          if (!sid) return
          const { table, filter } = db.carsRealtimeTarget(sid)
          ch = ch
            .on('postgres_changes', { event: 'INSERT', schema: 'public', table, filter }, onRow)
            .on('postgres_changes', { event: 'UPDATE', schema: 'public', table, filter }, onRow)
        } else if (sid) {
          const filter = trackingRealtimeFilter(sid)
          ch = ch
            .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'tracking_rows', filter }, onRow)
            .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'tracking_rows', filter }, onRow)
            .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'tracking_rows' }, onRow)
        } else {
          ch = ch.on('postgres_changes', { event: '*', schema: 'public', table: 'tracking_rows' }, onRow)
        }
        trackingChannel = ch
          // self-healing subscription — mirror of the units channel: reconnect
          // after a silent websocket death and run an incremental syncCloud to
          // catch up on rows changed while the socket was down
          .subscribe((status) => {
            if (status === 'SUBSCRIBED') {
              set({ realtimeConnected: true })
              if (!trackingHadDrop) return
              trackingHadDrop = false
              get().syncCloud().catch(() => {})
              return
            }
            if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
              set({ realtimeConnected: false })
              trackingHadDrop = true
              if (trackingChannel) { const ch = trackingChannel; trackingChannel = null; supabase.removeChannel(ch) } // ปล่อยก่อนลบ — กัน CLOSED วนกลับ
              setTimeout(() => {
                if (!trackingChannel && useYard.getState().loggedInUserId) get().subscribeRealtime()
              }, 4000)
            }
          })
      },

      unsubscribeRealtime: () => {
        if (trackingChannel) { const ch = trackingChannel; trackingChannel = null; supabase.removeChannel(ch) }
        if (truncatedSyncTimer) { clearTimeout(truncatedSyncTimer); truncatedSyncTimer = null } // no reconcile after logout / site switch
        set({ realtimeConnected: false })
      },

      importFile: async (file) => {
        set({ importing: true })
        try {
          const res = await parseTrackingWorkbook(file)
          get().commitImport(res)
          set({ importing: false })
          return res
        } catch (e) {
          set({ importing: false })
          throw e
        }
      },

      commitImport: (res) => {
        const rows: Record<string, TrackRow> = { ...get().rows }
        // skip VINs already in the system — never overwrite existing (edited) data
        const now = Date.now()
        const { sites, currentSite } = useYard.getState()
        const added: TrackRow[] = []
        let otherYard = 0
        for (const r of res.rows) {
          if (rows[r.vin]) continue
          // แยกยาร์ด แยกงาน: ไฟล์ที่นำเข้าที่ยาร์ดนี้ เอาเข้าได้เฉพาะรถของยาร์ดนี้
          // (ช่องยาร์ดว่าง = ของยาร์ดนี้) แถวที่ระบุยาร์ดอื่นข้ามทั้งแถว ไม่สร้างแถว
          // ไม่สร้างคิวให้ยาร์ดนั้น — ยาร์ดนั้นต้องนำเข้าเองที่หน้างานของตัวเอง
          const named = siteIdForLocation(r.cells, sites)
          if (currentSite && named && named !== currentSite) { otherYard++; continue }
          const stamped = { ...r, updatedAt: now, site: siteForRow(r.cells, sites, currentSite) }
          rows[r.vin] = stamped; added.push(stamped)
        }
        // sold cars stay in the system: a gate-out row whose Location yard names
        // the ACTIVE yard is this yard's own history — import it with Car Status
        // = Gate-out so a fresh/re-import never makes a sold car vanish. Other
        // yards' gate-outs (the master file carries ~57k across all yards and
        // years) stay excluded, exactly as before.
        for (const r of res.gateOutRows ?? []) {
          if (rows[r.vin]) continue
          if (!currentSite || siteIdForLocation(r.cells, sites) !== currentSite) continue
          const cells = { ...r.cells, 'Car Status': 'Gate-out' }
          const stamped: TrackRow = { vin: r.vin, cells, updatedAt: now, site: currentSite }
          rows[r.vin] = stamped; added.push(stamped)
        }
        // แถวใหม่เข้าเครื่องเมื่อคลาวด์ยืนยันแล้วเท่านั้น (pushNewRows)
        pushNewRows(added)
        set({
          // surface EVERY uploaded column in the Unit List (not just the canonical set)
          columns: mergeImportedColumns(applyOptions(get().columns, res.options), res.headers),
          loaded: true,
          lastImport: { inYard: added.length, total: res.total, gatedOut: res.gatedOut, at: Date.now() },
        })
        return { added: added.length, otherYard }
      },

      commitPreGateInCandidates: (incoming, candidateSiteIds) => {
        const rows: Record<string, TrackRow> = { ...get().rows }
        const now = Date.now()
        const candidateCell = candidateSiteIds.join(',')
        const added: TrackRow[] = []
        let skipped = 0
        for (const r of incoming) {
          if (rows[r.vin]) { skipped++; continue } // already tracked somewhere — never overwrite
          const stamped: TrackRow = {
            vin: r.vin,
            // site left UNSET on purpose — isPreGateInCandidate (siteScope.ts)
            // is what makes it visible for Gate-in scanning at each candidate
            // site until one of them actually claims it
            cells: { ...r.cells, 'Car Status': 'Pre Gate-in', [CANDIDATE_SITES_KEY]: candidateCell },
            updatedAt: now,
          }
          rows[r.vin] = stamped; added.push(stamped)
        }
        // แถวใหม่เข้าเครื่องเมื่อคลาวด์ยืนยันแล้วเท่านั้น (pushNewRows)
        pushNewRows(added)
        set({ loaded: true })
        return { added: added.length, skipped }
      },

      claimPreGateInCandidate: (vin, siteId) => {
        const row = get().rows[vin]
        if (!row || row.site) return
        const siteName = useYard.getState().sites.find((s) => s.id === siteId)?.name
        const stamped: TrackRow = {
          ...row, site: siteId, updatedAt: Date.now(),
          cells: siteName ? { ...row.cells, 'Location yard': siteName } : row.cells,
        }
        const rows = { ...get().rows, [vin]: stamped }
        idbBulkPut([stamped]).catch(() => {})
        pushRows([stamped])
        set({ rows })
      },

      startNewTrip: (vin, next) => {
        const r = get().rows[vin]
        if (!r) return 0
        const { currentUser: by, sites } = useYard.getState()
        const { out, closing, movedTo, visit } = closeRoundRow(r, next, by, sites)
        useVisits.getState().add([visit])
        if (movedTo) useYard.getState().moveUnitsToSite([vin], movedTo)
        set({ rows: { ...get().rows, [vin]: out } })
        idbPut(out).catch(() => {})
        pushRows([out])
        // the closed round's queues go with it: the arrival lot it gated in on
        // AND the delivery run it left on — otherwise that finished run re-opens
        // the moment this car stops reading as gated-out (seqCarGone) and asks
        // to be sent again. Only FINISHED items, so this landing after the new
        // round's own lot is created cannot empty it (see releaseFinishedRound).
        // Skipped for a yard-to-yard transfer (see keepQueueProgress above) —
        // that run is not old history, it is what just gated this car out.
        if (!next.keepQueueProgress) {
          import('./useOps')
            .then((m) => m.useOps.getState().releaseFinishedRound([vin]))
            .catch(() => {})
        }
        return closing + 1
      },

      transferToYard: (vin, destSiteId, opts) => {
        const r = get().rows[vin]
        if (!r) return false
        const { currentUser: by, sites } = useYard.getState()
        const origin = r.site ?? siteIdForLocation(r.cells, sites)
        let src = r
        if (opts?.gateOut) {
          const g = opts.gateOut
          const cells: Record<string, string> = { ...r.cells, 'Car Status': 'Gate-out', 'Gate Out time stamp': g.stampText, 'Gate Out Time': String(g.at) }
          if (g.lastLocation) cells[LAST_LOCATION_KEY] = g.lastLocation
          const ev = (field: string, from: string, to: string): RowEvent => ({ at: g.at, by, field, from, to })
          const extra = Object.entries(opts.cells ?? {}).filter(([k, v]) => (r.cells[k] ?? '') !== v)
          for (const [k, v] of extra) cells[k] = v
          src = {
            ...r, cells,
            history: [...(r.history ?? []),
              ev('Car Status', r.cells['Car Status'] ?? '', 'Gate-out'),
              ev('Gate Out time stamp', r.cells['Gate Out time stamp'] ?? '', g.stampText),
              // a dashboard photo is a data: url until it uploads — never copied into history
              ...extra.filter(([, v]) => !v.startsWith('data:')).map(([k, v]) => ev(k, r.cells[k] ?? '', v)),
            ].slice(-MAX_ROW_HISTORY),
          }
        }
        const moved = transferRow(src, destSiteId, by, sites, opts?.at ?? opts?.gateOut?.at)
        if (!moved) return false
        if (opts?.after) moved.out = { ...moved.out, cells: { ...moved.out.cells, ...opts.after } }
        useVisits.getState().add([moved.visit])
        set({ rows: { ...get().rows, [vin]: moved.out } })
        idbPut(moved.out).catch(() => {})
        pushRows([moved.out])
        useYard.getState().moveUnitsToSite([vin], destSiteId)
        // ปลายทางยิงรับไปแล้ว → ไม่ต้องรอรับอีก; ยังไม่ยิง → เข้าล็อตรับรถของปลายทาง
        if (!moved.arrived && opts?.queue !== false) queueArrivalAt(vin, destSiteId, origin)
        return true
      },

      reassignToYard: (vins, destSiteId, purgeSiteId) => {
        const { sites, currentUser: by } = useYard.getState()
        const dest = sites.find((x) => x.id === destSiteId)
        const purge = sites.find((x) => x.id === purgeSiteId)
        if (!dest || !purge) return 0
        const purgeNames = new Set([purge.name, purge.code].filter(Boolean).map((x) => String(x).trim().toLowerCase().replace(/\s+/g, ' ')))
        const rows = { ...get().rows }
        const changed: TrackRow[] = []
        const visitIds: string[] = []
        const now = Date.now()
        for (const vin of vins) {
          const r = rows[vin]
          if (!r) continue
          const cells = { ...r.cells }
          if (cells[GATE_OUT_ORIGIN_SITE_KEY] === purgeSiteId) { delete cells[GATE_OUT_ORIGIN_SITE_KEY]; delete cells[GATE_OUT_ORIGIN_AT_KEY] }
          const trips = tripsOf(cells)
          const kept = trips.filter((t) => !purgeNames.has((t.yard ?? '').trim().toLowerCase().replace(/\s+/g, ' ')))
          for (const t of trips) if (!kept.includes(t)) visitIds.push(`${vin}#${t.round}`)
          if (kept.length) cells[TRIPS_CELL] = JSON.stringify(kept); else delete cells[TRIPS_CELL]
          cells['Location yard'] = dest.name
          const entry: RowEvent = { at: now, by, field: 'Location yard', from: r.cells['Location yard'] ?? '', to: dest.name }
          const next: TrackRow = { ...r, cells, site: destSiteId, updatedAt: now, history: [...(r.history ?? []), entry].slice(-MAX_ROW_HISTORY) }
          rows[vin] = next; changed.push(next)
        }
        if (!changed.length) return 0
        set({ rows })
        idbBulkPut(changed).catch(() => {})
        pushRows(changed)
        // แถวรอบของยาร์ดที่ลบร่องรอย — รวมทั้งที่ตัวแปลงเคยสร้างไว้จากรอบเหล่านั้น
        const vs = useVisits.getState().visits
        for (const vin of vins) for (const v of Object.values(vs)) if (v.vin === vin && v.site === purgeSiteId) visitIds.push(v.id)
        useVisits.getState().remove([...new Set(visitIds)])
        // รายการรถ (unit) ที่ยังติดป้ายยาร์ดนั้น → ย้ายตาม (ที่อยู่ปลายทางแล้วไม่ถูกแตะ)
        const units = useYard.getState().units
        const stray = vins.filter((vin) => units[vin]?.site === purgeSiteId)
        if (stray.length) useYard.getState().moveUnitsToSite(stray, destSiteId)
        return changed.length
      },

      /**
       * ยกเลิก Gate-out — รถที่ขึ้นเป็น "ออกจากลานแล้ว" ทั้งที่ยังจอดอยู่ที่นี่
       *
       * สถานะ Gate-out มาได้หลายทางโดยไม่มีใครยิงที่ประตูเลย: ไฟล์ที่อัปโหลดมี
       * วันที่ออกติดมา · บันทึกเก่าว่าเคยออกจากลานนี้ พอข้อมูลผิด รถที่จอดอยู่จริง
       * ก็หายจากงานทุกสถานี และไปโผล่ในการ์ด Gate-out แทน
       *
       * ที่นี่ลบเฉพาะ "หลักฐานการออกของรอบนี้" — วันที่/เวลาออกที่อ้างว่าออกจริง
       * และป้ายว่าออกจากลานนี้ ส่วนแผนรับ (ข้อความ "แผนรับวันที่ …") เก็บไว้
       * เพราะเป็นแผน ไม่ใช่บันทึกว่าออกไปแล้ว (และไม่ทำให้อ่านเป็น Gate-out อยู่
       * แล้วด้วย) แล้วประทับคำยืนยันของคนที่ยืนอยู่ลานนี้ว่ารถอยู่ — คำยืนยันนี้
       * ชนะบันทึกเก่าว่าเคยออก (ดู departureFromSite) รถจึงหลุดจากการ์ด Gate-out ทันที
       *
       * รอบที่ปิดไปแล้วและแถวรอบไม่ถูกแตะ — เป็นประวัติจริงของลานนี้ และการ์ด
       * ไม่นับมันอยู่แล้วเมื่อรถกลับมาเป็นรถของลานนี้
       *
       * แถวที่รอบสดเป็นของยาร์ดอื่น = รถไปอยู่ที่นั่นจริง ไม่แตะ คืนชื่อยาร์ดไป
       * บอกแทน (จะดึงกลับต้องไปทำที่ยาร์ดนั้น หรือใช้เมนูย้ายยาร์ด)
       */
      undoGateOut: (vins, siteId) => {
        const { sites, currentUser: by } = useYard.getState()
        const site = sites.find((x) => x.id === siteId)
        if (!site) return { restored: 0, elsewhere: [], missing: [] }
        const rows = { ...get().rows }
        const changed: TrackRow[] = []
        const elsewhere: string[] = []
        const missing: string[] = [] // ไม่มีแถวในเครื่อง — คนเรียกต้องแจ้ง ห้ามเงียบ
        const reseat: string[] = []
        const now = Date.now()
        for (const vin of vins) {
          const r = rows[vin]
          if (!r) { missing.push(vin); continue }
          if (!siteWorksWith(r, siteId, sites)) { elsewhere.push(`${vin} (${rowYardName(r, sites) || 'ยาร์ดอื่น'})`); continue }
          const was = deriveCarStatus(r.cells)
          if (RELEASED_STATUSES.has(was)) reseat.push(vin)
          const cells = { ...r.cells }
          if (cells[GATE_OUT_ORIGIN_SITE_KEY] === siteId) { delete cells[GATE_OUT_ORIGIN_SITE_KEY]; delete cells[GATE_OUT_ORIGIN_AT_KEY] }
          delete cells['Gate Out Time']
          // เฉพาะวันที่ล้วน ๆ ที่แปลว่า "ออกไปแล้ว" — ข้อความแผนรับไม่ใช่ จึงคงไว้
          if (isGateOutStamp(cells['Gate Out time stamp'])) delete cells['Gate Out time stamp']
          if (isGateOutStamp(cells['Gate Out Date'])) delete cells['Gate Out Date']
          cells[CAR_STATUS_KEY] = 'In Yard'
          cells[CAR_STATUS_SET_AT_KEY] = String(now)
          cells[CAR_STATUS_SET_SITE_KEY] = siteId
          if (siteIdForLocation(cells, sites) !== siteId) cells['Location yard'] = site.name
          const entry: RowEvent = { at: now, by, field: CAR_STATUS_KEY, from: was, to: 'In Yard' }
          const next: TrackRow = { ...r, cells, site: siteId, updatedAt: now, history: [...(r.history ?? []), entry].slice(-MAX_ROW_HISTORY) }
          rows[vin] = next; changed.push(next)
        }
        if (changed.length) {
          set({ rows })
          idbBulkPut(changed).catch(() => {})
          pushRows(changed)
        }
        if (siteId === useYard.getState().currentSite) queueReseat(reseat) // ยกเลิก Gate-out = รถยังอยู่ → คืนช่องที่ถูกปล่อยตอนยิงออก
        return { restored: changed.length, elsewhere, missing }
      },

      /**
       * ซ่อมข้อมูลรถ 24 คันที่ 60 RAI — ไฟล์ระบบกลางเคยมี "Gate Out time stamp"
       * ใหม่กว่า Gate-in จริง (เอกสาร/แผนขนย้ายที่สร้างไว้ก่อนรถจะขยับจริง) บีบให้
       * Car Status เป็น Gate-out เอง (ก่อนบั๊กนี้จะถูกแก้ — ดู promote() ด้านล่าง)
       * แล้วโดนตัวย้ายยาร์ดอัตโนมัติ (App.tsx) ย้ายไปเป็น Pre Gate-in ที่ 3D LCB
       * ทั้งที่ไม่เคยขยับจริง — คืนค่ารอบเดิมจาก __trips กลับให้
       *
       * ตอนปิดรอบปลอมตอนบั๊กเกิด ระบบสร้าง "แถวรอบ" (useVisits) ของรอบนั้นไว้ด้วย
       * — visitFromTrip ตั้ง Car Status ของแถวรอบเป็น "Gate-out" เสมอ (ความหมาย
       * ปกติของแถวรอบคือ "รอบที่จบแล้ว = ออกจากยาร์ดนั้นไปแล้ว") พอฝั่งแถวสดถูก
       * คืนค่ากลับเป็น In Yard แล้ว แถวรอบปลอมตัวนี้ยังค้างอยู่ต่างหาก ทำให้บางจุด
       * (การ์ด Gate-out ที่รวมแถวรอบเข้ามาด้วย) อ่านรถคันนั้นเป็น Gate-out ที่ 60
       * RAI ทั้งที่ไม่มีการ Gate-out จริงบันทึกไว้ใน Event เลย — ต้องลบแถวรอบปลอม
       * นี้ทิ้งด้วย ไม่ใช่แค่แก้แถวสด — กวาดหาแบบไม่พึ่ง __trips (เผื่อรอบก่อนที่
       * กดซ่อมไปแล้วเคยล้าง __trips ทิ้งไปก่อนจุดนี้จะถูกแก้)
       *
       * แอดมินกดจากหน้าตั้งค่าได้หลายครั้ง ปลอดภัยเสมอ: เช็คสภาพของแต่ละคันก่อน
       * แก้ทุกครั้ง ข้ามคันที่แก้ครบแล้วหรือถูก Gate-in จริงที่ 3D LCB ไปแล้ว
       * หลังจากนั้นเงียบๆ ไม่แตะ
       */
      repairWrongTransfer: async () => {
        const origin = useYard.getState().sites.find((s) => s.name.trim().toLowerCase() === '60 rai')
        if (!origin) return { fixed: 0, skipped: WRONGLY_TRANSFERRED_VINS.length }
        return get().repairTransfersFor(WRONGLY_TRANSFERRED_VINS, origin.id)
      },

      repairTransfersFor: async (vinsIn, originSiteId) => {
        const vins = [...new Set(vinsIn.map((v) => v.trim().toUpperCase()).filter(Boolean))]
        await get().syncCloud().catch(() => {})
        const { sites, units } = useYard.getState()
        const origin = sites.find((s) => s.id === originSiteId)
        if (!origin || !vins.length) return { fixed: 0, skipped: vins.length }
        const rows = { ...get().rows }
        const changedRows: TrackRow[] = []
        const nextUnits = { ...units }
        const changedUnits: Unit[] = []
        const fixedVins: string[] = []
        const stripGateOutKeys = (cells: Record<string, string>) => {
          delete cells['Gate Out time stamp']; delete cells['Gate Out Date']; delete cells['Gate Out Time']
        }
        for (const vin of vins) {
          const r = rows[vin]
          if (!r) continue
          const stillWrong = r.site !== origin.id && (r.cells['Car Status'] || '').trim() === 'Pre Gate-in'
          if (stillWrong) {
            const trips = tripsOf(r.cells)
            if (!trips.length) continue
            const last = trips[trips.length - 1]
            // ไม่ดึง "Gate Out time stamp/Date/Time" ของรอบเดิมกลับมาด้วย — นั่นคือ
            // ค่าปลอมตัวการของบั๊กเอง ไม่ใช่ประวัติจริงที่ควรคืน
            const restoredCells = { ...last.cells }
            stripGateOutKeys(restoredCells)
            const cells: Record<string, string> = { ...r.cells, ...restoredCells, 'Car Status': 'In Yard' }
            stripGateOutKeys(cells)
            if (last.yard) cells['Location yard'] = last.yard
            const remaining = trips.slice(0, -1)
            if (remaining.length) cells[TRIPS_CELL] = JSON.stringify(remaining)
            else delete cells[TRIPS_CELL]
            const entry: RowEvent = { at: Date.now(), by: 'ระบบ (แก้ไขข้อมูลย้ายยาร์ดผิด)', field: CAR_STATUS_KEY, from: 'Pre Gate-in', to: 'In Yard' }
            const next: TrackRow = { ...r, site: origin.id, cells, history: [...(r.history ?? []), entry].slice(-MAX_ROW_HISTORY), updatedAt: Date.now() }
            rows[vin] = next
            changedRows.push(next)
            fixedVins.push(vin)

            const u = nextUnits[vin]
            if (u && u.site !== origin.id) {
              const fixedUnit: Unit = { ...u, site: origin.id, status: (u.status === 'EXPECTED' || u.status === 'DEPARTED') ? 'GATE_IN' : u.status }
              nextUnits[vin] = fixedUnit
              changedUnits.push(fixedUnit)
            }
          } else if (r.site === origin.id && (r.cells['Car Status'] || '').trim() !== 'Gate-out'
            && (r.cells['Gate Out time stamp'] || r.cells['Gate Out Date'] || r.cells['Gate Out Time'])) {
            // แก้รอบก่อนไปแล้ว (site ถูกต้อง) แต่ยังมีขยะ Gate Out ตกค้างจากก่อนที่
            // จุดนี้จะถูกแก้ — ล้างออกอย่างเดียว ไม่แตะอย่างอื่น
            const cells = { ...r.cells }
            stripGateOutKeys(cells)
            const next: TrackRow = { ...r, cells, updatedAt: Date.now() }
            rows[vin] = next
            changedRows.push(next)
            fixedVins.push(vin)
          }
        }
        if (changedRows.length) {
          set({ rows })
          idbBulkPut(changedRows).catch(() => {})
          pushRows(changedRows)
        }
        if (changedUnits.length) {
          useYard.setState({ units: nextUnits })
          db.upsertUnits(changedUnits).catch((e) => console.error('[db] repairWrongTransfer units', e))
        }
        // ลบแถวรอบปลอม (useVisits) ที่ตัวย้ายยาร์ดสร้างไว้ตอนบั๊กเกิด — ไม่พึ่ง
        // __trips (อาจถูกล้างไปแล้วตั้งแต่รอบก่อน) ค้นจาก visit store ตรงๆ:
        // 24 คันนี้ไม่ควรมีรอบที่ปิดจริงที่ 60 RAI เลย (อยู่ที่นั่นต่อเนื่องมาตลอด)
        // รอบที่ปิดที่ 60 RAI ที่เจอจึงเป็นของปลอมทั้งหมด
        const badVinSet = new Set(vins)
        const staleVisitIds = Object.values(useVisits.getState().visits)
          .filter((v) => badVinSet.has(v.vin) && v.site === origin.id)
          .map((v) => v.id)
        if (staleVisitIds.length) useVisits.getState().remove(staleVisitIds)
        if (fixedVins.length) {
          // เก็บกวาดรายการ "รอ Gate-in" ผีที่ยาร์ดผิด (คิวที่ตัวย้ายยาร์ดสร้างไว้ตอน
          // ย้ายรถผิด) — vin กลับไปเป็นของ origin แล้ว คิวอื่นที่ยังค้างไว้ไม่ใช่ของจริง
          import('./useOps').then((m) => {
            const ops = m.useOps.getState()
            for (const q of ops.queues) {
              if (q.site === origin.id) continue
              for (const vin of fixedVins) {
                if (q.items.some((i) => i.vin === vin && !i.done)) ops.removeVin(q.id, vin)
              }
            }
          }).catch(() => {})
        }
        const touchedVins = new Set([...fixedVins, ...staleVisitIds.map((id) => id.split('#')[0])])
        return { fixed: touchedVins.size, skipped: vins.length - touchedVins.size }
      },

      repairOrphanPositions: () => {
        const { currentSite, units } = useYard.getState()
        const rows = get().rows
        const nextUnits: Record<string, Unit> = { ...units }
        const changedUnits: Unit[] = []
        const collided: { vin: string; want: string }[] = []
        let skipped = 0
        // ช่องที่ไซต์นี้ครองอยู่ตอนเริ่ม — เช็คชนกันกับสภาพจริง ไม่ใช่ค่าที่กำลังแก้ไปพร้อมกัน
        const siteUnits = Object.values(units).filter((u) => u.site === currentSite)
        const occupied = new Map<string, string>() // "block-row-slot" → vin
        for (const u of siteUnits) if (u.block && u.row && u.slot) occupied.set(`${u.block}-${u.row}-${u.slot}`, u.vin)
        for (const u of siteUnits) {
          if (u.block === WCL_STAGING_BLOCK) continue
          // รถที่ "ไม่มีตำแหน่งเลย" ก็ซ่อมได้ ถ้าประวัติมีการสแกนตำแหน่งไว้ — การย้าย
          // ยาร์ดผิด (ดู repairTransfersFor) ล้าง block/row/slot ทิ้งทั้งล็อตแต่ไม่ได้
          // ลบประวัติการสแกน ตำแหน่งที่คนยิงไว้จริงจึงยังคืนได้โดยไม่ต้องยิงใหม่
          // (รถที่ไม่มีทั้งตำแหน่งและประวัติ = เพิ่งเข้าลาน/จอด WCL ตามปกติ → ข้าม)
          const placed = !!u.block && !!u.row && !!u.slot
          const r = rows[u.vin]
          if (!r) { if (placed) skipped++; continue }
          // เฉพาะการสแกนในรอบของยาร์ดนี้ — ตำแหน่งที่ยิงไว้ที่ยาร์ดเดิมไม่ใช่ของที่นี่
          const moves = roundHistory(r).filter((e) => (e.field === 'Location' || e.field === LOCATION_KEY) && isScanLocationEntry(e))
          const last = moves[moves.length - 1]
          const target = last ? parseYardLocCode(last.to) : null
          if (!target) { if (placed) skipped++; continue }
          if (u.block === target.block && u.row === target.row && u.slot === target.slot) continue
          const key = `${target.block}-${target.row}-${target.slot}`
          const occupant = occupied.get(key)
          if (occupant && occupant !== u.vin) { collided.push({ vin: u.vin, want: yardLocFull(target) }); continue }
          if (placed) occupied.delete(`${u.block}-${u.row}-${u.slot}`)
          occupied.set(key, u.vin)
          const from = placed ? yardLocFull(u) : ''
          // รถที่เพิ่งคืนจากการย้ายยาร์ดผิดค้างสถานะ GATE_IN ไม่มีช่อง — ได้ช่องคืนก็คือจอดแล้ว
          const fixedUnit: Unit = { ...u, block: target.block, row: target.row, slot: target.slot, parkedAt: Date.now(), ...(placed ? {} : { status: 'PARKED' as const }) }
          nextUnits[u.vin] = fixedUnit
          changedUnits.push(fixedUnit)
          get().appendHistory(u.vin, { at: Date.now(), by: 'ระบบ (แก้ไขตำแหน่งที่ไม่มีการสแกน)', field: 'Location', from, to: yardLocFull(target) })
        }
        if (changedUnits.length) {
          useYard.setState({ units: nextUnits })
          db.upsertUnits(changedUnits).catch((e) => console.error('[db] repairOrphanPositions', e))
        }
        return { fixed: changedUnits.length, collided, skipped }
      },

      auditStationChecks: async () => {
        const { currentSite, sites } = useYard.getState()
        const rows = Object.values(get().rows).filter((r) => !r.deletedAt && (!currentSite || rowInSite(r, currentSite, sites)))
        const table = await db.fetchStationChecksByVins(rows.map((r) => r.vin))
        return auditStationChecks(rows, table)
      },

      restorePositionsInBlocks: async (blocksIn, opts) => {
        const only = opts?.onlyVins ? new Set(opts.onlyVins.map((v) => v.trim().toUpperCase()).filter(Boolean)) : null
        const { currentSite, blocksBySite, sites } = useYard.getState()
        const out: RestorePositionsResult = { fixed: 0, collided: [], skipped: 0, noHistory: 0, otherBlock: 0, unreached: 0, movedSince: [], notInYard: {}, notFound: 0, alreadyPlaced: 0, reasons: [] }
        if (!currentSite) return out
        // ป้ายบล็อกที่ผังของยาร์ดนี้วาดอยู่ (คีย์เดียวกับที่ Yard Plan ใช้จัดรถลงช่อง) — ใช้เมื่อ
        // opts.offMap: unit ที่มีช่องแต่บล็อกไม่อยู่บนผังนี้ = ไม่มีตำแหน่งบนผังเหมือนกัน
        const drawn = new Set((blocksBySite[currentSite] ?? []).filter((b) => (b.kind ?? 'park') === 'park').map(blockTag)) // กฎเดียวกับ useBlocks — ไม่ถอยไป _global
        // '*' = ทุกบล็อกที่ผังของยาร์ดนี้วาดอยู่ (สั่งคืนทั้งยาร์ดโดยไม่ระบุบล็อก)
        const want = blocksIn.some((b) => b.trim() === '*') ? new Set(drawn) : new Set(blocksIn.map((b) => b.trim().toUpperCase()).filter(Boolean))
        if (!want.size && !opts?.anyBlock) return out
        // เหตุที่ไม่คืนรายคัน — เก็บเฉพาะเมื่อสั่งด้วยรายการ VIN (แอดมินต้องรู้ว่าคันไหนติดเพราะอะไร)
        const why = (vin: string, text: string) => { if (only) out.reasons.push({ vin, why: text }) }
        // ห้ามตัดสินจากสำเนาเก่า: แถว/ประวัติในเครื่องมาจาก IDB ก่อนซิงก์ และการคืนเขียนทั้งแถวขึ้นคลาวด์
        // ด้วยเวลาใหม่ (appendHistory → pushRows) — ซิงก์ให้เสร็จก่อน ซิงก์ไม่ได้ = โยน ไม่คืน (รอบหน้าลองใหม่)
        await get().syncCloud()
        if (db.isConfigured() && !cloudSyncedThisSession()) throw new Error('ยังซิงก์แถวชีตกับคลาวด์ไม่สำเร็จ — ยังไม่คืนตำแหน่ง')
        const rows = get().rows
        const units0 = useYard.getState().units
        // คีย์ช่องใช้ป้ายบล็อกแบบย่อ (A ↔ AA) เหมือนผัง — ไม่งั้นเช็คชนพลาดเมื่อ unit ติดป้ายคนละสะกด
        const posKey = (u: { block?: string; row?: number; slot?: number }) => `${blockKeyOfTag(u.block)}-${u.row}-${u.slot}`
        // ช่องที่ยาร์ดนี้ครองอยู่ตอนเริ่ม (ทุกบล็อก) — เช็คชนกับสภาพจริง ไม่ทับรถที่จอดอยู่
        const occupied = new Map<string, string>()
        for (const u of Object.values(units0)) {
          if (u.site === currentSite && u.status !== 'DEPARTED' && u.block && u.row && u.slot) occupied.set(posKey(u), u.vin)
        }
        // เป้าหมาย: แถวชีตที่อยู่ยาร์ดนี้ · ไม่ใช่รถที่ออก/ยังไม่เข้า · unit ไม่มีช่องบนผังของยาร์ดนี้
        // (ถูกล้างไป / ค้างช่องของยาร์ดอื่น / บล็อกนอกผังเมื่อ offMap) · บรรทัด Location ล่าสุด
        // ของรอบนี้ (ที่คนบันทึก) ชี้ไปบล็อกที่ระบุ — ไม่มีบรรทัดยิง = ไม่เดา (noHistory)
        const plan: { vin: string; target: { block: string; row: number; slot: number }; lastAt: number; byScan: boolean }[] = []
        const seenInSet = new Set<string>()
        for (const r of Object.values(rows)) {
          if (only && !only.has(r.vin)) continue // สั่งเฉพาะชุด — นอกรายการไม่แตะ ไม่นับ
          // เหมือนที่ Yard Plan นับ: แถวติดป้ายยาร์ดนี้ หรือแถวเก่าที่ไม่มีป้ายแต่ Location yard ระบุยาร์ดนี้
          if (r.deletedAt || !rowInSite(r, currentSite, sites)) continue
          if (only) seenInSet.add(r.vin)
          const st = deriveCarStatus(r.cells)
          if (!IN_YARD_STATUSES.has(st)) { // กฎเดียวกับ Yard Plan นับ "In Yard" (Preload/Gate-out/Pre Gate-in ไม่ใช่)
            if (only) { out.notInYard[st] = (out.notInYard[st] ?? 0) + 1; why(r.vin, `สถานะชีต ${st}`) }
            continue
          }
          const u = units0[r.vin]
          const held = !!(u && u.status !== 'DEPARTED' && u.block && u.row && u.slot)
          if (held && u.site === currentSite && (!opts?.offMap || drawn.has(blockKeyOfTag(u.block)))) { if (only) { out.alreadyPlaced++; why(r.vin, `มีช่องบนผังแล้ว ${yardLocFull(u)}`) } continue } // มีช่องบนผังนี้อยู่แล้ว — ไม่แตะ
          const moves = roundHistory(r).filter((e) => (e.field === 'Location' || e.field === LOCATION_KEY) && isScanLocationEntry(e))
          const last = moves[moves.length - 1]
          const target = last ? parseYardLocCode(last.to) : null
          if (!target) { out.noHistory++; why(r.vin, 'ไม่มีบรรทัดยิง Location ในรอบนี้'); continue }
          // บล็อกเป้าหมายต้องอยู่ในรายการ และ (เมื่อ offMap) ต้องมีบนผังจริง — คืนลงบล็อกที่ผังไม่วาดก็ยัง "ไม่มีตำแหน่ง"
          if (!opts?.anyBlock && (!want.has(target.block) || (opts?.offMap && !drawn.has(target.block)))) { out.otherBlock++; why(r.vin, `ยิงล่าสุด ${yardLocFull(target)} เป็นบล็อกนอกผัง`); continue }
          plan.push({ vin: r.vin, target, lastAt: last.at, byScan: last.src === 'scan' })
        }
        if (only) { const missing = [...only].filter((v) => !seenInSet.has(v)); out.notFound = missing.length; for (const v of missing) why(v, 'ไม่พบแถวชีตของยาร์ดนี้') }
        if (!plan.length) return out
        // ทุกคันในแผน "ไม่มีช่องบนผังนี้ตามสำเนาเครื่อง" — แต่เครื่องแอดมินโหลดเฉพาะรถของยาร์ดนี้ และสำเนา
        // รถยาร์ดอื่นที่ค้างอยู่อาจเก่า จึงถามคลาวด์ทุกคัน (ตัวจริงที่เครื่องอื่นเขียน) ใช้เป็นฐาน: รุ่น/สี/defect
        // เป็นของเดิม ไม่สร้างใหม่จากความว่างเปล่า และด่าน "ถือช่องอื่นอยู่" ตัดสินจากตัวจริง
        const fromCloud = new Map<string, Unit>()
        for (const u of await db.fetchUnitsByVins(plan.map((p) => p.vin))) fromCloud.set(u.vin, u)
        const now = Date.now()
        const liveUnits = useYard.getState().units // หลัง await — ใช้สำเนาล่าสุดของเครื่อง
        const changed: Unit[] = []
        const lines: { vin: string; from: string; to: string }[] = []
        for (const { vin, target, lastAt, byScan } of plan) {
          const key = posKey(target)
          const occ = occupied.get(key)
          if (occ && occ !== vin) { out.collided.push({ vin, want: yardLocFull(target) }); why(vin, `ช่อง ${yardLocFull(target)} มีรถ ${occ.slice(-6)} จอดอยู่`); continue }
          const base = fromCloud.get(vin) ?? liveUnits[vin]
          if (!base) { out.skipped++; why(vin, 'ไม่มีข้อมูลรถ (unit)'); continue } // ไม่มี unit ทั้งในเครื่องและคลาวด์ — ไม่เดา
          const baseHeld = base.status !== 'DEPARTED' && !!base.block && !!base.row && !!base.slot
          if (baseHeld && base.site === currentSite && posKey(base) === key) { why(vin, `อยู่ช่อง ${yardLocFull(target)} ในคลาวด์อยู่แล้ว`); continue } // อยู่ช่องนั้นอยู่แล้ว — ไม่มีอะไรให้คืน
          // GATE_IN ไม่มีช่อง แต่บรรทัดล่าสุดเป็นการยิงของคนขับ = รับงานไปช่องนั้นแล้วกด "ยกเลิก" (resetParking
          // ล้างช่องโดยไม่ลงประวัติ) — บรรทัดชี้ไปช่องที่รถไม่เคยไปถึง ไม่คืน (รายงานแทน) · บรรทัดที่แอดมินแก้ช่องเอง
          // (Unit List / Yard Plan — ไม่มี src 'scan') ไม่มีงานขับให้ยกเลิก รถถูกวางที่ช่องนั้นจริง จึงคืนได้
          // (3D THUNGKRAT 28 ต.ค.: "รัชนีกร แก้ไข Location (ว่าง) → C0503" แล้วช่องหาย)
          if (!baseHeld && base.status === 'GATE_IN' && byScan) { out.unreached++; why(vin, 'ยกเลิกขับก่อนถึงช่อง'); continue }
          // unit ยังถือช่องอื่นอยู่ (ยาร์ดอื่น / บล็อกนอกผัง) → ทับได้ต่อเมื่อช่องนั้น "เก่ากว่าการยิงครั้งนี้ชัดเจน"
          // (วางก่อนยิงเกิน 60 วิ — เผื่อนาฬิกาต่างเครื่อง) · วางทีหลัง = ของใหม่กว่า · วางพร้อมกัน/รหัสเดียวกัน =
          // การยิงครั้งเดียวกันจากเครื่องที่เลือกยาร์ดไม่ตรงป้ายแถว (ยาร์ดไหนถูกให้คนตัดสิน) · ไม่มีเวลาวาง = ไม่รู้
          // → ทั้งสามอย่างไม่ทับ (movedSince)
          if (baseHeld && !(base.parkedAt != null && base.parkedAt < lastAt - 60_000)) { out.movedSince.push({ vin, at: yardLocFull(base) }); why(vin, `ถือช่อง ${yardLocFull(base)} ใหม่กว่าการยิง`); continue }
          if (baseHeld && base.site === currentSite && occupied.get(posKey(base)) === vin) occupied.delete(posKey(base)) // ช่องนอกผังเดิมว่างลง (เฉพาะที่เป็นของคันนี้จริง)
          // parkedAt = เวลาที่คนยิงจริง ไม่ใช่เวลาคืน — การวางของคนที่เกิดหลังจากนั้น (แม้เครื่องนี้ยังไม่เห็น)
          // จึงชนะเสมอใน keepNewerPlacement ของทุกเครื่อง ตัวคืนไม่มีทางทับการยิงสด
          changed.push({ ...base, site: currentSite, block: target.block, row: target.row, slot: target.slot, status: 'PARKED', parkedAt: lastAt, importedAt: base.importedAt || now })
          occupied.set(key, vin)
          lines.push({ vin, from: baseHeld ? yardLocFull(base) : '', to: yardLocFull(target) })
        }
        if (changed.length) {
          // สำรองก่อนเขียน (opts.backupKey): ตำแหน่ง / สถานะเดิมของทุกคันที่จะถูกเขียน เก็บลง app_config
          // ชื่อไม่ซ้ำต่อรอบ (เครื่องที่สองที่ทำงานเดียวกันไม่ทับของเครื่องแรก) · สำรองไม่สำเร็จ = โยน ไม่เขียนอะไรเลย
          if (opts?.backupKey && db.isConfigured()) {
            const before = new Map(changed.map((u) => [u.vin, fromCloud.get(u.vin) ?? liveUnits[u.vin]]))
            await db.saveAppConfig(`${opts.backupKey}:${now}`, {
              at: now, site: currentSite, by: useYard.getState().currentUser || '',
              units: changed.map((u) => {
                const b = before.get(u.vin)
                return { vin: u.vin, site: b?.site ?? null, block: b?.block ?? null, row: b?.row ?? null, slot: b?.slot ?? null,
                  status: b?.status ?? null, parkedAt: b?.parkedAt ?? null, importedAt: b?.importedAt ?? null }
              }),
            })
          }
          // คลาวด์ก่อน: ไม่ถึงคลาวด์ = โยน error ออกไปทั้งก้อน เครื่องนี้ไม่ถูกแตะ ไม่ลงประวัติ (ผู้เรียก
          // ลองใหม่รอบหน้าได้ — ไม่งั้นเครื่องจะเห็นตำแหน่งที่คลาวด์ไม่มี และรอบหน้าข้ามเพราะ "มีช่องแล้ว")
          // ทีละ 500 คัน (ยาร์ดใหญ่ เช่น NYB2 อาจมีเป็นพัน) — ชุดกลางทางล้ม = โยน เครื่องไม่ถูกแตะ ชุดก่อนหน้าที่ถึงคลาวด์แล้ว
          // ไม่เป็นไร: รอบหน้าอ่านตัวจริงจากคลาวด์ก่อน คันที่อยู่ช่องนั้นอยู่แล้วถูกข้าม ที่เหลือคืนต่อ
          for (let i = 0; i < changed.length; i += 500) await db.upsertUnitsStrict(changed.slice(i, i + 500))
          // ทับเฉพาะคันที่คืน บนสำเนาล่าสุด — ไม่เอาทั้งแผนที่เก่าไปทับการเปลี่ยนแปลงที่เข้ามาระหว่างรอ
          useYard.setState((s) => { const units = { ...s.units }; for (const f of changed) units[f.vin] = f; return { units } })
          // ผู้เขียนห้ามขึ้นต้น "ระบบ" — stripSystemHistory ลบบรรทัดแบบนั้นทิ้งทุกเครื่องภายในนาที (หลักฐานการคืน
          // และช่องเดิม from หายหมด) · มี "·" = ไม่ใช่การยิง (isScanLocationEntry) บรรทัดนี้จึงไม่ถูกอ่านเป็นตำแหน่งที่คนยิง
          const by = `${useYard.getState().currentUser || 'admin'} · คืนตำแหน่งที่ถูกล้าง`
          // ลงประวัติเป็นชุดเดียว (set/IDB/ส่งคลาวด์ครั้งเดียวต่อ 500 แถว) — appendHistory ทีละคันคัดลอกแผนที่แถวทั้งยาร์ด
          // (NYB2 ~20,000 แถว) และยิงคำขอเขียนแถวละหนึ่งครั้ง ถ้าคืนเป็นพันคันจะช้าและกินโควต้าคลาวด์
          const cur = get().rows
          const nextRows = { ...cur }
          const touched: TrackRow[] = []
          for (const l of lines) {
            const r = nextRows[l.vin]
            if (!r) continue
            const next: TrackRow = { ...r, history: [...(r.history ?? []), { at: now, by, field: 'Location', from: l.from, to: l.to }].slice(-MAX_ROW_HISTORY), updatedAt: Date.now() }
            nextRows[l.vin] = next
            touched.push(next)
          }
          if (touched.length) {
            set({ rows: nextRows })
            idbBulkPut(touched).catch(() => {})
            pushRows(touched)
          }
          out.fixed = changed.length
        }
        return out
      },

      /**
       * ตัวเติมสถานะอัตโนมัติ (#518) เขียน Final Status = Waiting Repair ให้รถทุกคันที่มี
       * รายการ NG ค้าง — รวมของหาย/ของไม่ครบจาก Control Stock Sheet / Accessories ซึ่ง
       * ไม่ใช่ NG ของรถ การ์ด Damage จึงพุ่งเป็นพันคัน #518 ถอยไปแล้ว แต่ค่าที่เขียนไป
       * ยังค้างในช่อง (ยาร์ดที่ไม่มีไฟล์ Co ไม่มีอะไรมาทับ)
       *
       * แอดมินกดจากหน้าตั้งค่า ทำทีละยาร์ด (แถวที่รอบสดเป็นของยาร์ดที่เลือกอยู่) และดึง
       * คลาวด์ก่อนเขียน — เขียนทั้งแถวเหมือนการแก้ทั่วไป จึงต้องไม่ทำจากสำเนาเก่า
       * คืนเฉพาะช่องที่ "ผู้เขียนล่าสุดคือตัวเติมนั้น และค่ายังเป็นค่าที่มันเขียน" → กลับ
       * เป็นค่าก่อนหน้า (from) ค่าจากไฟล์ Co / ที่คนแก้เอง / กฎปลด NG เดิม ไม่ถูกแตะ
       */
      revertAutoInspectionWrites: async (siteId) => {
        await get().syncCloud().catch(() => {})
        const AUTO_BY = 'Auto (สถานะตรวจสภาพ)'
        const AUTO_BYS = new Set([AUTO_BY, 'Auto (แผลปลดครบ)'])
        const KEYS = ['Final Status', 'Vin Of Status']
        const groups = new Map<string, string[]>() // key\u0000from → vins
        for (const r of Object.values(get().rows)) {
          if (r.site !== siteId) continue
          for (const key of KEYS) {
            // เดินย้อนประวัติของช่องนี้ผ่านสายการเขียนอัตโนมัติที่ต่อเนื่องกัน (ค่า to ของ
            // รายการก่อนต้องตรงกับ from ของรายการถัดไป และค่าปัจจุบันต้องเป็น to ล่าสุด)
            // — ตัวเติม #518 อาจเขียน NG แล้วกฎปลด NG เขียน FIS ทับต่อ คืนไปที่ค่าก่อน
            // รายการแรกของ #518 ในสาย ไม่ใช่ก่อนสายทั้งหมด (การปลด NG ที่ทำก่อน #518
            // เป็นของถูก ห้ามถอย)
            const h = (r.history ?? []).filter((e) => e.field === key)
            let expect = (r.cells[key] ?? '').trim()
            let restore: string | null = null
            for (let i = h.length - 1; i >= 0; i--) {
              const e = h[i]
              if (!AUTO_BYS.has(e.by) || (e.to ?? '').trim() !== expect) break
              if (e.by === AUTO_BY) restore = e.from ?? ''
              expect = (e.from ?? '').trim()
            }
            if (restore === null) continue
            const k = key + '\u0000' + restore
            const list = groups.get(k) ?? []
            list.push(r.vin); groups.set(k, list)
          }
        }
        let n = 0
        for (const [k, vins] of groups) {
          const [key, from] = k.split('\u0000')
          get().bulkUpdate(vins, key, from)
          n += vins.length
        }
        return n
      },

      // Co-Inspection import: MERGE the file's columns into existing VINs (update
      // PDI / RE PDI / OK date / Final check / PM… cells) and add any new VINs.
      // Never overwrites a car's live operational "Car Status", and only non-empty
      // incoming values overlay (so blank inspection cells don't wipe real data).
      commitCoInspection: (res) => {
        const rows = { ...get().rows }
        const now = Date.now()
        const { sites, currentSite } = useYard.getState()
        // co-inspection status rule:
        //  • "Gate Out time stamp" is a real date/timestamp ⇒ the car left the
        //    yard → force Gate-out (NEVER In Yard), overriding any prior status.
        //    A PLAN value like "แผนรับวันที่ 10/07/2026" is NOT a gate-out — the
        //    car is still in the yard (see isGateOutStamp).
        //  • otherwise the car is physically in a yard → promote to In Yard,
        //    but only forward (never demote Moving/PDI/Ready)
        const GATE_OUT_TS = 'Gate Out time stamp'
        const ORDER = CAR_STATUS_ORDER as readonly string[]
        const IN_YARD_STAGE = ORDER.indexOf('In Yard')
        // unknown statuses are LIVE station writes ('PARKING PDI', 'PDI NG',
        // 'FINAL CHECK OK', 'Wash for sale', lane labels…) — treat them as
        // already ≥ In Yard so the daily merge doesn't demote a car that is
        // mid-inspection back to 'In Yard' and erase its NG flag.
        const stageOf = (s: string) => { const i = ORDER.indexOf(s); return i < 0 ? IN_YARD_STAGE : i }
        // ไฟล์บอกว่ารถออกไปแล้ว แต่มีคนที่ยืนอยู่ยาร์ดนี้ยืนยัน "ทีหลัง" ว่ารถยังจอด
        // อยู่ (แอดมินกดยกเลิก Gate-out — ดู undoGateOut) ⇒ คำยืนยันของคนชนะไฟล์
        // ไฟล์หลักมีบรรทัดเดียวต่อคัน วันที่ออกเก่าจึงติดมาทุกครั้งที่อัปโหลด ถ้าไม่
        // กันไว้ รถที่เพิ่งแก้ให้ถูกจะถูกตีกลับเป็น Gate-out ทุกเช้าที่อัปไฟล์
        // (ไฟล์ที่ออก "ทีหลัง" คำยืนยันยังชนะเหมือนเดิม — รถออกไปจริงหลังคนดูครั้งนั้น)
        const assertedAfterFileGateOut = (stored: Record<string, string>, fileOutAt: number): boolean => {
          const asserted = inYardAssertedAt(stored, currentSite)
          return asserted > 0 && asserted > fileOutAt
        }
        let heldInYard = 0 // รถที่คำยืนยันของยาร์ดนี้กันไฟล์ไว้ ไม่ถูกตีกลับเป็น Gate-out
        // Gate-out ต้องมาจากการยิงสแกนจริงตามคิวงานของยาร์ดนั้น (ตามที่ import
        // Grouping สร้างไว้) หรือแอดมินแก้ Car Status เองที่ Unit List เท่านั้น —
        // ไฟล์ระบบกลางห้ามเปลี่ยนสถานะเป็น Gate-out เองอีกต่อไป ต่อให้มีวันที่ออก
        // ในไฟล์จริงก็ตาม (เอกสาร/แผนขนย้ายมักถูกสร้างไว้ก่อนรถจะขยับจริง) — เคสนี้
        // เคยทำให้รถ 24 คันที่ 60 RAI ถูกไฟล์บีบเป็น Gate-out ทั้งที่ไม่เคยขยับ แล้ว
        // โดนตัวย้ายยาร์ดอัตโนมัติ (App.tsx) ย้ายไปเป็น Pre Gate-in ที่ยาร์ดอื่นตาม
        // ยังเก็บวันที่ดิบจากไฟล์ไว้แสดงตามปกติ (ดู GATE_OUT_TS ด้านล่าง) แค่ไม่ใช้
        // ตัดสินสถานะเอง
        const promote = (cells: Record<string, string>): boolean => {
          if (isGateOutStamp(cells['Gate Out time stamp'])) return false
          // The file says this car is NOT gated out (blank stamp / pickup plan) and it
          // sits in the yard we're importing for. A stored 'Gate-out' is therefore
          // stale — the car was transferred in from another yard (e.g. BYD Factory →
          // Auto Tran 20Rai), which gate-outs it at the ORIGIN. Restore it to In Yard,
          // otherwise it stays invisible at its new yard forever.
          // ('Pre Gate-out' is a live ops-scan state awaiting the 09:30 flush — leave it.)
          if (cells['Car Status'] === 'Gate-out') { cells['Car Status'] = 'In Yard'; return true }
          if (stageOf(deriveCarStatus(cells)) < IN_YARD_STAGE && cells['Car Status'] !== 'In Yard') {
            cells['Car Status'] = 'In Yard'; return true
          }
          return false
        }
        const changed: TrackRow[] = []
        const fresh = new Set<string>() // VIN ที่เครื่องนี้ไม่มีแถว — สร้างจากไฟล์
        let updated = 0
        let added = 0
        let skipped = 0
        let moved = 0 // held cars the file re-assigns to another yard → tag corrected
        let otherYard = 0 // rows whose live round belongs to another yard → left untouched
        for (const r of res.rows) {
          // yard scoping: only rows for the active site (or unplaced) — others belong to another yard
          if (!coInspectionAccepts(r.cells, sites, currentSite)) {
            // The file places this car in ANOTHER yard. We must not import it into the
            // active yard — but if we ALREADY hold it, our stored tag is stale (it was
            // mis-tagged by an earlier import, or the car has since moved). Re-tag it to
            // the yard the file names. Without this it stays stuck in the active yard's
            // list forever, because this import skips it on every run.
            const stale = rows[r.vin]
            // แยกยาร์ด แยกงาน: ไฟล์ที่นำเข้าที่ยาร์ดนี้ แตะได้เฉพาะแถวของยาร์ดนี้
            // (หรือแถวที่ยังไม่มีเจ้าของ) — แถวที่รอบสดเป็นของยาร์ดอื่นไม่ใช่ของเรา
            // ไฟล์เก่าของยาร์ดนี้จึงลากรถที่ย้ายไปแล้วกลับมา/ถอดป้ายทิ้งไม่ได้อีก
            if (stale && stale.site && currentSite && stale.site !== currentSite) { otherYard++; skipped++; continue }
            // ยาร์ดนี้รับรถคันนี้เข้าลานไปแล้ว (ยิง Gate-in / มีคนที่นี่ยืนยันสถานะ
            // ในลาน) → ไฟล์ระบบกลางที่ยังเชื่อว่ารถอยู่ยาร์ดเดิมย้ายป้ายยาร์ดไม่ได้
            // — กฎเดียวกับ #531 (ไฟล์ตั้ง Gate-out เองไม่ได้) ขยายมาถึง "ยาร์ด":
            // คำยืนยันของคนหน้างานชนะไฟล์ ไฟล์แก้ป้ายได้เฉพาะรถที่ยังไม่เคยเข้า
            // ยาร์ดนี้เลย (Pre Gate-in ที่แค่ติดป้ายผิด) — การย้ายป้ายเฉย ๆ ตรงนี้
            // คือสิ่งที่ทำให้รถ 79 คันที่ 60 Rai ถูกปิดรอบเป็น Gate-out แล้วไปโผล่
            // เป็น Pre Gate-in ที่ 3D LCB พร้อมตำแหน่งจอดหายทั้งล็อต
            // รถที่ "เพิ่งย้ายเข้ามา" (Gate-out จากยาร์ดอื่นแล้วเริ่มรอบใหม่ที่นี่) ก็เป็น Pre Gate-in ที่ยังไม่มีคนยืนยันเหมือนกัน
            // แต่ไม่ใช่รถติดป้ายผิด — แถวมีป้ายต้นทาง/ก้อนรอบที่ปิดแล้ว ไฟล์หลักที่ยังเขียนยาร์ดเดิมห้ามลากกลับ
            const transferredIn = !!stale && (!!stale.cells[GATE_OUT_ORIGIN_SITE_KEY] || tripsOf(stale.cells).length > 0)
            if (stale && currentSite
                && (transferredIn || deriveCarStatus(stale.cells) !== 'Pre Gate-in' || inYardAssertedAt(stale.cells, currentSite) > 0)) {
              heldInYard++; skipped++; continue
            }
            if (stale) {
              const ly = (r.cells['Location yard'] ?? '').trim()
              const trueSite = siteIdForLocation(r.cells, sites) // undefined ⇒ a yard with no Site
              if (stale.site !== trueSite || (ly && stale.cells['Location yard'] !== ly)) {
                const next: TrackRow = {
                  ...stale,
                  cells: ly ? { ...stale.cells, 'Location yard': ly } : stale.cells,
                  site: trueSite,
                  updatedAt: now,
                }
                rows[r.vin] = next
                changed.push(next)
                moved++
              }
            }
            skipped++
            continue
          }
          const existing = rows[r.vin]
          if (existing && existing.site && currentSite && existing.site !== currentSite) {
            // รอบสดของรถคันนี้เป็นของยาร์ดอื่น — ไฟล์ของยาร์ดนี้แตะไม่ได้ (ดูด้านบน)
            otherYard++; skipped++; continue
          }
          if (existing) {
            const cells = { ...existing.cells }
            let didChange = false
            for (const [k, v] of Object.entries(r.cells)) {
              if (k === 'Car Status' || k === GATE_OUT_TS) continue // don't blindly copy the file's status / handled below
              if (v != null && v !== '' && cells[k] !== v) { cells[k] = v; didChange = true }
            }
            // "Gate Out time stamp" is AUTHORITATIVE in the master sheet, so it must be
            // able to CLEAR. The non-empty-only overlay above can never erase a stale
            // stamp, which would pin a transferred-in car to Gate-out forever.
            //
            // ...ยกเว้นรอยยิงออกที่ "เก่ากว่าการยิงรับของรอบนี้" — ไฟล์หลักมีบรรทัดเดียว
            // ต่อคัน จึงยังแบกวันที่ออกจากยาร์ดก่อนติดมาด้วย รถที่ยิงรับเข้ารอบใหม่
            // แล้วต้องไม่ถูกไฟล์ตีกลับเป็น Gate-out ด้วยวันที่ของรอบที่จบไปแล้ว
            if (GATE_OUT_TS in r.cells) {
              const incoming = (r.cells[GATE_OUT_TS] ?? '').trim()
              const staleStamp = isGateOutStamp(incoming)
                && gateOutScanMs({ [GATE_OUT_TS]: incoming }) < gateInEvidenceAt(cells)
              if (!staleStamp && (cells[GATE_OUT_TS] ?? '') !== incoming) { cells[GATE_OUT_TS] = incoming; didChange = true }
            }
            if (promote(cells)) didChange = true
            // a car that moved yards carries a NEW "Location yard" → re-tag it to that
            // site (the old `existing.site ?? …` pinned it to the yard it came from).
            const site = siteIdForLocation(cells, sites) ?? existing.site ?? siteForRow(cells, sites, currentSite)
            if (!didChange && site === existing.site) continue
            const next: TrackRow = { ...existing, cells, site, updatedAt: now }
            rows[r.vin] = next
            changed.push(next)
            updated++
          } else {
            const cells = { ...r.cells }
            promote(cells)
            const stamped: TrackRow = { ...r, cells, updatedAt: now, site: siteForRow(cells, sites, currentSite) }
            rows[r.vin] = stamped
            changed.push(stamped)
            fresh.add(r.vin)
            added++
          }
        }
        // gate-out rows: for a VIN already tracked live, merge the file's cells
        // (Gate Out time stamp ฯลฯ) WITHOUT forcing Car Status — that now needs a
        // real scan or an admin edit (see promote() above). For a VIN missing
        // from the system entirely (deleted + re-imported), restore the raw
        // data so it is never silently lost — but Car Status ห้ามตั้งเป็น
        // Gate-out เองจากไฟล์ด้วยเช่นกัน (กติกาเดียวกันทั้งระบบ) แอดมินต้องมา
        // ยืนยันเองที่ Unit List ถ้ารถคันนี้ Gate-out จริง
        let gateOut = 0
        for (const r of res.gateOutRows ?? []) {
          const existing = rows[r.vin]
          if (!existing) {
            // sold car MISSING from the system (e.g. cleared + re-imported):
            // when it belongs to the ACTIVE yard, restore the raw data so it
            // stays in the system — never silently gone. Other yards'
            // historical gate-outs stay excluded.
            if (!currentSite || siteIdForLocation(r.cells, sites) !== currentSite) continue
            const cells = { ...r.cells }
            const stamped: TrackRow = { vin: r.vin, cells, updatedAt: now, site: currentSite }
            rows[r.vin] = stamped
            changed.push(stamped)
            fresh.add(r.vin)
            continue
          }
          // แยกยาร์ด แยกงาน: แถวที่รอบสดเป็นของยาร์ดอื่น ไฟล์ของยาร์ดนี้แตะไม่ได้ —
          // การออกจากยาร์ดนี้ของรถคันนั้นอยู่ในรอบที่ปิดไปแล้ว (ประวัติของยาร์ดนี้เอง)
          // ไม่มีอะไรต้องเขียนลงรอบสดของยาร์ดอื่น
          if (existing.site && currentSite && existing.site !== currentSite) { otherYard++; continue }
          // รอยยิงออกในไฟล์เก่ากว่าการยิงรับของรอบนี้ = ของรอบที่จบไปแล้ว ไม่ใช่รอบนี้
          if (gateOutScanMs(r.cells) > 0 && gateOutScanMs(r.cells) < gateInEvidenceAt(existing.cells)) { otherYard++; continue }
          // แอดมินยืนยันทีหลังว่ารถยังจอดอยู่ยาร์ดนี้ → ไฟล์ตีกลับเป็น Gate-out ไม่ได้
          if (assertedAfterFileGateOut(existing.cells, gateOutScanMs(r.cells))) { heldInYard++; continue }
          const cells = { ...existing.cells }
          let didChange = false
          for (const [k, v] of Object.entries(r.cells)) {
            if (k === 'Car Status') continue
            if (v != null && v !== '' && cells[k] !== v) { cells[k] = v; didChange = true }
          }
          if (promote(cells)) didChange = true
          // ไม่บังคับ Car Status เป็น Gate-out เองแล้ว (ดู promote ด้านบน) — merge
          // แค่ข้อมูลดิบ (วันที่ ฯลฯ) ไว้ให้เห็น สถานะจริงต้องมาจากสแกน/แอดมินเท่านั้น
          if (!didChange) continue
          const next: TrackRow = { ...existing, cells, updatedAt: now }
          rows[r.vin] = next
          changed.push(next)
          if (cells['Car Status'] === 'Gate-out') gateOut++
        }
        // แถวที่เครื่องนี้ไม่เคยมี — อาจมีในคลาวด์ (ยาร์ดอื่น) ส่งแบบไม่ทับ และยังไม่ใส่ลงเครื่อง (ดู pushNewRows)
        const newRows = [...fresh].map((vin) => rows[vin])
        for (const vin of fresh) delete rows[vin]
        const edits = changed.filter((r) => !fresh.has(r.vin))
        idbBulkPut(edits).catch(() => {})
        pushRows(edits)
        pushNewRows(newRows)
        set({
          rows,
          columns: applyOptions(get().columns, res.options),
          loaded: true,
          lastImport: { inYard: updated + added, total: res.total, gatedOut: res.gatedOut, at: now },
        })
        return { updated, added, skipped, gateOut, moved, otherYard, heldInYard }
      },

      updateCell: (vin, key, value, src) => {
        const r = get().rows[vin]
        if (!r) return
        const by = useYard.getState().currentUser
        const cols = get().columns
        const next: TrackRow = { ...applyYardMove(withHistoryEntry(r, key, value, cols, by, src), key, cols, by), updatedAt: Date.now() }
        set({ rows: { ...get().rows, [vin]: next } })
        idbPut(next).catch(() => {})
        pushRows([next])
        // read the DERIVED status, so a yard move (which sets Pre Gate-in inside
        // applyYardMove) releases the old yard's lot too, not just an explicit
        // Car Status edit
        if (reannouncedArrival(r, next)) releaseArrivalLots([vin])
        if (cameBackFromRelease(r, next) && rowInSite(next, useYard.getState().currentSite, useYard.getState().sites)) queueReseat([vin])
      },

      updateCells: (vin, patch, src, atSite) => {
        const r = get().rows[vin]
        if (!r) return
        const keys = Object.keys(patch)
        if (!keys.length) return
        const by = useYard.getState().currentUser
        const cols = get().columns
        let next: TrackRow = r
        for (const key of keys) next = applyYardMove(withHistoryEntry(next, key, patch[key], cols, by, src, atSite), key, cols, by)
        next = { ...next, updatedAt: Date.now() }
        set({ rows: { ...get().rows, [vin]: next } })
        idbPut(next).catch(() => {})
        pushRows([next])
        if (reannouncedArrival(r, next)) releaseArrivalLots([vin])
        if (cameBackFromRelease(r, next) && rowInSite(next, useYard.getState().currentSite, useYard.getState().sites)) queueReseat([vin])
      },

      setCellNoHistory: (vin, key, value) => {
        const r = get().rows[vin]
        if (!r || r.cells[key] === value) return
        const next: TrackRow = { ...r, cells: { ...r.cells, [key]: value }, updatedAt: Date.now() }
        set({ rows: { ...get().rows, [vin]: next } })
        idbPut(next).catch(() => {})
        pushRows([next])
      },

      adoptCloudRows: (incoming) => {
        let adopted = 0
        const fresh: TrackRow[] = []
        set((s) => {
          const rows = { ...s.rows }
          for (const raw of incoming) {
            if (!hasVin(raw) || raw.deletedAt) continue
            const r = stripSystemHistory(raw)
            const cur = rows[r.vin]
            if (cur && (cur.updatedAt ?? 0) >= (r.updatedAt ?? 0)) continue // local is fresher
            rows[r.vin] = r
            fresh.push(r)
            adopted++
          }
          return adopted ? { rows } : s
        })
        if (fresh.length) { seedShared(fresh); idbBulkPut(fresh).catch(() => {}); loadSharedForRows(fresh) }
        const now = Date.now()
        for (const r of fresh) adoptedAt.set(r.vin, now) // โหมด yard_cars: แถวยาร์ดอื่นที่ดึงมาใช้ อยู่ได้ ADOPT_GRACE_MS
        return adopted
      },

      appendHistory: (vin, entry) => {
        const r = get().rows[vin]
        if (!r) return // only tracking-row cars keep an Event history
        // one physical action is ONE history line: a double-tap / double-Enter /
        // duplicated event firing the same entry seconds apart is dropped here,
        // so every caller is covered at once
        const hist = r.history ?? []
        const lastH = hist[hist.length - 1]
        if (lastH && lastH.field === entry.field && lastH.from === entry.from
            && lastH.to === entry.to && lastH.by === entry.by
            && Math.abs(entry.at - lastH.at) < 8000) return
        // a Location burst — scanning several cars down one lane re-shoves the
        // SAME not-yet-scanned car once per additional scan, and re-parking
        // logic can do the same — so one physical car can otherwise pick up a
        // handful of near-instant hops that are only noise once it settles.
        // Roll them into the ONE line a person actually cares about: where it
        // really started, where it ended up. A DIFFERENT actor mid-burst still
        // gets its own line — that IS a second real event.
        if (lastH && entry.field === 'Location' && lastH.field === 'Location' && lastH.by === entry.by
            && entry.at - lastH.at >= 0 && entry.at - lastH.at < LOCATION_BURST_MS) {
          const merged: TrackRow = { ...r,
            history: [...hist.slice(0, -1), { ...lastH, to: entry.to, at: entry.at }],
            updatedAt: Date.now() }
          set({ rows: { ...get().rows, [vin]: merged } })
          idbPut(merged).catch(() => {})
          pushRows([merged])
          return
        }
        const next: TrackRow = { ...r, history: [...hist, entry].slice(-MAX_ROW_HISTORY), updatedAt: Date.now() }
        set({ rows: { ...get().rows, [vin]: next } })
        idbPut(next).catch(() => {})
        pushRows([next])
      },

      bulkUpdate: (vins, key, value, byOverride) => {
        const rows = { ...get().rows }
        const { columns } = get()
        const by = byOverride ?? useYard.getState().currentUser
        const now = Date.now()
        const changed: TrackRow[] = []
        const reannounced: string[] = []
        const reseat: string[] = []
        const { currentSite: curSite, sites: allSites } = useYard.getState()
        for (const vin of vins) {
          const r = rows[vin]
          if (!r) continue
          const next: TrackRow = { ...applyYardMove(withHistoryEntry(r, key, value, columns, by, 'admin'), key, columns, by), updatedAt: now }
          rows[vin] = next
          changed.push(next)
          if (reannouncedArrival(r, next)) reannounced.push(vin)
          if (cameBackFromRelease(r, next) && rowInSite(next, curSite, allSites)) reseat.push(vin)
        }
        set({ rows })
        idbBulkPut(changed).catch(() => {})
        pushRows(changed)
        releaseArrivalLots(reannounced)
        queueReseat(reseat)
      },

      addRow: (vin, cells = {}) => {
        const v = vin.trim().toUpperCase()
        if (!v || get().rows[v]) return false
        const { sites, currentSite } = useYard.getState()
        const fullCells = { 'Vin': v, 'Car Status': 'Pre Gate-in', ...cells }
        const row: TrackRow = { vin: v, cells: fullCells, updatedAt: Date.now(), site: siteForRow(fullCells, sites, currentSite) }
        set({ rows: { ...get().rows, [v]: row } })
        idbPut(row).catch(() => {})
        // ไม่มีในเครื่อง ≠ ไม่มีในคลาวด์ (รถของยาร์ดอื่น) — เพิ่มแบบไม่ทับ ถ้ามีแล้วเครื่องรับฉบับคลาวด์แทน
        pushNewRows([row])
        return true
      },

      deleteRows: (vins) => {
        const rows = { ...get().rows }
        for (const v of vins) delete rows[v]
        set({ rows })
        idbDelete(vins).catch(() => {})
        db.deleteTrackingRows(vins).catch(() => {})
        purgeFromQueues(vins) // no station should keep asking for a deleted car
      },

      clearRows: () => {
        set({ rows: {}, lastImport: null, lastSync: 0 })
        idbClear().catch(() => {})
        db.clearTrackingRows().catch(() => {})
      },

      setColumns: (columns) => set({ columns }),
      toggleColumn: (key) =>
        set((s) => ({ columns: s.columns.map((c) => (c.key === key ? { ...c, visible: !c.visible } : c)) })),
      showAll: (visible) => set((s) => ({ columns: s.columns.map((c) => ({ ...c, visible })) })),
      moveColumn: (key, dir) =>
        set((s) => {
          const i = s.columns.findIndex((c) => c.key === key)
          const j = i + dir
          if (i < 0 || j < 0 || j >= s.columns.length) return s
          const cols = [...s.columns]
          ;[cols[i], cols[j]] = [cols[j], cols[i]]
          return { columns: cols }
        }),
      // drag-and-drop reorder: move dragKey to just before dropKey
      reorderColumn: (dragKey, dropKey) =>
        set((s) => {
          if (dragKey === dropKey) return s
          const cols = [...s.columns]
          const from = cols.findIndex((c) => c.key === dragKey)
          if (from < 0 || !cols.some((c) => c.key === dropKey)) return s
          const [moved] = cols.splice(from, 1)
          const insertAt = cols.findIndex((c) => c.key === dropKey)
          cols.splice(insertAt, 0, moved)
          return { columns: cols }
        }),
      addColumn: (label) =>
        set((s) => {
          const trimmed = label.trim()
          if (!trimmed) return s
          // refuse a name that only re-spells a built-in column — reconcileColumns
          // drops those on the next load, so allowing it here would let a column
          // appear and then silently vanish
          if (duplicatesBuiltIn(trimmed)) {
            useYard.getState().toast('err', `มีคอลัมน์ชื่อ "${trimmed}" อยู่แล้ว`)
            return s
          }
          let key = trimmed
          let n = 2
          while (s.columns.some((c) => columnNameKey(c.key) === columnNameKey(key))) key = `${trimmed} (${n++})`
          const col: Column = { key, label: trimmed, group: 'pm', type: 'text', width: 140, visible: true, editable: true, custom: true }
          return { columns: [...s.columns, col] }
        }),
      removeColumn: (key) =>
        set((s) => {
          const col = s.columns.find((c) => c.key === key)
          if (!col?.custom) return s // only custom columns are removable; others can be hidden
          return { columns: s.columns.filter((c) => c.key !== key) }
        }),
      resetColumns: () => set({ columns: defaultColumns() }),

      setFilterCols: (cols) => set((s) => ({ filterCols: typeof cols === 'function' ? cols(s.filterCols) : cols })),

      // shared-default sync (runs on every login). A device adopts the shared
      // default the FIRST time it sees one, AND again whenever the admin has
      // published a NEWER one (updatedAt greater than what this device last
      // adopted) — so re-saving the default propagates the column order + filters
      // to EVERY user and EVERY yard, not just brand-new devices. Between
      // publishes a user's own tweaks are left untouched.
      seedViewDefault: async () => {
        const cfg = await db.fetchAppConfig<ViewDefault>(VIEW_DEFAULT_KEY).catch(() => null)
        if (!cfg || !Array.isArray(cfg.columns)) return // no default yet → try again next boot
        const remoteV = cfg.updatedAt ?? 0
        const localV = get().viewDefaultVersion ?? 0
        if (get().defaultSeeded && remoteV <= localV) return // already on the latest
        set({
          columns: reconcileColumns(cfg.columns),
          filterCols: Array.isArray(cfg.filterCols) ? cfg.filterCols.slice(0, MAX_FILTERS) : get().filterCols,
          defaultSeeded: true,
          viewDefaultVersion: remoteV,
        })
      },

      // publish the current view as the shared default for everyone (admin).
      // strip merged import options to keep the blob small; reconcile re-adds them.
      // stamps updatedAt so every other device re-adopts it on their next login.
      saveViewDefault: async () => {
        const columns = get().columns.map(({ options, ...c }) => c) as Column[]
        const updatedAt = Date.now()
        await db.saveAppConfig(VIEW_DEFAULT_KEY, { columns, filterCols: get().filterCols, updatedAt })
        set({ defaultSeeded: true, viewDefaultVersion: updatedAt })
        // tell every OTHER open client to adopt it immediately (no re-login needed)
        sendSync('viewdefault')
      },

      resetToViewDefault: async () => {
        const cfg = await db.fetchAppConfig<ViewDefault>(VIEW_DEFAULT_KEY).catch(() => null)
        if (!cfg || !Array.isArray(cfg.columns)) return false
        set({
          columns: reconcileColumns(cfg.columns),
          filterCols: Array.isArray(cfg.filterCols) ? cfg.filterCols.slice(0, MAX_FILTERS) : get().filterCols,
          defaultSeeded: true,
          viewDefaultVersion: cfg.updatedAt ?? get().viewDefaultVersion ?? 0,
        })
        return true
      },

      // ── per-user saved view (the บันทึก button) ────────────────────────────
      // localStorage persistence dies SILENTLY when the device's quota is full
      // (this yard's data is big enough to hit it), so a refresh could lose the
      // customization. The explicit Save writes the view to the CLOUD keyed by
      // user name; every login restores it — on any device.
      saveMyView: async () => {
        const user = useYard.getState().currentUser?.trim()
        if (!user) throw new Error('no user')
        const columns = get().columns.map(({ options, ...c }) => c) as Column[]
        await db.saveAppConfig(`${VIEW_DEFAULT_KEY}_u_${user}`, {
          columns, filterCols: get().filterCols, updatedAt: Date.now(),
        })
      },
      loadMyView: async () => {
        const user = useYard.getState().currentUser?.trim()
        if (!user) return
        const cfg = await db.fetchAppConfig<ViewDefault>(`${VIEW_DEFAULT_KEY}_u_${user}`).catch(() => null)
        if (!cfg || !Array.isArray(cfg.columns)) return
        // the personal save wins only when NEWER than the shared default this
        // device adopted — a fresher admin publish takes precedence
        if ((cfg.updatedAt ?? 0) <= (get().viewDefaultVersion ?? 0)) return
        set({
          columns: reconcileColumns(cfg.columns),
          filterCols: Array.isArray(cfg.filterCols) ? cfg.filterCols.slice(0, MAX_FILTERS) : get().filterCols,
        })
      },
    }),
    {
      name: 'sjwd-tracking',
      // only the (small) column + filter config is persisted to localStorage; rows live in IndexedDB
      storage: quotaSafeStorage(),
      partialize: (s) => ({ columns: s.columns, filterCols: s.filterCols, defaultSeeded: s.defaultSeeded, viewDefaultVersion: s.viewDefaultVersion, lastImport: s.lastImport, lastSync: s.lastSync, sysHistoryPurged: s.sysHistoryPurged }),
      merge: (persisted, current) => {
        const p = persisted as Partial<TrackingState> | undefined
        return {
          ...current, ...p,
          columns: reconcileColumns(p?.columns),
          filterCols: Array.isArray(p?.filterCols) ? p!.filterCols!.slice(0, MAX_FILTERS) : initialFilterCols(),
          defaultSeeded: p?.defaultSeeded ?? false,
          viewDefaultVersion: p?.viewDefaultVersion ?? 0,
          sysHistoryPurged: p?.sysHistoryPurged ?? 0,
        }
      },
    },
  ),
)

// ── ทุกเครื่องเห็นสถานะรถชุดเดียวกัน (1): ประกาศทันทีที่มีการแก้ ────────────────
// The reconcile clock below bounds how far two screens can drift, but a minute
// is a long time at a gate where a car's status decides whether the next person
// may scan it. So mirror what positions already do: every row this device
// changes is ANNOUNCED on the broadcast bus the moment it changes, and every
// client applies what it hears straight into its own copy. Broadcast needs no
// publication membership and no DDL, so it keeps working in exactly the cases
// that make the row-level stream drop events.
//
// Last-write-wins on `at` (the sender's updatedAt) settles any collision, the
// same rule the row-level stream uses — so the two paths can never fight.
const ROW_BROADCAST_MAX = 30
/** updatedAt last known shared with the other clients — sent OR received.
 *  Comparing against it is what stops a received row echoing straight back. */
const rowShared = new Map<string, number>()
const pendingRows = new Map<string, RowMsg>()
let rowsTimer: ReturnType<typeof setTimeout> | null = null
/** Cars whose local copy arrived by broadcast, so it carries fresh cells but
 *  NOT the sender's new history line. Such a row must never be pushed back to
 *  the cloud — the upsert writes the whole row and would erase that line
 *  everywhere. It is dropped from here the moment a real pull refills it. */
const broadcastOnly = new Set<string>()

function flushRows() {
  rowsTimer = null
  if (!pendingRows.size) return
  const rows = [...pendingRows.values()]
  pendingRows.clear()
  // a wave this size is an import / bulk sync, not somebody editing a car —
  // those devices pull it themselves, and the payload would blow the bus limit
  if (rows.length > ROW_BROADCAST_MAX) return
  sendSync('status', { rows } satisfies RowsPayload)
}

useTracking.subscribe((s, prev) => {
  if (s.rows === prev.rows) return
  for (const vin in s.rows) {
    const r = s.rows[vin]
    // ออบเจ็กต์แถวเดิมเป๊ะ = ไม่ได้เปลี่ยน และเคยผ่านลูปนี้ (หรือถูกทำเครื่องหมายแชร์แล้ว) ในรอบก่อน — ข้ามได้เลย
    // (ถูกกว่าไล่ค้น rowShared ต่อแถวมาก; ลูปนี้อยู่ใน set() ทุกครั้ง บน 62k แถว)
    if (r === prev.rows[vin]) continue
    const at = r.updatedAt ?? 0
    if (rowShared.get(vin) === at) continue
    const first = prev.rows[vin] === undefined
    rowShared.set(vin, at)
    // changed HERE, so this device owns the row again and may write it back
    broadcastOnly.delete(vin)
    if (first) continue // a row arriving from the initial load is not an edit
    pendingRows.set(vin, { vin, cells: r.cells ?? {}, at, site: r.site ?? null })
  }
  if (pendingRows.size && !rowsTimer) rowsTimer = setTimeout(flushRows, 250)
})

onSync('status', (p: RowsPayload) => {
  const rows = p?.rows
  if (!Array.isArray(rows) || !rows.length) return
  const fresh: TrackRow[] = []
  useTracking.setState((s) => {
    const next = { ...s.rows }
    let hit = 0
    for (const m of rows) {
      if (!m?.vin || !(m.cells?.['Vin'] ?? '').trim()) continue
      const cur = next[m.vin]
      if (!cur) continue // this device does not hold the car — its own sync brings it
      if ((cur.updatedAt ?? 0) >= m.at) { rowShared.set(m.vin, cur.updatedAt ?? 0); continue }
      // Land a hair BEHIND the sender's stamp: the cells are live on screen at
      // once, and the cloud copy — the one that also carries the new history
      // line — still reads as newer, so the next reconcile refills it. Stamping
      // m.at exactly would tie, and this device would keep a row with no record
      // of the change that just happened to it.
      const at = m.at - 1
      rowShared.set(m.vin, at) // mark as shared BEFORE the set() so it is not echoed back
      broadcastOnly.add(m.vin)
      // history is deliberately not on the wire — keep the copy this device has
      // ป้ายไซต์เดินทางไปพร้อมข้อมูลช่อง (ข้อความรุ่นเก่าไม่มี site → คงป้ายเดิม)
      const site = m.site === undefined ? cur.site : (m.site ?? undefined)
      const row: TrackRow = { ...cur, cells: m.cells, site, updatedAt: at }
      next[m.vin] = row
      fresh.push(row)
      hit++
    }
    return hit ? { rows: next } : s
  })
  if (fresh.length) idbBulkPut(fresh).catch(() => {})
})

// ── ทุกเครื่องเห็นสถานะรถชุดเดียวกัน (2): นาฬิกากระทบยอดสถานะ ─────────────────
// Car positions already have three independent paths to every device (realtime,
// the `moves` broadcast, and the placement clock). Car STATUS had only one —
// the realtime stream — so a single missed event left that browser counting a
// car as In Yard forever while everyone else had it Gate-out, with nothing to
// correct it short of a reload. Events do get missed: the server strips the
// body of an oversized row, and the change poller has a per-tick ceiling that a
// bulk import or a busy minute at the gate blows straight through.
//
// syncCloud is already incremental — one query for rows touched since the last
// run — so asking on a clock costs a request that usually returns nothing, and
// it bounds how far any two screens can drift apart.
const STATUS_RESYNC_MS = 60_000
if (typeof window !== 'undefined') {
  const resync = () => {
    // a hidden tab shows no one anything — skip its minute tick; the
    // visibilitychange listener below re-syncs the moment it comes back
    if (document.visibilityState === 'hidden') return
    const s = useTracking.getState()
    if (!s.loaded || !useYard.getState().loggedInUserId) return
    s.syncCloud().catch(() => {})
  }
  setInterval(resync, STATUS_RESYNC_MS)
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') resync() })
  window.addEventListener('online', resync)
}

// admin published a new shared default → adopt it live on every other open
// client (version-checked inside seedViewDefault, so it only pulls when newer).
onSync('viewdefault', () => { useTracking.getState().seedViewDefault().catch((e) => console.error('[viewdefault] sync pull', e)) })

// ── Vin Of Status: NG → "FIS Waiting Allocation" once every defect is
// cleared and the car has no allocation yet ─────────────────────────────────
// "รอปลด" ("waiting to be released") is a manual step today — Final Status
// gets flipped to OK-Repaired/OK-Accept once the office is satisfied, but Vin
// Of Status is a second cell nobody circles back to update, so a car sits
// showing NG on the Dashboard/Yard Plan long after its last defect closed.
// This mirrors that decision live: OK-Repaired/OK-Accept OR (equivalently, in
// case a device only updates the damage records) zero open defects means the
// car is ready to move on — advance it out of the NG group the moment it has
// no allocation yet to advance it further than "waiting".
//
// Only Vin Of Status moves; Final Status stays whatever the office set it to.
// Only the 6 NG-group values are touched — any other Vin Of Status (already
// further along the FIS pipeline, Hold, blank, a value outside either group)
// is left alone, since this rule only knows how to draw one specific
// conclusion ("no longer NG"), not to guess at everything else.
const NG_VIN_STATUSES = new Set(['ng', 'ng(allocated)', 'heavy ng', 'heavy ng(allocated)', 'heavy ng(accident)'])
const OK_FINAL_STATUSES = new Set(['ok-repaired', 'ok-accept'])
const GROUPING_NUMBER_KEY = 'Grouping  Number' // header carries two spaces (see useOps.ts)
const AUTO_VIN_STATUS_BY = 'Auto (แผลปลดครบ)' // must not start with "ระบบ"/"system" — stripSystemHistory sweeps those

function defectsAllCleared(vin: string): boolean {
  const u = useYard.getState().units[vin]
  // ของหาย/ของไม่ครบ (Control Stock Sheet / Accessories) ไม่ใช่ NG ของรถ — ดู isBodyDefect
  return !!u && !hasOpenBodyDefect(u.damages)
}

// "NG ที่ยังไม่ได้จัดสรร" เป็นฟังก์ชันของ cells ล้วน ๆ และแถวเป็นออบเจ็กต์ที่ไม่ถูกแก้ในที่เดิม (store สร้างใหม่ทุกครั้งที่เปลี่ยน)
// จึงจำผลต่อออบเจ็กต์แถวไว้ — ตัวนี้รันหลังทุกครั้งที่ store tracking/yard เปลี่ยน และเดิมคำนวณทุกแถว (62k) ใหม่ทุกครั้ง
// (บนมือถือ CPU ช้าเป็นงานค้างหลายวินาที กล้องขอไม่ผ่านระหว่างนั้น)
const vinStatusCandidateCache = new WeakMap<TrackRow, boolean>()
function isUnallocatedNg(r: TrackRow): boolean {
  let hit = vinStatusCandidateCache.get(r)
  if (hit === undefined) {
    const c = r.cells
    hit = NG_VIN_STATUSES.has((c['Vin Of Status'] || '').trim().toLowerCase())
      && !((c['Allocation Date'] || '').trim() || (c[GROUPING_NUMBER_KEY] || '').trim())
    vinStatusCandidateCache.set(r, hit)
  }
  return hit
}

let vinStatusTimer: ReturnType<typeof setTimeout> | null = null
function reconcileVinOfStatus() {
  // never act on a stale snapshot: a fresh load starts from IndexedDB (often
  // hours old) and fires this the moment those rows land, well before
  // syncCloud's network round trip settles which copy is actually current.
  // Wait for this session's first cloud sync when one is even possible —
  // acting sooner is exactly how an already-corrected car's whole row (Car
  // Status included) got overwritten with yesterday's data and republished
  // as the newest version everywhere (bulkUpdate stamps a fresh updatedAt).
  if (db.isConfigured() && !cloudSyncedOnce) return
  const { rows } = useTracking.getState()
  const dirty: string[] = []
  for (const vin in rows) {
    if (!isUnallocatedNg(rows[vin])) continue // ไม่ใช่ NG หรือจัดสรรแล้ว
    const c = rows[vin].cells
    const finalOk = OK_FINAL_STATUSES.has((c['Final Status'] || '').trim().toLowerCase())
    if (finalOk || defectsAllCleared(vin)) dirty.push(vin)
  }
  if (dirty.length) useTracking.getState().bulkUpdate(dirty, 'Vin Of Status', 'FIS Waiting Allocation', AUTO_VIN_STATUS_BY)
}
function scheduleVinStatusReconcile() {
  if (vinStatusTimer) clearTimeout(vinStatusTimer)
  vinStatusTimer = setTimeout(reconcileVinOfStatus, 800)
}
useTracking.subscribe(scheduleVinStatusReconcile) // rows changed (Final Status edit, import, sync)
useYard.subscribe(scheduleVinStatusReconcile)     // units changed (a damage's repair status changed)

// memoized array of rows to avoid new-reference selector loops
// ช่อง Final Status / Vin Of Status ที่หน้าจอเห็นเป็นค่า "ตามความจริงหน้างาน"
// (Defect ตัวถังค้าง → Waiting Repair / NG ฯลฯ — ดู lib/inspectionStatus) คำนวณตอน
// อ่านจากแถว + แผลของรถ ไม่เขียนลงแถว ค่าในคลังยังเป็นของไฟล์ Co ตามเดิม
export function useTrackingRows(): TrackRow[] {
  const rows = useTracking((s) => s.rows)
  const units = useYard((s) => s.units)
  const shared = useSharedChecks((s) => s.byVin)
  return useMemo(() => Object.values(rows).map((r) => overlayInspection(overlayShared(r, shared[r.vin]), units[r.vin])), [rows, units, shared])
}

export function useVisibleColumns(): Column[] {
  const columns = useTracking((s) => s.columns)
  return useMemo(() => columns.filter((c) => c.visible), [columns])
}
