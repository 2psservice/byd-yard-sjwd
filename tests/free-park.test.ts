import { describe, expect, it } from 'vitest'
import { freeParkTarget } from '../src/lib/freePark'

/** Driver เริ่มขับ → จอด → ใส่ตำแหน่ง "A01" / "M05": the car takes the next free spot in that column. */
const blocks = [
  { id: 'b-a', name: 'A', rows: 3, cols: 20 },
  { id: 'b-m', name: 'M', rows: 8, cols: 10 },
] as any[]
const car = (vin: string, block: string, slot: number, row: number) => ({ vin, block, slot, row, status: 'PARKED' }) as any

describe('ใส่ตำแหน่งที่จอดหลังขับ', () => {
  it('A01 ว่าง → คันที่ 1 · มีรถ 2 คันแล้ว → คันที่ 3', () => {
    expect(freeParkTarget('a01', [], blocks, 'V')).toMatchObject({ ok: true, slot: 1, row: 1, label: 'A01' })
    const units = [car('X1', 'A', 1, 1), car('X2', 'A', 1, 2)]
    expect(freeParkTarget('A01', units, blocks, 'V')).toMatchObject({ ok: true, slot: 1, row: 3 })
    expect(freeParkTarget('M05', units, blocks, 'V')).toMatchObject({ ok: true, slot: 5, row: 1, label: 'M05' })
  })

  it('ช่องที่ว่างกลางแถวถูกใช้ก่อน · รถคันที่กำลังย้ายเองไม่นับว่าจองช่อง', () => {
    const units = [car('X1', 'A', 2, 1), car('V', 'A', 2, 2), car('X3', 'A', 2, 3)]
    expect(freeParkTarget('A02', units, blocks, 'V')).toMatchObject({ ok: true, row: 2 })
  })

  it('แถวเต็ม / Block ไม่มีในผัง / เลขช่องเกิน / พิมพ์ไม่ครบ → บอกเหตุผล', () => {
    const full = [car('X1', 'A', 3, 1), car('X2', 'A', 3, 2), car('X3', 'A', 3, 3)]
    expect(freeParkTarget('A03', full, blocks, 'V')).toEqual({ ok: false, why: 'แถว A3 เต็มแล้ว (3 คัน)' })
    expect(freeParkTarget('Z01', [], blocks, 'V')).toMatchObject({ ok: false })
    expect(freeParkTarget('M11', [], blocks, 'V')).toMatchObject({ ok: false })
    expect(freeParkTarget('A', [], blocks, 'V')).toMatchObject({ ok: false })
    expect(freeParkTarget('  ', [], blocks, 'V')).toBeNull()
  })
})

describe('ห้ามรถสองคันอยู่ช่องเดียวกัน (02/12 M1004) · ใครบันทึกก่อนเป็นคันก่อน', () => {
  const at = (vin: string, slot: number, row: number, parkedAt: number) => ({ ...car(vin, 'M', slot, row), parkedAt }) as any
  it('อีกคันบันทึกก่อน → คันนี้ย้ายไปคันที่ว่างแรกในแถวเดิม', async () => {
    const { laterCarMove } = await import('../src/lib/freePark')
    const lane = [at('A', 10, 1, 100), at('B', 10, 2, 100), at('C', 10, 3, 100), at('D', 10, 4, 200), at('ME', 10, 4, 300)]
    expect(laterCarMove(lane, lane[4], 8)).toBe(5)
  })
  it('คันนี้บันทึกก่อน → อยู่ที่เดิม · ไม่มีคันอื่นในช่อง → อยู่ที่เดิม', async () => {
    const { laterCarMove } = await import('../src/lib/freePark')
    const lane = [at('D', 10, 4, 500), at('ME', 10, 4, 300)]
    expect(laterCarMove(lane, lane[1], 8)).toBeNull()
    expect(laterCarMove([at('ME', 10, 4, 300)], at('ME', 10, 4, 300), 8)).toBeNull()
  })
  it('เวลาเท่ากัน → ตัดสินด้วย VIN ทุกเครื่องได้ผลเดียวกัน · แถวเต็ม → บอกว่าเต็ม', async () => {
    const { laterCarMove } = await import('../src/lib/freePark')
    const a = at('AAA', 10, 1, 100), b = at('BBB', 10, 1, 100)
    expect(laterCarMove([a, b], a, 8)).toBeNull()
    expect(laterCarMove([a, b], b, 8)).toBe(2)
    expect(laterCarMove([a, b], b, 1)).toBe('full')
  })
  it('รถที่ยังไม่ได้จอด (Gate in) ไม่นับว่าจองช่อง', () => {
    const units = [car('X1', 'A', 1, 1), { ...car('G', 'A', 1, 2), status: 'GATE_IN' }]
    expect(freeParkTarget('A01', units as any, blocks, 'V')).toMatchObject({ ok: true, row: 2 })
  })
})
