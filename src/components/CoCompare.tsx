import { useMemo, useRef, useState, type CSSProperties } from 'react'
import { CheckCheck, ChevronLeft, ChevronRight, FileSpreadsheet, Plus, Search, Upload } from 'lucide-react'
import { useYard } from '../store/useYard'
import { useTracking } from '../store/useTracking'
import { parseTrackingWorkbook } from '../lib/excelTracking'
import { coFileFrom, useCoFile } from '../store/useCoFile'
import { coDay, compareCoFile, diffKind, fileHasStaleOpenRow, fixesFromFile, fixForDiff, isRefound, statusClass, statusText, systemOrigin, type StatusClass, type StatusDiff, type Wound } from '../lib/coCompare'
import { exportCoCompareExcel } from '../lib/coCompareExcel'
import { useCarDetail } from './CarDetailLink'
import { hasLeftGate } from '../lib/carStatus'
import type { Unit } from '../types'

/**
 * Damages → เทียบไฟล์ Co (07/12): this yard's cars compared wound by wound with a Co-Inspection file —
 * the one last imported on the Import page (what still differs after the import), or one picked here
 * (what differs before importing it). Writes only on the admin's buttons: "แก้ไขระบบให้ตรงไฟล์" (status) and
 * "เพิ่มเข้าระบบ" (a wound only the file has, added as the import would add it).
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

export function CoCompare({ units }: { units: Unit[] }) {
  const yardName = useYard((s) => s.sites.find((x) => x.id === s.currentSite)?.name ?? '')
  const trackRows = useTracking((s) => s.rows)
  const file = useCoFile((s) => s.file)
  const setFile = useCoFile((s) => s.set)
  const inputRef = useRef<HTMLInputElement>(null)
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
      setFile(coFileFrom(res, f.name, 'picked')); setPage(1)
    } catch (e: any) {
      setError(e?.message || 'อ่านไฟล์ไม่สำเร็จ')
    } finally { setBusy(false); if (inputRef.current) inputRef.current.value = '' }
  }

  // The yard as it stood when this tab opened, or when the file changed. Following every live change
  // re-ran the whole yard on each car another device touched — ~0.3 s of frozen screen each time on a
  // 2,900-car yard. Damages mounts this only while the tab is shown, so opening the tab is fresh.
  const [snap, setSnap] = useState(() => ({ units, trackRows, at: file?.at }))
  if (file && snap.at !== file.at) setSnap({ units, trackRows, at: file.at })
  // after "แก้ไขระบบให้ตรงไฟล์" the yard has changed: compare again once the new defects have arrived
  const [refresh, setRefresh] = useState(false)
  if (refresh && units !== snap.units) { setSnap({ units, trackRows, at: snap.at }); setRefresh(false) }
  const result = useMemo(() => (file ? compareCoFile({
    units: snap.units, fileDefects: file.defects, trackRows: snap.trackRows, includeGone, fileGoneVins: new Set(file.goneVins),
  }) : null), [file, snap, includeGone])

  const list = useMemo(() => {
    if (!result) return [] as { vin: string }[]
    const qq = q.trim().toUpperCase()
    const all: { vin: string }[] = result[tab]
    return qq ? all.filter((x) => x.vin.includes(qq)) : all
  }, [result, tab, q])
  const pages = Math.max(1, Math.ceil(list.length / PAGE))
  // the list may shrink under the current page (a row added / fixed)
  if (page > pages) setPage(pages)
  const rows = list.slice((page - 1) * PAGE, page * PAGE)

  const applyFileStatus = useYard((s) => s.applyFileStatus)
  const toast = useYard((s) => s.toast)
  const [applying, setApplying] = useState(false)
  const fixable = useMemo(() => (result ? fixesFromFile(result.statusDiff) : { fixes: [], refound: 0 }), [result])
  const applyFixes = async () => {
    const n = fixable.fixes.length
    if (!n || applying) return
    const ok = window.confirm(
      `แก้สถานะในระบบให้ตรงไฟล์ Co ${n.toLocaleString()} แผล?\n\n` +
      '• เฉพาะแผลที่ระบบยังรอซ่อม แต่ไฟล์ซ่อมแล้ว / Accept → ใช้สถานะและวันที่ซ่อมตามไฟล์\n' +
      '• แผลที่ระบบซ่อมแล้ว แต่ไฟล์ยังรอซ่อม → ไม่แตะ' +
      (fixable.refound ? `\n• ข้าม ${fixable.refound.toLocaleString()} แผลที่ระบบเจอหลังวันที่ซ่อมในไฟล์ (เจอซ้ำ)` : ''),
    )
    if (!ok) return
    setApplying(true)
    try {
      const done = await applyFileStatus(fixable.fixes)
      toast('ok', `แก้สถานะตามไฟล์ Co แล้ว ${done.toLocaleString()} รายการ`)
      setRefresh(true); setPage(1)
    } catch (e: any) {
      toast('err', e?.message || 'แก้ไม่สำเร็จ')
    } finally { setApplying(false) }
  }

  // one row: the admin has looked at it — re-found wounds included, after a confirm that shows both dates
  const applyOne = async (d: StatusDiff) => {
    const fix = fixForDiff(d)
    if (!fix || applying) return
    const found = d.system.records.filter((r) => statusClass(r) === 'open').map((r) => coDay(r.at)).join(', ')
    const fileDay = coDay(d.file.current.repairDate ?? d.file.current.at)
    const ok = window.confirm(
      `${d.vin} · ${d.file.position} / ${d.file.defect}\nเปลี่ยนในระบบเป็น ${statusText(d.file.current)}${d.file.current.repairDate ? ` (ซ่อม ${fileDay})` : ''} ตามไฟล์ Co?` +
      (isRefound(d) ? `\n\nระบบเจอแผลนี้ ${found} หลังวันที่ซ่อมในไฟล์ (${fileDay}) อาจเป็นแผลที่เจอซ้ำ · ตรวจกับรถ/รูปก่อนยืนยัน` : ''),
    )
    if (!ok) return
    setApplying(true)
    try {
      await applyFileStatus([fix])
      toast('ok', `แก้ ${d.vin} ${d.file.position} ตามไฟล์ Co แล้ว`)
      setRefresh(true)
    } catch (e: any) {
      toast('err', e?.message || 'แก้ไม่สำเร็จ')
    } finally { setApplying(false) }
  }

  // "มีในไฟล์ ไม่มีในระบบ" → เพิ่มเข้าระบบ: the file's rows of the wound, as the import adds them
  const addFileWounds = useYard((s) => s.addFileWounds)
  const [adding, setAdding] = useState(false)
  // cars that have left (listed when "รวมรถที่ Gate out แล้ว" is on): the import never writes to them, so neither does this
  const goneVins = useMemo(() => {
    const out = new Set<string>(file?.goneVins ?? [])
    for (const u of snap.units) if (u.status === 'DEPARTED' || (snap.trackRows[u.vin] && hasLeftGate(snap.trackRows[u.vin].cells))) out.add(u.vin)
    return out
  }, [file, snap])
  const addable = useMemo(() => (tab === 'onlyFile' ? (list as Wound[]).filter((w) => !goneVins.has(w.vin)) : []), [tab, list, goneVins])
  const addWounds = async (ws: Wound[], one?: Wound) => {
    if (!ws.length || adding) return
    const rows = ws.reduce((n, w) => n + w.records.length, 0)
    const cars = new Set(ws.map((w) => w.vin)).size
    const ok = window.confirm(one
      ? `${one.vin} · ${one.position} / ${one.defect}\nเพิ่มแผลนี้เข้าระบบตามไฟล์ Co (${statusText(one.current)}${one.current.repairDate ? ` ซ่อม ${day(one.current.repairDate)}` : ''})?`
      : `เพิ่มแผลจากไฟล์ Co เข้าระบบ ${ws.length.toLocaleString()} แผล (${cars.toLocaleString()} คัน${q.trim() ? ` · เฉพาะที่ค้นหา "${q.trim()}"` : ''})?\n\n` +
        '• ลงเป็นแผลจากไฟล์ (Defect-Yard / Defect-Factory) ด้วยสถานะ วันที่ และ Cat ตามไฟล์\n' +
        '• นำเข้าไฟล์นี้ที่หน้า Import ทีหลังก็ไม่ซ้ำ')
    if (!ok) return
    setAdding(true)
    try {
      const n = await addFileWounds(ws.map((w) => ({ vin: w.vin, records: w.records })))
      toast('ok', one ? `เพิ่ม ${one.vin} ${one.position} เข้าระบบแล้ว` : `เพิ่มเข้าระบบแล้ว ${ws.length.toLocaleString()} แผล (${n.toLocaleString()} แถว)`)
      setRefresh(true); if (!one) setPage(1)
    } catch (e: any) {
      toast('err', `เพิ่มเข้าระบบไม่ครบ (${rows.toLocaleString()} แถว) — ${e?.message || 'สัญญาณไม่ดี'} · บางส่วนอาจเข้าแล้ว กดอีกครั้งได้ ไม่ซ้ำ`)
      setRefresh(true)
    } finally { setAdding(false) }
  }

  const after = file?.source === 'import'
  const doExport = async () => {
    if (!result || !file) return
    setExporting(true)
    try { await exportCoCompareExcel(result, { fileName: file.fileName, yard: yardName, includeGone, after }) } finally { setExporting(false) }
  }

  const th = (h: string) => <th key={h} className="text-left px-4 py-2.5 text-[11.5px] font-bold whitespace-nowrap" style={{ color: 'var(--muted)' }}>{h}</th>
  const atTime = file ? new Date(file.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : ''

  return (
    <div data-co-compare>
      <div className="panel p-4 mb-4 flex flex-wrap items-center gap-3">
        <input ref={inputRef} type="file" accept=".xlsx,.xls" className="hidden" onChange={(e) => pick(e.target.files?.[0])} />
        <button className={file ? 'btn' : 'btn btn-primary'} disabled={busy} onClick={() => inputRef.current?.click()}>
          <Upload size={15} /> {busy ? 'กำลังอ่านไฟล์…' : file ? 'เปลี่ยนไฟล์' : 'เลือกไฟล์ Co'}
        </button>
        <div className="min-w-0 flex-1">
          {file ? (
            <>
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-[13px] font-semibold truncate">{file.fileName}</span>
                <span className="px-2 py-0.5 rounded-md text-[11px] font-bold shrink-0" style={after ? { color: '#16a34a', background: 'rgba(22,163,74,0.1)' } : { color: '#0891b2', background: 'rgba(8,145,178,0.1)' }}>
                  {after ? `นำเข้าแล้ว ${atTime}` : 'ยังไม่ได้นำเข้า'}
                </span>
              </div>
              <div className="text-[11.5px]" style={{ color: 'var(--muted)' }}>
                {after
                  ? 'ไฟล์ที่นำเข้าล่าสุด · รายการที่เหลือคือที่ยังไม่ตรงหลังนำเข้า ต้องตามแก้ในไฟล์หรือในระบบ'
                  : 'ไฟล์นี้อ่านดูอย่างเดียว ถ้านำเข้าที่หน้า Import แผลที่มาจากไฟล์จะอัปเดตตามไฟล์ และแผลที่บันทึกในแอปจะปิดตามไฟล์ถ้าไฟล์ปิดแล้ว'}
              </div>
            </>
          ) : (
            <div className="text-[12.5px]" style={{ color: 'var(--muted)' }}>
              นำเข้าไฟล์ Co ที่หน้า Import แล้วกลับมาที่นี่ ระบบจะเทียบให้เอง หรือเลือกไฟล์ที่นี่เพื่อดูก่อนนำเข้า · ยาร์ด <b>{yardName || '—'}</b> · ไม่มีการแก้ข้อมูลในระบบ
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
            {tab === 'statusDiff' && fixable.fixes.length > 0 && (
              <button className="btn btn-primary ml-auto self-center" disabled={applying} onClick={applyFixes}
                title="แก้เฉพาะแผลที่ระบบยังรอซ่อม แต่ไฟล์ซ่อมแล้ว · แผลที่ระบบซ่อมแล้วแต่ไฟล์ยังรอซ่อมจะไม่ถูกแตะ">
                <CheckCheck size={15} /> {applying ? 'กำลังแก้…' : `แก้ไขระบบให้ตรงไฟล์ (${fixable.fixes.length.toLocaleString()})`}
              </button>
            )}
            {tab === 'onlyFile' && addable.length > 0 && (
              <button className="btn btn-primary ml-auto self-center" disabled={adding} onClick={() => void addWounds(addable)} data-add-file-all
                title="เพิ่มแผลที่มีในไฟล์ Co แต่ยังไม่มีในระบบ ทุกแผลในรายการนี้ (ตามที่ค้นหา) · ไม่รวมรถที่ Gate out แล้ว">
                <Plus size={15} /> {adding ? 'กำลังเพิ่ม…' : `เพิ่มเข้าระบบ${q.trim() ? '' : 'ทั้งหมด'} (${addable.length.toLocaleString()})`}
              </button>
            )}
            <div className={`relative ${(tab === 'statusDiff' && fixable.fixes.length > 0) || (tab === 'onlyFile' && addable.length > 0) ? 'ml-2' : 'ml-auto'} self-center w-56`}>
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
                    {tab === 'onlyFile' && ['Vehicle', 'Position / Defect', 'Cat NG / Repair', 'Incharge', 'Date', 'Status Repair', 'Repair Date', 'ชีท', ''].map(th)}
                    {tab === 'statusDiff' && ['Vehicle', 'Position / Defect', 'ในระบบ', 'ในไฟล์ Co', 'ต่างกันแบบไหน'].map(th)}
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {rows.length === 0 && (
                    <tr><td colSpan={9} className="text-center py-12" style={{ color: 'var(--faint)' }}>{q ? 'ไม่พบ VIN นี้ในแท็บนี้' : 'ไม่มีรายการ ตรงกันทั้งหมด'}</td></tr>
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
                      <td className="px-4 py-3 text-right">
                        {goneVins.has(w.vin)
                          ? <span className="text-[11.5px] whitespace-nowrap" style={{ color: 'var(--faint)' }}>รถออกแล้ว</span>
                          : <button className="btn text-[12px] px-2.5 py-1 whitespace-nowrap" disabled={adding} data-add-file-one
                              onClick={(e) => { e.stopPropagation(); void addWounds([w], w) }} title="เพิ่มแผลนี้เข้าระบบตามไฟล์ Co">
                              <Plus size={13} /> เพิ่มเข้าระบบ
                            </button>}
                      </td>
                    </tr>
                  ))}
                  {tab === 'statusDiff' && (rows as ReturnType<typeof compareCoFile>['statusDiff']).map((d, i) => (
                    <tr key={`${d.vin}${i}`} className="hover:bg-chip transition-colors" {...car.rowProps(d.vin)}>
                      <td className="px-4 py-3"><Car w={d} /></td>
                      <td className="px-4 py-3"><WoundText w={d.file} /></td>
                      <td className="px-4 py-3">
                        <StatusPill w={d.system} />
                        <div className="text-[11.5px] mt-1" style={{ color: 'var(--muted)' }}>{d.system.current.repairDate ? `ซ่อม ${day(d.system.current.repairDate)} · ` : ''}{systemOrigin(d.system.current)}</div>
                      </td>
                      <td className="px-4 py-3">
                        <StatusPill w={d.file} />
                        <div className="text-[11.5px] mt-1 tabular" style={{ color: 'var(--muted)' }}>{d.file.current.repairDate ? `ซ่อม ${day(d.file.current.repairDate)}` : '—'}</div>
                      </td>
                      <td className="px-4 py-3 text-[12.5px]">
                        <div className="font-semibold" style={{ minWidth: 150, color: statusClass(d.system.current) === 'open' ? '#dc2626' : statusClass(d.file.current) === 'open' ? '#d97706' : 'var(--muted)' }}>{diffKind(d)}</div>
                        {fileHasStaleOpenRow(d) && <div className="text-[11.5px] mt-0.5" style={{ color: 'var(--muted)' }}>ไฟล์ลงแผลนี้ {d.file.records.length} แถว แถวเก่ายังเป็น Waiting Repair</div>}
                        {isRefound(d) && <div className="text-[11.5px] mt-0.5" style={{ color: 'var(--muted)' }}>ระบบเจอแผลนี้หลังวันที่ซ่อมในไฟล์ (อาจเจอซ้ำ) · ปุ่มแก้ทั้งหมดข้ามแถวนี้ ตรวจแล้วกดแก้แผลนี้ได้</div>}
                        {statusClass(d.system.current) !== 'open' && statusClass(d.file.current) === 'open' && <div className="text-[11.5px] mt-0.5" style={{ color: 'var(--muted)' }}>ยึดตามระบบ · ให้ทีม CO อัปเดตไฟล์</div>}
                        {fixForDiff(d) && (
                          <button className="btn mt-1.5 text-[12px] px-2.5 py-1" disabled={applying} data-fix-one
                            onClick={(e) => { e.stopPropagation(); void applyOne(d) }} title="เปลี่ยนสถานะแผลนี้ในระบบตามไฟล์ Co">
                            <CheckCheck size={13} /> แก้แผลนี้ตามไฟล์
                          </button>
                        )}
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
