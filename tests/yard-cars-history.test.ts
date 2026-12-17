import { describe, expect, it } from 'vitest'
import { mergeHistory, dayKeyStartMs } from '../src/lib/useSiteHistory'
import type { TrackRow } from '../src/lib/excelTracking'

const row = (vin: string, seq?: number, tag = ''): TrackRow => ({ vin, seq, cells: { tag } })

describe('mergeHistory — แถวในเครื่อง + ระเบียนปิดย้อนหลัง', () => {
  it('ไม่มีประวัติ = คืนอาร์เรย์เดิม', () => {
    const local = [row('A')]
    expect(mergeHistory(local, [])).toBe(local)
  })
  it('VIN ที่เครื่องมีแล้ว ใช้ของในเครื่อง · หลายรอบเอารอบล่าสุด', () => {
    const got = mergeHistory([row('A', 3, 'local')], [row('A', 1, 'old'), row('B', 1, 'b1'), row('B', 2, 'b2')])
    expect(got.map((r) => `${r.vin}:${r.cells.tag}`)).toEqual(['A:local', 'B:b2'])
  })
})

describe('dayKeyStartMs', () => {
  it('YYYY-MM-DD → เริ่มวันตามเวลาเครื่อง · อื่น ๆ = null', () => {
    expect(dayKeyStartMs('2026-12-17')).toBe(new Date(2026, 11, 17).getTime())
    expect(dayKeyStartMs('all')).toBeNull()
    expect(dayKeyStartMs('')).toBeNull()
  })
})
