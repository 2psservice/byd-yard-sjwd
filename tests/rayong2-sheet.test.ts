import { describe, expect, it } from 'vitest'
import * as XLSX from 'xlsx'
import { parseGroupingWorkbook, siteGroupingConfig } from '../src/lib/groupingImport'

/**
 * 02/12 "FIS Ready to Grouping for delivery - 02 Dec 26 GROUPED": sheet "RY 02.12.26" is the first Rayong yard,
 * "RY2 02.12.26" is RAYONG #2 (72 Rai). The key "ry" matched both, so the 72 Rai yard read the other yard's cars.
 */
const HEAD = ['No', 'Vin', 'Model name', 'Model', 'Color', 'Delivery Location', 'Grouping Number', 'Grouping (Unit)', 'Location', 'Lane load', 'วันที่ในการเข้ารับ', 'หมายเหตุ']
const plan = (title: string, vin: string) => [[title], HEAD, [1, vin, 'BYD ATTO 3', 'ATTO 3', 'WHITE', 'Dealer', 'SJWD261202-001', 1, '', '', '', '']]
const book = (sheets: [string, unknown[][]][]) => {
  const wb = XLSX.utils.book_new()
  for (const [n, aoa] of sheets) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), n)
  const buf: ArrayBuffer = XLSX.write(wb, { type: 'array', bookType: 'xlsx' })
  return { name: 'f.xlsx', arrayBuffer: async () => buf } as unknown as File
}
const file = () => book([
  ['RY 02.12.26', plan('Rayong - Grouping to Dealer ( 1 Units / 1 Groups) Date 2 December 2026', 'LGXCE4CB8TG047343')],
  ['RY2 02.12.26', plan('RAYONG #2(72Rai) - Grouping to Dealer ( 1 Units / 1 Groups) Date 2 December 2026', 'LGXCE4CC5T2265357')],
  ['NYB 02.12.26', plan('NYB2 - Grouping to Dealer ( 1 Units / 1 Groups) Date 2 December 2026', 'LGXCE4CB1TG039911')],
])

describe('ยาร์ด Rayong 2 แห่ง อ่าน sheet ของตัวเอง', () => {
  it('RAYONG #2 (72 Rai) อ่าน sheet "RY2" · Rayong yard อ่าน sheet "RY" ไม่ปนกัน', async () => {
    for (const name of ['RAYONG #2(72Rai)', 'RAYONG 2 (72 Rai)']) {
      const r2 = await parseGroupingWorkbook(file(), name)
      expect(r2.sheetName).toBe('RY2 02.12.26')
      expect(r2.rows.map((x) => x.vin)).toEqual(['LGXCE4CC5T2265357'])
    }
    const r1 = await parseGroupingWorkbook(file(), 'Rayong yard')
    expect(r1.sheetName).toBe('RY 02.12.26')
    expect(r1.rows.map((x) => x.vin)).toEqual(['LGXCE4CB8TG047343'])
  })
  it('ชื่อ sheet ที่ไม่มีเลข 0 นำหน้าวันที่ ("RY 2.12.26") ยังเป็นของ Rayong yard ไม่ใช่ Rayong #2', async () => {
    const f = book([['RY 2.12.26', plan('Rayong - Grouping to Dealer Date 2 December 2026', 'LGXCE4CB8TG047343')]])
    await expect(parseGroupingWorkbook(f, 'RAYONG #2(72Rai)')).rejects.toThrow(/ไม่พบ sheet/)
    expect((await parseGroupingWorkbook(f, 'Rayong yard')).sheetName).toBe('RY 2.12.26')
    expect(siteGroupingConfig('RAYONG #2(72Rai)').sheetKeys).toEqual(['ry2', 'rayong2'])
  })
})
