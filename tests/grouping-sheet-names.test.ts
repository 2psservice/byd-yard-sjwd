import { describe, expect, it } from 'vitest'
import { siteGroupingConfig, siteSheets, sheetYardKey } from '../src/lib/groupingImport'

/**
 * 12/12: ไฟล์ FIS Ready to Grouping ตั้งชื่อ sheet ยาร์ด 3D เต็มชื่อ ("3D RINCHA 12.12.26") — เดิมระบบหา
 * แค่ "3DR …" แอดมินต้องเปลี่ยนชื่อ sheet เองทุกครั้งก่อนอัปโหลด · Rayong ทั้ง 2 ยาร์ดต้องเหมือนเดิม
 */
const DEC12 = ['DATA-GROUP', '3D RINCHA 12.12.26', '3D THUNGKRAT 12.12.26', 'ATL LCB 100Rai 12.12.26', '20Rai 12.12.26', 'NYB 12.12.26', 'RY 12.12.26', 'RY2 12.12.26', 'SOI 5 12.12.26']
const DEC11 = ['DATA-GROUP', '3D LCB 11.12.26', '3D RINCHA 11.12.26', 'ATL LCB 100Rai 11.12.26', '20Rai 11.12.26', 'NYB 11.12.26', 'RY 11.12.26', 'RY2 11.12.26', 'SOI 5 11.12.26']
const pick = (names: string[], site: string) => {
  const c = siteGroupingConfig(site)
  return siteSheets(names, c.sheetKeys, c.notKeys, c.exactKeys)
}

describe('ชื่อ sheet ตามชื่อยาร์ดเต็ม', () => {
  it('ยาร์ด 3D อ่าน sheet ชื่อเต็มได้โดยไม่ต้องเปลี่ยนเป็น 3DR / 3DT / 3DL', () => {
    expect(pick(DEC12, '3D RINCHA')).toEqual(['3D RINCHA 12.12.26'])
    expect(pick(DEC12, '3D THUNGKRAT')).toEqual(['3D THUNGKRAT 12.12.26'])
    expect(pick(DEC12, '3D THUNGKART')).toEqual(['3D THUNGKRAT 12.12.26']) // สะกดได้ทั้งสองแบบ
    expect(pick(DEC11, '3D LCB')).toEqual(['3D LCB 11.12.26'])
  })

  it('"ATL LCB 100Rai" ไม่ใช่ sheet ของ 3D LCB · วันที่ไม่มี sheet ของยาร์ด = ไม่พบ', () => {
    expect(pick(DEC12, '3D LCB')).toEqual([])
    expect(pick(DEC11, '3D THUNGKRAT')).toEqual([])
  })

  it('ชื่อ sheet แบบเดิม (3DR …) ยังอ่านได้ และอยู่ร่วมกับชื่อเต็มได้ (เลือกแผนใหม่สุดต่อ)', () => {
    expect(pick(['3DR 05.12.26'], '3D RINCHA')).toEqual(['3DR 05.12.26'])
    expect(pick(['3DR 05.12.26', '3D RINCHA 12.12.26', '3DT 12.12.26'], '3D RINCHA')).toEqual(['3DR 05.12.26', '3D RINCHA 12.12.26'])
  })

  it('Rayong ทั้ง 2 ยาร์ด · NYB2 · SOI 5 เหมือนเดิม · Auto Tran 20Rai อ่าน "20Rai …" ได้', () => {
    expect(pick(DEC12, 'Rayong yard')).toEqual(['RY 12.12.26'])
    expect(pick(DEC12, 'RAYONG #2(72Rai)')).toEqual(['RY2 12.12.26'])
    expect(pick(DEC12, 'NYB2 Phase 2')).toEqual(['NYB 12.12.26'])
    expect(pick(DEC12, 'SOI 5')).toEqual(['SOI 5 12.12.26'])
    expect(pick(DEC12, 'Auto Tran 20Rai')).toEqual(['20Rai 12.12.26'])
    expect(pick(DEC12, 'Auto Tran 38Rai')).toEqual([])
  })

  it('ตัดวันที่ออกจากชื่อ sheet', () => {
    expect(sheetYardKey('3D RINCHA 12.12.26')).toBe('3drincha')
    expect(sheetYardKey('RY2 02.12.26')).toBe('ry2')
    expect(sheetYardKey('NYB 2 29.10.26')).toBe('nyb2')
  })
})
