import { describe, expect, it } from 'vitest'
import { siteLabel } from '../src/pages/Grouping'

describe('หัวใบ Grouping / ใบหารถ ตามยาร์ด', () => {
  it('RAYONG #2 (72 ไร่) → "RAYONG #2(72Rai)"', () => {
    for (const name of ['RAYONG #2(72Rai)', 'Rayong #2 (72 Rai)', 'RAYONG 2', 'Rayong 72 Rai']) expect(siteLabel(name)).toBe('RAYONG #2(72Rai)')
  })
  it('ยาร์ด Rayong แรก ยังเป็น "Rayong" · NYB2 · ยาร์ดอื่นใช้ชื่อยาร์ด', () => {
    expect(siteLabel('Rayong')).toBe('Rayong')
    expect(siteLabel('RAYONG YARD')).toBe('Rayong')
    expect(siteLabel('NYB2 Phase 2')).toBe('NYB2')
    expect(siteLabel('3D RINCHA')).toBe('3D RINCHA')
  })
})
