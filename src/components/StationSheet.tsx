/**
 * Station inspection sheet — the paper form on one screen, shared by PDI and
 * FINAL CHECK: vehicle identity, the four measurements (with every previous
 * reading beside each), the station's checklist tabs, and a free NG tab.
 *
 * Saving writes the measurements onto the tracking row, turns every NG (both
 * checklist items and free NG entries) into a Defect, and records the station's
 * verdict — which stamps the station's date on the car's Overview.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { ShieldCheck, CheckCircle2, AlertTriangle, Plus, Trash2, Camera, Images, X } from 'lucide-react'
import { useYard } from '../store/useYard'
import { useTracking } from '../store/useTracking'
import { useOps, stampStationDate } from '../store/useOps'
import { compressImage } from '../lib/photo'
import { CAR_STATUS_META } from '../lib/carStatus'
import { resolvePart, resolveDefect } from '../lib/masterDefect'
import { useMasterDefect } from '../store/useMasterDefect'
import { checkItemId, type CheckItemState, type CheckTab } from '../lib/checkSheet'
import { MeasurementField, TirePressureField, TIRE_WHEELS, TIRE_LABEL, joinTirePressure } from './MeasurementField'
import { DashCapture } from './DashCapture'
import { MasterCombo } from './MasterCombo'
import { CheckItemRow } from './CheckItemRow'
import { REPAIR_STATUSES } from '../lib/damageLabel'
import { VIN_PHOTO_CELL, DASH_PHOTO_CELL } from '../lib/trackingColumns'
import { ReadingsAlert } from './ReadingsAlert'
import { fillFromReading } from '../lib/dashRead'
import { V12_KEY, v12Problem } from '../lib/voltage12'
import { alertsKey, formAlerts, type ReadingAlert } from '../lib/readingAlerts'
import type { Unit, DamageInput } from '../types'
import type { TrackRow } from '../lib/excelTracking'
import type { WorkQueue, QueueItem, QueueType } from '../store/useOps'

/** One free NG line on the NG tab — same shape the Gate-in / station Defect form
 *  captures: ตำแหน่ง · ข้อบกพร่อง · หมายเหตุ · รูป · NG/HEAVY NG · Status. */
interface NgEntry { id: string; position: string; defect: string; note: string; photos: string[]; heavy: boolean; status: string }

/** Single-value measurements, each with the tracking cell it reads / writes.
 *  Tire pressure is measured per wheel and handled by TirePressureField. */
const MEASUREMENTS = [
  { key: '% SOC', label: '% SOC', unit: '%' },
  { key: 'Mileage', label: 'Mileage (Km)', unit: 'กม.' },
  { key: 'Voltage of 12V', label: 'Voltage of 12V / Date', unit: 'V' },
] as const

let ngSeq = 0

export default function StationSheet({ unit, row, activeProc, onSaved, stationTitle, accent, tabs, stationType }: {
  unit: Unit
  row: TrackRow | null
  activeProc: { queue: WorkQueue; item: QueueItem } | null
  onSaved: (label: string, result: 'OK' | 'NG') => void
  stationTitle: string
  accent: string
  /** The station's checklist tabs — the NG tab is added after them. */
  tabs: CheckTab[]
  /** Which date ladder a queue-less save stamps (PDI → RE-PDI, FINAL → Final check date). */
  stationType: Extract<QueueType, 'PDI' | 'FINAL'>
}) {
  const { addDamage, setInspected, currentUser, toast } = useYard()
  const { updateCell, updateCells } = useTracking()
  const columns = useTracking(st => st.columns)
  const { recordCheck } = useOps()
  const masterParts = useMasterDefect((s) => s.parts)
  const masterDefects = useMasterDefect((s) => s.defects)

  const [meas, setMeas] = useState<Record<string, string>>({})
  // dashboard photo — required on every save, the evidence behind the readings
  const [dashPhoto, setDashPhoto] = useState('')
  const [dashMissing, setDashMissing] = useState(false)
  const [tab, setTab] = useState(0)
  const [state, setState] = useState<Record<string, CheckItemState>>({})
  const [ngList, setNgList] = useState<NgEntry[]>([])
  const fileRef = useRef<HTMLInputElement | null>(null)   // camera (capture)
  const albumRef = useRef<HTMLInputElement | null>(null)  // gallery picker
  const pickingId = useRef<string | null>(null)   // item id, "ng:<entry id>", or "vin"

  // ── VIN-label photo (Export Label), one per car ──
  // The same shot the +ADD DEFECT form asks for. It is the FIRST photo column
  // of the admin's "Excel + รูป" report, so an NG recorded here without it
  // leaves that column blank for the whole car.
  const savedVinPhoto = useTracking(st => (row ? st.rows[row.vin]?.cells[VIN_PHOTO_CELL] : undefined) || '')
  const [vinPhoto, setVinPhoto] = useState('')
  const freeNgCount = ngList.filter(e => e.position.trim() || e.defect.trim()).length
  // only demanded when this save will actually file a free-NG Defect
  const needVinPhoto = !!row && freeNgCount > 0 && !savedVinPhoto && !vinPhoto

  const stationName = activeProc?.queue.name ?? stationTitle
  const get = (id: string): CheckItemState => state[id] ?? { result: 'OK' }
  const setItem = (id: string, patch: Partial<CheckItemState>) =>
    setState(s => ({ ...s, [id]: { ...(s[id] ?? { result: 'OK' }), ...patch } }))

  // NG counts per tab, for the tab badges and the save summary
  const ngByTab = useMemo(() => tabs.map((t) => {
    let n = 0
    t.groups.forEach((g, gi) => g.items.forEach((_, ii) => {
      const r = state[checkItemId(t.key, gi, ii)]?.result
      if (r === 'NG' || r === 'NG Heavy') n++
    }))
    return n
  }), [state])
  const listNg = ngList.filter(e => e.position.trim() || e.defect.trim()).length
  const totalNg = ngByTab.reduce((a, b) => a + b, 0) + listNg

  const onPick = async (files: FileList | null) => {
    const id = pickingId.current
    if (!id || !files?.length) return
    try {
      const added = await Promise.all(Array.from(files).map(f => compressImage(f)))
      // functional updates — an upload takes seconds, and a second shot started
      // meanwhile must not overwrite the first
      if (id === 'vin') {
        setVinPhoto(added[0] ?? '') // one shot per car
      } else if (id.startsWith('ng:')) {
        const eid = id.slice(3)
        setNgList(list => list.map(e => (e.id === eid ? { ...e, photos: [...e.photos, ...added] } : e)))
      } else {
        setState(s => {
          const cur = s[id] ?? { result: 'OK' as const }
          return { ...s, [id]: { ...cur, photos: [...(cur.photos ?? []), ...added] } }
        })
      }
    } catch { toast('err', 'อัปโหลดรูปไม่สำเร็จ') }
    if (fileRef.current) fileRef.current.value = ''
    if (albumRef.current) albumRef.current.value = ''
  }

  // heavy:false — most NGs the yard records are plain NG; HEAVY NG is the
  // deliberate escalation, same default as the shared +ADD DEFECT form
  const addNg = () => setNgList(l => [...l, { id: `ng${++ngSeq}`, position: '', defect: '', note: '', photos: [], heavy: false, status: 'Waiting Repair' }])
  const setNg = (id: string, patch: Partial<NgEntry>) =>
    setNgList(l => l.map(e => (e.id === id ? { ...e, ...patch } : e)))

  const savedRef = useRef(false) // double-tap guard — a 2nd save duplicates defects
  const [v12Missing, setV12Missing] = useState(false) // Save pressed without a valid 12V → the field turns red
  const [alertAsk, setAlertAsk] = useState<ReadingAlert[] | null>(null) // readings out of range, waiting for "ยืนยันบันทึก"
  const alertOkRef = useRef<string | null>(null)                         // the exact set the operator already confirmed
  // the AI just filled the form from the dashboard photo → warn right away if anything is out of range (07/12)
  const [readTick, setReadTick] = useState(0)
  const [readAlert, setReadAlert] = useState<ReadingAlert[] | null>(null)
  useEffect(() => {
    if (!readTick) return
    const bad = formAlerts({ soc: meas['% SOC'], mileage: meas['Mileage'], tire: Object.fromEntries(TIRE_WHEELS.map(w => [w.key, meas[w.key] ?? ''])), model: row?.cells['Model name'] || row?.cells['Model'] || unit?.modelName })
    if (bad.length) setReadAlert(bad)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readTick])
  const save = () => {
    if (savedRef.current) return

    // Photo policy (by request): checklist NGs (Overall inspection / Control
    // Stock Sheet / Additional Accessories) save WITHOUT a photo — ticking
    // NG/NG Heavy there is routine and the camera stop slowed the line. Only
    // the free NG tab (เพิ่มรายการ NG) still demands evidence, since those
    // entries are the body-damage claims argued from later.
    const noPhoto: string[] = []
    for (const e of ngList) {
      if ((e.position.trim() || e.defect.trim()) && !e.photos.length) noPhoto.push(e.position || e.defect)
    }
    if (noPhoto.length) {
      toast('err', `กรุณาถ่ายรูปรายการ NG: ${noPhoto.slice(0, 3).join(', ')}${noPhoto.length > 3 ? ` และอีก ${noPhoto.length - 3} รายการ` : ''}`)
      return
    }
    if (!dashPhoto) {
      setDashMissing(true)
      toast('err', 'กรุณาถ่ายรูปหน้าปัด 1 รูปก่อนบันทึก')
      return
    }
    // แบต 12V บังคับ และต้องเป็นรูป 13.24 (07/12 — พนักงานพิมพ์ 134)
    const v12Msg = v12Problem(meas[V12_KEY] ?? '')
    if (v12Msg) { setV12Missing(true); toast('err', `แบต 12V: ${v12Msg}`); return }
    if (needVinPhoto) {
      toast('err', 'กรุณาถ่ายรูปเลขวิน (Export Label) 1 รูป — บังคับเฉพาะครั้งแรกของคันนี้')
      return
    }
    // แถวชีต tracking ของคันนี้ยังไม่ทันซิงก์มาที่เครื่องนี้ — ถ้าปล่อยให้บันทึก
    // ต่อไป วันที่ตรวจ + ค่าที่วัดได้ (SOC/แรงดัน/เลขไมล์/ลมยาง) จะเงียบๆ ไม่ถูก
    // เขียนเลย (ดูคอมเมนต์ที่ PdiView) ทั้งที่ Event log ยังขึ้นเหมือนบันทึกสำเร็จ
    // — บล็อกไว้ก่อน ให้รอสักครู่แล้วลองใหม่ ดีกว่าให้ข้อมูลหายแบบกู้คืนไม่ได้
    if (!row) {
      toast('err', 'ยังโหลดข้อมูลรถคันนี้ไม่ครบ — รอสักครู่แล้วลองบันทึกใหม่ (ไม่งั้นวันที่ตรวจ/ค่าที่วัดจะหาย)')
      return
    }
    // ค่าผิดปกติ (แบต < 20% · ไมล์ > 35 km · ลมยางต่ำ) → ถามก่อนบันทึก: พิมพ์ผิดก็กลับไปแก้ ถ้าเป็นค่าจริงก็ยืนยัน
    const bad = formAlerts({ soc: meas['% SOC'], mileage: meas['Mileage'], tire: Object.fromEntries(TIRE_WHEELS.map(w => [w.key, meas[w.key] ?? ''])), model: row?.cells['Model name'] || row?.cells['Model'] || unit?.modelName })
    if (bad.length && alertOkRef.current !== alertsKey(bad)) { setAlertAsk(bad); return }
    savedRef.current = true

    // stash the once-per-car VIN-label shot (no history line — it can be a big
    // data-URL), so every station and the photo report pick it up
    if (row && vinPhoto && !savedVinPhoto) useTracking.getState().setCellNoHistory(row.vin, VIN_PHOTO_CELL, vinPhoto)

    if (row) {
      // ONE row write for every reading. Each updateCell is a full store
      // update — every screen subscribed to the yard's rows recomputes over
      // all of them — and nine of those back to back (SOC, mileage, voltage,
      // four wheels, the combined pressure…) is what froze the phone for
      // seconds after Save, taps ignored, in the field recording.
      const patch: Record<string, string> = {}
      for (const m of MEASUREMENTS) {
        const v = (meas[m.key] ?? '').trim()
        if (v) patch[m.key] = v
      }
      // per-wheel readings, plus a combined "Tire Pressure" so the single-value
      // history (and anything reading that cell) still shows the whole set
      const wheels = TIRE_WHEELS.filter(w => (meas[w.key] ?? '').trim())
      for (const w of wheels) patch[w.key] = meas[w.key].trim()
      if (wheels.length) patch['Tire Pressure'] = joinTirePressure(meas)
      // the dashboard photo goes in the history next to these readings; a
      // data-URL (upload failed) is too big for a history line
      if (dashPhoto.startsWith('data:')) useTracking.getState().setCellNoHistory(row.vin, DASH_PHOTO_CELL, dashPhoto)
      else patch[DASH_PHOTO_CELL] = dashPhoto
      updateCells(row.vin, patch)
    }

    // checklist NG → Defect
    tabs.forEach((t) => t.groups.forEach((g, gi) => g.items.forEach((it, ii) => {
      const st = state[checkItemId(t.key, gi, ii)]
      if (!st || (st.result !== 'NG' && st.result !== 'NG Heavy')) return
      addDamage(unit.vin, {
        area: it.en ?? it.th ?? '—',
        areaTh: it.th,
        type: '',
        severity: 'major',
        item: `${t.label} · ${g.title}`,
        remark: [st.note?.trim(), st.spec?.trim()].filter(Boolean).join(' · ') || undefined,
        photos: st.photos?.length ? st.photos : undefined,
        photo: st.photos?.[0],
        categoryNG: st.result === 'NG Heavy' ? 'HEAVY NG' : 'NG',
        statusRepair: 'Waiting Repair',
        source: 'pdi',
        station: stationName,
      })
    })))

    // free NG entries → Defect, resolved through the master lists like Gate-in
    for (const e of ngList) {
      const pos = e.position.trim(), def = e.defect.trim()
      if (!pos && !def) continue
      const p = resolvePart(pos), d = resolveDefect(def)
      addDamage(unit.vin, {
        area: p.en || pos || '—',
        areaTh: p.th || undefined,
        type: def || '—',
        item: d.en || undefined,
        itemTh: d.th || undefined,
        severity: e.heavy ? 'major' : 'minor',
        remark: e.note.trim() || undefined,
        photos: e.photos.length ? e.photos : undefined,
        photo: e.photos[0],
        categoryNG: e.heavy ? 'HEAVY NG' : 'NG',
        statusRepair: e.status as DamageInput['statusRepair'],
        source: 'pdi',
        station: stationName,
      })
    }

    const result: 'OK' | 'NG' = totalNg > 0 ? 'NG' : 'OK'
    if (activeProc) {
      recordCheck(activeProc.queue.id, unit.vin, result, currentUser)
    } else {
      setInspected(unit.vin, result === 'OK')
      stampStationDate(unit.vin, stationType) // no queue → still record the date
    }
    // Car Status stays a lifecycle value; only heal a legacy station string
    if (row && !CAR_STATUS_META[(row.cells['Car Status'] || '').trim()]) updateCell(row.vin, 'Car Status', 'In Yard')
    onSaved(`${stationName} ${result}`, result)
  }

  const activeTab = tabs[tab]
  const isNgTab = tab === tabs.length
  const cells = row?.cells ?? {}
  // history entries are logged under the COLUMN LABEL, not the cell key
  const colLabel = (k: string) => columns.find(c => c.key === k)?.label

  return (
    <div className="panel overflow-hidden">
      {readAlert && (
        <ReadingsAlert vin={unit.vin} model={unit.modelName} alerts={readAlert}
          note="ระบบอ่านค่าจากหน้าปัดแล้วพบค่าผิดปกติ · ตรวจกับรูปอีกครั้ง และแจ้งหัวหน้างาน"
          onConfirm={() => { alertOkRef.current = alertsKey(readAlert); setReadAlert(null) }} />
      )}
      {alertAsk && (
        <ReadingsAlert vin={unit.vin} model={unit.modelName} alerts={alertAsk}
          note="ค่าที่กรอกผิดปกติ · ถ้าพิมพ์ผิดให้กลับไปแก้ ถ้าถูกต้องกดยืนยันบันทึก"
          confirmLabel="ยืนยันบันทึก" cancelLabel="กลับไปแก้ค่า"
          onConfirm={() => { alertOkRef.current = alertsKey(alertAsk); setAlertAsk(null); save() }}
          onCancel={() => setAlertAsk(null)} />
      )}
      <input ref={fileRef} type="file" accept="image/*" capture="environment" multiple hidden onChange={e => onPick(e.target.files)} />
      <input ref={albumRef} type="file" accept="image/*" multiple hidden onChange={e => onPick(e.target.files)} />

      <div className="px-4 py-2.5 border-b hairline flex items-center gap-2" style={{ background: `linear-gradient(135deg, ${accent}, ${accent}cc)` }}>
        <ShieldCheck size={15} color="#fff" />
        <span className="font-bold text-[13.5px] text-white">{stationTitle}</span>
        {totalNg > 0 && (
          <span className="ml-auto badge text-[11px] font-bold" style={{ background: 'rgba(255,255,255,0.22)', color: '#fff' }}>NG {totalNg}</span>
        )}
      </div>

      {/* vehicle identity — the same three fields the paper form carries */}
      <div className="px-4 py-3 border-b hairline space-y-1.5 text-[12.5px]">
        {([
          ['Vin No.', unit.vin],
          // 'company' is the handling company (it reads "Auto…" on these rows),
          // not the vehicle brand — this yard handles BYD only
          ['Brand Name', 'BYD'],
          ['Model Code', cells['Model Code']?.trim() || '—'],
          ['Model Name', unit.modelName || cells['Model name'] || cells['Model'] || '—'],
        ] as [string, string][]).map(([k, v]) => (
          <div key={k} className="flex items-baseline gap-2">
            <span className="shrink-0" style={{ color: 'var(--muted)', width: 92 }}>{k}</span>
            <span className={`font-semibold break-all ${k === 'Vin No.' ? 'vin' : ''}`}>{v}</span>
          </div>
        ))}
      </div>

      {/* measurements — entered on the left, the reading history on the right */}
      <div className="p-4 space-y-2.5 border-b hairline">
        <div className="text-[10.5px] font-bold uppercase tracking-wider" style={{ color: 'var(--muted)' }}>
          ค่าที่วัดได้ <span style={{ color: 'var(--faint)' }}>· ล่าสุดทางขวา — แตะเพื่อดูค่าที่บันทึกไว้ทั้งหมด</span>
        </div>
        <DashCapture photo={dashPhoto} onPhoto={setDashPhoto} accent={accent} missing={dashMissing}
          onRead={(r) => { setMeas(m => fillFromReading(m, r).values); setReadTick(t => t + 1) }} />
        {MEASUREMENTS.map(m => (
          <MeasurementField key={m.key} label={m.label} cellKey={m.key} columnLabel={colLabel(m.key)} row={row}
            value={meas[m.key] ?? ''} onChange={v => setMeas(s => ({ ...s, [m.key]: v }))} showMissing={v12Missing} />
        ))}
        <TirePressureField label={TIRE_LABEL} row={row} values={meas}
          onChange={(k, v) => setMeas(s => ({ ...s, [k]: v }))} />
      </div>

      {/* tabs — the three checklists plus the free NG page */}
      <div className="flex gap-1.5 overflow-x-auto px-3 py-2.5 border-b hairline" style={{ background: '#fbfaff' }}>
        {tabs.map((t, ti) => (
          <button key={t.key} onClick={() => setTab(ti)}
            className="shrink-0 px-3 py-1.5 rounded-lg text-[12px] font-bold transition flex items-center gap-1.5"
            style={ti === tab ? { background: accent, color: '#fff' } : { background: 'var(--chip)', color: 'var(--muted)' }}>
            {t.label}
            {ngByTab[ti] > 0 && (
              <span className="rounded-full px-1.5 text-[10px] font-bold"
                style={ti === tab ? { background: 'rgba(255,255,255,0.25)', color: '#fff' } : { background: 'rgba(220,38,38,0.12)', color: '#dc2626' }}>{ngByTab[ti]}</span>
            )}
          </button>
        ))}
        <button onClick={() => setTab(tabs.length)}
          className="shrink-0 px-3 py-1.5 rounded-lg text-[12px] font-bold transition flex items-center gap-1.5"
          style={isNgTab ? { background: '#dc2626', color: '#fff' } : { background: 'var(--chip)', color: 'var(--muted)' }}>
          NG
          {listNg > 0 && (
            <span className="rounded-full px-1.5 text-[10px] font-bold"
              style={isNgTab ? { background: 'rgba(255,255,255,0.25)', color: '#fff' } : { background: 'rgba(220,38,38,0.12)', color: '#dc2626' }}>{listNg}</span>
          )}
        </button>
      </div>

      <div className="p-3 space-y-4 max-h-[62vh] overflow-y-auto">
        {/* ── checklist tabs ── */}
        {!isNgTab && activeTab.groups.map((g, gi) => (
          <div key={gi}>
            <div className="text-[11px] font-bold uppercase tracking-wide mb-2 px-1" style={{ color: accent }}>
              {g.title}
            </div>
            <div className="space-y-2">
              {g.items.map((it, ii) => {
                const id = checkItemId(activeTab.key, gi, ii)
                return (
                  <CheckItemRow key={ii} n={ii + 1} item={it} state={get(id)}
                    onChange={patch => setItem(id, patch)}
                    onPickPhoto={() => { pickingId.current = id; fileRef.current?.click() }}
                    onPickAlbum={() => { pickingId.current = id; albumRef.current?.click() }} />
                )
              })}
            </div>
          </div>
        ))}

        {/* ── NG tab — free entries: ตำแหน่ง / ข้อบกพร่อง / หมายเหตุ ── */}
        {isNgTab && (
          <div className="space-y-2.5">
            {/* VIN-label photo (Export Label) — one per car, shared with every
                station, and the first photo column of the admin's Excel report */}
            {row && (
              <div className="rounded-xl p-2.5 border" style={{
                borderColor: savedVinPhoto || vinPhoto ? 'rgba(22,163,74,0.35)' : '#fca5a5',
                background: savedVinPhoto || vinPhoto ? 'rgba(22,163,74,0.05)' : '#fff8f5' }}>
                <div className="text-[10.5px] font-bold uppercase mb-1.5"
                  style={{ color: savedVinPhoto || vinPhoto ? '#16a34a' : '#dc2626' }}>
                  รูปเลขวิน (Export Label)
                </div>
                {savedVinPhoto || vinPhoto ? (
                  <div className="flex items-center gap-2">
                    <img src={savedVinPhoto || vinPhoto} alt="" className="w-12 h-12 rounded-lg object-cover"
                      style={{ border: '1px solid var(--line)' }} />
                    <span className="text-[11.5px] flex items-center gap-1" style={{ color: '#16a34a' }}>
                      <CheckCircle2 size={13} /> {savedVinPhoto ? 'มีรูปเลขวินแล้ว — ใช้ร่วมกันทุกสถานี' : 'ถ่ายแล้ว · จะบันทึกพร้อมใบตรวจ'}
                    </span>
                    {!savedVinPhoto && (
                      <button onClick={() => setVinPhoto('')} className="ml-auto btn btn-ghost px-2 py-1"
                        style={{ color: 'var(--faint)' }} title="ลบรูป"><X size={13} /></button>
                    )}
                  </div>
                ) : (
                  <div className="flex items-center gap-2 flex-wrap">
                    <button onClick={() => { pickingId.current = 'vin'; fileRef.current?.click() }}
                      title="ถ่ายรูปเลขวิน"
                      className="w-12 h-12 rounded-lg flex items-center justify-center"
                      style={{ border: '1px dashed #fca5a5', color: '#dc2626' }}>
                      <Camera size={16} />
                    </button>
                    <button onClick={() => { pickingId.current = 'vin'; albumRef.current?.click() }}
                      title="เลือกรูปเลขวินจากอัลบั้ม"
                      className="w-12 h-12 rounded-lg flex items-center justify-center"
                      style={{ border: '1px dashed #fca5a5', color: '#dc2626' }}>
                      <Images size={16} />
                    </button>
                    <span className="text-[11.5px]" style={{ color: '#dc2626' }}>
                      บังคับถ่ายรูปเลขวิน 1 รูป เมื่อมีรายการ NG (เฉพาะครั้งแรกของคันนี้)
                    </span>
                  </div>
                )}
              </div>
            )}

            {ngList.length === 0 && (
              <div className="rounded-xl px-3 py-4 text-center text-[12.5px]" style={{ border: '1px dashed var(--line)', color: 'var(--faint)' }}>
                — ยังไม่มีรายการ NG —
              </div>
            )}

            {ngList.map((e, i) => (
              <div key={e.id} className="rounded-xl p-2.5 space-y-2" style={{ border: '1px solid var(--line)', background: '#fff8f5' }}>
                <div className="flex items-center gap-2">
                  <span className="text-[11px] font-bold tabular" style={{ color: 'var(--faint)' }}>{i + 1}</span>
                  <span className="text-[11.5px] font-semibold" style={{ color: '#dc2626' }}>NG</span>
                  <button onClick={() => setNgList(l => l.filter(x => x.id !== e.id))}
                    className="ml-auto btn btn-ghost px-2 py-1" style={{ color: 'var(--faint)' }}>
                    <Trash2 size={13} />
                  </button>
                </div>
                {/* same tappable dropdowns as the Gate-in walk-around Defect form */}
                <MasterCombo options={masterParts} placeholder="ตำแหน่ง (Position)…"
                  value={e.position} onChange={v => setNg(e.id, { position: v })} />
                <MasterCombo options={masterDefects} placeholder="ข้อบกพร่อง (Defect)…"
                  value={e.defect} onChange={v => setNg(e.id, { defect: v })} />
                <input value={e.note} onChange={ev => setNg(e.id, { note: ev.target.value })} placeholder="หมายเหตุ…"
                  className="w-full rounded-lg px-2.5 py-2 text-[12.5px] outline-none" style={{ background: '#fff', border: '1px solid var(--line)' }} />
                <div className="flex items-center gap-2 flex-wrap">
                  {e.photos.map((p, pi) => (
                    <div key={pi} className="relative">
                      <img src={p} className="w-12 h-12 rounded-lg object-cover" alt="" />
                      <button onClick={() => setNg(e.id, { photos: e.photos.filter((_, x) => x !== pi) })}
                        className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full flex items-center justify-center"
                        style={{ background: '#dc2626', color: '#fff' }}>
                        <X size={11} />
                      </button>
                    </div>
                  ))}
                  <button onClick={() => { pickingId.current = `ng:${e.id}`; fileRef.current?.click() }}
                    title="ถ่ายรูป"
                    className="w-12 h-12 rounded-lg flex items-center justify-center"
                    style={{ border: '1px dashed var(--line)', color: 'var(--muted)' }}>
                    <Camera size={16} />
                  </button>
                  <button onClick={() => { pickingId.current = `ng:${e.id}`; albumRef.current?.click() }}
                    title="เลือกจากอัลบั้ม"
                    className="w-12 h-12 rounded-lg flex items-center justify-center"
                    style={{ border: '1px dashed var(--line)', color: 'var(--muted)' }}>
                    <Images size={16} />
                  </button>
                </div>

                {/* NG / HEAVY NG — same choice the Gate-in Defect form offers */}
                <div className="flex gap-2">
                  {([false, true] as const).map(hv => (
                    <button key={String(hv)} onClick={() => setNg(e.id, { heavy: hv })}
                      className="flex-1 py-2 rounded-xl text-[12px] font-bold transition flex items-center justify-center gap-1.5"
                      style={e.heavy === hv
                        ? { background: hv ? '#dc2626' : '#d97706', color: '#fff' }
                        : { background: 'var(--chip)', color: 'var(--muted)', border: '1px dashed var(--line-strong)' }}>
                      {e.heavy === hv && <CheckCircle2 size={14} />} {hv ? 'HEAVY NG' : 'NG'}
                    </button>
                  ))}
                </div>

                {/* repair status — default Waiting Repair */}
                <div>
                  <div className="text-[10.5px] font-bold uppercase mb-1" style={{ color: 'var(--muted)' }}>Status</div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {REPAIR_STATUSES.map(st => (
                      <button key={st} onClick={() => setNg(e.id, { status: st })}
                        className="py-2 rounded-xl text-[12px] font-bold transition flex items-center justify-center gap-1"
                        style={e.status === st
                          ? st === 'Waiting Repair'
                            ? { background: '#fef3c7', color: '#b45309', border: '1.5px solid #b45309' }
                            : { background: '#dcfce7', color: '#16a34a', border: '1.5px solid #16a34a' }
                          : { background: 'var(--chip)', color: 'var(--muted)', border: '1px dashed var(--line-strong)' }}>
                        {e.status === st && <CheckCircle2 size={13} />} {st}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            ))}

            {/* big and blue by request — the yard taps this between cars all day.
                Size is inline: the unlayered `.btn` rule outranks Tailwind's
                padding and text utilities (see the NOTE in index.css). */}
            <button onClick={addNg} className="btn w-full font-bold"
              style={{ background: 'var(--brand)', color: '#fff', border: 'none', padding: '14px 16px', fontSize: 15.5, minHeight: 52, boxShadow: '0 6px 18px -6px var(--brand)' }}>
              <Plus size={19} strokeWidth={2.8} /> เพิ่มรายการ NG
            </button>
          </div>
        )}
      </div>

      <div className="p-3 border-t hairline">
        {totalNg > 0 && (
          <div className="flex items-center gap-1.5 text-[12px] font-semibold mb-2" style={{ color: '#dc2626' }}>
            <AlertTriangle size={14} /> พบ NG {totalNg} รายการ — จะถูกบันทึกเป็น Defect
          </div>
        )}
        {needVinPhoto && (
          <div className="flex items-center gap-1.5 text-[11.5px] mb-2" style={{ color: '#dc2626' }}>
            <Camera size={13} /> ต้องถ่ายรูปเลขวิน (Export Label) 1 รูปก่อนบันทึก — อยู่ในแท็บ NG
          </div>
        )}
        <button onClick={save} disabled={needVinPhoto} className="btn w-full py-3 text-[14px] font-bold"
          style={needVinPhoto
            ? { background: 'var(--chip)', color: 'var(--faint)', border: 'none' }
            : { background: totalNg ? '#dc2626' : 'var(--st-yard)', color: '#fff', border: 'none' }}>
          <CheckCircle2 size={16} /> บันทึก {totalNg ? `· NG (${totalNg})` : '· OK'}
        </button>
      </div>
    </div>
  )
}
