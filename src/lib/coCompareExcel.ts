/** Damages → เทียบไฟล์ Co → Export Excel: a summary sheet + one sheet per tab (07/12). */
import { coDay, diffKind, fileHasStaleOpenRow, statusText, systemOrigin, type CoCompareResult, type Wound } from './coCompare'
import { downloadBlob } from './defectReport'

const day = coDay
const repairDay = (w: Wound) => (w.current.repairDate ? day(w.current.repairDate) : '')

export async function exportCoCompareExcel(r: CoCompareResult, meta: { fileName: string; yard: string; includeGone: boolean; after: boolean }): Promise<void> {
  const XJS: any = await import('exceljs')
  const ExcelJS = XJS.default ?? XJS
  const wb = new ExcelJS.Workbook()
  wb.creator = 'SJWD Yard Control'

  const sheet = (name: string, headers: { h: string; w: number }[], rows: (string | number)[][], tab: string) => {
    const ws = wb.addWorksheet(name, { properties: { tabColor: { argb: tab } }, views: [{ state: 'frozen', ySplit: 1 }] })
    ws.columns = headers.map((c) => ({ header: c.h, width: c.w }))
    const head = ws.getRow(1)
    head.font = { bold: true }
    head.alignment = { vertical: 'middle' }
    head.height = 20
    head.eachCell((c: any) => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD9D9D9' } } })
    for (const r of rows) ws.addRow(r)
    if (rows.length) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: headers.length } }
    return ws
  }

  const sum = wb.addWorksheet('สรุป')
  sum.columns = [{ width: 34 }, { width: 46 }]
  const lines: [string, string | number][] = [
    ['ไฟล์ Co', meta.fileName],
    ['ยาร์ด', meta.yard],
    ['เทียบเมื่อ', new Date().toLocaleString('en-GB')],
    ['ช่วง', meta.after ? 'หลังนำเข้าไฟล์' : 'ก่อนนำเข้าไฟล์'],
    ['รถที่เทียบ (คัน)', r.cars],
    ['รถที่ออกแล้ว', meta.includeGone ? `${r.goneCars} คัน (รวมในการเทียบ)` : `${r.goneCars} คัน (ไม่นับ)`],
    ['รถในไฟล์ที่ไม่อยู่ยาร์ดนี้ (ไม่นับ)', r.otherYardCars],
    ['แผลที่ตรงกัน', r.same],
    ['มีในระบบ ไม่มีในไฟล์', r.onlySystem.length],
    ['มีในไฟล์ ไม่มีในระบบ', r.onlyFile.length],
    ['Status ไม่ตรง', r.statusDiff.length],
  ]
  for (const l of lines) sum.addRow(l)
  sum.getColumn(1).font = { bold: true }

  sheet('มีในระบบ ไม่มีในไฟล์', [
    { h: 'No', w: 6 }, { h: 'Vin', w: 21 }, { h: 'Model', w: 14 }, { h: 'Position', w: 26 }, { h: 'Defect', w: 26 },
    { h: 'Category NG', w: 12 }, { h: 'Date', w: 11 }, { h: 'Status Repair', w: 15 }, { h: 'Repair Date', w: 11 }, { h: 'ที่มา', w: 24 },
  ], r.onlySystem.map((w, i) => [i + 1, w.vin, w.model, w.position, w.defect, w.current.categoryNG ?? '', day(w.current.at), statusText(w.current), repairDay(w), systemOrigin(w.current)]), 'FF2563EB')

  sheet('มีในไฟล์ ไม่มีในระบบ', [
    { h: 'No', w: 6 }, { h: 'Vin', w: 21 }, { h: 'Model', w: 14 }, { h: 'Position', w: 26 }, { h: 'Defect', w: 26 },
    { h: 'Category NG', w: 12 }, { h: 'Category (Repair)', w: 16 }, { h: 'Incharge', w: 10 }, { h: 'Date', w: 11 },
    { h: 'Status Repair', w: 15 }, { h: 'Repair Date', w: 11 }, { h: 'ชีท', w: 14 },
  ], r.onlyFile.map((w, i) => [i + 1, w.vin, w.model, w.position, w.defect, w.current.categoryNG ?? '', w.current.categoryRepair ?? '', w.current.incharge ?? '',
    day(w.current.at), statusText(w.current), repairDay(w), w.current.by]), 'FFD97706')

  sheet('Status ไม่ตรง', [
    { h: 'No', w: 6 }, { h: 'Vin', w: 21 }, { h: 'Model', w: 14 }, { h: 'Position', w: 26 }, { h: 'Defect', w: 26 },
    { h: 'Status ระบบ', w: 15 }, { h: 'Repair Date ระบบ', w: 15 }, { h: 'Status ไฟล์ Co', w: 15 }, { h: 'Repair Date ไฟล์ Co', w: 17 },
    { h: 'ต่างกันแบบไหน', w: 28 }, { h: 'ที่มา (ระบบ)', w: 24 }, { h: 'หมายเหตุ', w: 40 },
  ], r.statusDiff.map((d, i) => [i + 1, d.vin, d.model, d.file.position, d.file.defect, statusText(d.system.current), repairDay(d.system),
    statusText(d.file.current), repairDay(d.file), diffKind(d), systemOrigin(d.system.current),
    fileHasStaleOpenRow(d) ? `ไฟล์ลงแผลนี้ ${d.file.records.length} แถว แถวเก่ายังเป็น Waiting Repair` : '']), 'FFDC2626')

  const buf = await wb.xlsx.writeBuffer()
  const stamp = new Date().toLocaleDateString('en-GB').replace(/\//g, '.')
  // an English name: a Thai download name was dropped to "download" in our browser test
  const yard = meta.yard.replace(/[^\w .#()-]+/g, '').trim()
  downloadBlob(buf, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', `Defect Compare System vs Co ${yard} ${stamp}${meta.after ? ' after import' : ''}.xlsx`)
}
