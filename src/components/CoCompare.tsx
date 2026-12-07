import { useMemo, useState, type CSSProperties } from 'react'
import { ChevronLeft, ChevronRight, FileSpreadsheet, GitCompare, Search } from 'lucide-react'
import { useYard } from '../store/useYard'
import { useTracking } from '../store/useTracking'
import type { ParseResult } from '../lib/excelTracking'
import { coDay, compareCoFile, diffKind, fileHasStaleOpenRow, statusClass, statusText, systemOrigin, type StatusClass, type Wound } from '../lib/coCompare'
import { exportCoCompareExcel } from '../lib/coCompareExcel'
import { useCarDetail } from './CarDetailLink'
import type { Unit } from '../types'

/**
 * Import → นำเข้า Co Inspection (07/12): once the Co file is read, this yard's cars are compared with it
 * wound by wound — before the import is confirmed, and again after it (what still differs).
 * Read-only — nothing is written anywhere.
 */

const PAGE = 20
type Tab = 'onlySystem' | 'onlyFile' | 'statusDiff'
const TABS: { id: Tab; label: string; color: string }[] = [
  { id: 'onlySystem', label: 'มีในระบบ ไม่มีในไฟล์', color: '#2563eb' },
  { id: 'onlyFile', label: 'มีในไฟล์ ไม่มีในระบบ', color: '#d97706' },
  { id: 'statusDiff', label: 'Status ไม่ตรง', color: '#dc2626' },
]
const STATUS_STYLE: Record<StatusClass, CSSProperties> = {
  open: { background: 'rgba(220,38,38,0.08)', color: '#dc2626', borderColor: 'rgba(220,38,38,0.25)' },
  repaired: { background: 'rgba(22,163,74,0.1)', color: '#16a34a', borderColor: 'rgba(22,163,74,0.25)' },
  acc: { background: 'rgba(13,148,136,0.1)', color: '#0d9488', borderColor: 'rgba(13,148,136,0.25)' },
  other: { background: 'var(--chip)', color: 'var(--muted)', borderColor: 'var(--line-strong)' },
}
const day = (ts?: number) => coDay(ts) || '—'

function StatusPill({ w }: { w: Wound }) {
  return (
    <span className="inline-block px-2 py-0.5 rounded-md text-[11.5px] font-semibold border whitespace-nowrap" style={STATUS_STYLE[statusClass(w.current)]}>
      {statusText(w.current)}
    </span>
  )
}
function Car({ w }: { w: Pick<Wound, 'vin' | 'model'> }) {
  return (
    <>
      <div className="vin text-[12px] font-bold" style={{ color: 'var(--brand)' }}>{w.vin}</div>
      <div className="text-[11.5px]" style={{ color: 'var(--muted)' }}>{w.model}</div>
    </>
  )
}
function WoundText({ w }: { w: Wound }) {
  return (
    <>
      <div className="font-semibold">{w.position}</div>
      <div className="text-[11.5px]" style={{ color: 'var(--muted)' }}>
        {w.defect}{w.records.length > 1 && <span> · ลง {w.records.length} แถว</span>}
      </div>
    </>
  )
}

export function CoCompare({ units, parsed, fileName, after, onClose }: {
  units: Unit[]
  /** the Co file the import page has just read */
  parsed: ParseResult
  fileName: string
  /** false = before the import is confirmed · true = after it (what still differs) */
  after: boolean
  onClose?: () => void
}) {
  const yardName = useYard((s) => s.sites.find((x) => x.id === s.currentSite)?.name ?? '')
  const trackRows = useTracking((s) => s.rows)
  const [includeGone, setIncludeGone] = useState(false)
  const [tab, setTab] = useState<Tab>('statusDiff')
  const [q, setQ] = useState('')
  const [page, setPage] = useState(1)
  const [exporting, setExporting] = useState(false)
  const car = useCarDetail()

  // the yard as it stood when this panel opened (before the import, or right after it). Following every
  // live change re-ran the whole yard on each car another device touched — ~0.3 s of frozen screen each
  // time on a 2,900-car yard. The import page re-opens the panel after the import, so it is fresh then.
  const [snap] = useState(() => ({ units, trackRows }))
  const result = useMemo(() => compareCoFile({
    units: snap.units, fileDefects: parsed.defects, trackRows: snap.trackRows, includeGone,
    fileGoneVins: new Set((parsed.gateOutRows ?? []).map((r) => r.vin)),
  }), [parsed, snap, includeGone])

  const list = useMemo(() => {
    const qq = q.trim().toUpperCase()
    const all: { vin: string }[] = result[tab]
    return qq ? all.filter((x) => x.vin.includes(qq)) : all
  }, [result, tab, q])
  const pages = Math.max(1, Math.ceil(list.length / PAGE))
  const rows = list.slice((page - 1) * PAGE, page * PAGE)

  const doExport = async () => {
    setExporting(true)
    try { await exportCoCompareExcel(result, { fileName, yard: yardName, includeGone, after }) } finally { setExporting(false) }
  }

  const th = (h: string) => <th key={h} className="text-left px-3 py-2 text-[11.5px] font-bold whitespace-nowrap" style={{ color: 'var(--muted)' }}>{h}</th>

  return (
    <div className="mt-3 pt-3 border-t hairline" data-co-compare>
      <div className="flex items-center gap-2 flex-wrap mb-1">
        <GitCompare size={15} style={{ color: '#0891b2' }} />
        <span className="font-semibold text-[13.5px]">เทียบแผลกับระบบ</span>
        <span className="px-2 py-0.5 rounded-md text-[11.5px] font-bold" style={after ? { color: '#16a34a', background: 'rgba(22,163,74,0.1)' } : { color: '#0891b2', background: 'rgba(8,145,178,0.1)' }}>
          {after ? 'หลังนำเข้า · ที่ยังไม่ตรง' : 'ก่อนนำเข้า'}
        </span>
        <label className="flex items-center gap-1.5 text-[12px] cursor-pointer select-none ml-auto" style={{ color: 'var(--muted)' }}>
          <input type="checkbox" checked={includeGone} onChange={(e) => { setIncludeGone(e.target.checked); setPage(1) }} /> รวมรถที่ Gate out แล้ว
        </label>
        <button className="btn btn-ghost" disabled={exporting} onClick={doExport}>
          <FileSpreadsheet size={15} /> {exporting ? 'กำลังสร้างไฟล์…' : 'Export Excel'}
        </button>
        {onClose && <button className="btn" onClick={onClose}>ปิด</button>}
      </div>
      <div className="text-[11.5px] mb-2" style={{ color: 'var(--muted)' }}>
        {after
          ? <>{fileName} · แผลที่บันทึกในระบบเทียบกับไฟล์ หลังนำเข้าแล้ว รายการที่เหลือคือที่ต้องตามแก้ (ในไฟล์ หรือในระบบ)</>
          : <>ถ้ากดยืนยัน แผลที่มาจากไฟล์ Co จะอัปเดตตามไฟล์ และแผลที่บันทึกในแอปจะปิดตามไฟล์ถ้าไฟล์ปิดแล้ว · ตารางนี้ไม่แก้ข้อมูลในระบบ</>}
      </div>

      {(
        <>
          <div className="text-[12.5px] mb-3" style={{ color: 'var(--muted)' }}>
            เทียบรถ <b style={{ color: 'var(--ink)' }}>{result.cars.toLocaleString()}</b> คันในยาร์ด {yardName} · แผลตรงกัน {result.same.toLocaleString()}
            {!includeGone && result.goneCars > 0 && <> · ไม่นับรถที่ออกแล้ว {result.goneCars.toLocaleString()} คัน</>}
            {result.otherYardCars > 0 && <> · ไม่นับรถในไฟล์ที่ไม่อยู่ยาร์ดนี้ {result.otherYardCars.toLocaleString()} คัน</>}
          </div>

          {/* the 3 tabs */}
          <div className="flex items-stretch gap-1 border-b hairline mb-3">
            {TABS.map((t) => {
              const n = result[t.id].length
              const on = tab === t.id
              return (
                <button key={t.id} onClick={() => { setTab(t.id); setPage(1) }}
                  className="flex items-center gap-2 px-3 py-2 text-[13px] font-medium relative transition"
                  style={{ color: on ? t.color : 'var(--muted)' }}>
                  {t.label}
                  <span className="px-1.5 rounded-md text-[11.5px] font-bold tabular" style={{ background: n ? `${t.color}18` : 'var(--chip)', color: n ? t.color : 'var(--faint)' }}>{n.toLocaleString()}</span>
                  {on && <span className="absolute left-2 right-2 -bottom-px h-[2px] rounded-full" style={{ background: t.color }} />}
                </button>
              )
            })}
            <div className="relative ml-auto self-center w-56">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--muted)' }} />
              <input className="input w-full text-[13px]" style={{ paddingLeft: 32 }} placeholder="ค้นหา VIN" value={q} onChange={(e) => { setQ(e.target.value); setPage(1) }} />
            </div>
          </div>

          <div className="rounded-xl border hairline overflow-hidden">
            <div className="overflow-x-auto allow-select">
              <table className="w-full text-[13px]">
                <thead>
                  <tr className="border-b hairline" style={{ background: 'var(--chip)' }}>
                    {tab === 'onlySystem' && ['Vehicle', 'Position / Defect', 'Date', 'Status Repair', 'Repair Date', 'ที่มา'].map(th)}
                    {tab === 'onlyFile' && ['Vehicle', 'Position / Defect', 'Cat NG / Repair', 'Incharge', 'Date', 'Status Repair', 'Repair Date', 'ชีท'].map(th)}
                    {tab === 'statusDiff' && ['Vehicle', 'Position / Defect', 'ในระบบ', 'ในไฟล์ Co', 'ต่างกันแบบไหน'].map(th)}
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {rows.length === 0 && (
                    <tr><td colSpan={8} className="text-center py-12" style={{ color: 'var(--faint)' }}>{q ? 'ไม่พบ VIN นี้ในแท็บนี้' : 'ไม่มีรายการ ตรงกันทั้งหมด'}</td></tr>
                  )}
                  {tab === 'onlySystem' && (rows as Wound[]).map((w, i) => (
                    <tr key={`${w.vin}${i}`} className="hover:bg-chip transition-colors" {...car.rowProps(w.vin)}>
                      <td className="px-3 py-2.5"><Car w={w} /></td>
                      <td className="px-3 py-2.5"><WoundText w={w} /></td>
                      <td className="px-3 py-2.5 whitespace-nowrap tabular" style={{ color: 'var(--muted)' }}>{day(w.current.at)}</td>
                      <td className="px-3 py-2.5"><StatusPill w={w} /></td>
                      <td className="px-3 py-2.5 whitespace-nowrap tabular" style={{ color: 'var(--muted)' }}>{day(w.current.repairDate)}</td>
                      <td className="px-3 py-2.5 whitespace-nowrap text-[12px]">{systemOrigin(w.current)}</td>
                    </tr>
                  ))}
                  {tab === 'onlyFile' && (rows as Wound[]).map((w, i) => (
                    <tr key={`${w.vin}${i}`} className="hover:bg-chip transition-colors" {...car.rowProps(w.vin)}>
                      <td className="px-3 py-2.5"><Car w={w} /></td>
                      <td className="px-3 py-2.5"><WoundText w={w} /></td>
                      <td className="px-3 py-2.5 whitespace-nowrap">{w.current.categoryNG ?? '—'}<div className="text-[11.5px]" style={{ color: 'var(--muted)' }}>{w.current.categoryRepair ?? '—'}</div></td>
                      <td className="px-3 py-2.5 whitespace-nowrap">{w.current.incharge ?? '—'}</td>
                      <td className="px-3 py-2.5 whitespace-nowrap tabular" style={{ color: 'var(--muted)' }}>{day(w.current.at)}</td>
                      <td className="px-3 py-2.5"><StatusPill w={w} /></td>
                      <td className="px-3 py-2.5 whitespace-nowrap tabular" style={{ color: 'var(--muted)' }}>{day(w.current.repairDate)}</td>
                      <td className="px-3 py-2.5 whitespace-nowrap text-[12px]">{w.current.by}</td>
                    </tr>
                  ))}
                  {tab === 'statusDiff' && (rows as ReturnType<typeof compareCoFile>['statusDiff']).map((d, i) => (
                    <tr key={`${d.vin}${i}`} className="hover:bg-chip transition-colors" {...car.rowProps(d.vin)}>
                      <td className="px-3 py-2.5"><Car w={d} /></td>
                      <td className="px-3 py-2.5"><WoundText w={d.file} /></td>
                      <td className="px-3 py-2.5">
                        <StatusPill w={d.system} />
                        <div className="text-[11.5px] mt-1" style={{ color: 'var(--muted)' }}>{d.system.current.repairDate ? `ซ่อม ${day(d.system.current.repairDate)} · ` : ''}{systemOrigin(d.system.current)}</div>
                      </td>
                      <td className="px-3 py-2.5">
                        <StatusPill w={d.file} />
                        <div className="text-[11.5px] mt-1 tabular" style={{ color: 'var(--muted)' }}>{d.file.current.repairDate ? `ซ่อม ${day(d.file.current.repairDate)}` : '—'}</div>
                      </td>
                      <td className="px-3 py-2.5 text-[12.5px]">
                        <div className="font-semibold" style={{ minWidth: 150, color: statusClass(d.system.current) === 'open' ? '#dc2626' : statusClass(d.file.current) === 'open' ? '#d97706' : 'var(--muted)' }}>{diffKind(d)}</div>
                        {fileHasStaleOpenRow(d) && <div className="text-[11.5px] mt-0.5" style={{ color: 'var(--muted)' }}>ไฟล์ลงแผลนี้ {d.file.records.length} แถว แถวเก่ายังเป็น Waiting Repair</div>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex items-center justify-between px-3 py-2.5 border-t hairline">
              <div className="text-[12px]" style={{ color: 'var(--muted)' }}>{list.length.toLocaleString()} รายการ · คลิกแถวเพื่อเปิดข้อมูลรถ</div>
              <div className="flex items-center gap-2">
                <button className="btn p-1.5" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}><ChevronLeft size={14} /></button>
                <span className="text-[12.5px] font-semibold px-1">{page} / {pages}</span>
                <button className="btn p-1.5" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}><ChevronRight size={14} /></button>
              </div>
            </div>
          </div>
        </>
      )}
      {car.popup}
    </div>
  )
}
