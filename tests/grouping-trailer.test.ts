import { describe, expect, it } from 'vitest'
import * as XLSX from 'xlsx'
import { parseGroupingWorkbook } from '../src/lib/groupingImport'
import { buildFindCarHtml, buildGroupingHtml, type GroupPrintRow } from '../src/lib/groupingPrint'

/** 18/12 admin: "เพิ่ม คอลั่ม Trailer Name ทั้งใบหารถและใบ Grouping" — made-up VINs */
const V = (n: number) => `TESTTR0000000${String(n).padStart(4, '0')}`

async function fileOf(aoa: unknown[][], merges: XLSX.Range[]): Promise<File> {
  const ws = XLSX.utils.aoa_to_sheet(aoa)
  ws['!merges'] = merges
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, 'SOI 5 18.12.26')
  const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer
  return new File([buf], 'plan.xlsx')
}

describe('Trailer Name', () => {
  it('a merged Trailer Name cell reaches every car of its group · a file without the column reads empty', async () => {
    const head = ['No', 'Vin', 'Model name', 'Model', 'Color', 'Delivery Location', 'Grouping Number', 'Grouping (Unit)', 'Location', 'Lane load', 'วันที่ในการเข้ารับ', 'หมายเหตุ', 'Trailer Name']
    const aoa = [
      ['SOI 5 - Grouping to Dealer ( 4 Units / 2 Groups) Date 18 December 2026'],
      head,
      [1, V(1), 'BYD SEAL 5 DM-i STD', 'SEAL 5', 'BLACK', 'Dealer A', 'SJWD261212-052', 2, 'Soi 5', '', '18-Dec-26', 'HOLD', 'Slide on - 2PS KEAW'],
      [2, V(2), 'BYD SEAL 5 DM-i STD', 'SEAL 5', 'BLACK', 'Dealer A', '', '', 'Soi 5', '', '', '', ''],
      [3, V(3), 'BYD DOLPHIN', 'DOLPHIN', 'GREY', 'Dealer B', 'SJWD261216-088', 2, 'Soi 5', '', '18-Dec-26', '', 'Slide on - 24Carfix'],
      [4, V(4), 'BYD DOLPHIN', 'DOLPHIN', 'GREY', 'Dealer B', '', '', 'Soi 5', '', '', '', ''],
    ]
    const res = await parseGroupingWorkbook(await fileOf(aoa, [{ s: { r: 2, c: 12 }, e: { r: 3, c: 12 } }, { s: { r: 4, c: 12 }, e: { r: 5, c: 12 } }]), 'SOI 5')
    expect(res.rows.map((r) => r.trailerName)).toEqual(['Slide on - 2PS KEAW', 'Slide on - 2PS KEAW', 'Slide on - 24Carfix', 'Slide on - 24Carfix'])
    const plain = await parseGroupingWorkbook(await fileOf(aoa.map((r) => r.slice(0, 12)), []), 'SOI 5')
    expect(plain.rows.every((r) => r.trailerName === '')).toBe(true)
  })

  it('one truck merged over two neighbouring groups reaches the cars of both', async () => {
    const head = ['No', 'Vin', 'Model', 'Color', 'Delivery Location', 'Grouping Number', 'หมายเหตุ', 'Trailer Name']
    const aoa = [
      ['SOI 5 - Grouping to Dealer ( 3 Units / 2 Groups) Date 18 December 2026'],
      head,
      [1, V(1), 'DOLPHIN', 'GREY', 'Dealer B', 'G1', '', 'Slide on - 24Carfix'],
      [2, V(2), 'DOLPHIN', 'GREY', 'Dealer B', '', '', ''],
      [3, V(3), 'DOLPHIN', 'GREY', 'Dealer C', 'G2', '', ''],
    ]
    const res = await parseGroupingWorkbook(await fileOf(aoa, [{ s: { r: 2, c: 7 }, e: { r: 4, c: 7 } }]), 'SOI 5')
    expect(res.rows.map((r) => r.trailerName)).toEqual(['Slide on - 24Carfix', 'Slide on - 24Carfix', 'Slide on - 24Carfix'])
  })

  it('both printouts carry the column: ใบ Grouping once per group, ใบหารถ on every car', () => {
    const row = (n: number, g: string, t: string): GroupPrintRow => ({ no: n, vin: V(n), modelName: 'BYD DOLPHIN', model: 'DOLPHIN', color: 'GREY',
      deliveryLocation: 'Dealer B', grouping: g, groupUnit: 2, yardLocation: `A0${n}`, laneLoad: 'O1', receiveDate: '', remark: '', trailerName: t })
    const rows = [row(1, 'G1', 'Slide on - 2PS KEAW'), row(2, 'G1', 'Slide on - 2PS KEAW'), row(3, 'G2', 'Slide on - 24Carfix')]
    const meta = { siteLabel: 'SOI 5', date: '18 December 2026', totalUnits: 3, groupCount: 2 }
    const g = buildGroupingHtml(rows, meta)
    expect(g).toContain('<th>Trailer Name</th>')
    expect(g.match(/Slide on - 2PS KEAW/g)).toHaveLength(1) // merged down the group
    const f = buildFindCarHtml(rows, meta)
    expect(f).toContain('<th>Trailer Name</th>')
    expect(f.match(/Slide on - 2PS KEAW/g)).toHaveLength(2)
  })
})
