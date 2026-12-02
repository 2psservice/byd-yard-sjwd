import { describe, expect, it } from 'vitest'
import { thinPath, tripSummary, tripToRow, rowToTrip, mergeTrips } from '../src/lib/driverTrips'

const T0 = Date.parse('2026-10-22T10:30:00+07:00')
const pt = (i: number, speed = 10) => ({ lat: 12.9 + i * 0.0001, lng: 101.1, t: T0 + i * 10_000, speed })
const trip = (id: string, n: number, extra = {}) => ({ id, vin: 'V', driver: 'รัชชานน', startedAt: T0, endedAt: T0 + 300_000,
  from: 'Preload', to: 'M02', path: Array.from({ length: n }, (_, i) => pt(i, i === 3 ? 18 : 10)), ...extra }) as any

describe('เที่ยวขับของ Driver', () => {
  it('สรุปเวลา ระยะทาง ความเร็วเฉลี่ย/สูงสุด', () => {
    const s = tripSummary(trip('a', 6))
    expect(s.durationSec).toBe(300)
    expect(s.maxKmh).toBe(18)
    expect(s.distanceM).toBeGreaterThan(50)
    expect(s.avgKmh).toBe(Math.round((s.distanceM / 300) * 3.6))
  })

  it('เส้นทางยาวถูกย่อเหลือไม่เกิน 200 จุด เก็บจุดแรก-จุดสุดท้าย', () => {
    const path = Array.from({ length: 1000 }, (_, i) => pt(i))
    const thin = thinPath(path)
    expect(thin).toHaveLength(200)
    expect(thin[0]).toBe(path[0]); expect(thin[199]).toBe(path[999])
    expect(thinPath(path.slice(0, 50))).toHaveLength(50)
  })

  it('แปลงเป็นแถวคลาวด์แล้วกลับมาได้ข้อมูลเดิม (ป้าย จาก → ไป · คนขับ · เวลา)', () => {
    const back = rowToTrip(tripToRow(trip('a', 6), 'r2'))
    expect(back).toMatchObject({ id: 'a', vin: 'V', driver: 'รัชชานน', from: 'Preload', to: 'M02', startedAt: T0, endedAt: T0 + 300_000 })
    expect(back.path).toHaveLength(6)
    expect(tripToRow(trip('a', 6), 'r2').site_id).toBe('r2')
  })

  it('รวมของเครื่องนี้กับคลาวด์ ไม่ซ้ำ id · ของเครื่องนี้ชนะ · เรียงตามเวลา', () => {
    const later = trip('b', 2, { startedAt: T0 + 86400_000, from: 'M02', to: 'A08', driver: 'นายสมชาย' })
    const cloudA = { ...trip('a', 2), path: [] }
    const merged = mergeTrips([trip('a', 6)], [later, cloudA])
    expect(merged.map((t) => t.id)).toEqual(['a', 'b'])
    expect(merged[0].path).toHaveLength(6)
  })
})

describe('ส่งเที่ยวขับเก่าในเครื่องขึ้นคลาวด์ (ครั้งเดียวต่อเที่ยว)', () => {
  it('เฉพาะเที่ยวที่จบแล้ว · ของรถจริง · ที่ยังไม่เคยส่ง', async () => {
    localStorage.clear()
    const { tripsToBackfill, markTripsSynced, syncedTripIds } = await import('../src/lib/driverTrips')
    const done = trip('a', 3), open = { ...trip('b', 3), endedAt: undefined }, demo = { ...trip('c', 3), vin: 'DEMO1' }, sent = trip('d', 3)
    markTripsSynced(['d'])
    const todo = tripsToBackfill([done, open, demo, sent], (vin) => vin === 'V')
    expect(todo.map((t) => t.id)).toEqual(['a'])
    markTripsSynced(['a'])
    expect(syncedTripIds().has('a')).toBe(true)
    expect(tripsToBackfill([done], () => true)).toEqual([])
  })
})

describe('ป้ายต้นทาง/ปลายทางของเที่ยวขับ', () => {
  it('เที่ยวเก่าที่ปลายทางยังเป็น "ตำแหน่งที่จอดจริง" → อ่านตำแหน่งที่ Driver ใส่จากประวัติ Location (M0601 → M06) · Gate → Preload', async () => {
    const { labelTrips } = await import('../src/lib/driverTrips')
    const S = Date.parse('2026-12-01T15:39:00+07:00')
    const t = { id: 'x', vin: 'V', driver: 'ชัยญากร', startedAt: S, endedAt: S + 62_000, from: 'Gate', to: 'ตำแหน่งที่จอดจริง', path: [] } as any
    const history = [
      { at: S - 86400_000, field: 'Location', from: '', to: 'A0101' }, // an older move — not this drive
      { at: S + 63_500, field: 'Location', from: '', to: 'M0601' },
    ]
    expect(labelTrips([t], history)[0]).toMatchObject({ from: 'Preload', to: 'M06' })
    // no matching history line → left as it was
    expect(labelTrips([t], [])[0].to).toBe('ตำแหน่งที่จอดจริง')
    // new drives already carry the lane
    expect(labelTrips([{ ...t, from: 'M02', to: 'A08' }], history)[0]).toMatchObject({ from: 'M02', to: 'A08' })
  })
})
