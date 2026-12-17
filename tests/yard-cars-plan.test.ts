import { describe, expect, it } from 'vitest'
import { planYardCars, tallyBySite } from '../src/lib/yardCars'
import type { TrackRow } from '../src/lib/excelTracking'
import type { Visit } from '../src/lib/visits'
import type { Site } from '../src/types'

/** แยกยาร์ดขั้นที่ 3: แถวสด + แถวรอบ → ระเบียน yard_cars (site_id, vin, seq) */
const sites: Site[] = [
  { id: 'A', name: 'RAYONG #1', custom: true, createdAt: 0 } as Site,
  { id: 'B', name: 'RAYONG 2', custom: true, createdAt: 0 } as Site,
  { id: 'N', name: 'NYB2 Phase 2', custom: true, createdAt: 0 } as Site,
]
const T = Date.UTC(2026, 11, 15, 3)
const row = (vin: string, cells: Record<string, string>, extra: Partial<TrackRow> = {}): TrackRow =>
  ({ vin, cells: { Vin: vin, ...cells }, updatedAt: T, ...extra })
const visit = (vin: string, round: number, site: string | undefined): Visit =>
  ({ id: `${vin}#${round}`, vin, round, site, cells: { Vin: vin, 'Car Status': 'Gate-out' }, history: [], closedAt: T - 86_400_000, gateOutAt: T - 86_400_000, updatedAt: T })

describe('planYardCars', () => {
  it('In Yard row → one open, arrived record at its tagged yard (round 1)', () => {
    const { records, report } = planYardCars([row('V1', { 'Car Status': 'In Yard' }, { site: 'A' })], [], sites)
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({ site_id: 'A', vin: 'V1', seq: 1, car_status: 'In Yard', departed_at: null })
    expect(records[0].arrived_at).not.toBeNull()
    expect(report.open).toBe(1)
  })

  it('Pre Gate-in row (e.g. a shuttle car announced at Rayong 2) → open, not arrived', () => {
    const { records } = planYardCars([row('V2', { 'Car Status': 'Pre Gate-in' }, { site: 'B' })], [], sites)
    expect(records[0]).toMatchObject({ site_id: 'B', car_status: 'Pre Gate-in', arrived_at: null, departed_at: null })
  })

  it('Gate-out row → a closed record (history only, never written again)', () => {
    const { records, report } = planYardCars([row('V3', { 'Car Status': 'Gate-out' }, { site: 'N' })], [], sites)
    expect(records[0].departed_at).not.toBeNull()
    expect(report.departedLive).toBe(1)
    expect(tallyBySite(records)).toEqual({ N: { inYard: 0, preGateIn: 0, departed: 1 } })
  })

  it('untagged legacy row lands at the yard named in Location yard', () => {
    const { records } = planYardCars([row('V4', { 'Car Status': 'In Yard', 'Location yard': 'NYB2 Phase 2' })], [], sites)
    expect(records[0].site_id).toBe('N')
  })

  it('unclaimed shared-shuttle row → a Pre Gate-in record at every candidate yard', () => {
    const { records, report } = planYardCars([row('V5', { 'Car Status': 'Pre Gate-in', 'Candidate Sites': 'A, B' })], [], sites)
    expect(records.map((r) => r.site_id).sort()).toEqual(['A', 'B'])
    expect(records.every((r) => r.arrived_at === null)).toBe(true)
    expect(report.candidateRecords).toBe(2)
  })

  it('a car on its 2nd round: the closed round (visits) + the live round at the new yard, seq 1 and 2', () => {
    const { records, report } = planYardCars(
      [row('V6', { 'Car Status': 'Pre Gate-in', __trips: JSON.stringify([{ round: 1, gateIn: '', gateOut: '', yard: 'RAYONG #1', lot: '', grouping: '', closedAt: T - 86_400_000, cells: {} }]) }, { site: 'B' })],
      [visit('V6', 1, 'A')], sites)
    const bySeq = records.sort((a, b) => a.seq - b.seq)
    expect(bySeq.map((r) => [r.site_id, r.seq, !!r.departed_at])).toEqual([['A', 1, true], ['B', 2, false]])
    expect(bySeq[1].cells.__trips).toBeUndefined()
    expect(report.closedFromVisits).toBe(1)
    expect(report.closedFromTrips).toBe(0)
  })

  it('a closed round still only in __trips (no visits row yet) is converted with the app rule', () => {
    const trips = JSON.stringify([{ round: 1, gateIn: '', gateOut: '', yard: 'RAYONG #1', lot: '', grouping: '', closedAt: T - 86_400_000, cells: { 'Lot transfer': 'L1' } }])
    const { records, report } = planYardCars([row('V7', { 'Car Status': 'In Yard', __trips: trips }, { site: 'B' })], [], sites)
    expect(report.closedFromTrips).toBe(1)
    const closed = records.find((r) => r.seq === 1)!
    expect(closed).toMatchObject({ site_id: 'A', car_status: 'Gate-out' })
    expect(closed.cells['Lot transfer']).toBe('L1')
    expect(records.find((r) => r.seq === 2)!.site_id).toBe('B')
  })

  it('reports rows it cannot place, visits without a yard, and never produces duplicate keys', () => {
    const { report } = planYardCars(
      [row('V8', { 'Car Status': 'In Yard', 'Location yard': 'BYD Factory' }), row('V9', { 'Car Status': 'In Yard' }, { site: 'A', deletedAt: T })],
      [visit('V10', 1, undefined)], sites)
    expect(report.unassigned).toEqual(['V8'])
    expect(report.liveRows).toBe(1) // deleted row skipped
    expect(report.visitsNoSite).toBe(1)
    expect(report.duplicateKeys).toEqual([])
    expect(report.multiArrived).toEqual([])
  })
})

describe('plan สำหรับ backfill', () => {
  it('remap ยาร์ดซ้ำเข้ายาร์ดหลัก (ป้าย / Location yard / แถวรอบ)', async () => {
    const S: Site[] = [...sites, { id: 'A2', name: 'Rayong yard', custom: true, createdAt: 0 } as Site]
    const { records } = planYardCars(
      [row('R1', { 'Car Status': 'In Yard' }, { site: 'A2' }), row('R2', { 'Car Status': 'In Yard', 'Location yard': 'Rayong yard' })],
      [visit('R3', 1, 'A2')], S, { remap: { A2: 'A' } })
    expect(records.map((r) => `${r.src}:${r.vin}:${r.site_id}`).sort()).toEqual(['live:R1:A', 'live:R2:A', 'visit:R3:A'])
  })
  it('CSV: live/visit ไม่มี cells (SQL คัดลอกเอง) · trip มี JSON · ช่องที่มี , / " ถูกครอบ', async () => {
    const { planToCsv, PLAN_CSV_COLUMNS } = await import('../src/lib/yardCars')
    const { records } = planYardCars([row('C1', { 'Car Status': 'In Yard' }, { site: 'A' })], [visit('C2', 1, 'B')], sites)
    const csv = planToCsv([...records, { ...records[0], src: 'trip', src_key: 'C1#9', cells: { Remark: 'a,"b"' }, history: [] }])
    const lines = csv.trim().split('\n')
    expect(lines[0]).toBe(PLAN_CSV_COLUMNS.join(','))
    expect(lines.find((l) => l.startsWith('live,'))!.endsWith(',,')).toBe(true)
    expect(lines.find((l) => l.startsWith('trip,'))).toContain('"{""Remark"":""a,\\""b\\""""}"')
  })
})

describe('แถวรอบ/ก้อนรอบที่ไม่รู้ยาร์ด นับแยกกัน (SQL cutover เทียบ visitsNoSite กับจำนวนแถว visits)', () => {
  it('ก้อน __trips ไม่รู้ยาร์ด → tripsNoSite ไม่ใช่ visitsNoSite', () => {
    const trips = JSON.stringify([{ round: 1, gateIn: '', gateOut: '', yard: 'Nowhere yard', lot: '', grouping: '', closedAt: T - 86_400_000, cells: {} }])
    const { report } = planYardCars([row('T1', { 'Car Status': 'In Yard', __trips: trips }, { site: 'A' })], [visit('T2', 1, undefined)], sites)
    expect(report.visitsNoSite).toBe(1)
    expect(report.tripsNoSite).toBe(1)
  })
})

describe('Pre Gate-out = ออกจากยาร์ดนี้แล้ว (ตรงกับ trigger)', () => {
  it('ก่อนรอบตัด 09:30 ก็เป็นระเบียนปิด เวลา = Gate Out Time', () => {
    const at = Date.now() - 3600_000
    const { records } = planYardCars([row('P1', { 'Car Status': 'Pre Gate-out', 'Gate Out Time': String(at) }, { site: 'N' })], [], sites)
    expect(records[0].departed_at).toBe(new Date(at).toISOString())
  })
})
