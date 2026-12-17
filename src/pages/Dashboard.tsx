import { useEffect, useMemo, useRef, useState } from 'react'
import { Car, Hourglass, AlertTriangle, Truck, Activity, X, Search, LogOut, Pencil } from 'lucide-react'
import * as db from '../lib/db'
import { useYard, useUnits, useBlocks } from '../store/useYard'
import { useTrackingRows, useTracking } from '../store/useTracking'
import { useSiteClosedCount } from '../lib/useSiteHistory'
import { useVisits } from '../store/useVisits'
import { visitToTrackRow } from '../lib/visits'
import { makeT } from '../i18n'
import { ZONE_COLOR } from '../lib/sampleData'
import { deriveCarStatus, CAR_STATUS_META, CAR_STATUS_ORDER, PARKED_STATUSES, isWaitingRepair } from '../lib/carStatus'
import { rowsForSite, rowInSite, departedFromSite } from '../lib/siteScope'
import type { TrackRow } from '../lib/excelTracking'
import { pct, pos, timeAgo } from '../lib/format'
import { defectLabel } from '../lib/damageLabel'
import { useOps, isPreGateInQueue, isQueueComplete, queueProgress, gateInArrived, isIncomingLotItem, useRemoteRowsVersion } from '../store/useOps'
import { PageHead, ProgressBar, Stat } from '../components/ui'
import { YardSummary } from '../components/YardSummary'
import { STATUS_META } from '../lib/format'
import type { Unit } from '../types'

/** How many arrival lots the Pre Gate-in card lists before summarising the rest
 *  — the five KPI cards share a grid row, so this one growing without bound
 *  would stretch all of them. */
const PRE_GATEIN_LOT_LINES = 4

// ── VIN list popup ────────────────────────────────────────────────────────────
type PopupDef = { label: string; accent: string; units: Unit[] }

function VinPopup({ def, onClose }: { def: PopupDef; onClose: () => void }) {
  const lang = useYard(s => s.lang)
  const { setView, setFocus } = useYard()
  const [q, setQ] = useState('')

  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [onClose])

  const filtered = useMemo(() => {
    const qs = q.trim().toUpperCase()
    if (!qs) return def.units
    return def.units.filter(u =>
      u.vin.includes(qs) || u.modelName.toUpperCase().includes(qs) || (u.color ?? '').toUpperCase().includes(qs)
    )
  }, [def.units, q])

  const goUnit = (vin: string) => { setFocus(vin); setView('units'); onClose() }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: 'rgba(15,23,42,0.5)', backdropFilter: 'blur(4px)' }}
      onClick={onClose}
    >
      <div
        className="panel-solid glow-ring pop flex flex-col overflow-hidden w-full"
        style={{ maxWidth: 560, maxHeight: '88vh' }}
        onClick={e => e.stopPropagation()}
      >
        {/* header */}
        <div className="flex items-center justify-between px-5 py-4 border-b hairline shrink-0"
          style={{ borderLeft: `4px solid ${def.accent}` }}>
          <div>
            <div className="font-bold display text-[16px]" style={{ color: def.accent }}>{def.label}</div>
            <div className="text-[12px] mt-0.5" style={{ color: 'var(--muted)' }}>{def.units.length} รายการ</div>
          </div>
          <button className="btn btn-ghost p-2" onClick={onClose}><X size={17} /></button>
        </div>

        {/* search */}
        <div className="px-4 py-3 border-b hairline shrink-0">
          <div className="relative">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--muted)' }} />
            <input
              autoFocus
              className="w-full h-9 pl-8 pr-3 rounded-lg text-[13px] outline-none"
              style={{ background: 'var(--chip)', border: '1px solid var(--line)', color: 'var(--text)' }}
              placeholder="ค้นหา VIN / รุ่น / สี…"
              value={q}
              onChange={e => setQ(e.target.value)}
            />
          </div>
        </div>

        {/* list */}
        <div className="overflow-y-auto flex-1">
          {filtered.length === 0 ? (
            <div className="py-12 text-center text-[13px]" style={{ color: 'var(--faint)' }}>ไม่พบรายการ</div>
          ) : (
            <table className="w-full text-[12.5px]">
              <thead>
                <tr style={{ background: 'var(--panel-2)', position: 'sticky', top: 0, zIndex: 1 }}>
                  {['VIN', 'รุ่น', 'สี', 'สถานะ', 'ตำแหน่ง'].map(h => (
                    <th key={h} className="text-left px-4 py-2.5 font-semibold" style={{ color: 'var(--muted)', borderBottom: '1px solid var(--line-strong)' }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filtered.map((u, i) => {
                  const m = STATUS_META[u.status]
                  return (
                    <tr
                      key={u.vin}
                      onClick={() => goUnit(u.vin)}
                      className="cursor-pointer transition-colors"
                      style={{ background: i % 2 === 1 ? 'var(--panel-2)' : '#fff' }}
                      onMouseEnter={e => (e.currentTarget.style.background = 'var(--brand-soft)')}
                      onMouseLeave={e => (e.currentTarget.style.background = i % 2 === 1 ? 'var(--panel-2)' : '#fff')}
                    >
                      <td className="px-4 py-2.5 font-mono text-[12px] font-semibold" style={{ color: 'var(--brand)', letterSpacing: '0.04em' }}>
                        {u.vin}
                      </td>
                      <td className="px-4 py-2.5" style={{ color: 'var(--text)' }}>{u.modelName}</td>
                      <td className="px-4 py-2.5">
                        <span className="flex items-center gap-1.5">
                          {u.colorHex && <span className="w-3 h-3 rounded-full border border-white/30 shrink-0" style={{ background: u.colorHex, boxShadow: '0 0 0 1px var(--line)' }} />}
                          <span style={{ color: 'var(--muted)' }}>{u.color ?? '—'}</span>
                        </span>
                      </td>
                      <td className="px-4 py-2.5">
                        <span className="badge text-[11px]" style={{ color: m.color, background: m.bg, border: 'none' }}>
                          {lang === 'th' ? m.th : m.en}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[11.5px]" style={{ color: 'var(--muted)' }}>
                        {u.block ? `${u.block}-${u.row}-${u.slot}` : '—'}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
        </div>

        <div className="px-5 py-3 border-t hairline shrink-0 text-[11.5px]" style={{ color: 'var(--faint)' }}>
          คลิกแถวเพื่อไปที่ Unit List · กด Esc เพื่อปิด
        </div>
      </div>
    </div>
  )
}

// ── count-up hook ─────────────────────────────────────────────────────────────
function useCountUp(target: number, ms = 700) {
  const [v, setV] = useState(0)
  const from = useRef(0)
  useEffect(() => {
    const start = performance.now()
    const a = from.current
    let raf = 0
    const tick = (t: number) => {
      const p = Math.min(1, (t - start) / ms)
      const e = 1 - Math.pow(1 - p, 3)
      setV(a + (target - a) * e)
      if (p < 1) raf = requestAnimationFrame(tick)
      else from.current = target
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [target, ms])
  return Math.round(v)
}

function Num({ n }: { n: number }) {
  return <>{useCountUp(n).toLocaleString()}</>
}

export function Dashboard() {
  const lang = useYard((s) => s.lang)
  const setView = useYard((s) => s.setView)
  const setUnitPreset = useYard((s) => s.setUnitPreset)
  const setUnitVinFilter = useYard((s) => s.setUnitVinFilter)
  const currentSite = useYard((s) => s.currentSite)
  const sites = useYard((s) => s.sites)
  const allUnits = useUnits()
  const blocks = useBlocks()
  const allTrackingRows = useTrackingRows()
  const opsQueues = useOps((st) => st.queues)
  const closeQueue = useOps((st) => st.closeQueue)
  const currentUser = useYard((st) => st.currentUser)
  const toast = useYard((st) => st.toast)
  const opsClosed = useOps((st) => st.closed) // admin-archived lots leave the card
  const dismissedPreGateIn = useOps((st) => st.dismissed) // cars the gate took off the board
  const loadFromIdb = useTracking((st) => st.loadFromIdb)
  useEffect(() => { loadFromIdb() }, [loadFromIdb])
  // per-yard separation: the whole dashboard reflects only the active site —
  // PLUS any still-unclaimed shared-shuttle row naming this site as a
  // candidate (see isPreGateInCandidate), so the "Pre Gate-in" headline never
  // reads 0 while the per-lot progress card below shows the same cars pending.
  const trackingRows = useMemo(() => rowsForSite(allTrackingRows, currentSite, sites), [allTrackingRows, currentSite, sites])
  // ── ไม่นับ "รถผี" ─────────────────────────────────────────────────────────
  // รายการรถที่ไม่มีแถวข้อมูลรองรับเลยสักแถวในทั้งระบบ คือเศษที่ค้างจากการนำเข้า
  // เก่าหรือยาร์ดที่ถูกล้างไปแล้ว — ไม่มีที่มา ใช้งานอะไรไม่ได้ และตัวเก็บกวาด
  // ก็ย้ายยาร์ดให้ไม่ได้ด้วย เพราะไม่มีชีตบอกว่ารถควรไปอยู่ที่ไหน
  // มันไปโผล่เป็นตัวเลขบนการ์ด Pre Gate-in และ Damage ของยาร์ดที่ไม่เคยนำเข้า
  // ข้อมูลอะไรเลย ต้องไม่ถูกนับ
  // เช็ก loaded ก่อนเสมอ — ระหว่างที่แถวชีตยังโหลดไม่เสร็จ รถทุกคันจะดูเหมือน
  // ไม่มีแถวรองรับ ถ้าตัดทิ้งตอนนั้นการ์ดจะกระพริบเป็น 0 ทั้งหน้า
  const trackingLoaded = useTracking((st) => st.loaded)
  const units = useMemo(() => {
    const mine = currentSite ? allUnits.filter((u) => u.site === currentSite) : allUnits
    // ยังโหลดแถวไม่เสร็จ หรือทั้งระบบไม่มีแถวเลย (โหมดข้อมูลตัวอย่าง) → นับตามเดิม
    // ไม่งั้นการ์ดจะกระพริบเป็น 0 ทั้งหน้าระหว่างโหลด และหน้าเดโมจะว่างเปล่า
    if (!trackingLoaded || allTrackingRows.length === 0) return mine
    // นับเฉพาะรถที่มี "แถวข้อมูลของยาร์ดนี้" รองรับเท่านั้น
    //
    // รถผีมีสองแบบ และทั้งสองแบบตัวเก็บกวาดย้ายยาร์ดให้ไม่ได้:
    //  • ไม่มีแถวข้อมูลเลยสักแถวในระบบ — ไม่มีอะไรบอกว่าควรไปอยู่ไหน
    //  • มีแถว แต่แถวนั้นไม่ได้เป็นของยาร์ดนี้ (แถวไม่มีป้ายยาร์ด หรือชี้ไป
    //    ยาร์ดอื่น) — กฎย้ายยาร์ดต้องการให้แถวมีป้ายยาร์ดชัดเจนก่อน
    // ทั้งคู่ไปโผล่เป็นตัวเลขบนการ์ด Pre Gate-in และ Damage ของยาร์ดที่ไม่เคย
    // นำเข้าข้อมูลอะไรเลย ต้องไม่ถูกนับ
    const here = new Set(trackingRows.map((r) => r.vin))
    return mine.filter((u) => here.has(u.vin))
  }, [allUnits, currentSite, trackingRows, allTrackingRows, trackingLoaded])
  const fromTracking = trackingRows.length > 0
  const t = makeT(lang)
  const [popup, setPopup] = useState<PopupDef | null>(null)

  // ── Gate-out: นับ "รถที่ออกจากยาร์ดนี้" เสมอ ─────────────────────────────
  // ของเดิมคำนวณอยู่ข้างในสาขา "ยาร์ดนี้มีแถวชีตของตัวเอง" เท่านั้น ยาร์ดที่รถ
  // ออกไปหมดแล้ว (ไม่เหลือแถวของตัวเองสักแถว เพราะแถวย้ายตามรถไปยาร์ดปลายทาง)
  // จึงตกไปใช้สาขาสำรองที่นับจากรายการรถ แล้วได้ 0 ทั้งที่รถออกไปหลายร้อยคัน
  // ย้ายออกมาไว้ข้างนอกให้ทั้งสองสาขาใช้ตัวเดียวกัน
  const visitsMap = useVisits((st) => st.visits)
  // โหมด yard_cars: เครื่องถือรถที่ออกไม่เกิน 48 ชม. — การ์ด Gate-out (ไม่มีกรอบเวลา) นับจากคลาวด์ (โหมดเดิมได้ null)
  const closedCount = useSiteClosedCount(currentSite)
  const gateOutRows = useMemo(() => {
    const live = trackingRows.filter((r) => deriveCarStatus(r.cells) === 'Gate-out')
    if (!currentSite) return live
    // การส่งรถข้ามยาร์ดไม่ทิ้งสถานะ Gate-out ไว้ให้อ่านเลย (แถวถูกย้ายไปเป็น
    // Pre Gate-in ของปลายทางในจังหวะเดียวกัน) — ต้องไล่จากรอยที่ประทับไว้ว่า
    // "ออกจากยาร์ดไหน เมื่อไหร่" ข้ามทุกแถวที่เครื่องนี้รู้จัก
    const seen = new Set(live.map((r) => r.vin))
    const here = new Set(trackingRows.map((r) => r.vin))
    const out = [...live]
    // แถวรอบจริงของยาร์ดนี้ (lib/visits) — รถที่ออกไปแล้วและยังไม่ได้กลับมา
    for (const v of Object.values(visitsMap)) {
      if (v.site !== currentSite || here.has(v.vin) || seen.has(v.vin)) continue
      seen.add(v.vin); out.push(visitToTrackRow(v))
    }
    for (const r of allTrackingRows) {
      if (seen.has(r.vin) || rowInSite(r, currentSite, sites) || !departedFromSite(r.cells, currentSite, sites)) continue
      seen.add(r.vin); out.push(r)
    }
    return out
  }, [trackingRows, allTrackingRows, currentSite, sites, visitsMap])

  const s = useMemo(() => {
    // ── real imported data (tracking rows) — driven by Car Status ──
    if (fromTracking) {
      let inYard = 0, parked = 0, gatein = 0, expected = 0, preGateOut = 0, preload = 0, damaged = 0
      const byStatus = new Map<string, number>()
      const byModel = new Map<string, number>()
      const liveGateOutRows: TrackRow[] = []
      for (const r of trackingRows) {
        const cs = deriveCarStatus(r.cells)
        byStatus.set(cs, (byStatus.get(cs) ?? 0) + 1)
        const mod = (r.cells['Model'] || r.cells['Model name'] || '—').trim() || '—'
        byModel.set(mod, (byModel.get(mod) ?? 0) + 1)
        if (cs === 'Pre Gate-in') expected++
        else if (cs === 'Pre Gate-out') preGateOut++   // ops-scan gate-out, awaiting 09:30 flush
        else if (cs === 'Gate-out') liveGateOutRows.push(r) // actually departed, still reading Gate-out live (dealer-bound, or the brief moment before a yard-to-yard car re-files)
        else if (cs === 'Preload') preload++            // confirmed still on-site in preload lane
        else {                   // actively in the yard
          inYard++
          if (cs === 'Gate-in') gatein++
          if (PARKED_STATUSES.has(cs)) parked++
          // "Damage" KPI = รถในลานที่ "ติด NG" — Final Status ที่อ่านตรงนี้เป็นค่าตาม
          // ความจริงหน้างานแล้ว (Defect ตัวถังค้าง → Waiting Repair · ของหาย/ของไม่ครบ
          // ไม่นับ ดู lib/inspectionStatus) · in-yard เท่านั้น ให้ตรงกับคอลัมน์
          // Waiting Repair ของตาราง Summary และตัวกรองในรายการรถ
          if (isWaitingRepair(r.cells)) damaged++
        }
      }
      // yard-to-yard departures never sit at live 'Gate-out' long enough to be
      // caught above — the SAME gate-out action re-files the row as Pre
      // Gate-in at the destination, so its `site` has already moved off this
      // yard's board too (rowsForSite would filter it out). Scanned separately
      // by its GATE_OUT_ORIGIN_* marker across every row this device knows, so
      // this yard's own gate-out scans still count even after the car moves on.
      // Over the SHARED departure window (see DEPARTED_DAYS), which is what
      // makes this card, the Unit List and this card's own drill-down report
      // the same departures — a card counting only since 09:30 read 113 of the
      // cars the list showed 176 of, and a car that left yesterday had simply
      // vanished from the count.
      void liveGateOutRows // เก็บไว้เพื่อให้ลูปด้านบนอ่านง่าย — ตัวนับจริงอยู่ที่ gateOutRows ด้านนอก
      const mix = [...byModel.entries()].map(([m, n]) => ({ m, n })).sort((a, b) => b.n - a.n).slice(0, 8)
      const statusBreakdown = CAR_STATUS_ORDER.map((st) => ({ st, n: byStatus.get(st) ?? 0 })).filter((x) => x.n > 0)
      return { total: trackingRows.length, inYard, parked, gatein, expected, preGateOut, gateOut: gateOutRows.length, gateOutRows, preload, damaged, occupied: parked, cap: inYard, mix, byZone: [] as [string, { used: number; cap: number }][], statusBreakdown }
    }

    // ── sample / operational fallback ──
    const inYard = units.filter((u) => ['GATE_IN', 'ASSIGNED', 'PARKED'].includes(u.status))
    const occupied = units.filter((u) => ['ASSIGNED', 'PARKED', 'LOADED'].includes(u.status) && u.block)
    const cap = blocks.reduce((a, b) => a + b.rows * b.cols, 0)
    const byModel = new Map<string, number>()
    inYard.forEach((u) => byModel.set(u.model, (byModel.get(u.model) ?? 0) + 1))
    const mix = [...byModel.entries()].map(([m, n]) => ({ m, n })).sort((a, b) => b.n - a.n)
    const byZone = new Map<string, { used: number; cap: number }>()
    blocks.forEach((b) => {
      const z = byZone.get(b.zone) ?? { used: 0, cap: 0 }
      z.cap += b.rows * b.cols
      byZone.set(b.zone, z)
    })
    occupied.forEach((u) => {
      const b = blocks.find((x) => x.id === u.block)
      if (!b) return
      const z = byZone.get(b.zone)!
      z.used += 1
    })
    return {
      total: units.length,
      inYard: inYard.length,
      parked: units.filter((u) => u.status === 'PARKED').length,
      gatein: units.filter((u) => u.status === 'GATE_IN').length,
      expected: units.filter((u) => u.status === 'EXPECTED').length,
      preGateOut: 0,
      // ยาร์ดที่รถออกไปหมดแล้วก็ต้องเห็นยอด Gate-out ของตัวเอง ไม่ใช่ 0
      gateOut: gateOutRows.length,
      gateOutRows,
      preload: units.filter((u) => u.status === 'LOADED').length,
      damaged: units.filter((u) => u.damages.length > 0).length,
      occupied: occupied.length,
      cap,
      mix,
      byZone: [...byZone.entries()],
      statusBreakdown: [] as { st: string; n: number }[],
    }
  }, [fromTracking, trackingRows, units, blocks, gateOutRows])

  // VINs that are real (from Excel) — used to exclude sample units from live events
  const trackingVins = useMemo(() => new Set(trackingRows.map(r => r.vin)), [trackingRows])

  // ── Pre Gate-in progress, one line per arrival lot ────────────────────────
  // The card's headline number is how many cars are still outside the gate; on
  // its own it never says how big the job is. "88" reads the same whether the
  // lot is nearly finished or has barely started. Each lot's arrived/total —
  // the same pair the gate station and the Gate In/Out board already show —
  // turns that into progress the office can read at a glance.
  const preGateInLots = useMemo(() => {
    // Which lots to list: this yard's open arrival lots that still have cars to
    // bring in. A lot whose cars are ALL in is finished and drops off — old
    // batches ("8-14 · 309", "7-22 · 117") otherwise pile up on the card reading
    // a full 309/309 forever. Completeness is measured off the cars' own Car
    // Status (see isQueueComplete), not the done flag several devices write
    // back and forth, so a lot can't blink on and off the card either.
    const mine = opsQueues.filter(q =>
      isPreGateInQueue(q) && (!q.site || q.site === currentSite) && !opsClosed[q.id] && q.items.length > 0)
    const lots = mine.filter(q => !isQueueComplete(q)).map(q => {
      // arrived / total — "95/100" reads "95 of the 100 are in", the same
      // direction the gate station and the Gate In/Out board count. The
      // headline above stays the opposite number (how many are still outside).
      const { done, total } = queueProgress(q)
      return { id: q.id, name: q.name, arrived: done, total }
    })
    // cars waiting at the gate that no open lot covers — the same safety net the
    // station and the board keep, so the card can't show fewer waiting cars
    // than the Unit List does (see the "(รอ Gate-in · ยังไม่มีคิวงาน)" card there)
    // A car is covered while its lot still has it OPEN, and "open" is read from
    // the CAR'S OWN status (gateInArrived), never the item's tick flag. The flag
    // is written by whichever device reconciles first and can be written back by
    // another whose copy of the sheet is a minute behind: a stale tick on a car
    // the sheet still calls Pre Gate-in made this card invent a lot — the board
    // showed 3 lots and no loose cars while this card showed a 4th line reading
    // "0/2". Same rule the Gate In/Out board and the gate station count by, so
    // the three cannot disagree. Cars the gate took off the board by hand
    // ("ไม่ได้มา") drop out here too, for the same reason.
    const covered = new Set<string>()
    for (const q of mine) for (const i of q.items) if (!gateInArrived(i, q)) covered.add(i.vin)
    const loose = trackingRows.filter(r =>
      !covered.has(r.vin) && !dismissedPreGateIn[r.vin] && deriveCarStatus(r.cells) === 'Pre Gate-in').length
    if (loose) lots.push({ id: '__uncovered', name: '(รอ Gate-in · ยังไม่มีคิวงาน)', arrived: 0, total: loose })
    return lots.sort((a, b) => b.total - a.total)
  }, [opsQueues, opsClosed, currentSite, trackingRows, dismissedPreGateIn])
  // รถในล็อตรับรถของยาร์ดนี้ที่แถวยังเป็นของยาร์ดอื่น (กำลังย้ายมา ยังไม่ผ่านประตูนี้) — ไม่อยู่ในแถวของยาร์ดนี้
  // ตัวเลข Pre Gate-in ด้านบนจึงไม่เคยนับ ทั้งที่การ์ดล็อตด้านล่างนับว่ายังไม่มาถึง (NYB2 210: ล็อต 107/210 แต่หัวการ์ดขึ้น 107)
  const remoteV = useRemoteRowsVersion((st) => st.v) // yard_cars: รถที่ยังอยู่ยาร์ดต้นทาง (แคชคลาวด์) — วาดใหม่เมื่อเติม
  const incomingCount = useMemo(() => {
    if (!currentSite) return 0
    const vins = new Set<string>()
    for (const q of opsQueues) {
      if (!isPreGateInQueue(q) || q.site !== currentSite || opsClosed[q.id]) continue
      for (const i of q.items) if (!dismissedPreGateIn[i.vin] && isIncomingLotItem(i, q)) vins.add(i.vin)
    }
    return vins.size
  }, [opsQueues, opsClosed, currentSite, dismissedPreGateIn, allTrackingRows, sites, remoteV]) // eslint-disable-line react-hooks/exhaustive-deps

  const events = useMemo(() => {
    type Ev = { ts: number; vin: string; kind: string; text: string; color: string }
    const evs: Ev[] = []
    if (fromTracking) {
      // Gate-in events from tracking rows (Gate In Time = epoch ms saved at scan)
      for (const r of trackingRows) {
        const gateTs = parseInt(r.cells['Gate In Time'] ?? '0')
        if (gateTs > 0) {
          const insp = r.cells['Gate In Inspector'] ?? ''
          evs.push({ ts: gateTs, vin: r.vin, kind: 'gate', text: `เข้าลาน (Gate-in)${insp ? ` · ${insp}` : ''}`, color: 'var(--brand-2)' })
        }
      }
      // Parked / assigned / damage only for real VINs (not sample)
      for (const u of units) {
        if (!trackingVins.has(u.vin)) continue
        if (u.parkedAt) evs.push({ ts: u.parkedAt, vin: u.vin, kind: 'park', text: `จอดสำเร็จ · ${pos(u)}`, color: 'var(--st-yard)' })
        else if (u.assignedAt) evs.push({ ts: u.assignedAt, vin: u.vin, kind: 'assign', text: `รับตำแหน่ง · ${pos(u)}`, color: 'var(--st-driving)' })
        u.damages.forEach(d => evs.push({ ts: d.at, vin: u.vin, kind: 'dmg', text: `พบ Defect · ${defectLabel(d, 'th')}`, color: 'var(--st-damage)' }))
      }
    } else {
      for (const u of units) {
        if (u.parkedAt) evs.push({ ts: u.parkedAt, vin: u.vin, kind: 'park', text: `จอดสำเร็จ · ${pos(u)}`, color: 'var(--st-yard)' })
        else if (u.assignedAt) evs.push({ ts: u.assignedAt, vin: u.vin, kind: 'assign', text: `รับตำแหน่ง · ${pos(u)}`, color: 'var(--st-driving)' })
        if (u.gateInAt && !u.parkedAt && !u.assignedAt) evs.push({ ts: u.gateInAt, vin: u.vin, kind: 'gate', text: `เข้าลาน (Gate-in)`, color: 'var(--brand-2)' })
        u.damages.forEach(d => evs.push({ ts: d.at, vin: u.vin, kind: 'dmg', text: `พบ Defect · ${defectLabel(d, 'th')}`, color: 'var(--st-damage)' }))
      }
    }
    return evs.sort((a, b) => b.ts - a.ts).slice(0, 9)
  }, [fromTracking, trackingRows, units, trackingVins])

  // ── yard capacity (คัน) — the Car Status donut's denominator. The old
  // divisor was EVERY tracking row (incl. ~15k gate-out history), so a full
  // yard read "12%". The % now means: cars in the yard ÷ the yard's capacity.
  // Admin sets the capacity per yard (pencil next to the number, synced via
  // app_config); default = the plan's drawn slots.
  const [capOverride, setCapOverride] = useState<number | null>(null)
  useEffect(() => {
    let dead = false
    setCapOverride(null)
    if (currentSite) {
      db.fetchAppConfig<number>(`yard_capacity_${currentSite}`)
        .then((v) => { if (!dead && typeof v === 'number' && v > 0) setCapOverride(v) })
        .catch(() => {})
    }
    return () => { dead = true }
  }, [currentSite])
  const blockCap = useMemo(() => blocks.reduce((a, b) => a + b.rows * b.cols, 0), [blocks])
  const yardCap = capOverride ?? (blockCap || s.total)
  const editCap = () => {
    const v = window.prompt('ความจุลานทั้งหมด (คัน) — ใช้เป็นตัวหารเปอร์เซ็นต์ "อยู่ในลาน"', String(yardCap))
    if (v == null) return
    const n = parseInt(v.replace(/[^0-9]/g, ''), 10)
    if (!n || n <= 0) return
    setCapOverride(n)
    if (currentSite) db.saveAppConfig(`yard_capacity_${currentSite}`, n).catch(() => {})
  }

  const fill = fromTracking ? pct(s.inYard, yardCap) : pct(s.occupied, s.cap)

  const openPopup = (label: string, accent: string, filter: (u: Unit) => boolean) =>
    setPopup({ label, accent, units: units.filter(filter) })
  // Gate-out always opens the Unit List — never a popup. It lands there by an
  // explicit VIN set rather than a preset: this card counts cars that LEFT,
  // and the Units page carries its own (wider, multi-day) view of those, so a
  // preset would land on a different number than the one just clicked.
  // Handing over the exact VINs the count was made of makes the two
  // impossible to disagree. With no VINs to hand over (sample/operational
  // data, which has no tracking rows behind the number) the preset is all
  // there is — still the list, never a popup.
  const openGateOut = () => {
    const vins = s.gateOutRows.map((r) => r.vin)
    setView('units') // clears any filter first, so the VIN set goes on after
    // yard_cars: ตัวเลขบนการ์ดนับทั้งหมดจากคลาวด์ แต่เครื่องถือรายคันแค่ 48 ชม. — บอกให้ชัดว่ารายการคือช่วงล่าสุด
    const recentOnly = closedCount != null && closedCount !== vins.length
    if (vins.length) setUnitVinFilter({ label: `Gate-out · ${vins.length.toLocaleString()} คัน${recentOnly ? ' (48 ชม. ล่าสุด)' : ''}`, vins })
    else setUnitPreset('gateOut')
  }
  // imported data is row-based (not Unit) → jump to the Unit List, pre-filtered by
  // the card's preset (setView clears it first, so we set it right after)
  const kpiClick = (label: string, accent: string, filter: (u: Unit) => boolean, preset: string) =>
    fromTracking ? () => { setView('units'); setUnitPreset(preset) } : () => openPopup(label, accent, filter)

  return (
    <div className="w-full">
      <PageHead
        title={t('dashboard')}
        sub={`${new Date().toLocaleDateString('th-TH', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}`}
        right={<LiveClock />}
      />

      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3 mb-4">
        <Stat label={t('inYard')} value={<Num n={s.inYard} />} accent="var(--brand)" icon={<Car size={17} />}
          image="/side.png" imageVariant="side"
          onClick={kpiClick(t('inYard'), 'var(--brand)', u => ['GATE_IN','ASSIGNED','PARKED'].includes(u.status), 'inYard')} />
        <Stat label={t('expected')} value={<Num n={s.expected + incomingCount} />} accent="var(--st-pending)" icon={<Hourglass size={17} />}
          sub={<>
            <div>{lang === 'th' ? 'ยังไม่เข้าลาน' : 'not arrived'}</div>
            {incomingCount > 0 && (
              <div data-incoming-count={incomingCount}>
                {lang === 'th' ? `รวมรถรอรับจากยาร์ดอื่น ${incomingCount.toLocaleString()} คัน` : `incl. ${incomingCount.toLocaleString()} from other yards`}
              </div>
            )}
            {preGateInLots.length > 0 && (
              <div className="mt-1.5 space-y-0.5">
                {preGateInLots.slice(0, PRE_GATEIN_LOT_LINES).map(l => (
                  <div key={l.id} className="flex items-baseline gap-1.5 group" title={l.name}>
                    <span className="tabular font-bold shrink-0" style={{ color: 'var(--st-pending)' }}
                      title={`${l.name} — เข้าลานแล้ว ${l.arrived.toLocaleString()} จากทั้งหมด ${l.total.toLocaleString()} คัน (ยังไม่เข้า ${(l.total - l.arrived).toLocaleString()})`}>
                      {l.arrived.toLocaleString()}/{l.total.toLocaleString()}
                    </span>
                    <span className="truncate text-[10.5px]" style={{ color: 'var(--faint)' }}>{l.name}</span>
                    {/* เก็บล็อตนี้เข้าคลังได้จากตรงนี้เลย — เดิมต้องไปหาในหน้า
                        Gate In ทั้งที่คนเห็นปัญหา (ล็อตเก่าค้างบอร์ด) ตรงนี้ */}
                    {l.id !== '__uncovered' && (
                      <button className="ml-auto shrink-0 px-1 leading-none opacity-40 hover:opacity-100 transition-opacity"
                        style={{ color: 'var(--faint)' }}
                        title={`เก็บคิวงาน "${l.name}" เข้าคลัง — ออกจากบอร์ด (เปิดกลับได้จากหน้า Gate In)`}
                        onClick={(e) => {
                          e.stopPropagation() // อย่าเปิด Unit List ตามการ์ด
                          if (!window.confirm(`เก็บคิวงาน "${l.name}" เข้าคลัง?\n\nคิวจะหายจากการ์ด Pre Gate-in และบอร์ด Gate In — เปิดกลับได้ที่หน้า Gate In`)) return
                          closeQueue(l.id, currentUser)
                          toast('ok', `เก็บคิวงาน "${l.name}" เข้าคลังแล้ว`)
                        }}>
                        <X size={11} />
                      </button>
                    )}
                  </div>
                ))}
                {preGateInLots.length > PRE_GATEIN_LOT_LINES && (
                  <div className="text-[10.5px]" style={{ color: 'var(--faint)' }}>
                    +{preGateInLots.length - PRE_GATEIN_LOT_LINES} {lang === 'th' ? 'คิวงาน' : 'more'}
                  </div>
                )}
              </div>
            )}
          </>} image="/car-top.png" imageVariant="top"
          onClick={kpiClick(t('expected'), 'var(--st-pending)', u => u.status === 'EXPECTED', 'expected')} />
        <Stat label="Pre Gate-out" value={<Num n={s.preGateOut} />} accent="#f59e0b" icon={<LogOut size={17} />}
          sub={lang === 'th' ? 'รอออก (flush 09:30)' : 'awaiting 09:30'} image="/car-top.png" imageVariant="top"
          onClick={kpiClick('Pre Gate-out', '#f59e0b', () => false, 'preGateOut')} />
        <Stat label="Gate-out" value={<Num n={closedCount ?? s.gateOut} />} accent="#64748b" icon={<LogOut size={17} />}
          sub={lang === 'th' ? 'ออกจากลานแล้ว' : 'departed'} image="/car-top.png" imageVariant="top"
          onClick={openGateOut} />
        <Stat label="Preload" value={<Num n={s.preload} />} accent="#0d9488" icon={<Truck size={17} />}
          sub={lang === 'th' ? 'จอดรอรถมารับ' : 'in preload'} image="/side.png" imageVariant="side"
          onClick={kpiClick('Preload', '#0d9488', u => u.status === 'LOADED', 'preload')} />
        <Stat label={t('damaged')} value={<Num n={s.damaged} />} accent="var(--st-damage)" icon={<AlertTriangle size={17} />}
          sub={lang === 'th' ? 'รอซ่อม' : 'waiting repair'} image="/wrench.png" imageVariant="top"
          onClick={kpiClick(t('damaged'), 'var(--st-damage)', u => u.damages.length > 0, 'damage')} />
      </div>

      {popup && <VinPopup def={popup} onClose={() => setPopup(null)} />}

      {/* ── Summary: Model × Final Status (คลิกตัวเลขเพื่อดู VIN) ── */}
      <YardSummary />

      <div className="grid lg:grid-cols-2 gap-4">
        {/* yard fill / car-status breakdown */}
        <div className="panel p-5 fade-up">
          <div className="flex items-center justify-between mb-1">
            <h3 className="font-semibold display">{fromTracking ? (lang === 'th' ? 'สถานะรถ' : 'Car Status') : t('yardFill')}</h3>
            <span className="text-[12px] flex items-center gap-1" style={{ color: 'var(--muted)' }}>
              {fromTracking ? (
                <>
                  {s.inYard.toLocaleString()} / {yardCap.toLocaleString()}
                  <button onClick={editCap} title="ตั้งค่าความจุลาน (ตัวหารเปอร์เซ็นต์)" className="p-0.5" style={{ color: 'var(--faint)' }}>
                    <Pencil size={11} />
                  </button>
                </>
              ) : `${s.occupied.toLocaleString()} / ${s.cap.toLocaleString()}`}
            </span>
          </div>
          <div className="flex items-center justify-center gap-3 my-3">
            {fromTracking && (
              <div className="relative flex flex-col items-center shrink-0">
                <img src="/front.png" alt="" style={{ width: 88, filter: 'drop-shadow(0 5px 7px rgba(20,40,80,0.22))' }} />
                {/* ground shadow */}
                <span style={{ width: 60, height: 6, marginTop: -1, borderRadius: '50%', background: 'radial-gradient(ellipse, rgba(20,40,80,0.18), transparent 70%)' }} />
              </div>
            )}
            <Ring value={fill} label={fromTracking ? (lang === 'th' ? 'อยู่ในลาน' : 'in yard') : 'capacity used'} />
          </div>
          <div className="space-y-2.5 mt-2">
            {fromTracking
              ? s.statusBreakdown.map(({ st, n }) => {
                  const meta = CAR_STATUS_META[st] || { bg: 'var(--muted)' }
                  return (
                    <div key={st}>
                      <div className="flex items-center justify-between text-[12px] mb-1">
                        <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-sm" style={{ background: meta.bg }} /> {st}</span>
                        <span className="tabular" style={{ color: 'var(--muted)' }}>{n.toLocaleString()}</span>
                      </div>
                      <div className="track"><div className="fill" style={{ width: `${(n / s.total) * 100}%`, background: meta.bg }} /></div>
                    </div>
                  )
                })
              : s.byZone.map(([z, d]) => (
                  <div key={z}>
                    <div className="flex items-center justify-between text-[12px] mb-1">
                      <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-sm" style={{ background: ZONE_COLOR[z as 'Y'] }} /> Zone {z}</span>
                      <span className="tabular" style={{ color: 'var(--muted)' }}>{d.used}/{d.cap}</span>
                    </div>
                    <ProgressBar value={d.used} max={d.cap} color={ZONE_COLOR[z as 'Y']} />
                  </div>
                ))}
          </div>
        </div>

        {/* live activity */}
        <div className="flex flex-col gap-4">
          <div className="panel p-5 fade-up flex-1">
            <h3 className="font-semibold display flex items-center gap-2 mb-3"><Activity size={16} style={{ color: 'var(--brand)' }} /> {t('liveActivity')}</h3>
            <div className="space-y-2.5">
              {events.length === 0 && <Empty />}
              {events.map((e, i) => (
                <div key={i} className="flex items-center gap-2.5 text-[12.5px]">
                  <span className="dot mt-0.5" style={{ background: e.color }} />
                  <span className="vin" style={{ color: 'var(--text)' }}>{e.vin.slice(-6)}</span>
                  <span style={{ color: 'var(--muted)' }} className="clip flex-1">{e.text}</span>
                  <span className="tabular shrink-0" style={{ color: 'var(--faint)' }}>{timeAgo(e.ts, lang)}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

function Ring({ value, label = 'capacity used' }: { value: number; label?: string }) {
  const r = 64
  const c = 2 * Math.PI * r
  const off = c - (value / 100) * c
  return (
    <div className="relative" style={{ width: 168, height: 168 }}>
      <svg width="168" height="168" className="-rotate-90">
        <circle cx="84" cy="84" r={r} fill="none" stroke="#e5e8ee" strokeWidth="13" />
        <circle cx="84" cy="84" r={r} fill="none" stroke="url(#g)" strokeWidth="13" strokeLinecap="round" strokeDasharray={c} strokeDashoffset={off} style={{ transition: 'stroke-dashoffset 0.9s cubic-bezier(.22,1,.36,1)' }} />
        <defs>
          <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="var(--brand-2)" /><stop offset="1" stopColor="var(--brand)" />
          </linearGradient>
        </defs>
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="display text-[34px] font-bold tabular"><Num n={value} />%</span>
        <span className="text-[11px]" style={{ color: 'var(--muted)' }}>{label}</span>
      </div>
    </div>
  )
}

function LiveClock() {
  const [now, setNow] = useState(new Date())
  useEffect(() => { const i = setInterval(() => setNow(new Date()), 1000); return () => clearInterval(i) }, [])
  const p = (n: number) => String(n).padStart(2, '0')
  return (
    <div className="text-right">
      <div className="display text-[26px] font-bold tabular leading-none">{p(now.getHours())}:{p(now.getMinutes())}<span style={{ color: 'var(--faint)' }}>:{p(now.getSeconds())}</span></div>
      <div className="text-[11px] mt-1 flex items-center gap-1.5 justify-end" style={{ color: 'var(--st-yard)' }}><span className="live">●</span> SJWD Yard Control</div>
    </div>
  )
}

function Empty() {
  return <div className="text-[13px] py-6 text-center" style={{ color: 'var(--faint)' }}>— ยังไม่มีข้อมูล · โหลดตัวอย่างที่หน้า Import —</div>
}

export type { Unit }
