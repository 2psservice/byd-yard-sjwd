/**
 * EV Charging station (Ops Scan) — ดู lib/evCharging.ts
 *
 * สแกนวิน → ถ้ารถยังไม่มีรอบที่ชาร์จค้าง = ขั้น "ก่อนชาร์จ": บังคับรูปเลขวิน + รูปหน้าจอแบต
 * แล้วพนักงานพิมพ์ % แบตตามหน้าจอ → บันทึก · ยิงคันเดิมอีกครั้ง = ขั้น "หลังชาร์จ": บังคับรูปหน้าจอ
 * แบต + % → บันทึก แล้วสรุปเวลาชาร์จของคันนั้น · ระหว่างชาร์จกด "หยุดพัก" / "เริ่มชาร์จต่อ" ได้
 * (ช่วงพักไม่นับเป็นเวลาชาร์จ)
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { BatteryCharging, Camera, Images, X, CheckCircle2, Clock, ChevronDown, ChevronRight, Pause, Play, RefreshCw, Ban } from 'lucide-react'
import { useYard } from '../store/useYard'
import { useTracking } from '../store/useTracking'
import { useEvCharging } from '../store/useEvCharging'
import { useEvChargers } from '../store/useEvChargers'
import { chargerLimitOf, chargerUse, chargersFullText, type ChargerUse } from '../lib/evChargers'
import { compressToDataUrl } from '../lib/photo'
import { storePhoto } from '../lib/photoStore'
import {
  EV_CELL, SOC_CELL, evChargeId, evCellText, evModelOf, openChargeOf, isCharging, chargeMs, dailySummary, parsePct,
  isPaused, openPause, pausedMs, pauseCharge, resumeCharge,
  fmtDuration, fmtEvDate, fmtEvTime, fmtPct, fmtDayKey, monthKey, fmtMonth, shiftMonth, monthRange, monthSummary, type EvCharge, type EvMonthSummary,
} from '../lib/evCharging'
import { fetchEvTimes, fetchEvCharges } from '../lib/db'
import { dateKey } from '../lib/dayKey'
import { PhotoLightbox } from './ui'
import { BatteryPack, EV_ACCENT, EV_PAUSE } from './BatteryPack'

export { EV_ACCENT, EV_PAUSE }

/** รอบชาร์จของยาร์ดนี้ที่โหลดไว้ (เรียงใหม่สุดก่อน) */
function useSiteCharges(): EvCharge[] {
  const charges = useEvCharging((s) => s.charges)
  const site = useYard((s) => s.currentSite)
  return useMemo(() => Object.values(charges).filter((c) => !site || !c.site || c.site === site)
    .sort((a, b) => b.beforeAt - a.beforeAt), [charges, site])
}

/** รอบชาร์จของยาร์ดนี้ตามที่ store มีอยู่ตอนนี้ (นอก React — ตอนกดบันทึก) */
function siteChargesNow(): EvCharge[] {
  const site = useYard.getState().currentSite
  return Object.values(useEvCharging.getState().charges).filter((c) => !site || !c.site || c.site === site)
}
/** จำนวนหัวชาร์จของยาร์ดนี้ (แอดมินตั้งในเมนู EV Charging) */
function useChargerLimit(): number {
  const site = useYard((s) => s.currentSite)
  const map = useEvChargers((s) => s.map)
  return chargerLimitOf(map, site)
}
const chargerUseNow = (): ChargerUse =>
  chargerUse(siteChargesNow(), chargerLimitOf(useEvChargers.getState().map, useYard.getState().currentSite))

/** ก่อนเริ่มชาร์จ / ชาร์จต่อ: ดึงรอบชาร์จล่าสุดจากคลาวด์ (เครื่องอื่นอาจเพิ่งเริ่มคันอื่น) แล้วนับหัวใหม่ —
 *  รอได้ไม่เกิน `waitMs` เน็ตช้า / ออฟไลน์ = ตัดสินจากที่เครื่องนี้รู้ */
export async function freshChargerUse(waitMs = 4000): Promise<ChargerUse> {
  const site = useYard.getState().currentSite ?? null
  const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - 1)
  await Promise.race([
    Promise.all([useEvCharging.getState().load(site, d.getTime()), useEvChargers.getState().load(60_000)]).catch(() => {}),
    new Promise<void>((r) => setTimeout(r, waitMs)),
  ])
  return chargerUseNow()
}

/** ดึงใหม่ทุกกี่นาทีระหว่างที่จอเปิดอยู่ — กันรายการค้างเมื่อพลาดสัญญาณ 'ev' จากเครื่องอื่น */
export const EV_REFRESH_MS = 2 * 60_000
let lastEvPull: { site: string | null; at: number } | null = null

/** โหลดรอบชาร์จของยาร์ดนี้ตั้งแต่เมื่อวาน (+ รอบที่ยังชาร์จอยู่) — สถานีใช้แค่วันนี้กับรถที่ค้าง
 *  การหยุดพัก / ชาร์จต่อ / จบ จากเครื่องอื่นมาถึงด้วยสัญญาณ 'ev' แต่มือถือที่จอดับหรือเน็ตหลุดพลาดสัญญาณนั้น
 *  แล้วค้างรายการเก่าทั้งวัน (28 ต.ค.: รถที่หยุดพักไว้ขึ้นว่ากำลังชาร์จ เวลานับไป 25 ชม.) — ดึงใหม่ตอนกลับมาเห็นจอ
 *  และทุก EV_REFRESH_MS ระหว่างที่จอเปิด */
export function useEvStationLoad(): void {
  const site = useYard((s) => s.currentSite)
  useEffect(() => {
    const pull = () => {
      // the ops menu and the EV station both mount this — one pull serves both
      const now = Date.now()
      if (lastEvPull && lastEvPull.site === site && now - lastEvPull.at < 30_000) return
      lastEvPull = { site, at: now }
      const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - 1)
      useEvCharging.getState().load(site ?? null, d.getTime()).catch(() => {})
      // จำนวนหัวชาร์จที่แอดมินตั้ง — แทบไม่เปลี่ยน และการเปลี่ยนมาถึงด้วยสัญญาณของมันเอง: ถามซ้ำนาน ๆ ครั้งพอ
      void useEvChargers.getState().load(15 * 60_000)
    }
    pull()
    const onVis = () => { if (document.visibilityState === 'visible') pull() }
    const t = setInterval(() => { if (document.visibilityState === 'visible') pull() }, EV_REFRESH_MS)
    document.addEventListener('visibilitychange', onVis)
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', onVis) }
  }, [site])
}

/** นาฬิกาเดินทุกนาที — เวลาชาร์จของรถที่ยังเสียบอยู่ */
function useMinuteTick(): number {
  const [now, setNow] = useState(Date.now())
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 60_000); return () => clearInterval(t) }, [])
  return now
}

/** ย้อนหลังได้กี่เดือน (รวมเดือนนี้) */
const MONTHS_BACK = 12

/** ยอดรายเดือนของยาร์ดนี้ ย้อนหลัง MONTHS_BACK เดือน — ดึงครั้งเดียว เฉพาะเวลา/% (ไม่ดึงรูป)
 *  แล้วทับด้วยของในเครื่อง (รอบที่เพิ่งบันทึก/ยังไม่ขึ้นคลาวด์) · ดึงใหม่ทุกครั้งที่มีการบันทึก */
function useEvMonths(): { months: EvMonthSummary[]; ready: boolean } {
  const site = useYard((s) => s.currentSite) ?? null
  const charges = useEvCharging((s) => s.charges)
  const thisMonth = monthKey()
  const [cloud, setCloud] = useState<{ key: string; rows: EvCharge[] | null } | null>(null)
  const key = `${site}|${thisMonth}`
  const version = useMemo(() => {
    let v = 0
    for (const c of Object.values(charges)) v = Math.max(v, c.updatedAt)
    return `${Object.keys(charges).length}:${v}`
  }, [charges])
  useEffect(() => {
    let off = false
    const from = monthRange(shiftMonth(thisMonth, -(MONTHS_BACK - 1)))[0]
    fetchEvTimes(site, from, monthRange(thisMonth)[1])
      .then((rows) => { if (!off) setCloud({ key, rows }) })
      .catch(() => { if (!off) setCloud({ key, rows: null }) })
    return () => { off = true }
  }, [key, version])
  return useMemo(() => {
    const merged = new Map<string, EvCharge>()
    if (cloud?.key === key && cloud.rows) for (const r of cloud.rows) merged.set(r.id, r)
    for (const c of Object.values(charges)) {
      if (site && c.site && c.site !== site) continue
      const cur = merged.get(c.id)
      if (!cur || cur.updatedAt <= c.updatedAt) merged.set(c.id, c)
    }
    const list = [...merged.values()]
    const months = Array.from({ length: MONTHS_BACK }, (_, k) => monthSummary(list, shiftMonth(thisMonth, -k)))
    return { months, ready: cloud?.key === key }
  }, [cloud, charges, key, site, thisMonth])
}

/** คำถามยืนยันในแอป — ปุ่มใหญ่ "ยกเลิก" / "ตกลง" แทนกล่องของเบราว์เซอร์ (ขึ้นชื่อเว็บ "byd-yard-sjwd.pages.dev บอกว่า"
 *  ปุ่มเล็ก แตะยากบนมือถือ) */
interface EvAsk { title: string; body: string; color: string; onOk: () => void }
function EvConfirm({ ask, onClose }: { ask: EvAsk; onClose: () => void }) {
  return createPortal(
    <div className="fixed inset-0 z-[200] flex items-center justify-center p-5" style={{ background: 'rgba(15,23,42,0.5)' }} onClick={onClose}>
      <div className="w-full max-w-sm rounded-2xl p-5 pop" style={{ background: 'var(--panel)' }}
        onClick={(e) => e.stopPropagation()} role="alertdialog" aria-label={ask.title} data-ev-confirm>
        <div className="text-[17px] font-bold leading-snug">{ask.title}</div>
        <div className="text-[13.5px] mt-1.5" style={{ color: 'var(--muted)' }}>{ask.body}</div>
        <div className="grid grid-cols-2 gap-2.5 mt-5">
          <button onClick={onClose} data-ev-confirm-cancel className="py-3.5 rounded-xl text-[15px] font-bold transition active:scale-[.98]"
            style={{ border: '1.5px solid var(--line-strong)', color: 'var(--text)', touchAction: 'manipulation' }}>
            ยกเลิก
          </button>
          <button onClick={() => { onClose(); ask.onOk() }} data-ev-confirm-ok className="py-3.5 rounded-xl text-[15px] font-bold transition active:scale-[.98]"
            style={{ background: ask.color, color: '#fff', touchAction: 'manipulation' }}>
            ตกลง
          </button>
        </div>
      </div>
    </div>, document.body)
}

/** แผ่นเลือกเดือน — แต่ละเดือนบอกยอดชาร์จเสร็จ + เฉลี่ยต่อคัน */
function EvMonthSheet({ months, value, onPick, onClose }: {
  months: EvMonthSummary[]; value: string; onPick: (ym: string) => void; onClose: () => void
}) {
  return createPortal(
    <div className="fixed inset-0 z-[80] flex items-end justify-center" style={{ background: 'rgba(15,23,42,0.45)' }} onClick={onClose}>
      <div className="w-full max-w-md rounded-t-2xl p-4 pb-6 pop" style={{ background: 'var(--panel)', maxHeight: '80vh', overflowY: 'auto' }}
        onClick={(e) => e.stopPropagation()} role="dialog" aria-label="เลือกเดือน" data-ev-month-sheet>
        <div className="flex items-center mb-3">
          <div className="text-[15px] font-bold flex-1">รวมทั้งเดือน · เลือกเดือน</div>
          <button onClick={onClose} aria-label="ปิด" className="w-8 h-8 rounded-lg flex items-center justify-center" style={{ border: '1px solid var(--line)' }}>
            <X size={15} />
          </button>
        </div>
        <div className="space-y-1.5">
          {months.map((m) => {
            const on = m.ym === value
            return (
              <button key={m.ym} onClick={() => onPick(m.ym)} data-ev-month-opt={m.ym}
                className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-left transition"
                style={on ? { background: EV_ACCENT + '18', border: `1.5px solid ${EV_ACCENT}` } : { border: '1px solid var(--line)' }}>
                <div className="flex-1">
                  <div className="text-[14px] font-bold">{fmtMonth(m.ym)}{m.ym === monthKey() ? ' · เดือนนี้' : ''}</div>
                  <div className="text-[11.5px]" style={{ color: 'var(--muted)' }}>
                    {m.finished ? `เฉลี่ย ${fmtDuration(m.avgMs)}/คัน · รวม ${fmtDuration(m.totalMs)}` : 'ยังไม่มีรถชาร์จเสร็จ'}
                  </div>
                </div>
                <div className="text-right">
                  <div className="text-[20px] font-bold tabular leading-none" style={{ color: m.finished ? EV_ACCENT : 'var(--faint)' }}>{m.finished}</div>
                  <div className="text-[10.5px]" style={{ color: 'var(--muted)' }}>คัน</div>
                </div>
              </button>
            )
          })}
        </div>
      </div>
    </div>,
    document.body,
  )
}

// ── รายละเอียดรอบชาร์จ: ดูรูป / ข้อมูล · เปลี่ยนรูปที่ถ่ายผิด ──────────────────

const PHOTO_SLOTS = [
  { key: 'vinPhoto', label: 'รูปเลขวิน' },
  { key: 'beforePhoto', label: 'ก่อนชาร์จ' },
  { key: 'afterPhoto', label: 'หลังชาร์จ' },
] as const
type PhotoKey = (typeof PHOTO_SLOTS)[number]['key']

/** แผ่นรายละเอียดของรอบที่ชาร์จเสร็จ: แตะรูปดูเต็มจอ · เวลา / % / ผู้บันทึก · เปลี่ยนรูป
 *  (รูปใหม่ขึ้นให้ดูก่อน กด "บันทึกรูปนี้" จึงเปลี่ยนจริง — กันเลือกรูปผิดแล้วทับรูปเดิมทันที) */
function EvChargeDetail({ charge: c, onClose }: { charge: EvCharge; onClose: () => void }) {
  const toast = useYard((s) => s.toast)
  const [view, setView] = useState<number | null>(null)
  const [edit, setEdit] = useState<{ key: PhotoKey; photo: string; busy: boolean } | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const pickFor = useRef<PhotoKey>('vinPhoto')
  const token = useRef(0)
  const shown = PHOTO_SLOTS.map((p) => c[p.key]).filter(Boolean)
  const labelOf = (k: PhotoKey) => PHOTO_SLOTS.find((p) => p.key === k)!.label

  const choose = (key: PhotoKey) => { pickFor.current = key; fileRef.current?.click() }
  const onFile = async (f: File) => {
    const key = pickFor.current
    const my = ++token.current
    setEdit({ key, photo: '', busy: true })
    try {
      const small = await compressToDataUrl(f, 900)
      if (my !== token.current) return
      setEdit({ key, photo: small, busy: true })
      const url = await storePhoto(small)
      if (my === token.current) setEdit({ key, photo: url, busy: false })
    } catch {
      if (my === token.current) { setEdit(null); toast('err', 'อ่านรูปไม่สำเร็จ — ลองใหม่อีกครั้ง') }
    }
  }
  const saveEdit = async () => {
    if (!edit || edit.busy || !edit.photo) return
    const next: EvCharge = { ...c, [edit.key]: edit.photo, updatedAt: Date.now() }
    const label = labelOf(edit.key)
    token.current++
    setEdit(null)
    const landed = useEvCharging.getState().save(next)
    toast('ok', `เปลี่ยน${label} ${c.vin.slice(-6)} แล้ว`)
    if (!(await landed)) toast('err', `EV ${c.vin.slice(-6)} ยังขึ้นระบบไม่ได้ — เก็บไว้ในเครื่องแล้ว จะส่งให้อัตโนมัติ`)
  }
  const cancelEdit = () => { token.current++; setEdit(null) }

  const when = (ts: number, by: string) => (ts ? `${fmtEvDate(ts)} ${fmtEvTime(ts)}${by ? ` · ${by}` : ''}` : '—')
  const info: [string, string][] = [
    ['เริ่มชาร์จ', when(c.beforeAt, c.beforeBy)],
    ['ชาร์จเสร็จ', isCharging(c) ? 'ยังชาร์จอยู่' : when(c.afterAt, c.afterBy)],
    ['เวลาชาร์จ', `${fmtDuration(chargeMs(c))}${c.pauses?.length ? ` · พักรวม ${fmtDuration(pausedMs(c))}` : ''}`],
    ['Remark', c.remark || '—'],
  ]

  // the photo viewer sits beside the backdrop, not inside it: React bubbles its clicks up the component
  // tree, and inside the backdrop its close button would close this sheet too
  return createPortal(<>
    <div className="fixed inset-0 z-[80] flex items-end justify-center" style={{ background: 'rgba(15,23,42,0.45)' }} onClick={onClose}>
      <div className="w-full max-w-md rounded-t-2xl p-4 pb-6 pop space-y-3" style={{ background: 'var(--panel)', maxHeight: '88vh', overflowY: 'auto' }}
        onClick={(e) => e.stopPropagation()} role="dialog" aria-label={`รายละเอียด ${c.vin}`} data-ev-detail={c.vin}>
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <div className="mono text-[15px] font-bold truncate">{c.vin}</div>
            <div className="text-[12px]" style={{ color: 'var(--muted)' }}>{[c.model, c.color, c.from && `From ${c.from}`].filter(Boolean).join(' · ') || '—'}</div>
          </div>
          <button onClick={onClose} aria-label="ปิด" className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0" style={{ border: '1px solid var(--line)' }}>
            <X size={15} />
          </button>
        </div>
        <BatteryPack pct={isCharging(c) ? c.beforePct : c.afterPct} charging={isCharging(c) && !openPause(c)} height={22}
          label={isCharging(c) ? `เริ่ม ${fmtPct(c.beforePct)}` : `${fmtPct(c.beforePct)} → ${fmtPct(c.afterPct)}`} />
        <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12.5px]" data-ev-detail-info>
          {info.map(([k, v]) => (
            <div key={k} className="contents">
              <div style={{ color: 'var(--muted)' }}>{k}</div>
              <div className="font-semibold tabular min-w-0 break-words">{v}</div>
            </div>
          ))}
        </div>
        <div className="grid grid-cols-3 gap-2">
          {PHOTO_SLOTS.map((p) => {
            const src = c[p.key]
            const pending = edit?.key === p.key ? edit : null
            return (
              <div key={p.key} className="space-y-1.5" data-ev-detail-photo={p.key}>
                <div className="text-[11px] font-bold" style={{ color: 'var(--muted)' }}>{p.label}</div>
                {pending ? (
                  <div className="relative">
                    {pending.photo
                      ? <img src={pending.photo} alt={`${p.label} (รูปใหม่)`} className="w-full rounded-lg object-cover" style={{ aspectRatio: '3 / 4', border: `2px solid ${EV_ACCENT}` }} />
                      : <div className="w-full rounded-lg" style={{ aspectRatio: '3 / 4', background: 'var(--chip)' }} />}
                    <span className="absolute top-1 left-1 px-1.5 rounded text-[10px] font-bold text-white" style={{ background: EV_ACCENT }}>
                      {pending.busy ? 'กำลังอัปโหลด…' : 'รูปใหม่'}
                    </span>
                  </div>
                ) : src ? (
                  <button onClick={() => setView(shown.indexOf(src))} className="block w-full cursor-zoom-in" aria-label={`ดู${p.label}`}>
                    <img src={src} alt={p.label} className="w-full rounded-lg object-cover" style={{ aspectRatio: '3 / 4', border: '1px solid var(--line)' }} />
                  </button>
                ) : (
                  <div className="w-full rounded-lg flex items-center justify-center text-[11px]" style={{ aspectRatio: '3 / 4', background: 'var(--chip)', color: 'var(--faint)' }}>ไม่มีรูป</div>
                )}
                {pending ? (
                  <div className="grid gap-1">
                    <button onClick={saveEdit} disabled={pending.busy || !pending.photo} data-ev-photo-save
                      className="py-1.5 rounded-lg text-[11.5px] font-bold text-white disabled:opacity-40" style={{ background: EV_ACCENT }}>บันทึกรูปนี้</button>
                    <button onClick={cancelEdit} className="py-1.5 rounded-lg text-[11.5px] font-semibold" style={{ border: '1px solid var(--line)' }}>ยกเลิก</button>
                  </div>
                ) : (
                  <button onClick={() => choose(p.key)} disabled={!!edit} data-ev-photo-edit={p.key}
                    className="w-full py-1.5 rounded-lg text-[11.5px] font-semibold flex items-center justify-center gap-1 disabled:opacity-40"
                    style={{ border: '1px solid var(--line-strong)', color: 'var(--muted)' }}>
                    <RefreshCw size={12} /> {src ? 'เปลี่ยนรูป' : 'เพิ่มรูป'}
                  </button>
                )}
              </div>
            )
          })}
        </div>
        {/* no `capture`: the phone offers camera or photo library */}
        <input ref={fileRef} type="file" accept="image/*" className="hidden" data-ev-detail-input
          onChange={(e) => { if (e.target.files?.[0]) void onFile(e.target.files[0]); e.target.value = '' }} />
      </div>
    </div>
    {view != null && shown.length > 0 && <PhotoLightbox photos={shown} index={Math.max(0, view)} onClose={() => setView(null)} />}
  </>, document.body)
}

// ── หน้าแรกของสถานี: สรุปวันนี้ + รถที่กำลังชาร์จ ─────────────────────────────

export function EvStationHome({ onPick }: { onPick: (vin: string) => void }) {
  const list = useSiteCharges()
  const cloudMissing = useEvCharging((s) => s.cloudMissing)
  const pausesMissing = useEvCharging((s) => s.pausesMissing)
  const pendingN = useEvCharging((s) => Object.keys(s.pending).length)
  const now = useMinuteTick()
  const charging = list.filter(isCharging)
  const use = chargerUse(list, useChargerLimit())
  const today = dailySummary(list).find((d) => d.day === dateKey(new Date()))
  // finished rounds, newest first, grouped by the day they finished: today and yesterday come with the
  // station's own load; older days only when asked (one fetch, kept here — the station's 2-minute refresh
  // stays at two days, so the history costs nothing until someone looks back)
  const site = useYard((s) => s.currentSite) ?? null
  const [back, setBack] = useState(0) // extra days loaded beyond yesterday
  const [older, setOlder] = useState<EvCharge[]>([])
  const [loadingOlder, setLoadingOlder] = useState(false)
  useEffect(() => { setBack(0); setOlder([]) }, [site])
  const loadOlder = async () => {
    if (loadingOlder) return
    const days = back ? back * 2 : 7
    setLoadingOlder(true)
    try {
      const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - days)
      const rows = await fetchEvCharges(site, d.getTime())
      if (rows) { setOlder(rows); setBack(days) }
    } finally { setLoadingOlder(false) }
  }
  const done = useMemo(() => {
    const byId = new Map<string, EvCharge>()
    for (const c of older) if (c.afterAt) byId.set(c.id, c)
    for (const c of list) {
      if (!c.afterAt) { byId.delete(c.id); continue }
      const o = byId.get(c.id)
      if (!o || (o.updatedAt ?? 0) <= (c.updatedAt ?? 0)) byId.set(c.id, c)
    }
    return [...byId.values()].sort((a, b) => b.afterAt - a.afterAt)
  }, [list, older])
  const doneDays = useMemo(() => {
    const out: { day: string; items: EvCharge[] }[] = []
    for (const c of done) {
      const k = dateKey(new Date(c.afterAt))
      const g = out[out.length - 1]
      if (g && g.day === k) g.items.push(c); else out.push({ day: k, items: [c] })
    }
    return out
  }, [done])
  const todayKey = dateKey(new Date())
  const yKey = (() => { const d = new Date(); d.setDate(d.getDate() - 1); return dateKey(d) })()
  const dayLabel = (k: string) => (k === todayKey ? 'วันนี้' : k === yKey ? 'เมื่อวาน' : fmtDayKey(k))
  const [ym, setYm] = useState(monthKey)
  const [picking, setPicking] = useState(false)
  const [detailId, setDetailId] = useState<string | null>(null)
  const detail = detailId ? (list.find((c) => c.id === detailId) ?? older.find((c) => c.id === detailId)) : undefined
  const { months } = useEvMonths()
  const month = months.find((m) => m.ym === ym)

  return (
    <div className="space-y-3">
      {cloudMissing && (
        <div className="panel p-3 text-[12px]" style={{ color: 'var(--st-damage)', borderColor: '#fca5a5' }}>
          ยังบันทึกขึ้นระบบไม่ได้ {pendingN ? `(ค้างในเครื่อง ${pendingN} รายการ จะส่งให้อัตโนมัติ)` : ''} — แจ้งผู้ดูแลให้รัน supabase-ev-charging.sql
        </div>
      )}
      {!cloudMissing && pausesMissing && (
        <div className="panel p-3 text-[12px]" style={{ color: EV_PAUSE, borderColor: EV_PAUSE + '88' }} data-ev-pauses-missing>
          การหยุดพักยังไม่ส่งถึงเครื่องอื่น — รถที่หยุดพักจากมือถือเครื่องอื่นจะขึ้นว่ากำลังชาร์จ · แจ้งผู้ดูแลให้รัน supabase-ev-charging.sql
        </div>
      )}
      {/* 4 การ์ด: วันนี้ 3 ใบ + รวมทั้งเดือน (แตะเพื่อเลือกเดือนย้อนหลัง) */}
      <div className="grid grid-cols-4 gap-2">
        {[
          ['เสร็จวันนี้', `${today?.finished ?? 0}`, 'คัน'],
          ['เฉลี่ย/คัน', today?.finished ? fmtDuration(today.avgMs).replace(' ชม.', '') : '—', 'ชม.'],
          // cars on a charger / chargers the yard has — a paused car has left its charger
          ['กำลังชาร์จ', `${use.used}/${use.limit}`, charging.some(isPaused) ? `หัว · พัก ${charging.filter(isPaused).length}` : 'หัวชาร์จ'],
        ].map(([label, v, unit]) => (
          <div key={label} className="panel px-1 py-3 text-center" {...(label === 'กำลังชาร์จ' ? { 'data-ev-chargers': `${use.used}/${use.limit}` } : {})}>
            <div className="text-[10.5px] font-bold whitespace-nowrap" style={{ color: 'var(--muted)' }}>{label}</div>
            <div className="text-[22px] font-bold tabular leading-tight" style={{ color: label === 'กำลังชาร์จ' && use.full ? 'var(--st-damage)' : EV_ACCENT }}>{v}</div>
            <div className="text-[10.5px]" style={{ color: 'var(--muted)' }}>{unit}</div>
          </div>
        ))}
        <button className="panel px-1 py-3 text-center transition active:scale-95" onClick={() => setPicking(true)}
          data-ev-month={ym} aria-label={`รวมทั้งเดือน ${fmtMonth(ym)} — แตะเพื่อเลือกเดือน`} style={{ touchAction: 'manipulation' }}>
          <div className="text-[10.5px] font-bold whitespace-nowrap" style={{ color: 'var(--muted)' }}>รวมทั้งเดือน</div>
          <div className="text-[22px] font-bold tabular leading-tight" style={{ color: EV_ACCENT }} data-ev-month-stat="finished">{month?.finished ?? 0}</div>
          <div className="text-[10.5px] flex items-center justify-center gap-0.5 whitespace-nowrap" style={{ color: EV_ACCENT }}>
            {fmtMonth(ym).split(' ')[0]}{ym.slice(0, 4) !== monthKey().slice(0, 4) ? ` ${ym.slice(2, 4)}` : ''} <ChevronDown size={12} />
          </div>
        </button>
      </div>
      {picking && <EvMonthSheet months={months} value={ym} onPick={(v) => { setYm(v); setPicking(false) }} onClose={() => setPicking(false)} />}

      {use.full && (
        <div className="panel p-3 flex items-start gap-2 text-[12.5px] font-semibold" style={{ color: 'var(--st-damage)', borderColor: '#fca5a5' }} data-ev-full>
          <Ban size={16} className="shrink-0 mt-[1px]" />
          <span>{chargersFullText(use)}</span>
        </div>
      )}

      <div className="panel p-3">
        <div className="text-[11px] font-bold uppercase tracking-wider mb-2" style={{ color: 'var(--muted)' }}>
          กำลังชาร์จ · แตะเพื่อบันทึกหลังชาร์จ
        </div>
        {charging.length === 0 && <div className="text-[12.5px] py-2" style={{ color: 'var(--muted)' }}>ยังไม่มีรถที่ชาร์จค้างอยู่ — สแกนวินเพื่อเริ่มชาร์จ</div>}
        <div className="space-y-1.5">
          {charging.map((c) => {
            const pause = openPause(c)
            return (
              <button key={c.id} onClick={() => onPick(c.vin)} data-ev-open={c.vin} data-ev-paused={pause ? '1' : undefined}
                className="w-full p-2.5 rounded-xl text-left transition hover:bg-[var(--chip)]"
                style={{ border: `1px solid ${pause ? EV_PAUSE + '88' : 'var(--line)'}`, background: pause ? EV_PAUSE + '0d' : undefined, touchAction: 'manipulation' }}>
                <div className="flex items-center gap-3">
                  {pause
                    ? <Pause size={18} className="shrink-0" style={{ color: EV_PAUSE }} />
                    : <BatteryCharging size={18} className="ev-bolt shrink-0" style={{ color: EV_ACCENT }} />}
                  <div className="min-w-0 flex-1">
                    <div className="mono text-[13px] font-bold truncate">{c.vin}</div>
                    <div className="text-[11.5px]" style={{ color: 'var(--muted)' }}>
                      {c.model || '—'} · เริ่ม {fmtEvTime(c.beforeAt)}
                      {pause && <b style={{ color: EV_PAUSE }}> · หยุดพัก {fmtEvTime(pause.at)}</b>}
                    </div>
                  </div>
                  <div className="text-[12px] font-bold tabular" style={{ color: pause ? EV_PAUSE : EV_ACCENT }}>{fmtDuration(chargeMs(c, now))}</div>
                </div>
                <div className="mt-2" style={{ paddingLeft: 30 }}>
                  <BatteryPack pct={c.beforePct} charging={!pause} label={pause ? `หยุดพัก · เริ่ม ${fmtPct(c.beforePct)}` : `เริ่ม ${fmtPct(c.beforePct)}`} />
                </div>
              </button>
            )
          })}
        </div>
      </div>

      <div className="panel p-3" data-ev-history>
        <div className="text-[11px] font-bold uppercase tracking-wider mb-2" style={{ color: 'var(--muted)' }}>ประวัติชาร์จเสร็จ · แตะเพื่อดูรูป / แก้ไข</div>
        {doneDays.length === 0 && <div className="text-[12.5px] py-2" style={{ color: 'var(--muted)' }}>{back ? `ไม่มีรถที่ชาร์จเสร็จในช่วง ${back + 1} วันที่ผ่านมา` : 'วันนี้และเมื่อวานยังไม่มีรถที่ชาร์จเสร็จ'}</div>}
        <div className="space-y-3">
          {doneDays.map((g) => (
            <div key={g.day} data-ev-history-day={g.day}>
              <div className="flex items-center gap-2 px-0.5 mb-1">
                <span className="text-[12px] font-bold">{dayLabel(g.day)}</span>
                <span className="text-[11px] tabular" style={{ color: 'var(--muted)' }}>{g.day !== todayKey && g.day !== yKey ? '' : `${fmtDayKey(g.day)} · `}{g.items.length} คัน</span>
                <div className="flex-1" style={{ height: 1, background: 'var(--line)' }} />
              </div>
              <div className="space-y-1.5">
                {g.items.map((c) => (
                  <button key={c.id} onClick={() => setDetailId(c.id)} data-ev-done={c.vin}
                    className="w-full space-y-1 p-2 -mx-0.5 rounded-xl text-left transition hover:bg-[var(--chip)] active:bg-[var(--chip)]"
                    style={{ touchAction: 'manipulation' }}>
                    <div className="flex items-start gap-2">
                      <CheckCircle2 size={14} className="shrink-0 mt-[3px]" style={{ color: EV_ACCENT }} />
                      <div className="min-w-0 flex-1">
                        <div className="mono text-[13px] font-bold truncate">{c.vin}</div>
                        <div className="text-[11.5px]" style={{ color: 'var(--muted)' }}>{c.model || '—'} · เริ่ม {fmtEvTime(c.beforeAt)} · เสร็จ {fmtEvTime(c.afterAt)}{c.afterBy ? ` · ${c.afterBy}` : ''}</div>
                      </div>
                      <span className="tabular text-[12px] font-semibold shrink-0">{fmtDuration(chargeMs(c))}</span>
                      <ChevronRight size={15} className="shrink-0 mt-[2px]" style={{ color: 'var(--faint)' }} />
                    </div>
                    <div style={{ paddingLeft: 22 }}>
                      <BatteryPack pct={c.afterPct} height={20} label={`${fmtPct(c.beforePct)} → ${fmtPct(c.afterPct)}`} />
                    </div>
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
        {back < 28 && (
          <button onClick={() => void loadOlder()} disabled={loadingOlder} data-ev-history-more
            className="w-full mt-3 py-2.5 rounded-xl text-[13px] font-semibold btn justify-center disabled:opacity-50">
            <RefreshCw size={14} className={loadingOlder ? 'animate-spin' : ''} /> {loadingOlder ? 'กำลังโหลด…' : `ดูย้อนหลัง ${back ? back * 2 : 7} วัน`}
          </button>
        )}
      </div>
      {detail && <EvChargeDetail charge={detail} onClose={() => setDetailId(null)} />}
    </div>
  )
}

// ── ช่องรูป (บังคับ) ─────────────────────────────────────────────────────────

function EvPhotoSlot({ label, hint, photo, busy, onFile, onClear, slot }: {
  label: string; hint: string; photo: string; busy: boolean
  onFile: (f: File) => void; onClear: () => void; slot: string
}) {
  const camRef = useRef<HTMLInputElement>(null)
  const albumRef = useRef<HTMLInputElement>(null)
  const [view, setView] = useState(false)
  return (
    <div className="space-y-1.5">
      <div className="text-[12px] font-bold">{label} <span style={{ color: 'var(--st-damage)' }}>*</span></div>
      {photo ? (
        <div className="relative">
          <img src={photo} alt={label} onClick={() => setView(true)} data-ev-photo={slot}
            className="w-full rounded-xl object-cover cursor-zoom-in" style={{ height: 170, border: '1px solid var(--line)' }} />
          {busy && <div className="absolute inset-0 rounded-xl flex items-center justify-center text-[12px] font-bold text-white" style={{ background: 'rgba(15,23,42,.45)' }}>กำลังอัปโหลด…</div>}
          <button onClick={onClear} title="ถ่ายใหม่" aria-label={`ลบ${label}`}
            className="absolute top-2 right-2 rounded-full flex items-center justify-center"
            style={{ width: 28, height: 28, background: '#0f172a', color: '#fff' }}>
            <X size={14} />
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-2">
          <button onClick={() => camRef.current?.click()} disabled={busy}
            className="flex flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed py-5 text-[12.5px] font-semibold disabled:opacity-50"
            style={{ borderColor: '#fca5a5', color: 'var(--st-damage)' }}>
            <Camera size={20} /> ถ่ายรูป
          </button>
          <button onClick={() => albumRef.current?.click()} disabled={busy}
            className="flex flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed py-5 text-[12.5px] font-semibold disabled:opacity-50"
            style={{ borderColor: 'var(--line-strong)', color: 'var(--muted)' }}>
            <Images size={20} /> อัลบั้ม
          </button>
        </div>
      )}
      {!photo && <div className="text-[11px]" style={{ color: 'var(--muted)' }}>{hint}</div>}
      <input ref={camRef} type="file" accept="image/*" capture="environment" className="hidden" data-ev-input={slot}
        onChange={(e) => { if (e.target.files?.[0]) onFile(e.target.files[0]); e.target.value = '' }} />
      <input ref={albumRef} type="file" accept="image/*" className="hidden" data-ev-album={slot}
        onChange={(e) => { if (e.target.files?.[0]) onFile(e.target.files[0]); e.target.value = '' }} />
      {view && photo && <PhotoLightbox photos={[photo]} index={0} onClose={() => setView(false)} />}
    </div>
  )
}

/** รูป 1 ช่อง: ย่อ → อัปโหลด (ลิงก์สั้น) · ลบ/ถ่ายใหม่ได้ · ผลที่มาช้าของรูปเก่าถูกทิ้ง */
function usePhoto() {
  const [photo, setPhoto] = useState('')
  const [busy, setBusy] = useState(false)
  const token = useRef(0)
  const take = async (file: File): Promise<void> => {
    const my = ++token.current
    setBusy(true)
    try {
      const small = await compressToDataUrl(file, 900)
      if (my !== token.current) return
      setPhoto(small)
      storePhoto(small).then((url) => { if (my === token.current) { setPhoto(url); setBusy(false) } })
    } catch {
      if (my === token.current) setBusy(false)
    }
  }
  const clear = () => { token.current++; setPhoto(''); setBusy(false) }
  return { photo, busy, take, clear }
}

/** รูปหน้าจอแบต + ช่อง % ที่พนักงานพิมพ์ตามหน้าจอ */
function useBatteryShot() {
  const ph = usePhoto()
  const [pct, setPct] = useState('')
  return { ...ph, pct, edit: setPct, value: parsePct(pct) }
}

function PctField({ shot, label }: { shot: ReturnType<typeof useBatteryShot>; label: string }) {
  const bad = shot.pct.trim() !== '' && shot.value == null
  return (
    <div className="space-y-1.5">
      <div className="text-[12px] font-bold">{label} <span style={{ color: 'var(--st-damage)' }}>*</span></div>
      {/* the one value the operator must type — a full-width bold red frame, tap anywhere in it to type */}
      {/* the size sits on the frame: phone CSS pins Ops inputs to max(16px, 1em), so 1em must be 36px */}
      <label className="flex items-center w-full rounded-2xl overflow-hidden cursor-text text-[36px] leading-none" data-ev-pct-box
        style={{ border: '3px solid var(--st-damage)', background: 'rgba(255,59,48,0.06)', boxShadow: '0 0 0 3px rgba(255,59,48,0.14)' }}>
        {/* invisible twin of the % sign keeps the number centred in the frame */}
        <span aria-hidden className="pl-5 text-[26px] font-extrabold invisible">%</span>
        <input value={shot.pct} onChange={(e) => shot.edit(e.target.value)} inputMode="numeric" pattern="[0-9]*" enterKeyHint="done"
          data-ev-pct={label} aria-label={label}
          className="flex-1 min-w-0 w-full px-2 py-3 text-[1em] leading-none font-extrabold tabular text-center bg-transparent outline-none" />
        <span className="pr-5 text-[26px] font-extrabold" style={{ color: 'var(--st-damage)' }}>%</span>
      </label>
      <div className="text-[11.5px]" style={{ color: bad ? 'var(--st-damage)' : 'var(--muted)' }}>
        {bad ? 'กรอกตัวเลข 0–100' : 'ใส่ตัวเลข % แบตตามที่เห็นบนหน้าจอรถ'}
      </div>
    </div>
  )
}

const REMARK_CHIPS = ['แบตต่ำ', 'Jump start', 'รถขาย']

// ── รถ 1 คัน: ก่อนชาร์จ / หลังชาร์จ ─────────────────────────────────────────

export function EvChargePanel({ vin, cells, unitModel, unitColor, onClose, onOpen }: {
  vin: string; cells: Record<string, string>; unitModel?: string; unitColor?: string; onClose: () => void
  /** เปิดรถอีกคัน (จากรายการรถที่อยู่บนหัวชาร์จ ตอนหัวเต็ม) */
  onOpen?: (vin: string) => void
}) {
  const toast = useYard((s) => s.toast)
  const list = useSiteCharges()
  const open = openChargeOf(list, vin)
  const use = chargerUse(list, useChargerLimit())
  const now = useMinuteTick()
  const vinShot = usePhoto()
  const shot = useBatteryShot()
  const [remark, setRemark] = useState(open?.remark ?? '')
  const [saving, setSaving] = useState(false)
  const [viewPhotos, setViewPhotos] = useState<string[] | null>(null)
  const [ask, setAsk] = useState<EvAsk | null>(null)

  const model = evModelOf(cells, unitModel || open?.model || '')
  const color = (cells['Color'] || unitColor || open?.color || '').trim()
  const from = (cells['From'] || open?.from || '').trim()
  const last = list.find((c) => c.vin === vin && !isCharging(c))

  const missing: string[] = []
  if (!open && !vinShot.photo) missing.push('รูปเลขวิน')
  if (!shot.photo) missing.push(open ? 'รูปหลังชาร์จ' : 'รูปก่อนชาร์จ')
  if (shot.value == null) missing.push(open ? '% หลังชาร์จ' : '% ก่อนชาร์จ')
  const uploading = vinShot.busy || shot.busy
  const canSave = !missing.length && !uploading && !saving

  // ช่องในชีตของรถ: สรุปรอบชาร์จ + % SOC = ค่าที่เพิ่งบันทึก (ก่อนชาร์จตอนเริ่ม · หลังชาร์จตอนจบ) ให้หน้า Units เห็นค่าล่าสุด
  const writeCell = (c: EvCharge) => {
    if (!useTracking.getState().rows[vin]) return
    const soc = c.afterAt ? c.afterPct : c.beforePct
    useTracking.getState().updateCells(vin, { [EV_CELL]: evCellText(c), ...(soc != null ? { [SOC_CELL]: String(soc) } : {}) }, 'scan')
  }

  const paused = open ? openPause(open) : undefined
  // this panel was on the car's open round and that round has just been finished elsewhere (another phone,
  // the charger's QR): say so and leave — it must not quietly turn into the "before charge" form with the
  // after-charge % and photo sitting in the start fields
  const hadOpen = useRef(!!open)
  const selfDone = useRef(false)
  useEffect(() => {
    if (open) { hadOpen.current = true; return }
    if (!hadOpen.current || selfDone.current) return
    hadOpen.current = false
    const fin = useEvCharging.getState().charges
    const last = Object.values(fin).filter((c) => c.vin === vin && !isCharging(c)).sort((a, b) => b.afterAt - a.afterAt)[0]
    toast('info', `${vin.slice(-6)} บันทึกหลังชาร์จไปแล้ว${last ? ` (${fmtEvTime(last.afterAt)} โดย ${last.afterBy || '—'})` : ''}`)
    onClose()
  }, [open?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  // a NEW car while every charger is taken: no form — the cars on the chargers are listed to be finished first
  const blocked = !open && use.full && !saving
  // that is decided from this phone's list, and a finish made with the charger's QR sticker sends no signal —
  // so ask the cloud before telling the worker the chargers are full (the card goes by itself if one is free)
  const cachedFull = !open && use.full
  const [checking, setChecking] = useState(false)
  const recheck = async () => { setChecking(true); try { await freshChargerUse() } finally { setChecking(false) } }
  useEffect(() => { if (cachedFull) void recheck() }, [cachedFull, vin]) // eslint-disable-line react-hooks/exhaustive-deps
  /** หยุดพัก / เริ่มชาร์จต่อ — บันทึกทันที (ไม่ต้องถ่ายรูป) แล้วกลับหน้าสแกน */
  const togglePause = () => {
    if (!open || saving) return
    if (paused) { void applyPause('resume'); return }
    // a mistaken tap stops the clock on a car still plugged in — ask once before pausing
    setAsk({ title: `หยุดพักการชาร์จ ${vin.slice(-6)} ?`, body: 'เวลาชาร์จจะหยุดนับจนกว่าจะกด "เริ่มชาร์จต่อ"', color: EV_PAUSE, onOk: () => void applyPause('pause') })
  }
  const applyPause = async (want: 'pause' | 'resume') => {
    if (!open) return
    // the list may have refreshed while the question was up — act on the newest copy of the round
    const base = useEvCharging.getState().charges[open.id] ?? open
    if ((want === 'pause') === !!openPause(base)) { toast('info', want === 'pause' ? `${vin.slice(-6)} หยุดพักอยู่แล้ว` : `${vin.slice(-6)} กำลังชาร์จอยู่แล้ว`); onClose(); return }
    if (want === 'resume') {
      // ชาร์จต่อ = เสียบกลับเข้าหัวชาร์จ — ต้องมีหัวว่าง (นับจากข้อมูลล่าสุดของคลาวด์)
      setSaving(true)
      const u = await freshChargerUse()
      const cur = useEvCharging.getState().charges[open.id] ?? base
      if (!isCharging(cur) || !openPause(cur)) { setSaving(false); toast('info', `${vin.slice(-6)} ${isCharging(cur) ? 'กำลังชาร์จอยู่แล้ว' : 'บันทึกหลังชาร์จไปแล้ว'}`); onClose(); return }
      if (u.full) { setSaving(false); toast('err', chargersFullText(u)); return }
    }
    const by = useYard.getState().currentUser
    const c = want === 'resume' ? resumeCharge(useEvCharging.getState().charges[open.id] ?? base, by) : pauseCharge(base, by)
    setSaving(true)
    const landed = useEvCharging.getState().save(c)
    writeCell(c)
    const ended = want === 'resume' ? c.pauses?.[c.pauses.length - 1] : undefined
    toast('ok', ended
      ? `ชาร์จต่อ ${vin.slice(-6)} · พักไป ${fmtDuration((ended.until ?? ended.at) - ended.at)}`
      : `หยุดพัก ${vin.slice(-6)} · เวลาชาร์จหยุดเดินจนกว่าจะกดเริ่มชาร์จต่อ`)
    onClose()
    if (!(await landed)) toast('err', `EV ${vin.slice(-6)} ยังขึ้นระบบไม่ได้ — เก็บไว้ในเครื่องแล้ว จะส่งให้อัตโนมัติ`)
  }

  const save = () => {
    if (!canSave || shot.value == null) return
    if (open && shot.value < (open.beforePct ?? 0)) {
      setAsk({ title: '% หลังชาร์จน้อยกว่าก่อนชาร์จ', body: `หลังชาร์จ ${shot.value}% · ก่อนชาร์จ ${open.beforePct}% — บันทึกต่อไหม`, color: EV_ACCENT, onOk: () => void commit() })
      return
    }
    void commit()
  }
  const commit = async () => {
    if (shot.value == null) return
    if (!open) {
      // เริ่มคันใหม่ = ใช้หัวชาร์จ 1 หัว — นับจากข้อมูลล่าสุดของคลาวด์ (อีกเครื่องอาจเพิ่งเริ่มคันอื่น)
      setSaving(true)
      const u = await freshChargerUse()
      // another phone started this very car meanwhile — the panel now shows its "after charge" step
      if (openChargeOf(siteChargesNow(), vin)) { setSaving(false); toast('info', `${vin.slice(-6)} เริ่มชาร์จไปแล้ว (อีกเครื่อง)`); return }
      if (u.full) { setSaving(false); toast('err', chargersFullText(u)); return }
    }
    if (open) {
      // recorded on another phone / by the charger's QR while this panel was open — that record stands
      const cur = useEvCharging.getState().charges[open.id]
      if (cur && !isCharging(cur)) { toast('info', `${vin.slice(-6)} บันทึกหลังชาร์จไปแล้ว (${fmtEvTime(cur.afterAt)} โดย ${cur.afterBy || '—'})`); onClose(); return }
    }
    const by = useYard.getState().currentUser
    const at = Date.now()
    let c: EvCharge
    if (open) {
      // finishing during a pause ends the pause at the same moment — the charge time stops where the pause began
      c = { ...resumeCharge(open, by, at), remark: remark.trim(), afterPhoto: shot.photo, afterPct: shot.value, afterAt: at, afterBy: by, updatedAt: at }
    } else {
      c = {
        id: evChargeId(vin, at), site: useYard.getState().currentSite ?? undefined, vin, model, color, from, remark: remark.trim(),
        vinPhoto: vinShot.photo, beforePhoto: shot.photo, beforePct: shot.value, beforeAt: at, beforeBy: by,
        afterPhoto: '', afterPct: null, afterAt: 0, afterBy: '', updatedAt: at,
      }
    }
    // the round lands on this device at once (store + sheet cell) and the panel closes — the cloud write
    // carries on behind it, so a slow yard network never holds the operator on this screen
    setSaving(true)
    selfDone.current = true
    const landed = useEvCharging.getState().save(c)
    writeCell(c)
    toast('ok', open ? `ชาร์จเสร็จ ${vin.slice(-6)} · ${fmtPct(c.beforePct)} → ${fmtPct(c.afterPct)} · ${fmtDuration(chargeMs(c))}` : `เริ่มชาร์จ ${vin.slice(-6)} · ${fmtPct(c.beforePct)}`)
    onClose()
    if (!(await landed)) toast('err', `EV ${vin.slice(-6)} ยังขึ้นระบบไม่ได้ — เก็บไว้ในเครื่องแล้ว จะส่งให้อัตโนมัติ`)
  }

  const toggleChip = (t: string) => {
    const parts = remark.split('/').map((s) => s.trim()).filter(Boolean)
    setRemark((parts.includes(t) ? parts.filter((p) => p !== t) : [...parts, t]).join('/'))
  }

  return (
    <div className="space-y-3" data-ev-panel={open ? 'after' : 'before'}>
      {/* car */}
      <div className="panel p-3 flex items-center gap-3">
        <div className="w-11 h-11 rounded-xl flex items-center justify-center shrink-0" style={{ background: EV_ACCENT + '18', color: EV_ACCENT }}>
          <BatteryCharging size={22} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="mono text-[14px] font-bold truncate">{vin}</div>
          <div className="text-[12px]" style={{ color: 'var(--muted)' }}>{[model, color, from && `From ${from}`].filter(Boolean).join(' · ') || '—'}</div>
          {!open && last && <div className="text-[11px] mt-0.5" style={{ color: 'var(--muted)' }}>ครั้งก่อน: {evCellText(last)}</div>}
        </div>
        <button onClick={onClose} aria-label="ปิด" className="w-8 h-8 rounded-lg flex items-center justify-center" style={{ border: '1px solid var(--line)' }}>
          <X size={15} />
        </button>
      </div>

      {open && (
        <div className="panel p-3 space-y-3" style={{ borderColor: (paused ? EV_PAUSE : EV_ACCENT) + '66' }} data-ev-state={paused ? 'paused' : 'charging'}>
          <div className="flex items-center gap-3">
            {open.beforePhoto && (
              // tap to see it full size — the before-charge screen, then the VIN label photo
              <button onClick={() => setViewPhotos([open.beforePhoto, open.vinPhoto].filter(Boolean))} aria-label="ดูรูปก่อนชาร์จ" data-ev-before-thumb
                className="shrink-0 rounded-lg cursor-zoom-in" style={{ touchAction: 'manipulation' }}>
                <img src={open.beforePhoto} alt="ก่อนชาร์จ" className="w-16 h-16 rounded-lg object-cover" style={{ border: '1px solid var(--line)' }} />
              </button>
            )}
            <div className="flex-1 min-w-0 text-[12.5px]">
              <div className="font-bold" style={{ color: paused ? EV_PAUSE : EV_ACCENT }}>
                {paused ? 'หยุดพัก' : 'กำลังชาร์จ'} · ก่อนชาร์จ {fmtPct(open.beforePct)}
              </div>
              <div style={{ color: 'var(--muted)' }}>เริ่ม {fmtEvTime(open.beforeAt)} โดย {open.beforeBy || '—'}</div>
              {paused && <div style={{ color: EV_PAUSE }}>พักตั้งแต่ {fmtEvTime(paused.at)} โดย {paused.by || '—'}</div>}
              <div className="mt-1.5"><BatteryPack pct={open.beforePct} charging={!paused} height={22} label={paused ? `หยุดพัก · เริ่ม ${fmtPct(open.beforePct)}` : `เริ่ม ${fmtPct(open.beforePct)}`} /></div>
            </div>
            <div className="text-right shrink-0">
              <div className="flex items-center justify-end gap-1 text-[13px] font-bold tabular" style={{ color: paused ? EV_PAUSE : undefined }} data-ev-charge-time>
                <Clock size={14} /> {fmtDuration(chargeMs(open, now))}
              </div>
              {(open.pauses?.length ?? 0) > 0 && (
                <div className="text-[11px] tabular" style={{ color: 'var(--muted)' }} data-ev-paused-time>พักรวม {fmtDuration(pausedMs(open, now))}</div>
              )}
            </div>
          </div>
          <button onClick={togglePause} disabled={saving} data-ev-pause={paused ? 'resume' : 'pause'}
            className="w-full py-3 rounded-xl text-[14.5px] font-bold flex items-center justify-center gap-2 transition active:scale-[.98] disabled:opacity-50"
            style={paused
              ? { background: EV_ACCENT, color: '#fff', touchAction: 'manipulation' }
              : { background: EV_PAUSE + '14', color: EV_PAUSE, border: `2px solid ${EV_PAUSE}`, touchAction: 'manipulation' }}>
            {paused ? <><Play size={17} fill="currentColor" /> เริ่มชาร์จต่อ</> : <><Pause size={17} fill="currentColor" /> หยุดพัก</>}
          </button>
          {paused && use.full && (
            <div className="text-[11.5px] font-semibold text-center" style={{ color: 'var(--st-damage)' }} data-ev-resume-full>
              หัวชาร์จเต็ม {use.used}/{use.limit} หัว — ชาร์จต่อได้เมื่อบันทึกหลังชาร์จ (หรือหยุดพัก) คันอื่นก่อน
            </div>
          )}
        </div>
      )}

      {blocked ? (
        <div className="panel p-4 space-y-3" style={{ borderColor: '#fca5a5' }} data-ev-blocked>
          <div className="flex items-start gap-2.5">
            <Ban size={22} className="shrink-0" style={{ color: 'var(--st-damage)' }} />
            <div>
              <div className="text-[15px] font-bold" style={{ color: 'var(--st-damage)' }}>ชาร์จคันต่อไปไม่ได้ · หัวชาร์จเต็ม {use.used}/{use.limit} หัว</div>
              <div className="text-[12.5px] mt-0.5" style={{ color: 'var(--muted)' }}>กรุณาบันทึกหลังชาร์จคันก่อนหน้า (หรือกดหยุดพักคันที่ถอดสายแล้ว) แล้วสแกนคันนี้ใหม่</div>
              <div className="text-[11.5px] mt-1" style={{ color: 'var(--faint)' }}>จำนวนหัวชาร์จไม่ตรงกับหน้างาน? แจ้งแอดมินให้ตั้งที่เมนู EV Charging</div>
            </div>
          </div>
          <div className="space-y-1.5">
            {use.cars.map((c) => (
              <button key={c.id} onClick={() => onOpen?.(c.vin)} data-ev-blocked-car={c.vin}
                className="w-full flex items-center gap-2 p-2.5 rounded-xl text-left transition active:scale-[.99]"
                style={{ border: '1px solid var(--line-strong)', touchAction: 'manipulation' }}>
                <BatteryCharging size={16} className="shrink-0" style={{ color: EV_ACCENT }} />
                <div className="min-w-0 flex-1">
                  <div className="mono text-[13px] font-bold truncate">{c.vin}</div>
                  <div className="text-[11.5px]" style={{ color: 'var(--muted)' }}>{c.model || '—'} · เริ่ม {fmtEvDate(c.beforeAt) === fmtEvDate(now) ? '' : fmtEvDate(c.beforeAt) + ' '}{fmtEvTime(c.beforeAt)} · {fmtPct(c.beforePct)}</div>
                </div>
                <span className="tabular text-[12px] font-semibold shrink-0">{fmtDuration(chargeMs(c, now))}</span>
                <span className="text-[11.5px] font-bold shrink-0" style={{ color: EV_ACCENT }}>บันทึกหลังชาร์จ</span>
                <ChevronRight size={15} className="shrink-0" style={{ color: 'var(--faint)' }} />
              </button>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button onClick={() => void recheck()} disabled={checking} data-ev-recheck className="py-3 rounded-xl text-[14px] font-bold btn justify-center disabled:opacity-50">
              <RefreshCw size={15} className={checking ? 'animate-spin' : ''} /> {checking ? 'กำลังตรวจ…' : 'ตรวจสอบอีกครั้ง'}
            </button>
            <button onClick={onClose} className="py-3 rounded-xl text-[14px] font-bold btn justify-center">กลับ</button>
          </div>
        </div>
      ) : (<>
      <div className="panel p-3 space-y-4">
        <div className="text-[11px] font-bold uppercase tracking-wider" style={{ color: EV_ACCENT }}>
          {open ? 'ขั้นที่ 2 · หลังชาร์จ' : 'ขั้นที่ 1 · ก่อนชาร์จ'}
        </div>
        {!open && (
          <EvPhotoSlot slot="vin" label="รูปเลขวิน (Export Label)" hint="ถ่ายป้ายเลขวินของคันนี้ให้อ่านออก"
            photo={vinShot.photo} busy={vinShot.busy} onFile={(f) => { vinShot.take(f) }} onClear={vinShot.clear} />
        )}
        <EvPhotoSlot slot={open ? 'after' : 'before'} label={open ? 'รูปหน้าจอแบต หลังชาร์จ' : 'รูปหน้าจอแบต ก่อนชาร์จ'}
          hint="ถ่ายหน้าจอที่เห็นเปอร์เซ็นต์แบตชัด ๆ"
          photo={shot.photo} busy={shot.busy} onFile={(f) => { shot.take(f) }} onClear={shot.clear} />
        <PctField shot={shot} label={open ? '% หลังชาร์จ' : '% ก่อนชาร์จ'} />
        <div className="space-y-1.5">
          <div className="text-[12px] font-bold">Remark</div>
          <div className="flex gap-1.5 flex-wrap">
            {REMARK_CHIPS.map((t) => {
              const on = remark.split('/').map((s) => s.trim()).includes(t)
              return (
                <button key={t} onClick={() => toggleChip(t)} className="px-2.5 py-1 rounded-full text-[11.5px] font-semibold"
                  style={on ? { background: EV_ACCENT, color: '#fff' } : { background: 'var(--chip)', color: 'var(--muted)' }}>{t}</button>
              )
            })}
          </div>
          <input value={remark} onChange={(e) => setRemark(e.target.value)} placeholder="หมายเหตุ (ไม่บังคับ)"
            className="w-full px-3 py-2 rounded-xl text-[13px] bg-transparent outline-none" style={{ border: '1px solid var(--line-strong)' }} />
        </div>
      </div>

      <button onClick={save} disabled={!canSave} data-ev-save
        className="w-full py-3.5 rounded-2xl text-[15px] font-bold text-white transition disabled:opacity-40"
        style={{ background: EV_ACCENT, touchAction: 'manipulation' }}>
        {saving ? 'กำลังบันทึก…' : open ? 'บันทึกหลังชาร์จ' : 'บันทึกก่อนชาร์จ · เริ่มชาร์จ'}
      </button>
      {(missing.length > 0 || uploading) && (
        <div className="text-[11.5px] text-center" style={{ color: 'var(--st-damage)' }}>
          {uploading ? 'รอรูปอัปโหลดเสร็จ' : `ยังขาด: ${missing.join(' · ')}`}
        </div>
      )}
      </>)}
      {viewPhotos && viewPhotos.length > 0 && <PhotoLightbox photos={viewPhotos} index={0} onClose={() => setViewPhotos(null)} />}
      {ask && <EvConfirm ask={ask} onClose={() => setAsk(null)} />}
    </div>
  )
}
