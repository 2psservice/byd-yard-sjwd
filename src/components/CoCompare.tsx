import { useMemo, useRef, useState, type CSSProperties } from 'react'
import { ChevronLeft, ChevronRight, FileSpreadsheet, Search, Upload } from 'lucide-react'
import { useYard } from '../store/useYard'
import { useTracking } from '../store/useTracking'
import { parseTrackingWorkbook, type ParseResult } from '../lib/excelTracking'
import { coDay, compareCoFile, diffKind, fileHasStaleOpenRow, statusClass, statusText, systemOrigin, type StatusClass, type Wound } from '../lib/coCompare'
import { exportCoCompareExcel } from '../lib/coCompareExcel'
import { useCarDetail } from './CarDetailLink'
import type { Unit } from '../types'

/**
 * Damages → เทียบไฟล์ Co (07/12): the admin picks the Co-Inspection file and sees, for this yard,
 * which wounds the system and the file disagree on. Read-only — nothing is written anywhere.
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

export function CoCompare({ units, hidden }: { units: Unit[]; hidden?: boolean }) {
  const yardName = useYard((s) => s.sites.find((x) => x.id === s.currentSite)?.name ?? '')
  const trackRows = useTracking((s) => s.rows)
  const inputRef = useRef<HTMLInputElement>(null)
  const [fileName, setFileName] = useState('')
  const [parsed, setParsed] = useState<ParseResult | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [includeGone, setIncludeGone] = useState(false)
  const [tab, setTab] = useState<Tab>('statusDiff')
  const [q, setQ] = useState('')
  const [page, setPage] = useState(1)
  const [exporting, setExporting] = useState(false)
  const car = useCarDetail()

  const pick = async (f: File | undefined) => {
    if (!f) return
    setBusy(true); setError('')
    try {
      const res = await parseTrackingWorkbook(f)
      if (!res.defects.length) throw new Error('ไม่พบชีต Defect-Yard / Defect-Factory ในไฟล์นี้')
      setParsed(res); setFileName(f.name); setPage(1)
    } catch (e: any) {
      setError(e?.message || 'อ่านไฟล์ไม่สำเร็จ')
    } finally { setBusy(false); if (inputRef.current) inputRef.current.value = '' }
  }

  const result = useMemo(() => {
    if (!parsed) return null
    return compareCoFile({
      units, fileDefects: parsed.defects, trackRows, includeGone,
      fileGoneVins: new Set((parsed.gateOutRows ?? []).map((r) => r.vin)),
    })
  }, [parsed, units, trackRows, includeGone])

  const list = useMemo(() => {
    if (!result) return [] as unknown[]
    const qq = q.trim().toUpperCase()
    const all: { vin: string }[] = result[tab]
    return qq ? all.filter((x) => x.vin.includes(qq)) : all
  }, [result, tab, q])
  const pages = Math.max(1, Math.ceil(list.length / PAGE))
  const rows = list.slice((page - 1) * PAGE, page * PAGE)

  const doExport = async () => {
    if (!result) return
    setExporting(true)
    try { await exportCoCompareExcel(result, { fileName, yard: yardName, includeGone }) } finally { setExporting(false) }
  }

  const sheetInfo = parsed?.defectSheets.map((s) => `${s.sheet} ${s.rows.toLocaleString()} แถว`).join(' · ')
  const th = (h: string) => <th key={h} className="text-left px-4 py-2.5 text-[11.5px] font-bold whitespace-nowrap" style={{ color: 'var(--muted)' }}>{h}</th>

  return (
    <div hidden={hidden}>
      {/* file + options */}
      <div className="panel p-4 mb-4 flex flex-wrap items-center gap-3">
        <input ref={inputRef} type="file" accept=".xlsx,.xls" className="hidden" onChange={(e) => pick(e.target.files?.[0])} />
        <button className="btn btn-primary" disabled={busy} onClick={() => inputRef.current?.click()}>
          <Upload size={15} /> {busy ? 'กำลังอ่านไฟล์…' : parsed ? 'เปลี่ยนไฟล์ Co' : 'เลือกไฟล์ Co'}
        </button>
        <div className="min-w-0 flex-1">
          {parsed ? (
            <>
              <div className="text-[13px] font-semibold truncate">{fileName}</div>
              <div className="text-[11.5px]" style={{ color: 'var(--muted)' }}>{sheetInfo}</div>
            </>
          ) : (
            <div className="text-[12.5px]" style={{ color: 'var(--muted)' }}>
              เลือกไฟล์ Defect list Co-inspection แล้วระบบจะเทียบแผลของรถยาร์ด <b>{yardName || '—'}</b> กับไฟล์ทีละคัน ไม่มีการแก้ข้อมูลในระบบ
            </div>
          )}
          {error && <div className="text-[12px] mt-1" style={{ color: '#dc2626' }}>{error}</div>}
        </div>
        <label className="flex items-center gap-1.5 text-[12.5px] cursor-pointer select-none" style={{ color: 'var(--muted)' }}>
          <input type="checkbox" checked={includeGone} onChange={(e) => { setIncludeGone(e.target.checked); setPage(1) }} /> รวมรถที่ Gate out แล้ว
        </label>
        <button className="btn btn-ghost" disabled={!result || exporting} onClick={doExport}>
          <FileSpreadsheet size={15} /> {exporting ? 'กำลังสร้างไฟล์…' : 'Export Excel'}
        </button>
      </div>

      {result && (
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

          <div className="panel overflow-hidden">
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
                      <td className="px-4 py-3"><Car w={w} /></td>
                      <td className="px-4 py-3"><WoundText w={w} /></td>
                      <td className="px-4 py-3 whitespace-nowrap tabular" style={{ color: 'var(--muted)' }}>{day(w.current.at)}</td>
                      <td className="px-4 py-3"><StatusPill w={w} /></td>
                      <td className="px-4 py-3 whitespace-nowrap tabular" style={{ color: 'var(--muted)' }}>{day(w.current.repairDate)}</td>
                      <td className="px-4 py-3 whitespace-nowrap text-[12px]">{systemOrigin(w.current)}</td>
                    </tr>
                  ))}
                  {tab === 'onlyFile' && (rows as Wound[]).map((w, i) => (
                    <tr key={`${w.vin}${i}`} className="hover:bg-chip transition-colors" {...car.rowProps(w.vin)}>
                      <td className="px-4 py-3"><Car w={w} /></td>
                      <td className="px-4 py-3"><WoundText w={w} /></td>
                      <td className="px-4 py-3 whitespace-nowrap">{w.current.categoryNG ?? '—'}<div className="text-[11.5px]" style={{ color: 'var(--muted)' }}>{w.current.categoryRepair ?? '—'}</div></td>
                      <td className="px-4 py-3 whitespace-nowrap">{w.current.incharge ?? '—'}</td>
                      <td className="px-4 py-3 whitespace-nowrap tabular" style={{ color: 'var(--muted)' }}>{day(w.current.at)}</td>
                      <td className="px-4 py-3"><StatusPill w={w} /></td>
                      <td className="px-4 py-3 whitespace-nowrap tabular" style={{ color: 'var(--muted)' }}>{day(w.current.repairDate)}</td>
                      <td className="px-4 py-3 whitespace-nowrap text-[12px]">{w.current.by}</td>
                    </tr>
                  ))}
                  {tab === 'statusDiff' && (rows as ReturnType<typeof compareCoFile>['statusDiff']).map((d, i) => (
                    <tr key={`${d.vin}${i}`} className="hover:bg-chip transition-colors" {...car.rowProps(d.vin)}>
                      <td className="px-4 py-3"><Car w={d} /></td>
                      <td className="px-4 py-3"><WoundText w={d.file} /></td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <StatusPill w={d.system} />
                        <div className="text-[11.5px] mt-1" style={{ color: 'var(--muted)' }}>{d.system.current.repairDate ? `ซ่อม ${day(d.system.current.repairDate)} · ` : ''}{systemOrigin(d.system.current)}</div>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <StatusPill w={d.file} />
                        <div className="text-[11.5px] mt-1 tabular" style={{ color: 'var(--muted)' }}>{d.file.current.repairDate ? `ซ่อม ${day(d.file.current.repairDate)}` : '—'}</div>
                      </td>
                      <td className="px-4 py-3 text-[12.5px]">
                        <div className="font-semibold whitespace-nowrap" style={{ color: statusClass(d.system.current) === 'open' ? '#dc2626' : statusClass(d.file.current) === 'open' ? '#d97706' : 'var(--muted)' }}>{diffKind(d)}</div>
                        {fileHasStaleOpenRow(d) && <div className="text-[11.5px] mt-0.5" style={{ color: 'var(--muted)' }}>ไฟล์ลงแผลนี้ {d.file.records.length} แถว แถวเก่ายังเป็น Waiting Repair</div>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex items-center justify-between px-4 py-3 border-t hairline">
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
