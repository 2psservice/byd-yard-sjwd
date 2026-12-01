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
    expect(freeParkTarget('a01', [], blocks, 'V')).toMatchObject({ ok: true, slot: 1, row: 1, label: 'A1.1' })
    const units = [car('X1', 'A', 1, 1), car('X2', 'A', 1, 2)]
    expect(freeParkTarget('A01', units, blocks, 'V')).toMatchObject({ ok: true, slot: 1, row: 3 })
    expect(freeParkTarget('M05', units, blocks, 'V')).toMatchObject({ ok: true, slot: 5, row: 1, label: 'M5.1' })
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
