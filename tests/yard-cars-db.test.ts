import { describe, expect, it } from 'vitest'
import {
  pickCurrent, trackRowToPut, visitToPut, shouldApplyYardCar, yardOutOfScope, yardCarToTrackRow, type YardCarRow,
  noteMoveFrom, noteForce, yardLocalCount,
} from '../src/lib/yardCarsDb'
import type { TrackRow } from '../src/lib/excelTracking'

const rec = (p: Partial<YardCarRow>): YardCarRow => ({
  site_id: 'A', vin: 'V', seq: 1, cells: {}, history: null,
  arrived_at: null, departed_at: null, updated_at: '2026-12-17T00:00:00Z', deleted_at: null, ...p,
})

describe('pickCurrent — ระเบียนปัจจุบันต่อ VIN', () => {
  it('เปิดและเข้าลานแล้ว ชนะ Pre Gate-in และระเบียนปิด', () => {
    const got = pickCurrent([
      rec({ seq: 1, arrived_at: 'x', departed_at: 'y' }),
      rec({ site_id: 'B', seq: 3 }),
      rec({ site_id: 'C', seq: 2, arrived_at: 'x' }),
    ])
    expect(got).toHaveLength(1)
    expect(got[0].site_id).toBe('C')
  })
  it('ระเบียนปิดหลายรอบ = seq มากสุด · ที่ถูกลบอยู่ท้ายสุด', () => {
    const got = pickCurrent([rec({ seq: 1, departed_at: 'y' }), rec({ seq: 2, departed_at: 'y' }), rec({ seq: 3, deleted_at: 'z' })])
    expect(got[0].seq).toBe(2)
  })
  it('หลาย VIN คงไว้ VIN ละระเบียน', () => {
    expect(pickCurrent([rec({ vin: 'A1' }), rec({ vin: 'A2' }), rec({ vin: 'A1', seq: 2 })]).map((r) => r.vin).sort()).toEqual(['A1', 'A2'])
  })
})

describe('แปลงแถว', () => {
  it('ระเบียน → TrackRow มี site และ seq', () => {
    const r = yardCarToTrackRow(rec({ site_id: 'B', seq: 4, cells: { Vin: 'V' } }))
    expect(r.site).toBe('B')
    expect(r.seq).toBe(4)
    expect(r.deletedAt).toBeUndefined()
  })
  it('TrackRow → payload ตัดก้อน __trips ทิ้ง ไม่แตะแถวเดิม', () => {
    const row: TrackRow = { vin: 'V', site: 'A', seq: 2, seqSite: 'A', cells: { Vin: 'V', __trips: '[]' }, updatedAt: 1 }
    const p = trackRowToPut(row)
    expect(p.cells).toEqual({ Vin: 'V' })
    expect(p.seq).toBe(2)
    expect(row.cells.__trips).toBe('[]')
  })
  it('ส่งสถานะที่แอปคำนวณ — ช่อง Car Status ว่างแต่ยิง Gate-in แล้ว ต้องไม่กลายเป็น Pre Gate-in', () => {
    const p = trackRowToPut({ vin: 'V', site: 'A', cells: { Vin: 'V', 'Gate In Time': '1765900000000' } })
    expect(p.car_status).not.toBe('Pre Gate-in')
    expect(p.car_status).toBeTruthy()
  })
  it('seq ของยาร์ดอื่น (แถวเปลี่ยนยาร์ดโดยไม่ปิดรอบ) ไม่ถูกส่ง — ให้ RPC หาเลขรอบเอง', () => {
    expect(trackRowToPut({ vin: 'V', site: 'B', seq: 2, seqSite: 'A', cells: {} }).seq).toBeNull()
  })
  it('รถที่แอปย้ายออกจากยาร์ด A → แถวปลายทางบอก close_from = A (ยาร์ดอื่นไม่บอก)', () => {
    noteMoveFrom('MV', 'A', 'B')
    expect(trackRowToPut({ vin: 'MV', site: 'B', cells: {} }).close_from).toBe('A')
    expect(trackRowToPut({ vin: 'MV', site: 'C', cells: {} }).close_from).toBeUndefined()
  })
  it('แอดมินบังคับรับเข้า → แถวของยาร์ดนั้นส่ง force + ชื่อคนบังคับ (ยาร์ดอื่นไม่ส่ง)', () => {
    noteForce('FC', 'B', 'admin1')
    // แถวที่ยังไม่เข้าลาน (จดประวัติตอนยังเป็น Pre Gate-in) ไม่พาธงไป — ธงต้องเหลือให้แถวรับเข้าจริง (ซ้อม 17 ธ.ค.)
    expect(trackRowToPut({ vin: 'FC', site: 'B', cells: { 'Car Status': 'Pre Gate-in' } }).force).toBeUndefined()
    expect(trackRowToPut({ vin: 'FC', site: 'B', cells: { 'Car Status': 'In Yard' } })).toMatchObject({ force: true, forced_by: 'admin1' })
    expect(trackRowToPut({ vin: 'FC', site: 'C', cells: { 'Car Status': 'In Yard' } }).force).toBeUndefined()
  })
  it('แถวรอบ → ระเบียนปิด (Gate-out, seq = round, close_only)', () => {
    const p = visitToPut({ id: 'V#3', vin: 'V', round: 3, site: 'A', cells: { 'Car Status': 'In Yard' }, history: [], closedAt: 5, gateOutAt: 7, updatedAt: 9 })
    expect(p).toMatchObject({ site_id: 'A', vin: 'V', seq: 3, close_only: true })
    expect((p.cells as Record<string, string>)['Car Status']).toBe('Gate-out')
    expect((p.cells as Record<string, string>)['Car Status Set At']).toBe('7')
  })
})

describe('shouldApplyYardCar — realtime/ส่วนต่าง ไม่ให้ระเบียนรอบเก่าทับรอบปัจจุบัน', () => {
  const local = (seq: number, status = 'In Yard'): TrackRow => ({ vin: 'V', seq, cells: { 'Car Status': status } })
  const inc = (seq: number): TrackRow => ({ vin: 'V', seq, cells: {} })
  it('VIN ใหม่ / seq เท่ากัน / seq ใหม่กว่า = ใช้', () => {
    expect(shouldApplyYardCar(undefined, inc(1), false)).toBe(true)
    expect(shouldApplyYardCar(local(2), inc(2), true)).toBe(true)
    expect(shouldApplyYardCar(local(2), inc(3), false)).toBe(true)
  })
  it('แก้ระเบียนรอบเก่าที่ปิดแล้ว = ไม่ใช้', () => {
    expect(shouldApplyYardCar(local(3), inc(2), true)).toBe(false)
  })
  it('ในเครื่องปิดแล้ว แต่ระเบียนรอบก่อนเปิดอยู่ (ข้อมูลถูกแก้กลับ) = ใช้', () => {
    expect(shouldApplyYardCar(local(3, 'Gate-out'), inc(2), false)).toBe(true)
  })
})

describe('yardOutOfScope — แถวที่ไม่ใช่ของยาร์ดนี้แล้ว ทิ้ง ไม่ส่งขึ้น', () => {
  const rows: Record<string, TrackRow> = {
    here: { vin: 'here', site: 'A', cells: {}, updatedAt: 10 },
    moved: { vin: 'moved', site: 'B', cells: {}, updatedAt: 10 },
    aged: { vin: 'aged', site: 'A', cells: {}, updatedAt: 10 },
    edited: { vin: 'edited', site: 'B', cells: {}, updatedAt: 500 },
    failed: { vin: 'failed', site: 'B', cells: {}, updatedAt: 10 },
  }
  it('ส่วนต่าง: ทิ้งเฉพาะแถวยาร์ดอื่นที่ไม่มีงานค้าง', () => {
    expect(yardOutOfScope(rows, null, 'A', 100, (v) => v === 'failed').sort()).toEqual(['moved'])
  })
  it('ดึงเต็ม: แถวที่คลาวด์ไม่ส่งมา (ออกเกิน 48 ชม.) ทิ้งด้วย', () => {
    expect(yardOutOfScope(rows, new Set(['here']), 'A', 100, () => false).sort()).toEqual(['aged', 'failed', 'moved'])
  })
})

describe('yardLocalCount — นับในขอบเขตเดียวกับคลาวด์', () => {
  it('ไม่นับยาร์ดอื่น และรถที่ออกเกิน 48 ชม.', () => {
    const now = 1_000_000_000_000
    const rows: Record<string, TrackRow> = {
      a: { vin: 'a', site: 'A', cells: { 'Car Status': 'In Yard' } },
      b: { vin: 'b', site: 'A', cells: { 'Car Status': 'Gate-out', 'Car Status Set At': String(now - 3600_000) } },
      c: { vin: 'c', site: 'A', cells: { 'Car Status': 'Gate-out', 'Car Status Set At': String(now - 72 * 3600_000) } },
      d: { vin: 'd', site: 'B', cells: {} },
    }
    expect(yardLocalCount(rows, 'A', now)).toBe(2)
  })
})
