import { useEffect, useMemo, useState } from 'react'
import { Car, FileSpreadsheet } from 'lucide-react'
import { useYard } from '../store/useYard'
import { useTrackingRows } from '../store/useTracking'
import { allSelfDrives, awaitingArrival, type SelfDrive } from '../lib/selfDrive'
import { downloadBlob } from '../lib/defectReport'
import { rowInSite } from '../lib/siteScope'
import * as db from '../lib/db'
import { mergeHistory, useSiteHistoryRows } from '../lib/useSiteHistory'
import { useCarDetail } from './CarDetailLink'
import type { TrackRow } from '../lib/excelTracking'

/**
 * Report → Self drive (09/12): every car driven by a person into or out of this yard — who drove, from
 * where to where, when it left and arrived, mileage and battery at both ends, km driven, both dashboard photos.
 */
const fmt = (ms?: number) => (ms ? new Date(ms).toLocaleString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '')
const norm = (s?: string) => (s ?? '').trim().toLowerCase().replace(/\s+/g, ' ')

interface Line { row: TrackRow; d: SelfDrive }

export function SelfDriveReport() {
  const rows = useTrackingRows()
  const sites = useYard((s) => s.sites)
  const currentSite = useYard((s) => s.currentSite)
  const here = sites.find((s) => s.id === currentSite)
  const [lightbox, setLightbox] = useState<string | null>(null)
  const car = useCarDetail()

  // yard_cars: เครื่องถือเฉพาะรถของยาร์ดนี้ — (1) รถที่ขับออกไปเกิน 48 ชม. อ่านระเบียนปิดของยาร์ดนี้ย้อนหลัง 90 วัน
  // (2) เวลาถึง/ไมล์ถึงอยู่ในระเบียนของยาร์ดปลายทาง → รถที่ขับออกจากที่นี่แต่ยังไม่มีเวลาถึง ถามระเบียนปัจจุบันจากคลาวด์
  const yardMode = db.getCarsMode() === 'yard_cars'
  const hist = useSiteHistoryRows(currentSite, yardMode ? Date.now() - 90 * 86_400_000 : null)
  const base = useMemo(() => mergeHistory(rows, hist.rows), [rows, hist.rows])
  const [remote, setRemote] = useState<Map<string, TrackRow>>(new Map())
  // รายการ VIN เป็นข้อความ — แถวเปลี่ยน (realtime) แต่ชุดรถเดิม = ไม่ถามคลาวด์ซ้ำ
  const awaitingKey = useMemo(() => {
    if (!yardMode || !here) return ''
    const names = new Set([here.name, here.code].filter(Boolean).map((x) => norm(x)))
    return base.filter((r) => allSelfDrives(r.cells).some((d) => names.has(norm(d.from)) && !d.inAt)).map((r) => r.vin).sort().join(',')
  }, [yardMode, here, base])
  useEffect(() => {
    if (!awaitingKey) return
    let live = true
    db.fetchTrackingRowsByVins(awaitingKey.split(',').slice(0, 1000))
      .then((got) => { if (live) setRemote(new Map(got.filter((r) => !r.deletedAt).map((r) => [r.vin, r]))) })
      .catch(() => {})
    return () => { live = false }
  }, [awaitingKey])

  const lines = useMemo<Line[]>(() => {
    const names = new Set([here?.name, here?.code].filter(Boolean).map((x) => norm(x)))
    const out: Line[] = []
    for (const row0 of base) {
      const row = remote.get(row0.vin) ?? row0
      // every drive of the car (its log + the current one), not only the latest — each judged by its own
      // from / to: a drive belongs to this yard's report when it left from here or came here
      const all = allSelfDrives(row.cells)
      if (!all.length) continue
      const mineNow = !!currentSite && rowInSite(row, currentSite, sites)
      all.forEach((d, i) => {
        if (currentSite && !names.has(norm(d.from)) && !names.has(norm(d.to)) && !(i === 0 && mineNow)) return
        out.push({ row, d })
      })
    }
    return out.sort((a, b) => (b.d.inAt ?? b.d.outAt ?? 0) - (a.d.inAt ?? a.d.outAt ?? 0))
  }, [base, remote, sites, currentSite, here])

  /** arrived · still on the road · or started and never recorded as arrived (cancelled / received another way) */
  const stateOf = (l: Line) => (l.d.inAt ? 'ถึงแล้ว' : awaitingArrival(l.row.cells) ? 'กำลังเดินทาง' : 'ไม่ได้บันทึกถึง')
  const onRoad = lines.filter((l) => stateOf(l) === 'กำลังเดินทาง').length

  const doExport = async () => {
    const XJS: any = await import('exceljs')
    const ExcelJS = XJS.default ?? XJS
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('Self drive', { views: [{ state: 'frozen', ySplit: 1 }] })
    const H = ['No', 'Vin', 'Model', 'Color', 'จาก', 'ไป', 'คนขับ', 'ออก', 'ถึง', 'ไมล์ออก', 'ไมล์ถึง', 'วิ่ง (km)', 'SOC ออก', 'SOC ถึง', 'แบตใช้ (%)', 'สถานะ']
    ws.columns = H.map((h) => ({ header: h, width: h === 'Vin' ? 21 : h === 'Model' ? 24 : 13 }))
    ws.getRow(1).font = { bold: true }
    lines.forEach((l, i) => { const { row, d } = l; ws.addRow([
      i + 1, row.vin, row.cells['Model name'] || row.cells['Model'] || '', row.cells['Color'] || '', d.from, d.to, d.driver,
      fmt(d.outAt), fmt(d.inAt), d.outKm ?? '', d.inKm ?? '', d.driven ?? '', d.outSoc ?? '', d.inSoc ?? '', d.socUsed ?? '',
      stateOf(l),
    ]) })
    const buf = await wb.xlsx.writeBuffer()
    downloadBlob(buf, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', `Self drive ${(here?.code || here?.name || '').replace(/[^\w .#()-]+/g, '')} ${new Date().toLocaleDateString('en-GB').replace(/\//g, '.')}.xlsx`)
  }

  const Thumb = ({ src }: { src?: string }) => src
    ? <img src={src} alt="หน้าปัด" onClick={(e) => { e.stopPropagation(); setLightbox(src) }} className="rounded-md object-cover cursor-zoom-in" style={{ width: 56, height: 42, border: '1px solid var(--line)' }} />
    : <span style={{ color: 'var(--faint)' }}>—</span>
  const th = 'text-left px-3 py-2 text-[11.5px] font-bold whitespace-nowrap'
  const td = 'px-3 py-2 whitespace-nowrap'

  return (
    <div className="panel overflow-hidden" data-self-drive-report>
      <div className="px-4 py-2 border-b hairline flex items-center gap-2 text-[12.5px] font-bold flex-wrap" style={{ background: 'var(--chip)' }}>
        <Car size={14} style={{ color: '#7c3aed' }} /> Self drive · ขับเองเข้า/ออกยาร์ดนี้
        <span className="badge" style={{ background: 'rgba(124,58,237,0.12)', color: '#7c3aed' }}>{lines.length} คัน</span>
        {onRoad > 0 && <span className="badge" style={{ background: 'rgba(217,119,6,0.12)', color: '#b45309' }}>กำลังเดินทาง {onRoad}</span>}
        <button className="btn btn-ghost ml-auto px-2.5 py-1 text-[12px]" disabled={!lines.length} onClick={doExport}><FileSpreadsheet size={14} /> Export Excel</button>
      </div>
      <div className="overflow-x-auto allow-select">
        <table className="w-full text-[12.5px]">
          <thead>
            <tr className="border-b hairline">
              {['Vehicle', 'จาก → ไป', 'คนขับ', 'ออก', 'ถึง', 'เลขไมล์', 'แบต', 'หน้าปัด ออก / ถึง', 'สถานะ'].map((h) => <th key={h} className={th} style={{ color: 'var(--muted)' }}>{h}</th>)}
            </tr>
          </thead>
          <tbody className="divide-y">
            {lines.length === 0 && <tr><td colSpan={9} className="text-center py-10" style={{ color: 'var(--faint)' }}>ยังไม่มีรถ Self drive</td></tr>}
            {lines.map((l) => { const { row, d } = l; const st = stateOf(l); return (
              <tr key={`${row.vin}|${d.outAt ?? ''}|${d.inAt ?? ''}`} className="hover:bg-chip" {...car.rowProps(row.vin)}>
                <td className={td}>
                  <div className="vin font-bold text-[12px]" style={{ color: 'var(--brand)' }}>{row.vin}</div>
                  <div className="text-[11.5px]" style={{ color: 'var(--muted)' }}>{row.cells['Model name'] || row.cells['Model'] || '—'} · {row.cells['Color'] || '—'}</div>
                </td>
                <td className={td}><b>{d.from || '—'}</b> → <b>{d.to || '—'}</b></td>
                <td className={td}>{d.driver || '—'}</td>
                <td className={`${td} tabular`}>{fmt(d.outAt) || '—'}</td>
                <td className={`${td} tabular`}>{fmt(d.inAt) || '—'}</td>
                <td className={`${td} tabular`}>
                  {d.outKm ?? '—'} → {d.inKm ?? '—'}
                  {d.driven != null && <div className="font-bold" style={{ color: d.driven < 0 ? '#dc2626' : '#7c3aed' }}>วิ่ง {d.driven} km</div>}
                </td>
                <td className={`${td} tabular`}>
                  {d.outSoc ?? '—'}% → {d.inSoc ?? '—'}%
                  {d.socUsed != null && <div style={{ color: 'var(--muted)' }}>ใช้ {d.socUsed}%</div>}
                </td>
                <td className={td}><span className="flex gap-1.5"><Thumb src={d.outPhoto} /><Thumb src={d.inPhoto} /></span></td>
                <td className={td}>
                  <span className="badge font-bold" style={st === 'ถึงแล้ว' ? { background: 'rgba(22,163,74,0.12)', color: '#16a34a' } : st === 'กำลังเดินทาง' ? { background: 'rgba(217,119,6,0.12)', color: '#b45309' } : { background: 'var(--chip)', color: 'var(--muted)' }}>
                    {st}
                  </span>
                </td>
              </tr>
            ) })}
          </tbody>
        </table>
      </div>
      {lightbox && (
        <div className="fixed inset-0 z-[200] flex items-center justify-center p-4" style={{ background: 'rgba(0,0,0,0.8)' }} onClick={() => setLightbox(null)}>
          <img src={lightbox} alt="" className="max-w-full max-h-full rounded-xl" />
        </div>
      )}
      {car.popup}
    </div>
  )
}
