/**
 * แยกยาร์ด ขั้น 1b — ช่องร่วมต่อคัน (PDI/PM/FINAL/ค่าวัด) อ่านจากตาราง station_checks
 *
 * เก็บแยกจาก useTracking.rows โดยตั้งใจ: ค่าตารางซ้อนทับตอนอ่าน (overlayShared) เท่านั้น
 * ไม่ลง row.cells / IndexedDB / tracking_rows — ดูเหตุผลใน lib/stationChecks.ts
 *
 * โหลดเฉพาะรถที่ยังอยู่ในยาร์ดที่เลือก (ไม่ใช่ Gate-out) — ตารางมี ~560k ช่องทั้งบริษัท ดึงทั้งหมด
 * ทุกเครื่องจะช้ากว่าเดิม · จากนั้นดึงส่วนต่างตาม updated_at พร้อมรอบซิงก์ · รถคันอื่น (เช่นรถที่ออก
 * ไปแล้วในหน้ารายละเอียด) ขอเป็นรายคันด้วย ensureSharedFor
 */
import { create } from 'zustand'
import * as db from '../lib/db'
import { overlayShared, type SharedEntries, type StationCheck } from '../lib/stationChecks'
import type { TrackRow } from '../lib/excelTracking'

interface SharedChecksState {
  byVin: Record<string, SharedEntries>
}

export const useSharedChecks = create<SharedChecksState>(() => ({ byVin: {} }))

const requested = new Set<string>() // VIN ที่ขอแล้ว (หรือกำลังขอ) — ไม่ขอซ้ำ
let watermark = 0                    // updated_at ล่าสุดที่เห็น (ms) — ดึงส่วนต่างจากตรงนี้
const SKEW_MS = 120_000

/** รวมค่าที่ได้มาเข้า state: ต่อช่อง ค่าที่เวลาใหม่กว่าหรือเท่ากันชนะ · คันที่เปลี่ยนได้ object ใหม่ (memo ทำงานถูก) */
export function ingestShared(items: StationCheck[]): void {
  if (!items.length) return
  useSharedChecks.setState((s) => {
    let byVin: Record<string, SharedEntries> | undefined
    for (const it of items) {
      const cur = (byVin ?? s.byVin)[it.vin]
      const at = it.at ?? 0
      const prev = cur?.[it.key]
      if (prev && prev.at > at) continue
      if (prev && prev.at === at && prev.value === (it.value ?? '')) continue
      byVin ??= { ...s.byVin }
      byVin[it.vin] = { ...(byVin[it.vin] ?? {}), [it.key]: { value: it.value ?? '', at } }
    }
    return byVin ? { byVin } : s
  })
}

/** ขอค่าตารางของรถชุดนี้ (เฉพาะคันที่ยังไม่เคยขอ) — ทำงานเบื้องหลัง ล้มเหลว = ขอใหม่ได้ครั้งหน้า */
export async function ensureSharedFor(vins: string[]): Promise<void> {
  if (!db.isConfigured()) return
  const want = vins.filter((v) => v && !requested.has(v))
  if (!want.length) return
  for (const v of want) requested.add(v)
  if (!watermark) watermark = Date.now() - SKEW_MS // ส่วนต่างเริ่มนับจากการโหลดครั้งแรก
  try {
    ingestShared(await db.fetchStationChecksByVins(want))
  } catch {
    for (const v of want) requested.delete(v)
  }
}

/** ดึงช่องที่เปลี่ยนตั้งแต่ครั้งก่อน (เรียกพร้อมรอบซิงก์) — เก็บเฉพาะคันที่เครื่องนี้ถืออยู่ */
export async function pullSharedChanges(): Promise<void> {
  if (!db.isConfigured() || !watermark) return
  try {
    const { items, maxUpdated } = await db.fetchStationChecksSince(watermark - SKEW_MS)
    ingestShared(items.filter((i) => requested.has(i.vin)))
    // updated_at มาจากนาฬิกาเครื่องที่เขียน (ตารางไม่มี trigger) — เครื่องที่นาฬิกาเดินเร็วต้องไม่ดันจุดเริ่มเลยเวลาจริงไป
    const next = Math.min(maxUpdated, Date.now())
    if (next > watermark) watermark = next
  } catch { /* ครั้งหน้าลองใหม่จากจุดเดิม */ }
}

/** แถวที่มีช่องร่วมเป็นค่าใหม่สุด (ไม่ใช่ hook — ใช้ในโค้ดที่ตัดสินใจก่อนเขียน เช่น stampStationDate) */
export function sharedRow(row: TrackRow): TrackRow {
  return overlayShared(row, useSharedChecks.getState().byVin[row.vin])
}

/** ทดสอบเท่านั้น */
export function __resetSharedChecks(): void {
  requested.clear(); watermark = 0
  useSharedChecks.setState({ byVin: {} })
}
