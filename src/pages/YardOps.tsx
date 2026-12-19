/**
 * Yard Ops — Mobile role-based operations portal
 * Roles: Walk (Gate In) · Driver (Park) · PDI/PM/FC (Inspect) · Mechanic (Repair)
 */
import { useEffect, useRef, useState, useMemo, useCallback, memo } from 'react'
import { BuildStamp } from '../components/BuildStamp'
import { useShallow } from 'zustand/react/shallow'
import { createPortal } from 'react-dom'
import {
  ScanLine, Car, ShieldCheck, Wrench, ChevronLeft,
  CheckCircle2, XCircle, AlertTriangle, Navigation, Clock,
  User, RefreshCw, Plus, Trash2,
  ArrowRight, Zap, Hand, X, Camera, Pencil, Gauge, Route, Crosshair,
  LogOut, MapPin, ClipboardList, ListChecks, Copy, Check, Images, Sparkles, Download, BatteryCharging, CalendarDays, ChevronRight, BarChart3, Loader2,
} from 'lucide-react'
import { dateKey as dayKeyOf } from '../lib/dayKey'
import { seqPlanDay } from '../lib/seqPlan'
import { groupChoices, destPurpose, purposeLabel, type GroupChoice } from '../lib/groupRuns'
import { useYard, useUnits, useTrips, useBlocks, attachPendingDamages, type PlacementResult } from '../store/useYard'
import { isAtLanePos, planLaneUpdates, recordableDrafts, laneEntryKind } from '../lib/laneRebuild'
import { useTracking, useTrackingRows } from '../store/useTracking'
import { overlayInspection } from '../lib/inspectionStatus'
import { overlayShared } from '../lib/stationChecks'
import { useSharedChecks } from '../store/useSharedChecks'
import { isDamaged, deriveCarStatus, hasLeftGate, IN_YARD_STATUSES, CAR_STATUS_META, GATE_OUT_ORIGIN_SITE_KEY, GATE_OUT_ORIGIN_AT_KEY, returningGateOut, fmtGateOutStamp, gateScannedThisRound } from '../lib/carStatus'
import { useOps, useActiveQueues, useSiteQueues, activeProcess, itemPendingIn, stageOf, isSequenceQueue, isPreGateInQueue, seqStageOf, isQueueComplete, isEmptyQueue, isStationWorkComplete, queueTypeOf, stampStationDate, stationProgress, drivingNow, gateInArrived, gateInPendingItems, isIncomingLotItem, isSelfDriveQueue, selfDriveDest, selfDriveDestName, selfDriveItemState, selfDriveToDrive, selfDriveOffer, remoteRowOf, useRemoteRowsVersion } from '../store/useOps'
import type { WorkQueue, QueueItem, QueueType, QueueStage } from '../store/useOps'
import { CarTopView } from '../components/CarTopView'
import { LogoMark } from '../components/Logo'
import { DrivingScreen } from '../components/DrivingScreen'
import { LiveTrackingMap } from '../components/LiveTrackingMap'
import { ALL_ZONES, zoneLabel } from '../components/CarDiagramMultiView'
import { resolvePart, resolveDefect } from '../lib/masterDefect'
import { useMasterDefect, liveParts, liveDefects } from '../store/useMasterDefect'
import { partLabel, defectLabel, partBilingual, defectBilingual, openDefectsFirst, REPAIR_STATUSES, canonRepairStatus } from '../lib/damageLabel'
import { candidates } from '../lib/parkingEngine'
import { slotToLatLng } from '../lib/geo'
import { cx, PhotoLightbox } from '../components/ui'
import { rowInSite, rowsForSite, siteWorksWith, deliveryDestinationSite, siteIdForLocation, rowYardName, departedFromSite } from '../lib/siteScope'
import { compressImage } from '../lib/photo'
import StationSheet from '../components/StationSheet'
import StockAccessoryCheck from '../components/StockAccessoryCheck'
import { MasterCombo } from '../components/MasterCombo'
import { MeasurementField, TirePressureField, TIRE_WHEELS, TIRE_LABEL, joinTirePressure } from '../components/MeasurementField'
import { DashCapture } from '../components/DashCapture'
import { SelfDrivePanel, blankSelfDrive, selfDriveReady, type SelfDriveForm } from '../components/SelfDrivePanel'
import { SdDriveTimes, SdRoadPage, SdStartPage, SdStepPage, driveMins, useShortScreen } from '../components/SelfDriveSteps'
import { sdRunStats, type SdListState } from '../lib/selfDriveStats'
import { arriveCells, awaitingArrival, departCells, drivenInAwaitingGate, openDriveMark, selfDriveOf, SD } from '../lib/selfDrive'
import { FINAL_CHECK_TABS, realDefects, accessoryEntries } from '../lib/finalCheckList'
import { yardLocCode, yardLocFull, blockCode, byYardLocation, LAST_LOCATION_KEY, parseYardLocCode } from '../lib/groupingImport'
import { parseLane } from '../lib/laneImport'
import { LOCATION_KEY, VIN_PHOTO_CELL, DASH_PHOTO_CELL } from '../lib/trackingColumns'
import { blockTag, blockKeyOfTag, resolveBlockByName } from '../lib/format'
import { fetchUnitsByVins, fetchUnitsInLane, fetchTrackingRowsByVin, fetchTrackingRowsByVins, fetchTrackingCellsByVins, isConfigured, logScanSession, updatePlacementIfUnchanged, fetchBlocks, arrivedElsewhere, noteMoveFrom, noteForce } from '../lib/db'
import { refreshUnitFocus } from '../lib/unitFocus'
import { laneFromCloudStrict } from '../lib/laneCloud'
import { createScanDecoder, decodeImageFile, type ScanDecoder, IS_IOS, sampleFrame, BLANK_RANGE, nextScanStep, grabLuma, type FramePath, type ScanFault } from '../lib/scanDecoder'
import { primeScanBeep, scanBeep } from '../lib/scanBeep'
import { IN_APP_BROWSER, IS_LINE_BROWSER, IS_ANDROID, openExternal, openChromeIntent, copyLink } from '../lib/inAppBrowser'
import { useRecentOps } from '../store/useRecentOps'
import { buildWorkRows, buildEventLog, fmtHistAt, histOf } from '../lib/carHistory'
import { roundOf, roundHistory } from '../lib/tripHistory'
import { exportSpecialQueue } from '../lib/opsReport'
import { EvChargePanel, EvStationHome, useEvStationLoad, EV_ACCENT } from '../components/EvChargeStation'
import { useEvCharging } from '../store/useEvCharging'
import { isCharging } from '../lib/evCharging'

// A queue's car list used to render every item at once — fine for a dozen
// cars, but a yard-wide Pre Gate-in/PDI/PM lot can hold 700+, and that many
// rows (each several DOM nodes) sitting live in one scrollable div is what
// made the station noticeably sluggish on a 4 GB-RAM phone. Scanning a VIN
// never touches this list (VinInput looks the car up directly), so only the
// manual scroll-and-tap path is affected — showing a bounded page first keeps
// that path responsive and "โหลดเพิ่ม" still reaches every car underneath.
const QUEUE_PAGE_SIZE = 50

const recordRecent = (key: string, vin: string, note?: string) => useRecentOps.getState().record(key, vin, note)

/** Copy a VIN to the clipboard — falls back to a hidden textarea where the
 *  Clipboard API is unavailable (older Android WebView). */
async function copyVin(vin: string, toast: (k: 'ok' | 'err', m: string) => void) {
  try {
    if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(vin)
    else {
      const ta = document.createElement('textarea')
      ta.value = vin; ta.style.position = 'fixed'; ta.style.opacity = '0'
      document.body.appendChild(ta); ta.select()
      document.execCommand('copy'); ta.remove()
    }
    toast('ok', `คัดลอก VIN แล้ว · ${vin.slice(-6)}`)
  } catch { toast('err', 'คัดลอกไม่สำเร็จ') }
}
import { fmtSerialToDate } from '../lib/trackingColumns'
import { matchModel, paintHex } from '../lib/sampleData'
import type { Block, Damage, DamageInput, DamageSource, Unit } from '../types'
import type { TrackRow } from '../lib/excelTracking'
import { isScanLocationEntry } from '../lib/excelTracking'
import { SeqQueuePicker } from '../components/SeqQueueList'
import { freeParkTarget, laterCarMove } from '../lib/freePark'
import { DriverTripHistory } from '../components/DriverTripsTab'
import { CAR_COVER_KEY, COVERED, UNCOVERED, type CarCover } from '../lib/carCover'
import { CarReadings } from '../components/CarReadings'
import { loadDriveSession, saveDriveSession, type SelfDriveTrip } from '../lib/driveSession'
import { selfDriveStartCheck, selfDriveGateOut, selfDriveArrived, keepInLog, placeAtDestination } from '../lib/yardMove'
import { ReadingsAlert } from '../components/ReadingsAlert'
import { v12Problem } from '../lib/voltage12'
import { fillFromReading, readingValues } from '../lib/dashRead'
import { alertsKey, formAlerts, readingAlerts, type ReadingAlert } from '../lib/readingAlerts'

/** camera scan frame + zoom slider colour (LINE-style green, 23/11) */
const SCAN_GREEN = '#06c755'

// ── per-yard scoping ──────────────────────────────────────────────────────────
// Every station reads through these hooks so an operator stamped into site A
// can neither see nor record vehicles that belong to site B — the work site
// must match the vehicle's site for any scan to resolve.
// useTrackingRows() builds every yard's rows (~57k company-wide) because a
// few screens (cross-site VIN lookups, Dashboard) genuinely need all of them
// — but every YardOps station only ever shows ONE site, and used to pay for
// that whole company-wide overlay pass on every single scan/sync just to
// throw away all but a few hundred rows in the .filter() right after. Filter
// FIRST (a plain field check, no overlay work) and only overlay the rows this
// site actually keeps.
function useSiteRows(): TrackRow[] {
  const rows = useTracking((s) => s.rows)
  const units = useYard((s) => s.units)
  const sites = useYard((s) => s.sites)
  const currentSite = useYard((s) => s.currentSite)
  const shared = useSharedChecks((s) => s.byVin)
  return useMemo(() => {
    if (!currentSite) return Object.values(rows).map((r) => overlayInspection(overlayShared(r, shared[r.vin]), units[r.vin]))
    const out: TrackRow[] = []
    for (const vin in rows) {
      const r = rows[vin]
      if (!rowInSite(r, currentSite, sites)) continue
      out.push(overlayInspection(overlayShared(r, shared[vin]), units[vin]))
    }
    return out
  }, [rows, units, currentSite, sites, shared])
}
function useSiteUnits(): Unit[] {
  const all = useUnits()
  const currentSite = useYard((s) => s.currentSite)
  // untagged units (mid-migration) count as the active site rather than vanishing
  return useMemo(() => (currentSite ? all.filter((u) => !u.site || u.site === currentSite) : all), [all, currentSite])
}
/** Explains a failed scan: if the VIN exists but belongs to another yard,
 *  name that yard instead of the misleading "ไม่พบ VIN".
 *  อ่านจาก store ตอนเรียก (ตอนสแกนไม่เจอเท่านั้น) — ไม่ subscribe และไม่สร้าง overlay 57k แถวทุกครั้งที่
 *  rows/units เปลี่ยน: เดิมสถานีละหลายชุดทำงานซ้ำทุกครั้งที่ข้อมูลไหลเข้า (ตอน login/โหลดยาร์ด) แย่ง CPU
 *  จนมือถือเก่ากล้องดำ/ค้าง ทั้งที่ผลลัพธ์ใช้แค่ vin กับ site ของแถว (overlay แค่แก้สถานะตรวจ) */
function useWrongSiteHint(): (v: string) => string | null {
  return useCallback((v: string) => {
    const { currentSite, sites } = useYard.getState()
    if (!currentSite) return null
    const rows = useTracking.getState().rows
    let r: TrackRow | undefined = rows[v]
    if (!r && v.length <= 8) {
      let hit: TrackRow | undefined, n = 0
      for (const k in rows) if (k.endsWith(v) && ++n === 1) hit = rows[k]
      if (n === 1) r = hit
    }
    if (!r || rowInSite(r, currentSite, sites)) return null
    const owner = sites.find((s) => s.id === r!.site)?.name ?? (r.cells['Location yard'] || 'site อื่น')
    const cur = sites.find((s) => s.id === currentSite)?.name ?? ''
    return `VIN …${r.vin.slice(-8)} อยู่ site "${owner}" — ไม่ตรงกับ site งานปัจจุบัน (${cur})`
  }, [])
}

/** Tracking-sheet header for the DN / delivery grouping number (two spaces). */
const GROUP_KEY = 'Grouping  Number'
/** Compare DN numbers the way a human reads them off the Delivery Note: case and
 *  stray spaces don't matter, so "atl260804-12" and "ATL260804 -12" are one run. */
const normGroup = (s?: string) => (s ?? '').toUpperCase().replace(/\s+/g, '')

/** The first ACTIVE delivery-sequence (Grouping-to-Dealer) queue + item holding
 *  this VIN and not yet done — drives the Driver Wash→lane steps + Gate-out. */
function findSeqItem(vin: string | null, queues: WorkQueue[]): { queue: WorkQueue; item: QueueItem } | null {
  if (!vin) return null
  for (const q of queues) {
    if (!isSequenceQueue(q)) continue
    const item = q.items.find((i) => i.vin === vin && !i.done)
    if (item) return { queue: q, item }
  }
  return null
}

/** The DN / grouping code this row belongs to, for gate-out matching: the
 *  tracking cell's Grouping Number, or — for a car whose cell was imported
 *  before its tracking row existed and so was never stamped — the group its
 *  own active delivery-sequence queue item still carries (see QueueItem.group). */
function rowGroup(r: TrackRow, queues: WorkQueue[]): string {
  return normGroup(r.cells[GROUP_KEY]) || normGroup(findSeqItem(r.vin, queues)?.item.group)
}

/** vin → the group of its open delivery-sequence queue item, precomputed once.
 *  findSeqItem/rowGroup each do a fresh queues×items scan per call — fine for
 *  checking ONE scanned VIN, but a bulk filter over every tracking row (DN scan
 *  at Gate-out, which can mean ~20,000 cars) turned that into a scan-per-row,
 *  i.e. O(rows × queues × items) just to find which cars belong to one DN. */
function buildSeqGroupIndex(queues: WorkQueue[]): Map<string, string> {
  const m = new Map<string, string>()
  for (const q of queues) {
    if (!isSequenceQueue(q)) continue
    for (const i of q.items) {
      if (i.done || m.has(i.vin)) continue
      m.set(i.vin, normGroup(i.group))
    }
  }
  return m
}

/** Same rule as rowGroup, against the precomputed index — use for bulk filters. */
function rowGroupFast(r: TrackRow, seqGroupIndex: Map<string, string>): string {
  return normGroup(r.cells[GROUP_KEY]) || (seqGroupIndex.get(r.vin) ?? '')
}

// ── damage config: bilingual master lists (Part + Defect) from the master Excel ──
// Field staff type Thai (English shown alongside); we store BOTH languages.
// The master lists are admin-editable, so read them at USE time — a module-level
// copy would freeze whatever the app booted with.

// Repair-status ladder for a Defect — "ปลด" no longer deletes, it moves status.
// Shared with the admin pickers (lib/damageLabel) so both stay in step.
const DEFECT_STATUSES = REPAIR_STATUSES
const defectStatusStyle = (s?: string): { color: string; background: string } =>
  s && canonRepairStatus(s) !== 'Waiting Repair'
    ? { color: '#16a34a', background: '#dcfce7' } // any resolved status → green
    : { color: '#b45309', background: '#fef3c7' } // Waiting Repair (default)

/** Colour-coded repair-status badge for one Defect. The status itself is
 *  read-only (prevents accidental taps); the ✏️ pencil opens a picker with the
 *  status options AND the change history (who changed it, from → to, when). */
function DefectStatusSelect({ d, onChange }: { d: Damage; onChange: (s: string) => void }) {
  const [open, setOpen] = useState(false)
  const [pending, setPending] = useState<string | null>(null) // status awaiting confirmation
  const v = d.statusRepair || 'Waiting Repair'
  const hist = d.repairHistory ?? []
  const close = () => { setOpen(false); setPending(null) }
  return (
    <div className="flex items-center gap-1 shrink-0">
      <span className="font-bold rounded-lg px-2.5 py-1.5 whitespace-nowrap" style={{ ...defectStatusStyle(v), fontSize: 11.5 }}>{v}</span>
      <button type="button" onClick={() => setOpen(true)} title="แก้ไขสถานะ"
        className="w-7 h-7 rounded-md flex items-center justify-center shrink-0" style={{ background: 'var(--chip)', color: 'var(--muted)' }}>
        <Pencil size={12} />
      </button>
      {open && createPortal(
        <div className="fixed inset-0 z-[95] flex items-end sm:items-center justify-center p-3" style={{ background: 'rgba(15,23,42,0.5)', backdropFilter: 'blur(3px)' }} onClick={close}>
          <div className="panel-solid w-full pop overflow-hidden flex flex-col" style={{ maxWidth: 420, maxHeight: '82vh' }} onClick={e => e.stopPropagation()}>
            <div className="px-4 py-3 border-b hairline flex items-center gap-2">
              <span className="font-bold text-[14px]">เปลี่ยนสถานะ Defect</span>
              <button className="ml-auto p-1.5 rounded-lg" style={{ color: 'var(--muted)' }} onClick={close}><X size={17} /></button>
            </div>
            {pending ? (
              <div className="p-4">
                <div className="text-[13px] mb-3 leading-relaxed" style={{ color: 'var(--text)' }}>
                  ยืนยันเปลี่ยนสถานะจาก{' '}
                  <b className="rounded-md px-1.5 py-0.5" style={{ ...defectStatusStyle(v), fontSize: 11.5 }}>{v}</b>{' '}
                  เป็น{' '}
                  <b className="rounded-md px-1.5 py-0.5" style={{ ...defectStatusStyle(pending), fontSize: 11.5 }}>{pending}</b>{' '}
                  ?
                </div>
                <div className="flex gap-2">
                  <button onClick={() => setPending(null)}
                    className="flex-1 py-2.5 rounded-xl text-[12.5px] font-bold transition active:scale-95"
                    style={{ background: 'var(--chip)', color: 'var(--muted)' }}>
                    ยกเลิก
                  </button>
                  <button onClick={() => { onChange(pending); close() }}
                    className="flex-1 py-2.5 rounded-xl text-[12.5px] font-bold text-white transition active:scale-95"
                    style={{ background: 'var(--brand)' }}>
                    ยืนยัน
                  </button>
                </div>
              </div>
            ) : (
            <div className="p-3 grid grid-cols-2 gap-2">
              {DEFECT_STATUSES.map(st => (
                <button key={st} onClick={() => { if (st === v) { close() } else { setPending(st) } }}
                  className="py-2.5 rounded-xl text-[12.5px] font-bold transition active:scale-95"
                  style={{ ...defectStatusStyle(st), boxShadow: st === v ? '0 0 0 2px currentColor inset' : 'none' }}>
                  {st}
                </button>
              ))}
            </div>
            )}
            {!pending && hist.length > 0 && (
              <div className="border-t hairline p-3 overflow-auto">
                <div className="text-[11px] font-bold uppercase mb-1.5" style={{ color: 'var(--muted)' }}>ประวัติการเปลี่ยนสถานะ</div>
                <div className="space-y-1.5">
                  {[...hist].reverse().map((h, i) => (
                    <div key={i} className="text-[11.5px] flex items-start gap-1.5">
                      <Clock size={11} style={{ color: 'var(--faint)', marginTop: 2 }} />
                      <span className="flex-1">
                        {h.from ? <span style={{ color: 'var(--muted)' }}>{h.from} → </span> : null}<b style={{ color: 'var(--text)' }}>{h.status}</b>
                        <span style={{ color: 'var(--muted)' }}> · {h.by} · {new Date(h.at).toLocaleString('th-TH', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>, document.body)
      }
    </div>
  )
}

type RoleKey = 'walk' | 'driver' | 'pdi' | 'pm' | 'fc' | 'mechanic' | 'special' | 'gateout' | 'relocation' | 'check' | 'updatedmg' | 'walkcheck' | 'ev'
const ROLES: { key: RoleKey; th: string; en: string; icon: React.ReactNode; color: string; desc: string }[] = [
  { key: 'walk',      th: 'Gate-in',         en: 'Gate-in',         icon: <ScanLine size={28} />,      color: 'var(--brand)',   desc: 'ตรวจรับรถเข้าลาน' },
  { key: 'gateout',  th: 'Gate-out',        en: 'Gate-out',        icon: <LogOut size={28} />,        color: '#64748b',        desc: 'บันทึกรถออกจากลาน' },
  // สลับตำแหน่งกับ walkcheck ด้านล่าง — หน้างานใช้ Walk Around Check บ่อยกว่า Driver
  { key: 'walkcheck',th: 'Walk Around Check', en: 'Walk Around Check', icon: <Hand size={28} />,      color: '#0d9488',        desc: 'สแกน / เพิ่ม Defect ระหว่างเดินตรวจ' },
  { key: 'relocation',th:'Re-location',     en: 'Re-location',     icon: <MapPin size={28} />,        color: '#0ea5e9',        desc: 'เปลี่ยนตำแหน่งรถในลาน' },
  { key: 'pdi',      th: 'PDI',             en: 'PDI',             icon: <ShieldCheck size={28} />,   color: '#7c3aed',        desc: 'ตรวจสอบคุณภาพ OK / NG' },
  { key: 'pm',       th: 'PM',              en: 'PM',              icon: <ShieldCheck size={28} />,   color: '#2563eb',        desc: 'ตรวจสอบคุณภาพ OK / NG' },
  { key: 'fc',       th: 'FINAL CHECK',     en: 'FINAL CHECK',     icon: <ShieldCheck size={28} />,   color: '#059669',        desc: 'ตรวจสอบคุณภาพ OK / NG' },
  // ตำแหน่งเดิมของ walkcheck — ตอนนี้เป็นของ driver
  { key: 'driver',   th: 'Driver',          en: 'Driver',          icon: <Car size={28} />,           color: 'var(--st-yard)', desc: 'นำรถไปจอดตามตำแหน่ง' },
  { key: 'updatedmg',th: 'Update Damage',   en: 'Update Damage',   icon: <AlertTriangle size={28} />, color: '#dc2626',        desc: 'บันทึก / แก้ไขความเสียหาย' },
  { key: 'check',    th: 'Check',           en: 'Check',           icon: <ClipboardList size={28} />, color: '#0891b2',        desc: 'ตรวจสอบข้อมูลรถ' },
  { key: 'mechanic', th: 'ช่าง',             en: 'Mechanic',        icon: <Wrench size={28} />,        color: '#c2680b',        desc: 'คิวงานซ่อม · แก้ไข NG' },
  { key: 'special',  th: 'งานพิเศษ',         en: 'Special',         icon: <Sparkles size={28} />,      color: '#9333ea',        desc: 'คิวงานพิเศษ · แก้ไข NG' },
  { key: 'ev',       th: 'EV Charging',     en: 'EV Charging',     icon: <BatteryCharging size={28} />, color: EV_ACCENT,      desc: 'ชาร์จแบต · รูปก่อน / หลังชาร์จ' },
]

// ── shared: "not gated-in" guard ──────────────────────────────────────────────
// Car-Status values that mean the vehicle has NOT passed Gate-in yet. Anything
// else that is non-blank counts as gated-in — the app itself writes many
// post-gate-in statuses ('In Yard', 'PARKING PDI', 'PDI OK', 'Preload', lane
// labels, …), so an allow-list kept missing them and falsely blocked parked
// cars from Gate-out / Re-location / the stations.
const PRE_GATEIN_STATUSES = new Set(['pre gate-in', 'pre gatein', 'pre gate in', 'expected'])
const isGatedInStatus = (s?: string) => {
  const v = (s ?? '').trim().toLowerCase()
  return v !== '' && !PRE_GATEIN_STATUSES.has(v)
}

/** Has the car already left the yard? "Gate-out" passes isGatedInStatus (it IS
 *  past gate-in), so a station that must not touch a departed car needs this
 *  test as well. Resolved through deriveCarStatus so every gate-out signal the
 *  app knows counts — the explicit status, a bare Gate Out time stamp or Gate
 *  Out Date, a pickup plan whose date lapsed, and Pre Gate-out past the 09:30
 *  flush. A car still staged in preload (Pre Gate-out before the flush) has not
 *  left and stays movable. */
const hasGoneOut = (c?: Record<string, string>) => !!c && deriveCarStatus(c) === 'Gate-out'

/** รอยยิงที่หน้าประตูของรอบนี้: ช่อง 'Gate In Time' เขียนโดยการยิงที่ประตูเท่านั้น
 *  (ไฟล์นำเข้าไม่เขียน) และผูกกับรอบนี้ — พอรถออก ช่องนี้ถูกเก็บเข้าประวัติรอบไป
 *  จึงไม่ค้างจากรอบก่อน · เป็นหลักฐานเดียวกับที่สถานี Gate-in ใช้ปฏิเสธการยิงซ้ำ
 *  ทุกสถานีจึงต้องยอมรับด้วย ไม่งั้นรถติดกลางทาง: Walk Around บอก "ยังไม่ Gate-in"
 *  (เชื่อสำเนา unit บนเครื่องซึ่งล้าสมัย/ยังไม่ซิงก์) ขณะที่ Gate-in บอก "Gate-in แล้ว"
 *
 *  รถบางคัน Gate-in จริงมาแล้ว แต่ช่อง 'Gate In Time' หลุดหายไป ขณะที่คอลัมน์
 *  "Gate In" ยังมีวันที่อยู่ จึงยอมรับคอลัมน์นี้เป็นหลักฐานสำรองด้วย ตามที่หน้างานยืนยันให้ใช้
 *  ยกเว้นชีตบอกว่ารถยัง "Pre Gate-in" — ชีตชนะเสมอ (ดู gateScannedThisRound) */
const scannedInThisRound = gateScannedThisRound

// A scanned VIN the tracking sheet says is gated in, but whose `units` row
// hasn't landed on this device yet, used to "hurry" the WHOLE site's units —
// every car, every damage — on a station that only needs ONE row. On a slow
// yard connection (or a car whose status made it fall outside the in-yard
// fetch filter, e.g. mid-transition) that full re-fetch could take a long
// time or never resolve the one car being waited on, leaving "กำลังโหลด
// ข้อมูลรถ…" stuck. A direct per-VIN lookup answers in one small request
// regardless of yard size or the car's exact status.
// ── สแกนไม่เจอในเครื่อง → ถาม cloud หาคันนั้นคันเดียวก่อนบอกว่า "ไม่พบ" ──────
// Every phone holds its own copy of the rows and the copies age at different
// rates (dead realtime socket, fresh install mid-load) — so the same sticker
// scanned fine on one phone and read "ไม่พบ VIN" on the next. Before any
// station declares a car not found, it asks the cloud for that one car, adopts
// the row (and its unit, for the position), and re-runs the very same scan.
// เจอจริงก็ทำงานต่อเหมือนไม่มีอะไรเกิดขึ้น — ไม่เจอใน cloud ด้วยค่อยขึ้นไม่พบ
const cloudLookups = new Map<string, number>() // query → เวลาที่ถามไป (กันวนซ้ำ)
function cloudRescan(q: string, retry: (v: string) => void): void {
  const toast = useYard.getState().toast
  const last = cloudLookups.get(q) ?? 0
  if (!isConfigured() || Date.now() - last < 8000) {
    // เพิ่งถามไปหมาดๆ แล้วยังไม่เจอ (หรือออฟไลน์) — คำตอบสุดท้ายคือไม่พบจริง
    toast('err', `ไม่พบ VIN: ${q}${isConfigured() ? ' (ตรวจกับระบบกลางแล้ว)' : ''}`)
    return
  }
  cloudLookups.set(q, Date.now())
  toast('info', 'ไม่พบในเครื่องนี้ — กำลังค้นหาจากระบบกลาง…')
  fetchTrackingRowsByVin(q)
    .then(async (rows) => {
      const adopted = useTracking.getState().adoptCloudRows(rows)
      if (!rows.length) { toast('err', `ไม่พบ VIN: ${q} (ตรวจกับระบบกลางแล้ว)`); return }
      // ดึงตำแหน่ง (unit) ของคันที่เจอมาด้วย — สถานี Re-location/Check ใช้ต่อทันที
      await Promise.all(rows.slice(0, 4).map((r) => fetchUnitFallback(r.vin).catch(() => false)))
      // ยิงสแกนเดิมซ้ำหลัง store อัปเดตแล้ว — คราวนี้เจอในเครื่องแน่ (ถ้า adopt
      // ไม่ได้เพราะเครื่องมีสำเนาใหม่กว่า แถวนั้นก็มีอยู่แล้วโดยนิยาม)
      void adopted
      setTimeout(() => retry(q), 200)
    })
    .catch(() => toast('err', 'ค้นหาจากระบบกลางไม่สำเร็จ — เช็คสัญญาณเน็ตแล้วลองใหม่'))
}

/** Per-station glue: on "not found", show the wrong-site hint when the car IS
 *  known but lives in another yard — otherwise ask the cloud and re-run the
 *  station's LATEST scan handler (the ref dodges the stale-closure trap). */
function useCloudNotFound(retryRef: { current: (v: string) => void }): (v: string) => void {
  const wrongSite = useWrongSiteHint()
  const toast = useYard((st) => st.toast)
  return (v: string) => {
    const hint = wrongSite(v)
    if (hint) toast('err', hint)
    else cloudRescan(v, (vv) => retryRef.current(vv))
  }
}

/** ALWAYS adopts the cloud copy now (it used to no-op when a local copy
 *  existed — but a stale local copy is exactly how a defect recorded on
 *  another device, or on a car that has since gated out, stayed invisible
 *  here forever). See lib/unitFocus for the full story. */
const fetchUnitFallback = refreshUnitFocus

// A defect saved from the add-Defect form always carries ≥1 photo (Save is not
// even enabled without one) — a damage with NEITHER `photo` NOR `photos` on
// screen is normally the IndexedDB boot-cache stub (photos are stripped before
// persisting there to keep it small; see useYard's IDB write-through) that
// hasn't yet been replaced by the real cloud fetch. Devices whose cloud pull is
// still in flight showed defect cards with no photo at all until something else
// happened to reload them.
//
// EXCEPT file-imported defects: Defect-Yard / Defect-Factory / Whale rows come
// off an Excel sheet and legitimately never have a photo. Counting them as
// "stub — go re-fetch" put this station into an INFINITE fetch loop on any such
// car: each per-VIN fetch returned the same photo-less rows, replaced the unit
// object, re-fired the effect below, fetched again, forever, at network speed
// for as long as the car stayed on screen. That is why the ops-scan station
// crawled, and it was a top source of the database's timeout storm.
/**
 * รูป Defect มาเฉพาะคันที่คนเปิดดู (ดู useYard.loadPhotosFor / DAMAGE_LIGHT_COLS):
 * ทุกหน้าสถานีที่แสดง DefectCard เรียก hook นี้ด้วย vin ของรถที่กำลังโฟกัส — ดึงรูป
 * ครั้งเดียวต่อคัน (เฉพาะคันที่มี Defect) และปล่อยให้ store จำไว้ 50 คันล่าสุด
 * (แทนตัว "heal" เดิมที่ดึงทั้ง unit พร้อมรูปใหม่ทุกครั้งที่เจอสำเนาไม่มีรูป)
 */
function useCarPhotos(vin: string | null | undefined, damageCount: number) {
  const loadPhotosFor = useYard((s) => s.loadPhotosFor)
  useEffect(() => {
    if (vin && damageCount > 0) loadPhotosFor(vin).catch(() => {})
  }, [vin, damageCount, loadPhotosFor])
}

/** แถบเล็กเหนือรายการ Defect: "กำลังโหลดรูป…" ระหว่างดึง · ปุ่มลองใหม่เมื่อดึงไม่ได้
 *  (ไม่มีสัญญาณ) — แสดงเฉพาะเมื่อยังมี Defect ที่ไม่มีรูปในมือ */
function PhotoLoadHint({ vin, damages }: { vin: string; damages: Damage[] }) {
  useCarPhotos(vin, damages.length) // วางไว้ตรงที่แสดง Defect = จุดที่ต้องใช้รูป
  const state = useYard((s) => s.photoLoad[vin])
  const loadPhotosFor = useYard((s) => s.loadPhotosFor)
  const missing = damages.some((d) => !d.photo && !d.photos?.length)
  if (!missing || !damages.length || !isConfigured()) return null
  if (state === 'loading') return (
    <div data-testid="photo-loading" className="text-[11.5px] px-1 flex items-center gap-1.5" style={{ color: 'var(--muted)' }}>
      <span className="animate-pulse">●</span> กำลังโหลดรูป Defect…
    </div>
  )
  if (state === 'err') return (
    <button data-testid="photo-retry" onClick={() => loadPhotosFor(vin, { force: true })}
      className="text-[11.5px] px-2 py-1 rounded-lg font-semibold" style={{ background: '#fff7ed', color: '#c2410c' }}>
      โหลดรูปไม่ได้ (ไม่มีสัญญาณ) · แตะเพื่อลองใหม่
    </button>
  )
  return null
}

/** Resolve a typed VIN for unit-based roles (Driver / PDI / Mechanic).
 *  Prefers a yard unit (exact → unique suffix); falls back to a tracking row
 *  to tell "not gated-in yet" apart from "unknown VIN". */
function resolveForUnit(v: string, units: Unit[], rows: TrackRow[]):
  | { type: 'ok'; vin: string }
  | { type: 'okPending'; vin: string } // gated-in per the tracking sheet, unit row still syncing to this device
  | { type: 'notGated'; vin: string; model: string }
  | { type: 'ambiguous'; count: number }
  | { type: 'none' } {
  let u = units.find(x => x.vin === v) ?? null
  if (!u && v.length <= 8) {
    // suffix ambiguity must be checked across BOTH lists together — one unit hit
    // + one tracking-row hit for a DIFFERENT car silently picked the unit before
    const uniq = new Set<string>([...units.filter(x => x.vin.endsWith(v)).map(x => x.vin), ...rows.filter(x => x.vin.endsWith(v)).map(x => x.vin)])
    if (uniq.size > 1) return { type: 'ambiguous', count: uniq.size }
    const hits = units.filter(x => x.vin.endsWith(v))
    if (hits.length === 1) u = hits[0]
  }
  if (u) {
    // ── ยังไม่ Gate-in = ไม่มีสถานีไหนทำงานกับรถคันนี้ได้ ──
    // A yard's own record of a car standing in it is the unit being PARKED /
    // GATE_IN / ASSIGNED / LOADED. EXPECTED is a car still waiting outside the
    // gate; DEPARTED is the record another yard left on it when it shuttled
    // the car over here (see needsArrival) — neither has come through THIS
    // gate, so Re-location, Walk Around, PDI, PM and Final Check must all send
    // it to Gate-in first. The sheet alone is not enough to let it through: an
    // import can write "In Yard" onto a car nobody has scanned in, and that is
    // exactly the car this rule exists to stop.
    // Exception: a car the sheet says has LEFT. That is a different mistake,
    // and each station says so itself ("รถออกจากลานแล้ว") — far more use to
    // the operator than being sent to the gate for a car that is gone.
    const sheetCells = rows.find((x) => x.vin === u!.vin)?.cells
    let parkedHere = u.status !== 'EXPECTED' && u.status !== 'DEPARTED'
    // สำเนา unit บนเครื่องนี้ยังไม่รู้ว่ายิงเข้าแล้ว แต่แถวรอบนี้มีรอยยิง → ผ่าน และดึง
    // unit ตัวจริงมาแก้สำเนาเบื้องหลัง (ทางเดียวกับสถานี Gate-in)
    if (!parkedHere && scannedInThisRound(sheetCells)) { parkedHere = true; fetchUnitFallback(u.vin) }
    if (!parkedHere && !hasGoneOut(sheetCells)) return { type: 'notGated', vin: u.vin, model: u.modelName }
    return { type: 'ok', vin: u.vin }
  }
  // no parkable unit — is it a known (pre-gate-in) tracking row?
  let r = rows.find(x => x.vin === v) ?? null
  if (!r && v.length <= 8) {
    const hits = rows.filter(x => x.vin.endsWith(v))
    if (hits.length === 1) r = hits[0]
    else if (hits.length > 1) return { type: 'ambiguous', count: hits.length }
  }
  if (r) {
    // gated-in per the sheet but the unit hasn't synced here yet → let it through
    // (the caller loads units and shows the car once it arrives)
    if (isGatedInStatus(r.cells['Car Status'])) return { type: 'okPending', vin: r.vin }
    return { type: 'notGated', vin: r.vin, model: r.cells['Model name'] ?? r.cells['Model'] ?? '' }
  }
  return { type: 'none' }
}

// ── process Car-Status strings ────────────────────────────────────────────────
// Car Status is a LIFECYCLE column, not a work log: a car sitting at the PM
// station is still In Yard. Station work is recorded on the Overview (the
// PM1…PM15 / PDI / Final-check date ladder) and in the queue itself — writing
// "PARKING PM · PM20" or "PM · PM20 OK" here dropped the car out of every
// in-yard count. These strings are display labels for the driver/station
// confirmation screens only.
const MOVING_STATUS = 'Moving'
const YARD_STATUS = 'In Yard'
const stationParkLabel = (queue: string) => `PARKING ${queue}`     // e.g. "PARKING PDI"
const stationResultLabel = (queue: string, r: 'OK' | 'NG') => `${queue} ${r}` // e.g. "PDI NG"
// Yard address, column-first: block + column(slot) + "." + row-in-column. Lane
// blocks store the LaneNo column in `slot` and the 1..8 stack position in `row`,
// so the column leads (e.g. RR38.5 = block RR, column 38, car 5).
const slotLabelOf = (u: { block?: string; row?: number; slot?: number }) =>
  u.block ? `${blockCode(u.block)}${u.slot}.${u.row}` : '—'
/** The lane the yard writes and the driver types: block + 2-digit column, "A05" (คันที่ shown beside it). */
const laneCodeOf = (u: { block?: string; slot?: number }) =>
  u.block ? `${blockCode(u.block)}${String(u.slot ?? 0).padStart(2, '0')}` : '—'

/**
 * Live status pill for one car in a station queue. Blue = a driver has it right
 * now (with their name, so nobody goes looking for a car that is already moving);
 * green = parked at the station / inspected; grey = still waiting for a driver.
 */
function StagePill({ stage, drivingBy, atStation }: { stage: QueueStage; drivingBy?: string; atStation: string }) {
  const s = drivingBy
    ? { text: `Driving · ${drivingBy}`, bg: 'rgba(37,99,235,0.12)', fg: '#2563eb' }
    : stage === 'at-station' ? { text: atStation, bg: 'rgba(22,163,74,0.12)', fg: '#16a34a' }
    : stage === 'checked' ? { text: 'ตรวจแล้ว', bg: 'rgba(22,163,74,0.12)', fg: '#16a34a' }
    : { text: 'รอส่ง', bg: 'var(--chip)', fg: 'var(--muted)' }
  return (
    <span className="badge text-[10px] mt-0.5 inline-block max-w-[150px] clip" style={{ background: s.bg, color: s.fg }}>
      {s.text}
    </span>
  )
}

/** A car of a Self drive queue on the Driver list (16/12): still to drive · who is driving it · left (no arrival
 *  recorded) · who drove it there */
const SD_LIST_KEEP_MS = 12 * 3600_000
/** what the car's own record (read from the cloud) says about THIS queue's drive: arrived (the driver's ถึงแล้ว, or
 *  the destination's Gate-in) · still on the road · null = no drive of this queue on it (keep the queue's view) */
function sdStateFromRow(i: QueueItem, cells: Record<string, string>, destName?: string): SdListState | null {
  const d = selfDriveOf(cells)
  if (!d?.outAt || d.outAt < (i.addedAt ?? 0) - 60_000) return null
  // the drive on the car's record must be THIS queue's: to this queue's yard, and started before the item was
  // ticked at its Gate-out — a later drive of the same car (another queue, another yard) overwrites those cells
  const yardKey = (x: string) => x.toLowerCase().replace(/\s+/g, '')
  if (destName && d.to && yardKey(d.to) !== yardKey(destName)) return null
  // (a drive started again after a cancelled one: its start is the item's drivingAt, not the first Gate-out)
  if (i.doneAt && d.outAt > Math.max(i.doneAt, i.drivingAt ?? 0) + 30 * 60_000) return null
  if (d.inAt && d.inAt >= d.outAt) return { state: 'parked', by: i.deliveredBy || d.driver, at: i.deliveredAt ?? d.inAt, outAt: d.outAt }
  if (awaitingArrival(cells)) return { state: 'driving', by: i.drivingBy || d.driver, at: i.drivingAt ?? d.outAt, outAt: d.outAt }
  // received at the other yard with no arrival on the drive (a gate on an older build)
  const inAt = Number(cells['Gate In Time']) || 0
  if (deriveCarStatus(cells) !== 'Pre Gate-in' && inAt >= d.outAt) return { state: 'parked', by: i.deliveredBy || d.driver, at: inAt, outAt: d.outAt }
  return null
}
/** someone pressed เริ่มขับ and has not arrived yet — a mark older than 12 h is a drive left open, not a drive */
const sdDriving = (i: QueueItem) => !!i.drivingBy && Date.now() - (i.drivingAt ?? 0) < SD_LIST_KEEP_MS
  && !(i.deliveredAt && i.deliveredAt >= (i.drivingAt ?? 0))
function SdListPill({ sd }: { sd: SdListState }) {
  const hhmm = (t?: number) => (t ? new Date(t).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }) : '')
  // the times are on the row's own line (SdListTimes) — the pill keeps the state and the driver
  const s = sd.state === 'driving' ? { text: `กำลังขับ${sd.by ? ` · ${sd.by}` : ''}`, sub: '', bg: 'rgba(37,99,235,0.12)', fg: '#2563eb' }
    : sd.state === 'parked' ? { text: `จอดแล้ว${sd.by ? ` · ${sd.by}` : ''}`, sub: '', bg: 'rgba(22,163,74,0.12)', fg: '#16a34a' }
    : sd.state === 'left' ? { text: 'ออกแล้ว', sub: sd.at ? `ออก ${hhmm(sd.at)}` : '', bg: 'rgba(100,116,139,0.12)', fg: '#475569' }
    : { text: 'รอขับ', sub: '', bg: 'var(--chip)', fg: 'var(--muted)' }
  return (
    <>
      <span className="badge text-[10px] mt-0.5 inline-block max-w-[170px] clip" data-sd-pill={sd.state} style={{ background: s.bg, color: s.fg }}>{s.text}</span>
      {s.sub && <div className="text-[10px] mt-0.5 tabular" style={{ color: 'var(--muted)' }}>{s.sub}</div>}
    </>
  )
}

/** 16/12 (admin): "สมชาย เวลาออก 10.00 เวลาจอด 10.30 เดินทาง 30 นาที" — the drive's times on a driven car's row */
function SdListTimes({ sd, now }: { sd: SdListState; now: number }) {
  if (sd.state !== 'driving' && sd.state !== 'parked') return null
  const hhmm = (t?: number) => (t ? new Date(t).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }) : '—')
  const out = sd.outAt ?? (sd.state === 'driving' ? sd.at : undefined)
  const end = sd.state === 'parked' ? sd.at : now
  return (
    <div className="text-[11px] mt-1 flex items-center gap-x-2 gap-y-0.5 flex-wrap tabular" data-sd-list-times style={{ color: 'var(--muted)' }}>
      <span>ออก <b style={{ color: 'var(--text)' }}>{hhmm(out)}</b></span>
      {sd.state === 'parked' && <span>จอด <b style={{ color: 'var(--text)' }}>{hhmm(sd.at)}</b></span>}
      {out && end && end >= out && (
        <span style={{ color: sd.state === 'parked' ? '#16a34a' : '#2563eb' }} className="font-semibold">
          {sd.state === 'parked' ? 'เดินทาง' : 'ขับมาแล้ว'} {driveMins(out, end)}
        </span>
      )}
    </div>
  )
}

function SdRunSummary({ name, total, states, loading, onClose }: { name: string; total: number; states: SdListState[]; loading?: boolean; onClose: () => void }) {
  const now = Date.now()
  const [showDrivers, setShowDrivers] = useState(false)
  const st = sdRunStats(states, now)
  const hhmm = (t?: number | null) => (t ? new Date(t).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }) : '—')
  // "" today · "พรุ่งนี้" · "16 ธ.ค." further away
  const dayLabel = (t: number) => {
    const days = Math.round((new Date(t).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 86400_000)
    return days <= 0 ? '' : days === 1 ? 'พรุ่งนี้' : new Date(t).toLocaleDateString('th-TH', { day: 'numeric', month: 'short' })
  }
  const pace = (n: number) => (n < 10 ? (Math.round(n * 10) / 10).toString() : String(Math.round(n)))
  const tile = (label: string, value: string, unit: string, sub: string, color: string, tag: string) => (
    <div className="rounded-2xl p-3.5" data-sd-summary={tag} style={{ background: 'var(--chip)' }}>
      <div className="text-[11.5px] font-semibold" style={{ color: 'var(--muted)' }}>{label}</div>
      <div className="flex items-baseline gap-1 mt-1"><span className="display text-[30px] font-black tabular leading-none" style={{ color }}>{value}</span><span className="text-[13px] font-bold" style={{ color: 'var(--muted)' }}>{unit}</span></div>
      <div className="text-[11px] mt-1" style={{ color: 'var(--muted)' }}>{sub}</div>
    </div>
  )
  return createPortal(
    <div className="fixed inset-0 z-[120] flex items-end sm:items-center justify-center p-4" style={{ background: 'rgba(15,23,42,0.55)' }}
      onClick={e => { e.stopPropagation(); onClose() }} onKeyDown={e => { e.stopPropagation(); if (e.key === 'Escape') onClose() }}>
      <div className="panel-solid w-full max-w-sm p-5 space-y-3 pop max-h-[92dvh] overflow-y-auto" data-sd-summary-popup onClick={e => e.stopPropagation()}>
        <div>
          <div className="flex items-center gap-2 text-[16px] font-bold"><BarChart3 size={18} style={{ color: '#7c3aed' }} /> สรุปงาน Self drive</div>
          <div className="text-[11.5px] mt-0.5 clip" style={{ color: 'var(--muted)' }}>{name}</div>
        </div>
        {loading && (
          <div className="rounded-xl px-3 py-2 text-[12px] font-semibold flex items-center gap-2" data-sd-summary-loading style={{ background: 'rgba(37,99,235,0.08)', color: '#2563eb' }}>
            <Loader2 size={14} className="animate-spin" /> กำลังอ่านข้อมูลล่าสุดของรถที่ออกไปแล้ว… ตัวเลขจะอัปเดตเอง
          </div>
        )}
        <div className="grid grid-cols-2 gap-2.5">
          {tile('Product ต่อชั่วโมง', st.perHour != null ? pace(st.perHour) : '—', 'U/Hrs', st.firstOut ? `ออก ${st.leftCount} คัน ตั้งแต่ ${hhmm(st.firstOut)}` : 'ยังไม่มีรถออก', '#7c3aed', 'rate')}
          {tile('เฉลี่ย 1 คันใช้เวลา', st.avgDriveMin != null ? String(st.avgDriveMin) : '—', 'นาที', st.parked ? `ออก → จอด · จาก ${st.parked} คันที่จอดแล้ว` : 'ยังไม่มีคันที่จอด', '#16a34a', 'avg')}
        </div>
        {/* 16/12 (admin): cycle time — start of one car to the start of the same driver's next, averaged per driver */}
        <div className="rounded-2xl p-3.5" data-sd-summary="cycle" style={{ background: 'var(--chip)' }}>
          <div className="text-[11.5px] font-semibold" style={{ color: 'var(--muted)' }}>Cycle time · เริ่มขับคันแรก → เริ่มขับคันถัดไป</div>
          <div className="flex items-baseline gap-1 mt-1"><span className="display text-[30px] font-black tabular leading-none" style={{ color: '#7c3aed' }}>{st.avgCycleMin ?? '—'}</span><span className="text-[13px] font-bold" style={{ color: 'var(--muted)' }}>นาที / รอบ</span></div>
          <div className="text-[11px] mt-1" style={{ color: 'var(--muted)' }}>
            {st.avgCycleMin != null ? `ขับไป + กลับมา · เฉลี่ยรายคน แล้วเฉลี่ยรวม ${st.cycleDrivers} คน` : 'ยังไม่มีคนขับที่เริ่มขับคันที่ 2'}
          </div>
        </div>
        {/* 16/12 (admin): after parking, how long until the driver starts the next car (the way back) */}
        <div className="rounded-2xl p-3.5" data-sd-summary="return" style={{ background: 'var(--chip)' }}>
          <div className="text-[11.5px] font-semibold" style={{ color: 'var(--muted)' }}>จอดแล้ว → กลับมาเริ่มขับคันใหม่</div>
          <div className="flex items-end justify-between gap-3 mt-1">
            <div className="flex items-baseline gap-1"><span className="display text-[30px] font-black tabular leading-none" style={{ color: '#2563eb' }}>{st.avgReturnMin ?? '—'}</span><span className="text-[13px] font-bold" style={{ color: 'var(--muted)' }}>นาที</span></div>
          </div>
          <div className="text-[11px] mt-1" style={{ color: 'var(--muted)' }}>
            {st.returnCount ? `เฉลี่ยรายคน แล้วเฉลี่ยรวม ${st.drivers} คน · ${st.returnCount} รอบ` : 'ยังไม่มีคนขับที่จอดแล้วกลับมาขับคันต่อไป'}
          </div>
          {st.perDriver.length > 0 && (
            <>
              <button type="button" data-sd-summary-drivers-btn onClick={() => setShowDrivers(v => !v)}
                className="mt-2 text-[12px] font-bold flex items-center gap-1" style={{ color: '#2563eb' }}>
                {showDrivers ? 'ซ่อนรายคน' : `ดูรายคน (${st.perDriver.length} คน)`}
                <ChevronLeft size={13} style={{ transform: showDrivers ? 'rotate(90deg)' : 'rotate(-90deg)' }} />
              </button>
              {showDrivers && (
                <div className="mt-1.5 max-h-[32vh] overflow-y-auto rounded-xl divide-y divide-[var(--line)]" data-sd-summary-drivers style={{ background: 'var(--panel)' }}>
                  <div className="flex items-center gap-2 px-3 py-1.5 text-[10.5px] font-bold sticky top-0" style={{ color: 'var(--muted)', background: 'var(--panel)' }}>
                    <span className="flex-1">คนขับ</span><span className="shrink-0">รอบ</span>
                    <span className="shrink-0 w-[58px] text-right">กลับมา</span><span className="shrink-0 w-[58px] text-right">Cycle</span>
                  </div>
                  {st.perDriver.map(d => (
                    <div key={d.name} className="flex items-center gap-2 px-3 py-1.5 text-[12.5px]">
                      <span className="flex-1 min-w-0 truncate font-semibold">{d.name}</span>
                      <span className="shrink-0 text-[11px]" style={{ color: 'var(--muted)' }}>{d.rounds}</span>
                      <span className="shrink-0 w-[58px] text-right font-black tabular" title="จอดแล้ว → เริ่มคันใหม่" style={{ color: d.avgMin > (st.avgReturnMin ?? 0) ? '#d97706' : '#2563eb' }}>{d.avgMin} นาที</span>
                      <span className="shrink-0 w-[58px] text-right font-bold tabular text-[11.5px]" title="Cycle time" style={{ color: d.cycleMin != null && st.avgCycleMin != null && d.cycleMin > st.avgCycleMin ? '#d97706' : 'var(--muted)' }}>{d.cycleMin != null ? `${d.cycleMin} นาที` : '—'}</span>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
        <div className="rounded-2xl p-3.5 flex items-center gap-3" data-sd-summary="complete" style={{ background: 'linear-gradient(135deg,#1e1033,#3b1d6e)', color: '#fff' }}>
          <div className="flex-1 min-w-0">
            <div className="text-[11.5px] font-semibold" style={{ color: '#c4b5fd' }}>Complete (คาดว่าเสร็จ)</div>
            <div className="display text-[30px] font-black tabular leading-none mt-1">
              {st.remaining === 0 ? 'ครบแล้ว' : st.doneAt ? hhmm(st.doneAt) : '—'}
              {st.doneAt && st.remaining > 0 && dayLabel(st.doneAt) && <span className="text-[13px] font-bold ml-1.5" style={{ color: '#c4b5fd' }}>{dayLabel(st.doneAt)}</span>}
            </div>
            <div className="text-[11px] mt-1" style={{ color: 'rgba(255,255,255,0.65)' }}>
              {st.remaining === 0 ? 'ออกครบทุกคันแล้ว' : st.perHour ? `เหลือ ${st.remaining} คัน ÷ ${pace(st.perHour)} คัน/ชม.` : 'ต้องมีรถออกอย่างน้อย 10 นาที ถึงคำนวณได้'}
            </div>
          </div>
        </div>
        <div className="grid grid-cols-4 gap-1.5 text-center text-[11px]">
          {([['ทั้งหมด', total, 'var(--text)'], ['เหลือ', st.remaining, '#d97706'], ['กำลังขับ', st.driving, '#2563eb'], ['จอดแล้ว', st.parked, '#16a34a']] as const).map(([k, v, c]) => (
            <div key={k} className="rounded-xl py-2" style={{ background: 'var(--chip)' }}>
              <div className="text-[16px] font-black tabular" style={{ color: c }}>{v}</div>
              <div style={{ color: 'var(--muted)' }}>{k}</div>
            </div>
          ))}
        </div>
        <button className="btn w-full h-11 justify-center text-[14px] font-semibold" onClick={onClose}>ปิด</button>
      </div>
    </div>, document.body)
}

/** "07/08 14:32" — when a station check was recorded (queue-item timestamp) */
const fmtCheckedAt = (ts?: number): string => {
  if (!ts) return ''
  const d = new Date(ts)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getDate())}/${p(d.getMonth() + 1)} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/** ผู้ตรวจ + วันเวลา under the ตรวจแล้ว pill — who recorded the check and when.
 *  `tone` keeps the name the same colour as the result above it: a green name
 *  under a red NG badge reads as "fine" at a glance, which is the one thing
 *  this line must not say. */
function CheckedByLine({ by, at, tone = '#16a34a' }: { by?: string; at?: number; tone?: string }) {
  if (!by && !at) return null
  return (
    <div className="text-[10px] mt-0.5 clip" style={{ color: 'var(--muted)', maxWidth: 150 }}>
      {by && <b style={{ color: tone }}>{by}</b>}
      {by && at ? ' · ' : ''}
      {fmtCheckedAt(at)}
    </div>
  )
}

// Pre Gate-in queues are auto-named "(M-D-N)" (start with "("); admin process
// queues (PDI / FINAL PM / WASHFORSALE …) are plain names — keep the two apart
// so each shows under its own role and they don't get mixed up.

/** car colour name → swatch hex (for the Gate-in card Color chip) */
const COLOR_SWATCH: Record<string, string> = {
  BLACK: '#1a1a1a', WHITE: '#f5f5f5', 'WHITE(CREAM)': '#f5f0e1', CREAM: '#f5f0e1',
  GREY: '#9ca3af', GRAY: '#9ca3af', SILVER: '#c0c0c0', BLUE: '#3b82f6', GREEN: '#22c55e', RED: '#ef4444',
}
const colorSwatch = (c: string | undefined): string | null =>
  COLOR_SWATCH[String(c ?? '').toUpperCase().replace(/\s/g, '')] ?? null

/** PDI / station inspection status for a VIN, derived from its process queues
 *  (NOT the generic gate-in `inspected` flag). null = car is in no station queue.
 *  Prefers an active (not-done) queue; "Waiting" until the station records OK/NG. */
function stationStatusOf(vin: string, queues: WorkQueue[]): { queue: string; text: string; color: string } | null {
  let target: { name: string; item: QueueItem } | null = null
  for (const q of queues) {
    if (isPreGateInQueue(q)) continue
    const item = q.items.find(i => i.vin === vin)
    if (!item) continue
    if (!item.done) { target = { name: q.name, item }; break } // active queue wins
    target = { name: q.name, item }                            // else remember last completed
  }
  if (!target) return null
  if (stageOf(target.item) !== 'checked') return { queue: target.name, text: 'Waiting', color: '#d97706' }
  const ng = target.item.result === 'NG'
  return { queue: target.name, text: ng ? 'NG' : 'OK ✓', color: ng ? '#dc2626' : 'var(--st-yard)' }
}

/** Center-screen popup shown when an operator scans a vehicle that has not
 *  passed Gate-in yet. Used by every role except Gate-in itself. */
function NotGatedInModal({ vin, model, title, detail, onClose }: {
  vin: string; model?: string; title?: string; detail?: React.ReactNode; onClose: () => void
}) {
  // onClose via ref + mount-only effect: the inline callback changed identity on
  // every parent render, restarting the 4.5s auto-close forever
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  useEffect(() => {
    const t = setTimeout(() => onCloseRef.current(), 4500)
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') onCloseRef.current() }
    window.addEventListener('keydown', h)
    return () => { clearTimeout(t); window.removeEventListener('keydown', h) }
  }, [])
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-6"
      style={{ background: 'rgba(15,23,42,0.55)', backdropFilter: 'blur(4px)' }} onClick={onClose}>
      <div className="panel-solid w-full max-w-xs text-center fade-up p-6" onClick={e => e.stopPropagation()}
        style={{ borderTop: '4px solid #f59e0b' }}>
        <div className="w-16 h-16 rounded-full flex items-center justify-center mx-auto mb-4 pop"
          style={{ background: 'rgba(245,158,11,0.15)' }}>
          <AlertTriangle size={34} style={{ color: '#f59e0b' }} />
        </div>
        <div className="display text-[21px] font-bold" style={{ color: '#b45309' }}>{title ?? 'รถยังไม่ Gate-in'}</div>
        <div className="vin text-[13px] mt-2 font-bold" style={{ color: 'var(--text)' }}>{vin}</div>
        {model && <div className="text-[12.5px] mt-0.5" style={{ color: 'var(--muted)' }}>{model}</div>}
        <div className="text-[12.5px] mt-3 leading-relaxed" style={{ color: 'var(--muted)' }}>
          {detail ?? <>กรุณานำรถผ่าน <b style={{ color: 'var(--brand)' }}>Gate-in</b> ก่อน จึงจะดำเนินการในขั้นตอนนี้ได้</>}
        </div>
        <button className="btn btn-primary w-full mt-5 py-2.5" onClick={onClose}>เข้าใจแล้ว</button>
      </div>
    </div>
  )
}

/** Hook that owns the "scan refused" popup state for a role view. */
function useNotGatedIn() {
  const [blocked, setBlocked] = useState<{ vin: string; model?: string; title?: string; detail?: React.ReactNode } | null>(null)
  const block = (vin: string, model?: string) => setBlocked({ vin, model })
  /** Refuse a scan for a different reason than "not gated in" (same popup). */
  const blockWith = (vin: string, model: string | undefined, title: string, detail: React.ReactNode) =>
    setBlocked({ vin, model, title, detail })
  const modal = blocked
    ? <NotGatedInModal vin={blocked.vin} model={blocked.model} title={blocked.title} detail={blocked.detail}
        onClose={() => setBlocked(null)} />
    : null
  return { block, blockWith, modal }
}

// ── shared: mobile VIN input ──────────────────────────────────────────────────
/** ประวัติของสถานีนี้บนเครื่องนี้ — VIN ที่เพิ่งค้นหา + รายการที่เพิ่งบันทึก
 *  (ใหม่สุดบน, แตะเพื่อเรียกคันนั้นขึ้นมาอีกครั้ง) */
function RecentPanel({ station, accent, onPick }: { station: string; accent: string; onPick: (vin: string) => void }) {
  const searches = useRecentOps(s => s.lists[`${station}:search`])
  const saves = useRecentOps(s => s.lists[`${station}:save`])
  const clear = useRecentOps(s => s.clear)
  const fmt = (ts: number) => {
    const d = new Date(ts); const p2 = (n: number) => String(n).padStart(2, '0')
    return `${p2(d.getDate())}/${p2(d.getMonth() + 1)} ${p2(d.getHours())}:${p2(d.getMinutes())}`
  }
  const section = (title: string, items: typeof searches, key: string) => !items?.length ? null : (
    <div className="panel overflow-hidden fade-up">
      <div className="px-3.5 py-2 border-b hairline flex items-center gap-1.5">
        <Clock size={12} style={{ color: accent }} />
        <span className="text-[11.5px] font-bold" style={{ color: 'var(--muted)' }}>{title} ({items.length})</span>
        <button className="ml-auto text-[11px] font-semibold" style={{ color: 'var(--faint)' }}
          onClick={() => clear(key)}>ล้าง</button>
      </div>
      <div>
        {items.map((e, i) => (
          <button key={e.vin} onClick={() => onPick(e.vin)}
            className="w-full px-3.5 py-2 flex items-center gap-2 text-left transition active:scale-[0.99]"
            style={{ borderTop: i ? '1px solid var(--line)' : undefined }}>
            <div className="min-w-0 flex-1">
              <div className="vin text-[12px] font-bold truncate">{e.vin}</div>
              {e.note && <div className="text-[11px] mt-0.5" style={{ color: accent }}>{e.note}</div>}
            </div>
            <span className="text-[10.5px] tabular shrink-0" style={{ color: 'var(--faint)' }}>{fmt(e.at)}</span>
          </button>
        ))}
      </div>
    </div>
  )
  if (!searches?.length && !saves?.length) return null
  return (
    <div className="space-y-3">
      {section('ประวัติการบันทึก', saves, `${station}:save`)}
      {section('ประวัติการค้นหา', searches, `${station}:search`)}
    </div>
  )
}

/**
 * Scan field + camera reader. Defaults read a VIN; the Gate-out station reuses
 * it verbatim for the DN (grouping) barcode by relabelling — same ZXing decode,
 * so the printed Delivery Note scans exactly like a VIN sticker.
 * `autoFocus` is opt-out: with two fields on one screen only one may grab focus.
 */
// keyboard-wedge dedupe: two VinInputs on one screen both hear the burst —
// only the first may fire it
let lastWedgeAt = 0

// 19/12: the torch turns itself on when the first frame is dark — 'off' once the phone's user switched it off
const TORCH_AUTO_KEY = 'sjwd-torch-auto'
const torchAutoAllowed = (): boolean => { try { return localStorage.getItem(TORCH_AUTO_KEY) !== 'off' } catch { return true } }
/** the live frame is dark: its average brightness (a 32×18 copy) under 70 of 255 */
function frameIsDark(video: HTMLVideoElement): boolean {
  try {
    const c = document.createElement('canvas'); c.width = 32; c.height = 18
    const g = c.getContext('2d', { willReadFrequently: true })
    if (!g || !video.videoWidth) return false
    g.drawImage(video, 0, 0, 32, 18)
    const d = g.getImageData(0, 0, 32, 18).data
    let sum = 0
    for (let i = 1; i < d.length; i += 4) sum += d[i]
    return sum / (d.length / 4) < 70
  } catch { return false }
}

// the worker's preferred scanner zoom, remembered across scans/app restarts —
// whoever always needs 4× on the windshield sticker sets it once
const SCAN_ZOOM_KEY = 'sjwd-scan-zoom'
function savedScanZoom(): number {
  try {
    const v = parseFloat(localStorage.getItem(SCAN_ZOOM_KEY) ?? '')
    return Number.isFinite(v) && v >= 1 ? v : 2
  } catch { return 2 }
}
const rememberScanZoom = (v: number) => { try { localStorage.setItem(SCAN_ZOOM_KEY, String(v)) } catch { /* full */ } }

// ตัวถอดรหัสบาร์โค้ดทำงานในแอป (ZXing WebAssembly — ดู lib/scanDecoder.ts) ไม่ใช้
// BarcodeDetector ของ Chrome ที่ส่งทุกเฟรมข้าม process ไป Google Play Services อีก
// สร้างครั้งเดียวต่อเซสชันแล้วใช้ซ้ำทุกครั้งที่เปิดกล้อง (โหลด wasm ครั้งเดียว)
let scanDecoderPromise: Promise<ScanDecoder> | null = null
/** ชนิดตัวถอดรหัสที่พิสูจน์แล้วว่าพังบนเครื่องนี้ (โยน error ติดกัน) — ไม่สร้างซ้ำทั้งเซสชัน */
const failedDecoderKinds: ScanDecoder['kind'][] = []
function sharedScanDecoder(): Promise<ScanDecoder> {
  if (!scanDecoderPromise) scanDecoderPromise = createScanDecoder(failedDecoderKinds).catch((e) => { scanDecoderPromise = null; throw e })
  return scanDecoderPromise
}
/** ตัวถอดรหัสชนิดนี้ใช้ไม่ได้ → ทิ้งแล้วสร้างตัวถัดไป (worker → wasm → js) · คืน null เมื่อเป็นตัวสุดท้ายแล้ว */
function degradeScanDecoder(broken: ScanDecoder): Promise<ScanDecoder> | null {
  if (broken.kind === 'js') return null
  failedDecoderKinds.push(broken.kind)
  try { broken.dispose() } catch { /* ปิดแล้ว */ }
  scanDecoderPromise = null
  return sharedScanDecoder()
}

/** เครื่อง RAM น้อย (≤ 3 GB — Helio G35 ฯลฯ): ไม่สั่งซูมเลนส์อัตโนมัติตอนเปิดกล้อง
 *  (ชิปภาพทำงานหนักขึ้นและบางรุ่นต้องเริ่มสายภาพใหม่) ให้คนเลื่อนเองเมื่อจำเป็น */
const LOW_END_DEVICE = typeof navigator !== 'undefined' && ((navigator as { deviceMemory?: number }).deviceMemory ?? 4) <= 3
/** แปลง error ของ getUserMedia เป็นข้อความที่บอกวิธีแก้ได้หน้างาน — ท้ายข้อความมี [ชื่อ error]
 *  ให้ถ่ายหน้าจอส่งมาวิเคราะห์ได้ (Chrome บางเครื่องปฏิเสธเงียบ ๆ โดยไม่ถามสิทธิ์) */
async function describeCamError(e: unknown): Promise<string> {
  const name = (e as { name?: string } | null)?.name ?? 'Error'
  // Chrome ใส่เหตุผลไว้ใน message: "Permission denied" (กดไม่อนุญาต/บล็อกไว้) ·
  // "Permission dismissed" (ปิด prompt) · "Permission denied by system" (Android ปิดสิทธิ์กล้องของเบราว์เซอร์)
  const detail = String((e as { message?: string } | null)?.message ?? '').slice(0, 60)
  const tag = ` [${name}${detail ? `: ${detail}` : ''}]`
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    let state = ''
    try { state = (await navigator.permissions.query({ name: 'camera' as PermissionName })).state } catch { /* ไม่รองรับ */ }
    if (IN_APP_BROWSER) return 'หน้านี้เปิดอยู่ในเบราว์เซอร์ของแอป LINE/โซเชียล ซึ่งไม่อนุญาตให้ใช้กล้อง — กด "เปิดใน Chrome" ด้านล่าง หรือคัดลอกลิงก์ไปวางใน Chrome (หรือเปิดจากแอป SJWD) · หรือใช้ปุ่มถ่ายรูป' + tag
    // Chrome รุ่นใหม่ใช้ไอคอนปรับแต่ง (⚙/แถบเลื่อน) แทนแม่กุญแจ — บอกตำแหน่งแทนรูปไอคอน
    const fix = 'แตะไอคอนทางซ้ายของที่อยู่เว็บ (🔒 หรือ ⚙) → สิทธิ์ → กล้อง → อนุญาต (หรือ "รีเซ็ตสิทธิ์") ·และเช็กที่ ตั้งค่าเครื่อง → แอป → เบราว์เซอร์ที่ใช้ → สิทธิ์ → กล้อง'
    if (/system/i.test(detail)) return 'เครื่องปิดสิทธิ์กล้องของเบราว์เซอร์นี้ — ' + fix + ' หรือใช้ปุ่มถ่ายรูปด้านล่าง' + tag
    if (state === 'prompt') return 'เบราว์เซอร์ไม่แสดงหน้าต่างขอสิทธิ์กล้อง (อาจเปิดในหน้าต่างย่อย/แอปอื่น) — ลองเปิดเว็บใน Chrome หรือเบราว์เซอร์หลักโดยตรง · ' + fix + ' หรือใช้ปุ่มถ่ายรูปด้านล่าง' + tag
    return 'สิทธิ์กล้องถูกบล็อก — ' + fix + ' แล้วลองใหม่ · หรือใช้ปุ่มถ่ายรูปด้านล่าง' + tag
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') return 'ไม่พบกล้องในเครื่องนี้' + tag
  if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') return 'เปิดกล้องไม่ได้ — อาจมีแอปอื่นใช้กล้องอยู่ ปิดแอปนั้นแล้วลองใหม่' + tag
  if (name === 'NotSupportedError' || name === 'TypeError') return 'เบราว์เซอร์นี้ไม่รองรับการเปิดกล้องสด — ใช้ปุ่มถ่ายรูปด้านล่างแทน' + tag
  return 'เปิดกล้องไม่สำเร็จ — ลองใหม่ หรือใช้ปุ่มถ่ายรูปด้านล่าง' + tag
}

/** ไม่มีภาพจากกล้องภายในเวลานี้ = สายภาพค้าง → เปิดใหม่เองหนึ่งครั้ง แทนจอดำนิ่ง ๆ */
const CAMERA_FIRST_FRAME_MS = 4000
/** เปิดกล้องเล็งนานเท่านี้แล้วยังไม่ติด → โชว์ปุ่มถ่ายรูปบาร์โค้ด (ยังสแกนสดต่อ) */
const SCAN_SLOW_HINT_MS = 20_000
/** ข้อความระหว่างภาพกล้องขึ้นแล้วแต่ตัวถอดรหัส (wasm/worker) ยังโหลดไม่เสร็จ */
const DECODER_NOTE = 'กำลังเตรียมตัวอ่านโค้ด…'
/** ช่วงห่างระหว่างการดึงภาพไปถอดรหัส (ms) — rAF เดินทุกเฟรม แต่ถอดรหัสห่างกันเท่านี้
 *  เครื่อง RAM น้อย: ไม่ถี่กว่า 200 ms (วัดแล้วการดึงภาพบนเธรดหลักกิน ~100-150 ms/เฟรม) */
const DECODE_MIN_MS = LOW_END_DEVICE ? 200 : 100
const DECODE_MAX_MS = 250
/** ความกว้างสูงสุดของภาพที่ส่งไปถอดรหัส — 1024 px พอสำหรับ wasm; เครื่อง RAM น้อยใช้ 640
 *  (พิกเซลน้อยลง 2.5 เท่า อ่าน VIN ระยะจ่อปกติยังได้) */
const DECODE_MAX_W = LOW_END_DEVICE ? 640 : 1024
/** ตัวนับสำหรับซิม (dev เท่านั้น) — window.__scanStats */
type ScanStats = { decodes: number; inflight: number; inflightMax: number; lastMs: number; kind: string; frames: number; periodMs: number; gaps: number[]; path: FramePath }

/** หยิบหลายช่องจาก store ด้วยการเทียบตื้น — หน้าสถานีที่เคย `useYard()` ทั้งก้อน
 *  วาดใหม่ทุกครั้งที่อะไรก็ตามใน store เปลี่ยน (realtime ส่งรถมาคันเดียวก็กรองรถ
 *  ทั้งยาร์ดใหม่) ขณะกล้องเปิดอยู่บนชิปช้า การวาดหน้าแย่ง CPU กับกล้องจนภาพค้าง/ดำ */
type YardState = ReturnType<typeof useYard.getState>
function useYardPick<K extends keyof YardState>(...keys: K[]): Pick<YardState, K> {
  return useYard(useShallow((s) => {
    const out = {} as Pick<YardState, K>
    for (const k of keys) out[k] = s[k]
    return out
  }))
}

// หน้ากล้องไม่ต้องวาดใหม่ตามหน้าสถานีแม่: ตัวห่อบาง ๆ นี้วาดใหม่ตามแม่ทุกครั้ง (ถูกมาก)
// และเก็บ onScan ล่าสุดไว้ใน ref แล้วส่ง "ฟังก์ชันคงที่" ให้ตัวจริงที่ memo ไว้ — ตัวจริง
// จึงวาดใหม่เฉพาะเมื่อ prop หน้าตาเปลี่ยน แต่ทุกการสแกนยังไปถึงตัวจัดการล่าสุดของ
// หน้าสถานีเสมอ (ถ้า memo ตัวจริงตรง ๆ แล้วมองข้าม onScan ตัวจริงจะไม่เคยเห็น
// onScan ใหม่ และสแกนด้วย state ของหน้าสถานีตอนเปิดครั้งแรกไปตลอด)
type VinInputProps = Parameters<typeof VinInputInner>[0]
const VinInputMemo = memo(VinInputInner)
function VinInput(props: VinInputProps) {
  const latest = useRef(props.onScan)
  latest.current = props.onScan
  const stable = useRef((v: string) => latest.current(v)).current
  return <VinInputMemo {...props} onScan={stable} />
}

function VinInputInner({
  onScan, accent = 'var(--brand)',
  placeholder = 'VIN / 5 ตัวท้าย…',
  action = 'สแกน / ค้นหา',
  camTitle = 'สแกน QR / Barcode VIN',
  camHint = 'จ่อกล้องไปที่ QR Code / Barcode บนรถ',
  autoFocus = true,
  inputMode,
}: {
  onScan: (vin: string) => void; accent?: string
  placeholder?: string; action?: string; camTitle?: string; camHint?: string; autoFocus?: boolean
  /** 'numeric' opens the number pad (the DN's Gate-out: the last digits of a VIN are numbers) */
  inputMode?: 'text' | 'numeric'
}) {
  const [val, setVal] = useState('')
  const [camOpen, setCamOpen] = useState(false)
  const [camErr, setCamErr] = useState('')
  // คำแนะนำระหว่างกล้องเปิด (เล็งนานแล้วไม่ติด / ตัวอ่านใช้ภาพกล้องเครื่องนี้ไม่ได้) + ปุ่มถ่ายรูป — ไม่ใช่ error
  // และไม่ค้างไปหน้าหลังปิดกล้อง (camErr ค้างแสดงใต้ช่อง VIN)
  const [scanHint, setScanHint] = useState('')
  // ข้อความสถานะชั่วคราวบนหน้ากล้อง (เช่น "กำลังเปิดกล้องใหม่…") — หายเมื่อภาพแรกมา
  const [camInfo, setCamInfo] = useState('')
  // ตัวเฝ้ากล้อง: ขยับเลขนี้ = เริ่มสายภาพใหม่ (ปล่อยกล้องจริงก่อน) · ทำได้ครั้งเดียว
  // ต่อการเปิดกล้องหนึ่งครั้ง จะได้ไม่วนเปิด-ปิดไม่รู้จบบนเครื่องที่กล้องพังจริง
  const [camNonce, setCamNonce] = useState(0)
  const restartedRef = useRef(false)
  const ref = useRef<HTMLInputElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  // ZXing scanner controls — decodes QR + 1D barcodes (Code128/39, EAN, DataMatrix)
  // in pure JS so it works on iOS Safari too (native BarcodeDetector is missing there).
  const controlsRef = useRef<{ stop: () => void } | null>(null)
  // live camera track — zoom / torch are applied straight onto it where the
  // device supports them (Android Chrome: both · iOS 17+: zoom only)
  const trackRef = useRef<MediaStreamTrack | null>(null)
  // "อุ่นกล้องไว้สั้นๆ" หลังสแกนสำเร็จ — getUserMedia() ใหม่ทุกครั้งสั่งฮาร์ดแวร์
  // ให้ไล่หาโฟกัส/ปรับแสงใหม่ตั้งแต่ศูนย์ (ขั้นตอนฟิสิกส์ของเลนส์/เซนเซอร์ ไม่ใช่
  // โค้ดที่ไม่มีประสิทธิภาพ) ซึ่งเห็นชัดบนชิปถูก ๆ ตอนสแกนรถคันต่อ ๆ ไปติดกัน —
  // เคยลอง "จอดกล้องไว้" ยาวเป็นนาที (#443-470) แล้วต้องย้อนกลับ 2 ครั้ง (#462,
  // #525) เพราะเซนเซอร์ทำงานต่อเนื่องนานจนเครื่องร้อนสะสมจนถูกหรี่ความเร็ว รอบนี้
  // จอดไว้แค่สั้น ๆ แทน (CAMERA_WARM_MS) แล้วปล่อยจริงถ้าไม่สแกนต่อภายในเวลานั้น
  // — ปิดด้วยมือ (ปุ่ม "ปิดกล้อง") หรือสลับสถานี/ปิดหน้าจอยังปล่อยทันทีเหมือนเดิม
  // ไม่จอด เพราะเป็นสัญญาณว่าจะไม่สแกนต่อจริง ๆ
  const CAMERA_WARM_MS = 4500
  const warmStreamRef = useRef<MediaStream | null>(null)
  const warmTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const releaseWarmStream = () => {
    if (warmTimerRef.current) { clearTimeout(warmTimerRef.current); warmTimerRef.current = null }
    warmStreamRef.current?.getTracks().forEach((t) => t.stop())
    warmStreamRef.current = null
  }
  // ปิดเมื่อ component นี้ถูก unmount จริง (สลับสถานี/ออกจากหน้า) — กันกล้องค้าง
  // เปิดอยู่เบื้องหลังเกินช่วงสั้น ๆ ที่ตั้งใจจอดไว้
  useEffect(() => releaseWarmStream, [])
  // ดึง stream ที่จอดไว้มาใช้ต่อ — เช็กว่า track ยัง live จริงก่อน (เช่น ผู้ใช้
  // ถอนสิทธิ์กล้องระหว่างรอ) ไม่งั้นจะได้ preview ดำ
  const takeWarmStream = (): MediaStream | null => {
    if (warmTimerRef.current) { clearTimeout(warmTimerRef.current); warmTimerRef.current = null }
    const s = warmStreamRef.current
    warmStreamRef.current = null
    if (!s) return null
    if (s.getVideoTracks().every((t) => t.readyState === 'live')) return s
    s.getTracks().forEach((t) => t.stop())
    return null
  }
  const [zoomCap, setZoomCap] = useState<{ min: number; max: number; step: number } | null>(null)
  const [zoom, setZoom] = useState(1)
  const [torchCap, setTorchCap] = useState(false)
  const [torchOn, setTorchOn] = useState(false)
  // 19/12: the torch turned itself on because the frame was dark (shown, so nobody hunts for the switch)
  const [torchAuto, setTorchAuto] = useState(false)
  // digital zoom — iPhones whose Safari can't drive the lens zoom get a slider
  // that crops the DECODED frame instead (and scales the preview to match), so
  // a tiny windshield QR still fills the decoder's view
  const [digitalZoom, setDigitalZoom] = useState(false)
  const [dz, setDz] = useState(() => Math.min(3, savedScanZoom()))
  const dzRef = useRef(dz)
  const opticalRef = useRef(false)

  const applyZoom = (z: number) => {
    const t = trackRef.current
    if (!t || !zoomCap) return
    const v = Math.min(zoomCap.max, Math.max(zoomCap.min, z))
    setZoom(v)
    rememberScanZoom(v) // next scan starts at this zoom
    t.applyConstraints({ advanced: [{ zoom: v } as MediaTrackConstraintSet] }).catch(() => {})
  }
  const toggleTorch = () => {
    const t = trackRef.current
    if (!t) return
    const on = !torchOn
    t.applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] })
      .then(() => {
        setTorchOn(on); setTorchAuto(false)
        // switched off by hand = this phone does not want it; switched on by hand = auto again next time
        try { localStorage.setItem(TORCH_AUTO_KEY, on ? 'on' : 'off') } catch { /* private mode */ }
      }).catch(() => {})
  }

  const go = (raw?: string) => {
    const v = (raw ?? val).trim().toUpperCase()
    if (v.length < 3) return
    // หุบแป้นพิมพ์ก่อนส่งเลขวินออกไป — ไม่งั้นแป้นพิมพ์ค้างทับการ์ดผลลัพธ์
    // และปุ่ม ตกลง (คงไว้จากการแก้ภายหลัง ไม่เกี่ยวกับความเร็วกล้อง)
    ref.current?.blur()
    onScanRef.current(v) // ตัวจัดการล่าสุดเสมอ — component นี้ memo ไว้ ไม่วาดใหม่ตาม onScan
    setVal('')
  }

  useEffect(() => { if (autoFocus) ref.current?.focus() }, [autoFocus])

  // ── handheld (keyboard-wedge) scanners: the SCAN trigger types the code as a
  // rapid keystroke burst + Enter. When focus is NOT in any text field, catch
  // the burst here and feed it straight into this station's search — the VIN
  // lands without the worker ever tapping the input first.
  const onScanRef = useRef(onScan)
  onScanRef.current = onScan
  useEffect(() => {
    let buf = ''
    let last = 0
    const onKey = (e: KeyboardEvent) => {
      const el = document.activeElement
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) { buf = ''; return } // fields handle their own keys
      const now = Date.now()
      if (/^[a-zA-Z0-9]$/.test(e.key)) {
        if (now - last > 250) buf = '' // human-speed gap → not a scanner burst
        buf += e.key.toUpperCase()
        last = now
      } else if (e.key === 'Enter') {
        if (buf.length >= 8 && now - last < 600 && now - lastWedgeAt > 400) {
          lastWedgeAt = now
          e.preventDefault()
          const v = buf
          buf = ''
          onScanRef.current(v)
        } else buf = ''
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [])

  // Stop the decode loop and detach from the <video> so the preview goes away
  // either way. `warm`: park the live track for CAMERA_WARM_MS instead of
  // stopping it for real — only when the track is confirmed still live, so a
  // revoked permission falls back to a normal full stop. Any other close
  // (button press, unmount) always passes warm=false — a full, real release.
  const stopScan = (warm = false) => {
    try { controlsRef.current?.stop() } catch { /* already stopped */ }
    controlsRef.current = null
    const v = videoRef.current
    const s = v?.srcObject as MediaStream | null
    if (v) v.srcObject = null
    if (warm && s && s.getVideoTracks().every(t => t.readyState === 'live')) {
      releaseWarmStream() // a still-parked stream from before this one → really gone first
      warmStreamRef.current = s
      warmTimerRef.current = setTimeout(releaseWarmStream, CAMERA_WARM_MS)
    } else {
      s?.getTracks().forEach(t => t.stop())
    }
    trackRef.current = null
    setZoomCap(null); setZoom(1); setTorchCap(false); setTorchOn(false)
    const z0 = Math.min(3, savedScanZoom())
    setDigitalZoom(false); setDz(z0); dzRef.current = z0; opticalRef.current = false
  }

  // โหมดสำรอง: เปิดกล้องสดไม่ได้ (สิทธิ์ถูกบล็อก ฯลฯ) → ถ่ายรูปด้วยกล้องระบบ แล้วถอดรหัสจากรูป
  const photoRef = useRef<HTMLInputElement>(null)
  const [photoBusy, setPhotoBusy] = useState(false)
  const onPhotoPicked = async (files: FileList | null) => {
    const f = files?.[0]
    if (photoRef.current) photoRef.current.value = '' // เลือกไฟล์เดิมซ้ำได้
    if (photoPickRef.current) photoPickRef.current.value = ''
    if (!f) return
    setPhotoBusy(true)
    try {
      const text = await decodeImageFile(f, await sharedScanDecoder())
      if (text) { scanBeep(); closeCamera(); go(text) }
      else setCamErr('อ่านโค้ดจากรูปไม่ได้ — ถ่ายใหม่ให้โค้ดอยู่กลางภาพ ใกล้และชัดขึ้น หรือพิมพ์ VIN เอง')
    } catch (e) {
      console.error('[scan] photo decode', e)
      setCamErr('อ่านรูปไม่สำเร็จ — ลองถ่ายใหม่ หรือพิมพ์ VIN เอง')
    } finally { setPhotoBusy(false) }
  }

  // เบราว์เซอร์บางตัวไม่สนใจ capture (เปิดตัวเลือกไฟล์ทั่วไปแทนกล้อง) จึงมีปุ่มเลือกรูปจากเครื่องคู่กัน
  const photoPickRef = useRef<HTMLInputElement>(null)
  const onCopyLink = async () => { if (await copyLink()) setCamInfo('คัดลอกลิงก์แล้ว — ไปวางในแถบที่อยู่ของ Chrome') }
  const photoButtons = (
    <div className="space-y-2">
    {IN_APP_BROWSER && (
      <div className="flex gap-2">
        {IS_LINE_BROWSER && (
          <button data-testid="open-external" onClick={openExternal}
            className="flex-1 py-3 rounded-xl text-[14px] font-bold text-white" style={{ background: '#16a34a' }}>
            เปิดใน Chrome
          </button>
        )}
        {IS_ANDROID && (
          <button data-testid="open-intent" onClick={openChromeIntent}
            className="flex-1 py-3 rounded-xl text-[14px] font-bold text-white" style={{ background: '#2563eb' }}>
            Chrome (intent)
          </button>
        )}
        <button data-testid="copy-link" onClick={() => void onCopyLink()}
          className="flex-1 py-3 rounded-xl text-[14px] font-bold" style={{ background: 'rgba(255,255,255,0.15)', color: '#fff' }}>
          คัดลอกลิงก์
        </button>
      </div>
    )}
    <div className="flex gap-2">
      <button data-testid="cam-photo-fallback" disabled={photoBusy} onClick={() => { primeScanBeep(); photoRef.current?.click() }}
        className="flex-1 py-3 rounded-xl text-[14px] font-bold text-white flex items-center justify-center gap-2 disabled:opacity-60"
        style={{ background: accent }}>
        <Camera size={18} /> {photoBusy ? 'กำลังอ่านรูป…' : 'ถ่ายรูปบาร์โค้ด'}
      </button>
      <button data-testid="cam-photo-pick" disabled={photoBusy} onClick={() => { primeScanBeep(); photoPickRef.current?.click() }}
        className="flex-1 py-3 rounded-xl text-[14px] font-bold flex items-center justify-center gap-2 disabled:opacity-60"
        style={{ background: 'rgba(255,255,255,0.15)', color: '#fff' }}>
        เลือกรูปจากเครื่อง
      </button>
    </div>
    </div>
  )

  // the tap that opens the camera unlocks sound — iOS plays the scan beep only once a tap has
  const openCamera = () => { primeScanBeep(); setCamErr(''); setCamInfo(''); setScanHint(''); restartedRef.current = false; setCamOpen(true) }
  const closeCamera = (warm = false) => { stopScan(warm); setScanHint(''); setCamOpen(false); setTorchAuto(false) }

  // จอดับ / สลับแอป / ย่อเบราว์เซอร์ขณะกล้องเปิด → ปล่อยกล้องจริงทันที (บางเครื่อง
  // สายภาพที่ค้างอยู่ตอนจอดับจะกลับมาเป็นภาพดำ และกล้องที่เปิดทิ้งไว้กินแบตเตอรี่/ร้อน)
  useEffect(() => {
    if (!camOpen) return
    const onVis = () => { if (document.visibilityState === 'hidden') closeCamera() }
    document.addEventListener('visibilitychange', onVis)
    return () => document.removeEventListener('visibilitychange', onVis)
  }, [camOpen]) // eslint-disable-line react-hooks/exhaustive-deps

  // Start the scanner whenever the overlay opens. ZXing manages getUserMedia +
  // srcObject + play() + the continuous decode loop internally, which also
  // avoids the stream-lifecycle race that left the old preview black.
  useEffect(() => {
    if (!camOpen) return
    let cancelled = false

    // ขอภาพจริงจากกล้อง — ค่าเริ่มต้น 640×480 ทำให้ QR บนกระจกเหลือกว้างแค่ราว 40
    // พิกเซล ต่ำกว่าที่ตัวถอดรหัสไหนจะอ่านได้ 1280×720 (720p) พอสำหรับ QR/บาร์โค้ด
    // VIN ระยะจ่อปกติ และเบากว่า 1440p เดิมราว 80% — เซนเซอร์/ชิปภาพทำงานเบาลง
    // เครื่องไม่ร้อนเร็วจนถูกหรี่ความเร็ว ซึ่งเป็นต้นเหตุของอาการค้าง/จอดำ
    // ไม่ตั้งเฟรมเรตเลย — ปล่อยกล้องวิ่งตามปกติของเครื่อง: `frameRate max 24` ที่เคยใส่
    // เป็นเงื่อนไขบังคับ กล้องหลังของมือถือราคาถูกบางรุ่นให้แค่ 30 fps ตายตัว ขอกล้องไม่
    // ผ่านเลย (จอดำ) และบาง HAL แม้เป็น ideal ก็ตีความแปลก ๆ จังหวะการดึงภาพไปถอดรหัส
    // ควบคุมฝั่งเราด้วย requestAnimationFrame (ดูลูปใน startScan) ไม่ต้องไปบีบกล้อง
    // ทุกค่าที่เหลือเป็น ideal — ห้ามมี max/exact
    const VIDEO: MediaTrackConstraints = { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }
    // ขอกล้อง — ถ้าชุดเงื่อนไขหลักถูกปฏิเสธ (HAL แปลก ๆ) ลองชุดเรียบที่สุดอีกครั้งก่อนยอมแพ้
    const openStream = async (): Promise<MediaStream> => {
      try { return await navigator.mediaDevices.getUserMedia({ video: VIDEO }) }
      catch (e) {
        const name = (e as { name?: string })?.name ?? ''
        if (name === 'NotAllowedError' || name === 'SecurityError') throw e // สิทธิ์ — ลองใหม่ก็ไม่ช่วย
        console.warn('[scan] getUserMedia fallback to basic constraints:', name)
        return navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } })
      }
    }

    // รอ "ภาพแรก" มาถึงก่อนค่อยทำอะไรกับสายภาพ — ชิปกล้องราคาถูกที่โดนสั่งซูม/โฟกัส
    // ทันทีหลัง play() บางรุ่นเริ่มสายภาพใหม่ (ดำครึ่งวินาที) หรือค้างไปเลย
    const afterFirstFrame = (video: HTMLVideoElement, fn: () => void) => {
      const run = () => { if (!cancelled) setTimeout(() => { if (!cancelled) fn() }, 300) }
      if (video.readyState >= 2 && video.videoWidth) run()
      else video.addEventListener('loadeddata', run, { once: true })
    }

    // zoom + torch, where the hardware offers them. A slight starting zoom
    // (2×, capped) puts far more pixels on the small sticker code.
    // `allowDigital`: the ZXing path can crop-decode, so when the lens zoom is
    // NOT drivable (most iPhones on Safari) it falls back to a digital zoom.
    const setupTrack = (video: HTMLVideoElement, allowDigital: boolean) => {
      const track = (video.srcObject as MediaStream | null)?.getVideoTracks?.()[0] ?? null
      trackRef.current = track
      const caps = (track?.getCapabilities?.() ?? {}) as MediaTrackCapabilities & { zoom?: { min?: number; max?: number; step?: number }; torch?: boolean }
      setTorchCap(!!caps.torch)
      const hasZoom = !!caps.zoom && typeof caps.zoom.max === 'number' && caps.zoom.max > (caps.zoom.min ?? 1)
      if (hasZoom) {
        opticalRef.current = true
        const cap = { min: caps.zoom!.min ?? 1, max: caps.zoom!.max!, step: caps.zoom!.step || 0.1 }
        setZoomCap(cap)
        setZoom(cap.min)
      } else if (allowDigital) {
        setDigitalZoom(true) // slider drives the crop-decode + preview scale
      }
      afterFirstFrame(video, () => {
        if (trackRef.current !== track || !track) return // สายภาพนี้ถูกปิด/เปลี่ยนไปแล้ว
        // ภาพมาแล้ว → ล้างข้อความสถานะกล้อง แต่ถ้ากำลังรอตัวถอดรหัสอยู่ให้คงข้อความนั้นไว้
        setCamInfo((m) => (m === DECODER_NOTE ? m : ''))
        // nudge continuous autofocus — ignored where unsupported, but stops some
        // devices from locking focus at the wrong distance
        track.applyConstraints({ advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet] }).catch(() => {})
        // 19/12: a dark frame (night at the gate) turns the torch on by itself — unless this phone switched it off
        if (caps.torch && torchAutoAllowed() && frameIsDark(video)) {
          track.applyConstraints({ advanced: [{ torch: true } as MediaTrackConstraintSet] })
            .then(() => { if (trackRef.current === track) { setTorchOn(true); setTorchAuto(true) } }).catch(() => {})
        }
        // start at the zoom the worker used LAST time (remembered), capped —
        // เครื่อง RAM น้อยไม่ซูมเอง (ดู LOW_END_DEVICE) แถบเลื่อนยังใช้ได้ตามปกติ
        if (hasZoom && !LOW_END_DEVICE) {
          const cap = { min: caps.zoom!.min ?? 1, max: caps.zoom!.max! }
          const z = Math.min(Math.max(savedScanZoom(), cap.min), cap.max)
          if (z !== cap.min) {
            track.applyConstraints({ advanced: [{ zoom: z } as MediaTrackConstraintSet] })
              .then(() => setZoom(z)).catch(() => setZoom(cap.min))
          }
        }
      })
    }

    // ตัวเฝ้าสายภาพ: ไม่มีภาพภายใน CAMERA_FIRST_FRAME_MS หรือ track ดับ/เงียบไป →
    // ปล่อยกล้องจริงแล้วเปิดใหม่หนึ่งครั้ง พร้อมบอกคนยิง แทนปล่อยจอดำนิ่ง ๆ
    let watchdogOff: (() => void) | null = null
    const armWatchdog = (video: HTMLVideoElement, stream: MediaStream) => {
      watchdogOff?.()
      const track = stream.getVideoTracks()[0]
      const restart = (why: string) => {
        if (cancelled || restartedRef.current) return
        restartedRef.current = true
        console.warn('[scan] camera restart:', why)
        setCamInfo('กล้องไม่ตอบสนอง — กำลังเปิดกล้องใหม่…')
        setCamNonce((n) => n + 1) // cleanup ของ effect นี้ปล่อยกล้องจริง แล้วรอบใหม่เริ่มใหม่
      }
      const noFrame = setTimeout(() => { if (video.readyState < 2 || !video.videoWidth) restart('no frame') }, CAMERA_FIRST_FRAME_MS)
      let muted: ReturnType<typeof setTimeout> | null = null
      const onEnded = () => restart('track ended')
      const onMute = () => { muted = setTimeout(() => restart('track muted'), 1500) }
      const onUnmute = () => { if (muted) { clearTimeout(muted); muted = null } }
      track?.addEventListener('ended', onEnded)
      track?.addEventListener('mute', onMute)
      track?.addEventListener('unmute', onUnmute)
      watchdogOff = () => {
        clearTimeout(noFrame); if (muted) clearTimeout(muted)
        track?.removeEventListener('ended', onEnded); track?.removeEventListener('mute', onMute); track?.removeEventListener('unmute', onUnmute)
      }
    }

    const hit = (text?: string | null) => {
      const t = text?.trim().toUpperCase()
      if (t) { scanBeep(); closeCamera(true); go(t) } // warm — the next car is usually seconds away
    }

    // ตัวถอดรหัสในแอป (ZXing WebAssembly ใน Web Worker — lib/scanDecoder.ts) ไม่พึ่ง
    // Google Play Services. แต่ละรอบถอดรหัส "ภาพครอปกลางเฟรม" (กรอบเล็ง) ซึ่งทำให้
    // QR บนกระจกใหญ่ขึ้นหลายเท่า และทุกรอบที่ 3 ถอดรหัสทั้งเฟรมเผื่อโค้ดใหญ่/อยู่นอกกรอบ
    const startScan = async () => {
      const video = videoRef.current
      if (!video || cancelled) return
      // ภาพกล้องขึ้นจอก่อนเสมอ — ตัวถอดรหัสโหลดคู่ขนานไป ไม่ให้ภาพรอ: รอบก่อนรอให้
      // ตัวถอดรหัสพร้อมก่อนค่อยต่อภาพ (Promise.all) บนเน็ตลาน/ชิปช้าการโหลด wasm
      // ~450 KB + คอมไพล์กินหลายวินาที (worker สร้างไม่ได้ = รอ 8 วิ) ระหว่างนั้น
      // กล้องเปิดแล้วแต่จอดำเงียบ ๆ และตัวเฝ้ายังไม่ถูกติดตั้ง
      const decoderPromise = sharedScanDecoder()
      decoderPromise.catch(() => {}) // รายงานตอนรอจริงด้านล่าง ไม่ให้เป็น unhandled rejection
      const warmed = takeWarmStream()
      // ไม่มี mediaDevices = ไม่ใช่ HTTPS หรือเบราว์เซอร์ไม่รองรับ → ไปสาขา error ที่ชัดเจน
      if (!warmed && !navigator.mediaDevices?.getUserMedia) throw new DOMException('no mediaDevices', 'NotSupportedError')
      const stream = warmed ?? await openStream()
      if (cancelled) { if (!warmed) stream.getTracks().forEach(t => t.stop()); else { warmStreamRef.current = stream; warmTimerRef.current = setTimeout(releaseWarmStream, CAMERA_WARM_MS) } return }
      video.srcObject = stream
      armWatchdog(video, stream) // ก่อน play(): สายภาพที่ไม่มีเฟรมทำให้ play() ค้างไม่ตอบได้
      await video.play().catch(() => {})
      // play() ที่ค้างอยู่อาจเพิ่งคืนค่าหลังตัวเฝ้าสั่งเปิดใหม่ไปแล้ว — รอบนี้จบแล้ว
      // ห้ามสร้างลูปถอดรหัสซ้อนกับรอบใหม่ (จะทับ controlsRef แล้วหยุดลูปใหม่ไม่ได้)
      if (cancelled) return
      setupTrack(video, true) // ซูม/ไฟฉาย/โฟกัส พร้อมตั้งแต่ภาพขึ้น ไม่ต้องรอตัวถอดรหัส

      // รอตัวถอดรหัส — ถ้านานกว่าครึ่งวินาทีบอกคนยิงว่ากำลังเตรียม (ภาพขึ้นแล้ว เล็งได้เลย)
      const slowNote = setTimeout(() => { if (!cancelled) setCamInfo(DECODER_NOTE) }, 500)
      let decoder: ScanDecoder
      try { decoder = await decoderPromise }
      catch (e) {
        clearTimeout(slowNote)
        console.error('[scan] decoder', e)
        if (!cancelled) setCamErr('โหลดตัวอ่านโค้ดไม่สำเร็จ — เช็กสัญญาณแล้วปิด/เปิดกล้องใหม่')
        return
      }
      clearTimeout(slowNote)
      if (cancelled) return
      setCamInfo((m) => (m === DECODER_NOTE ? '' : m))

      // ทางดึงภาพ: 'canvas' (drawImage + getImageData คัดลอกพิกเซลแล้วคืนบัฟเฟอร์กล้องทันที) เป็นหลัก
      // ทาง videoframe/bitmap ที่โอนเฟรมให้ worker ถูกปิดไปตั้งแต่ 7 ต.ค. (#566: iPhone ได้ภาพว่าง,
      // Android ยืมบัฟเฟอร์กล้องค้างจนพรีวิวดำ) — ตัวโค้ดยังอยู่ใน lib/scanDecoder.ts
      // ทางสำรอง 'luma' (11 พ.ย.): อ่านช่องความสว่างของเฟรมตรง ๆ ด้วย VideoFrame.copyTo ไม่ผ่าน canvas
      // ใช้เมื่อ canvas ให้ "ภาพว่าง/ภาพค้าง" ติดกัน — เคส Android ที่อัปเดต Chrome 157 ภาพขึ้นจอปกติแต่สแกน
      // ไม่ติดเลย · ตัวถอดรหัส error ติดกัน → สร้างตัวถัดไป (worker → wasm → js) · หมดทาง → บอกให้ถ่ายรูป
      let path: FramePath = 'canvas'
      const lumaOk = typeof VideoFrame !== 'undefined' && !IS_IOS
      const canvas = document.createElement('canvas')
      const ctx = canvas.getContext('2d', { willReadFrequently: true })
      // จังหวะดึงภาพ: requestAnimationFrame — เดินตามรอบวาดจอของเครื่อง (ไม่ชนกับการ
      // วาดพรีวิว) และหยุดเองเมื่อแท็บถูกซ่อน/จอดับ ไม่เผาซีพียูเปล่า ๆ แต่ "ไม่ถอดรหัสทุก
      // เฟรม": เว้นห่าง 100-250 ms ตามเวลาที่เครื่องนั้นใช้ถอดรหัสจริง (เครื่องเร็ว ~10
      // รอบ/วิ เครื่องช้า 4 รอบ/วิ) และทีละรอบไม่ซ้อน — ระหว่างรอผลเฟรมที่มาถึงถูกข้าม
      // กล้องเองปล่อยให้วิ่ง 30 fps ตามปกติ (ไม่บีบ frameRate ใน getUserMedia แล้ว)
      let stopped = false
      let raf = 0
      let period = DECODE_MIN_MS
      let lastAt = 0
      let busy = false
      let tick = 0
      let streak: { fault: ScanFault | null; n: number } = { fault: null, n: 0 }
      // ลายเซ็นภาพล่าสุดแยกตามแบบครอป (ครอปกลาง / ทั้งเฟรมทุกรอบที่ 3) — เทียบข้ามแบบไม่ได้
      const lastSig: Record<'crop' | 'full', number | null> = { crop: null, full: null }
      let exhausted = false
      let slowHinted = false
      // สรุปการเปิดกล้องครั้งนี้ — ส่งขึ้น client_build_log ตอนปิดกล้อง (lib/db logScanSession)
      const startedAt = Date.now()
      const diag = {
        decoder: decoder.kind as string, path: path as string, decodes: 0, blank: 0, frozen: 0, errors: 0,
        hit: false, switches: [] as string[], video: '', range: -1, ms: 0, err: '',
      }
      const stats: ScanStats | null = import.meta.env.DEV ? ((window as unknown as { __scanStats?: ScanStats }).__scanStats
        = { decodes: 0, inflight: 0, inflightMax: 0, lastMs: 0, kind: decoder.kind, frames: 0, periodMs: period, gaps: [] as number[], path }) : null

      // ภาพที่จะส่งไปถอดรหัส (ครอปกลางเฟรม ย่อแล้ว) ตามทางปัจจุบัน
      const grab = async (sx: number, sy: number, cw: number, ch: number, outW: number, outH: number): Promise<ImageData | null> => {
        if (path === 'luma') return grabLuma(video, { sx, sy, cw, ch }, outW, outH)
        canvas.width = outW; canvas.height = outH
        ctx!.drawImage(video, sx, sy, cw, ch, 0, 0, outW, outH)
        return ctx!.getImageData(0, 0, outW, outH)
      }

      // หลังแต่ละรอบ: ดูว่าพังแบบไหน แล้วถอยทางเมื่อพังติดกันพอ (nextScanStep)
      const afterRound = (fault: ScanFault | null) => {
        const step = nextScanStep(streak, fault, { path: path === 'canvas' && lumaOk, decoder: decoder.kind !== 'js' })
        streak = step.streak
        if (step.action === 'switch-path') {
          path = 'luma'
          diag.switches.push(`path:luma(${fault})`); diag.path = path; if (stats) stats.path = path
          console.warn('[scan] frames unusable via canvas (' + fault + ') — switching to luma')
        } else if (step.action === 'switch-decoder') {
          const next = degradeScanDecoder(decoder)
          if (next) {
            busy = true // ไม่ถอดรหัสระหว่างสร้างตัวใหม่
            next.then((d) => { decoder = d; diag.decoder = d.kind; diag.switches.push(`decoder:${d.kind}`); if (stats) stats.kind = d.kind })
              .catch((e) => { console.error('[scan] decoder fallback', e) })
              .finally(() => { busy = false })
          }
        } else if (step.action === 'exhausted' && !exhausted) {
          exhausted = true
          diag.switches.push('exhausted')
          // ยังสแกนต่อ (ภาพว่างอาจแค่เล็งผนัง) — แค่โชว์ทางสำรองให้กด
          setScanHint('ตัวอ่านโค้ดยังอ่านภาพจากกล้องเครื่องนี้ไม่ได้ — กด "ถ่ายรูปบาร์โค้ด" ด้านล่างแทน หรือพิมพ์ VIN เอง')
        }
      }

      const frame = (now: number) => {
        if (stopped) return
        raf = requestAnimationFrame(frame)
        if (stats) stats.frames++
        // sim hook (dev เท่านั้น): ยัดผลสแกนแทนการถอดรหัสจริง — กล้องปลอมไม่มีบาร์โค้ด
        const forced = import.meta.env.DEV ? (window as unknown as { __nextDetectText?: string | null }).__nextDetectText : null
        if (forced) { (window as unknown as { __nextDetectText?: string | null }).__nextDetectText = null; diag.hit = true; hit(forced); return }
        if (busy || now - lastAt < period) return
        // เล็งนานแล้วยังไม่ติด → โชว์ทางสำรอง "ถ่ายรูปบาร์โค้ด" (รูปจากกล้องระบบคมกว่าภาพสดมาก) แต่ยังสแกนต่อ
        if (!slowHinted && !exhausted && Date.now() - startedAt > SCAN_SLOW_HINT_MS) {
          slowHinted = true
          setScanHint('ยังอ่านไม่ได้? ให้โค้ดอยู่กลางกรอบ ขยับเข้าใกล้ — หรือกด "ถ่ายรูปบาร์โค้ด" ด้านล่าง')
        }
        if (!ctx || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return
        if (stats && lastAt) { stats.gaps.push(Math.round(now - lastAt)); if (stats.gaps.length > 200) stats.gaps.shift() }
        lastAt = now
        const vw = video.videoWidth, vh = video.videoHeight
        diag.video = `${vw}x${vh}`
        // crop factor: with lens zoom the frame is already magnified → a mild
        // 1.6× aim-box crop; without it the slider's digital zoom drives it
        const factor = opticalRef.current ? 1.6 : Math.max(1.6, dzRef.current)
        const full = ++tick % 3 === 0
        const cw = full ? vw : Math.round(vw / factor)
        const ch = full ? vh : Math.round(vh / factor)
        // cap the decode surface (DECODE_MAX_W) — plenty for the wasm engine,
        // and each frame decodes in tens of ms instead of hundreds on a slow chip
        const scale = Math.min(1, DECODE_MAX_W / cw)
        const outW = Math.max(2, Math.round(cw * scale))
        const outH = Math.max(2, Math.round(ch * scale))
        const sx = (vw - cw) >> 1, sy = (vh - ch) >> 1
        const t0 = performance.now()
        busy = true
        diag.decodes++
        if (stats) { stats.inflight++; stats.inflightMax = Math.max(stats.inflightMax, stats.inflight); stats.decodes++ }
        // ภาพ → ตรวจสภาพ (ก่อนส่ง — worker รับบัฟเฟอร์ไปแล้วอ่านซ้ำไม่ได้) → ถอดรหัส
        // ผล: ข้อความ = สแกนติด · null = ไม่เจอโค้ดในภาพที่ดี · ScanFault = ภาพ/ตัวถอดรหัสมีปัญหา
        const job = (async (): Promise<string | null | ScanFault> => {
          let img: ImageData | null
          try { img = await grab(sx, sy, cw, ch, outW, outH) } catch (e) { diag.err = String((e as Error)?.message ?? e).slice(0, 80); return 'blank' }
          if (!img) return 'blank'
          const s = sampleFrame(img.data)
          diag.range = s.range
          if (s.range < BLANK_RANGE) return 'blank'
          // ภาพเดิมเป๊ะทุกจุดสุ่ม = เฟรมค้าง (ภาพกล้องจริงมีสัญญาณรบกวนเสมอ) — ไม่ต้องถอดรหัสซ้ำ
          const kind = full ? 'full' : 'crop'
          const frozen = s.sig === lastSig[kind]
          lastSig[kind] = s.sig
          if (frozen) return 'frozen'
          try { return await decoder.decode(img) } catch (e) { diag.err = String((e as Error)?.message ?? e).slice(0, 80); return 'error' }
        })()
        job
          .then((r) => {
            if (stopped) return
            if (r === 'blank' || r === 'frozen' || r === 'error') {
              diag[r === 'blank' ? 'blank' : r === 'frozen' ? 'frozen' : 'errors']++
              afterRound(r)
              return
            }
            afterRound(null)
            if (r) { diag.hit = true; hit(r) }
          })
          .catch(() => { /* ไม่ควรเกิด — next frame */ })
          .finally(() => {
            busy = false
            const dt = performance.now() - t0
            // เว้นช่วงถัดไปตามเวลาที่ใช้จริง ×1.2 แต่ไม่ต่ำกว่า 100 / ไม่เกิน 250 ms
            period = Math.min(DECODE_MAX_MS, Math.max(DECODE_MIN_MS, Math.round(dt * 1.2)))
            diag.ms = Math.round(dt)
            if (stats) { stats.inflight--; stats.lastMs = dt; stats.periodMs = period }
          })
      }
      raf = requestAnimationFrame(frame)
      controlsRef.current = {
        stop: () => {
          if (stopped) return
          stopped = true; cancelAnimationFrame(raf)
          // ส่งเฉพาะครั้งที่มีปัญหา (ไม่ติด / ถอยทาง / เจอภาพเสียหรือ error) — สแกนปกติไม่ส่ง ไม่ท่วม log ตัวกันเวอร์ชัน
          if (!diag.hit || diag.switches.length || diag.blank + diag.frozen + diag.errors > 0)
            void logScanSession({ ...diag, secs: Math.round((Date.now() - startedAt) / 1000) })
        },
      }
    }

    ;(async () => {
      try {
        await startScan()
      } catch (e) {
        console.error('[scan] camera', e)
        const msg = await describeCamError(e)
        if (!cancelled) setCamErr(msg)
      }
    })()
    return () => { cancelled = true; watchdogOff?.(); stopScan() }
  }, [camOpen, camNonce]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <>
      {/* Camera overlay — PORTALED to <body>: rendered in place, an ancestor
          with a transform (e.g. the fade-up animation Safari keeps as a
          containing block) traps position:fixed and squeezes the scanner into
          the panel instead of the full screen. 100dvh covers the iOS URL bar. */}
      {camOpen && createPortal(
        <div className="fixed inset-0 z-[90] bg-black flex flex-col" style={{ touchAction: 'none', height: '100dvh' }}>
          {/* header sits BELOW the iPhone notch / Dynamic Island (safe-area),
              with a big RED close button that can't be missed */}
          <div className="flex items-center justify-between px-4 pb-2 shrink-0"
            style={{ paddingTop: 'calc(env(safe-area-inset-top, 0px) + 14px)' }}>
            <span className="text-white font-bold text-[16px]">{camTitle}</span>
            <button onClick={() => closeCamera()} className="w-12 h-12 rounded-full flex items-center justify-center shrink-0"
              style={{ background: '#dc2626' }}>
              <X size={24} color="#fff" strokeWidth={3} />
            </button>
          </div>
          <div className="relative flex-1 overflow-hidden">
            <video
              ref={videoRef}
              className="w-full h-full object-cover"
              style={digitalZoom && dz > 1 ? { transform: `scale(${dz})` } : undefined}
              playsInline
              muted
              autoPlay
            />
            {/* scan frame */}
            <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
              <div className="relative w-60 h-44">
                {/* corners — thick rounded green L's just outside the frame, LINE-scanner style (23/11, option A) */}
                {([
                  { top: -12, left: -12, borderTopWidth: 6, borderLeftWidth: 6, borderTopLeftRadius: 16 },
                  { top: -12, right: -12, borderTopWidth: 6, borderRightWidth: 6, borderTopRightRadius: 16 },
                  { bottom: -12, left: -12, borderBottomWidth: 6, borderLeftWidth: 6, borderBottomLeftRadius: 16 },
                  { bottom: -12, right: -12, borderBottomWidth: 6, borderRightWidth: 6, borderBottomRightRadius: 16 },
                ] as const).map((c, i) => (
                  <span key={i} data-scan-corner className="absolute"
                    style={{ width: 34, height: 34, borderStyle: 'solid', borderWidth: 0, borderColor: SCAN_GREEN, ...c }} />
                ))}
              </div>
            </div>
            {camErr && (
              <div className="absolute bottom-4 left-4 right-4 text-center text-[13px] py-3 px-4 rounded-xl space-y-3" style={{ background: 'rgba(0,0,0,0.75)', color: '#fca5a5' }}>
                <div>{camErr}</div>
                {photoButtons}
              </div>
            )}
            {!camErr && scanHint && (
              <div data-testid="cam-hint" className="absolute bottom-4 left-4 right-4 text-center text-[13px] py-3 px-4 rounded-xl space-y-3" style={{ background: 'rgba(0,0,0,0.75)', color: '#fde68a' }}>
                <div>{scanHint}</div>
                {photoButtons}
              </div>
            )}
            {!camErr && !scanHint && camInfo && (
              <div data-testid="cam-info" className="absolute bottom-8 left-4 right-4 text-center text-[13px] py-2 px-4 rounded-xl" style={{ background: 'rgba(0,0,0,0.7)', color: '#fde68a' }}>
                {camInfo}
              </div>
            )}
          </div>
          {/* zoom / torch — lens zoom where the camera drives it, digital
              (crop-decode) zoom where it doesn't (iPhone Safari) */}
          {(zoomCap || digitalZoom || torchCap) && (
            <div className="px-5 py-2 flex items-center gap-3 shrink-0" style={{ touchAction: 'pan-x' }}>
              {zoomCap ? (
                <>
                  <span className="text-white/70 text-[12px] shrink-0">ซูม</span>
                  <input
                    type="range" className="flex-1" style={{ accentColor: SCAN_GREEN }}
                    min={zoomCap.min} max={zoomCap.max} step={zoomCap.step}
                    value={zoom} onChange={e => applyZoom(Number(e.target.value))}
                  />
                  <span className="text-white/70 text-[12px] tabular shrink-0" style={{ width: 36, textAlign: 'right' }}>{zoom.toFixed(1)}×</span>
                </>
              ) : digitalZoom && (
                <>
                  <span className="text-white/70 text-[12px] shrink-0">ซูม</span>
                  <input
                    type="range" className="flex-1" style={{ accentColor: SCAN_GREEN }}
                    min={1} max={3} step={0.1}
                    value={dz} onChange={e => { const v = Number(e.target.value); setDz(v); dzRef.current = v; rememberScanZoom(v) }}
                  />
                  <span className="text-white/70 text-[12px] tabular shrink-0" style={{ width: 36, textAlign: 'right' }}>{dz.toFixed(1)}×</span>
                </>
              )}
              {torchCap && (
                <button onClick={toggleTorch}
                  className="shrink-0 px-3 py-1.5 rounded-full text-[12.5px] font-bold flex items-center gap-1.5"
                  style={torchOn ? { background: '#fbbf24', color: '#000' } : { background: 'rgba(255,255,255,0.15)', color: '#fff' }}>
                  <Zap size={14} /> ไฟฉาย
                </button>
              )}
            </div>
          )}
          <div className="px-4 pt-2 pb-1 text-center text-white/60 text-[13px] shrink-0">
            {camHint}{zoomCap || digitalZoom ? ' · เลื่อนซูมถ้าโค้ดเล็ก' : ''}
            {torchAuto && <span className="block text-[12px] mt-0.5" data-torch-auto style={{ color: '#fbbf24' }}>มืด · เปิดไฟฉายให้อัตโนมัติ (แตะ "ไฟฉาย" เพื่อปิด) · ถ้าเห็นแสงสะท้อนเป็นแถบขาว เอียงมือถือเล็กน้อย</span>}
          </div>
          {/* thumb-reach close bar — one tap to leave, no stretching to the top */}
          <div className="px-4 pt-1 shrink-0 grid grid-cols-2 gap-2" style={{ paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 12px)' }}>
            {/* 19/12: the phone's own camera (flash, night mode) when the live view will not read — the photo is
                read the same way, enhanced for the dark. The live camera is let go first: some phones cannot
                open their camera app while this page still holds the camera */}
            <button onClick={() => { closeCamera(); photoRef.current?.click() }} data-scan-photo
              className="py-3.5 rounded-2xl text-[15px] font-bold flex items-center justify-center gap-2"
              style={{ background: 'rgba(255,255,255,0.16)', color: '#fff' }}>
              <Camera size={18} /> ถ่ายรูปแทน
            </button>
            <button onClick={() => closeCamera()}
              className="py-3.5 rounded-2xl text-[15px] font-bold text-white flex items-center justify-center gap-2"
              style={{ background: '#dc2626' }}>
              <X size={18} strokeWidth={3} /> ปิดกล้อง
            </button>
          </div>
        </div>,
        document.body,
      )}

      <input ref={photoRef} type="file" accept="image/*" capture="environment" className="hidden"
        onChange={e => void onPhotoPicked(e.target.files)} />
      <input ref={photoPickRef} type="file" accept="image/*" className="hidden"
        onChange={e => void onPhotoPicked(e.target.files)} />

      {/* Input row */}
      <div className="space-y-3">
        <div className="flex gap-2">
          <input
            ref={ref}
            inputMode={inputMode}
            className="flex-1 h-[54px] text-[18px] text-center rounded-2xl outline-none uppercase"
            style={{
              background: '#fff', border: `2px solid ${accent}`,
              color: 'var(--text)', fontFamily: 'JetBrains Mono, monospace', letterSpacing: '0.06em',
              boxShadow: `0 0 0 4px ${accent}22`,
            }}
            placeholder={placeholder}
            value={val}
            onChange={e => setVal(e.target.value.toUpperCase())}
            onKeyDown={e => e.key === 'Enter' && go()}
          />
          <button
            onClick={openCamera}
            className="w-[54px] h-[54px] rounded-2xl flex items-center justify-center shrink-0 transition-all active:scale-95"
            style={{ background: accent + '18', border: `2px solid ${accent}`, color: accent }}
          >
            <Camera size={22} />
          </button>
        </div>
        <button
          onClick={() => go()}
          className="w-full h-14 rounded-2xl text-[16px] font-bold text-white flex items-center justify-center gap-2 transition-all active:scale-95"
          style={{ background: accent, boxShadow: `0 6px 20px -4px ${accent}80` }}
        >
          <ScanLine size={20} /> {action}
        </button>
        {camErr && !camOpen && (
          <div className="space-y-2">
            <div className="text-[12px] text-center py-1" style={{ color: '#ef4444' }}>{camErr}</div>
            <div className="rounded-xl p-2" style={{ background: 'rgba(0,0,0,0.75)' }}>{photoButtons}</div>
          </div>
        )}
      </div>
    </>
  )
}

// ── shared: unit hero card ────────────────────────────────────────────────────
// damages found during the gate-in walk-around (undefined source = legacy walk-around)
const walkAroundDamages = (u: Unit) => u.damages.filter(d => d.source === 'walkaround' || d.source === undefined)

function UnitCard({ unit, accent = 'var(--brand)', readings }: {
  unit: Unit; accent?: string
  /** PDI / PM / Final Check (04/12): the tracking row's cells — shows battery %, 12V, mileage and
   *  tyre pressure around the car, with the VIN / Model / Color lines underneath */
  readings?: Record<string, string>
}) {
  const queues = useSiteQueues()
  const stationStatus = stationStatusOf(unit.vin, queues)
  const walkDmgs = walkAroundDamages(unit)
  const walkStatus = (unit.inspected || walkDmgs.length > 0)
    ? (walkDmgs.length > 0 ? { text: 'NG', color: 'var(--st-damage)' } : { text: 'OK ✓', color: 'var(--st-yard)' })
    : null
  const hasWalkNG = walkDmgs.length > 0
  const [walkOpen, setWalkOpen] = useState(false)
  const [lightbox, setLightbox] = useState<{ photos: string[]; index: number } | null>(null)
  const carColor = unit.colorHex ?? '#cfd6dd'
  const statusLabel: Record<string, string> = {
    EXPECTED: 'รอเข้า Yard', GATE_IN: 'อยู่ที่ Gate in', ASSIGNED: 'กำลังนำจอด',
    PARKED: 'จอดแล้ว', LOADED: 'โหลดแล้ว', DEPARTED: 'ออกไปแล้ว',
  }
  const statusColor: Record<string, string> = {
    EXPECTED: '#c2870b', GATE_IN: 'var(--brand)', ASSIGNED: 'var(--st-driving)',
    PARKED: 'var(--st-yard)', LOADED: 'var(--st-loaded)', DEPARTED: 'var(--st-departed)',
  }
  const sColor = statusColor[unit.status] ?? '#888'
  const sLabel = statusLabel[unit.status] ?? unit.status
  return (
    <div className="panel overflow-hidden">
      <div style={{ background: 'linear-gradient(135deg,#0c1a2e,#1e3a5f)' }}>
      {/* Status banner — top, centered, no pill (status + position) */}
      <div className="px-4 pt-3 pb-2 flex justify-center items-baseline gap-2.5">
        <span className="text-[18px] font-extrabold tracking-wide" style={{ color: sColor }}>
          {sLabel}
        </span>
        {unit.block && <span className="text-[18px] font-extrabold tracking-wide" style={{ color: 'rgba(255,255,255,0.95)' }}>{slotLabelOf(unit)}</span>}
      </div>

      {/* Car image + VIN / Model / Color / inspector / time */}
      {readings && (
        <div className="pt-1 pb-3">
          <CarReadings cells={readings} tone="dark"><CarTopView color={carColor} width={92} /></CarReadings>
        </div>
      )}
      <div className="px-4 pb-4 flex items-center gap-4">
        {!readings && <CarTopView color={carColor} width={80} />}
        <div className="flex-1 min-w-0 space-y-1.5">
          {([
            { label: 'VIN',      value: unit.vin,          mono: true },
            { label: 'Model',    value: unit.modelName,     mono: false },
            { label: 'Color',    value: unit.color ?? '—',  mono: false, swatch: unit.colorHex },
            ...(unit.gateInBy ? [{ label: 'ผู้ตรวจ', value: unit.gateInBy, mono: false }] : []),
            ...(unit.gateInAt  ? [{ label: 'เวลา',   value: new Date(unit.gateInAt).toLocaleString('th-TH', { day: '2-digit', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit' }), mono: false }] : []),
          ] as { label: string; value: string; mono: boolean; swatch?: string }[]).map(({ label, value, mono, swatch }) => (
            <div key={label} className="flex items-center gap-3">
              <span className="text-[13px] font-semibold shrink-0" style={{ color: 'rgba(255,255,255,0.45)', width: 46 }}>{label}</span>
              <div className="flex items-center gap-1.5 min-w-0">
                {swatch && <span className="w-3 h-3 rounded-full shrink-0" style={{ background: swatch, boxShadow: '0 0 0 1px rgba(255,255,255,0.25)' }} />}
                <span className={`text-[13px] font-bold text-white leading-tight break-all${mono ? ' vin' : ''}`}>{value}</span>
              </div>
            </div>
          ))}
        </div>
      </div>
      </div>
      {(unit.block || walkStatus || stationStatus) && (
        <div className="flex divide-x hairline text-[12px]" style={{ borderTop: '1px solid var(--line)' }}>
          {unit.block && (
            <div className="flex-1 p-3 text-center">
              <div className="text-[10px] font-bold uppercase" style={{ color: 'var(--muted)' }}>ตำแหน่ง</div>
              <div className="font-bold mt-0.5" style={{ color: accent }}>{slotLabelOf(unit)}</div>
            </div>
          )}
          {walkStatus && (
            <button type="button" disabled={!hasWalkNG} onClick={() => setWalkOpen(true)}
              className="flex-1 p-3 text-center transition active:scale-95 disabled:cursor-default">
              <div className="text-[10px] font-bold uppercase" style={{ color: 'var(--muted)' }}>Walk around</div>
              <div className="font-bold mt-0.5 flex items-center justify-center gap-1" style={{ color: walkStatus.color }}>
                {walkStatus.text}{hasWalkNG && <span className="text-[11px]">· ดู Defect ›</span>}
              </div>
            </button>
          )}
          {stationStatus && (
            <div className="flex-1 p-3 text-center">
              <div className="text-[10px] font-bold uppercase" style={{ color: 'var(--muted)' }}>{stationStatus.queue}</div>
              <div className="font-bold mt-0.5" style={{ color: stationStatus.color }}>{stationStatus.text}</div>
            </div>
          )}
        </div>
      )}

      {/* walk-around Defect popup — so the driver sees what's wrong with the car */}
      {walkOpen && createPortal(
        <div className="fixed inset-0 z-[95] flex items-end sm:items-center justify-center p-3" style={{ background: 'rgba(15,23,42,0.55)', backdropFilter: 'blur(3px)' }} onClick={() => setWalkOpen(false)}>
          <div className="panel-solid w-full pop overflow-hidden flex flex-col" style={{ maxWidth: 460, maxHeight: '85vh' }} onClick={e => e.stopPropagation()}>
            <div className="flex items-center gap-2 px-4 py-3 border-b hairline shrink-0" style={{ background: '#fff8f8' }}>
              <AlertTriangle size={16} style={{ color: 'var(--st-damage)' }} />
              <span className="font-bold text-[14px]" style={{ color: 'var(--st-damage)' }}>Walk around · Defect ({walkDmgs.length})</span>
              <button className="ml-auto p-1.5 rounded-lg" style={{ color: 'var(--muted)' }} onClick={() => setWalkOpen(false)}><X size={17} /></button>
            </div>
            <div className="overflow-auto p-3 space-y-2.5">
              <PhotoLoadHint vin={unit.vin} damages={unit.damages} />
              {openDefectsFirst(walkDmgs).map(d => <DefectCard key={d.id} d={d} />)}
            </div>
          </div>
        </div>, document.body)
      }
      {lightbox && <PhotoLightbox photos={lightbox.photos} index={lightbox.index} onClose={() => setLightbox(null)} />}
    </div>
  )
}

/** Small tappable thumbnail row for a damage's photo(s) — opens the shared PhotoLightbox. */
function DamagePhotoThumbs({ photos, onOpen }: { photos: string[]; onOpen: (i: number) => void }) {
  if (!photos.length) return null
  return (
    <div className="flex items-center gap-1.5 flex-wrap">
      {photos.map((p, i) => (
        <img key={i} src={p} alt="" onClick={() => onOpen(i)}
          className="rounded-lg object-cover cursor-pointer transition active:scale-95"
          style={{ width: 44, height: 44, border: '1px solid var(--line)' }} />
      ))}
    </div>
  )
}

/** A Defect is tagged ACC BYD when its category label says so, or its status is Acc byd. */
const isAccByd = (d: { categoryNG?: string; statusRepair?: string }) =>
  /acc\s*byd/i.test(d.categoryNG || '') || d.statusRepair === 'Acc byd'

/** Shared Defect card — identical look on every gate-in / ops-scan station.
 *  Green "ACC BYD" when tagged. `right` is the per-station control (edit pencil
 *  or tap-status badge). Self-contained photo lightbox. */
function DefectCard({ d, right, onOpen }: { d: Damage; right?: React.ReactNode
  /** tap the card → its detail sheet (Check screen); the photo thumbnails still open the viewer */
  onOpen?: () => void }) {
  const [lb, setLb] = useState<number | null>(null)
  const photos = d.photos?.length ? d.photos : (d.photo ? [d.photo] : [])
  // resolved (Accept / Repaired / ACC BYD / any status ≠ Waiting Repair) → green
  // card; only a defect still waiting for repair stays red
  const resolved = !!d.statusRepair && d.statusRepair !== 'Waiting Repair'
  const tint = resolved
    ? { bg: 'rgba(22,163,74,0.06)', border: '1px solid rgba(22,163,74,0.2)', fg: '#15803d' }
    : { bg: 'rgba(239,68,68,0.05)', border: '1px solid rgba(239,68,68,0.14)', fg: 'var(--st-damage)' }
  return (
    <>
      <div className={`rounded-xl overflow-hidden${onOpen ? ' cursor-pointer transition active:scale-[.99]' : ''}`} style={{ background: tint.bg, border: tint.border }}
        {...(onOpen ? { role: 'button', tabIndex: 0, onClick: onOpen, onKeyDown: (e: React.KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') onOpen() }, 'data-defect-open': d.id } : {})}>
        <div className="p-3 space-y-2">
          <div className="flex items-start gap-2">
            {resolved
              ? <CheckCircle2 size={14} style={{ color: tint.fg, marginTop: 2, flexShrink: 0 }} />
              : <AlertTriangle size={14} style={{ color: tint.fg, marginTop: 2, flexShrink: 0 }} />}
            <div className="flex-1 min-w-0">
              {(() => {
                // English on top, Thai underneath — Thai wording comes from the
                // master list, i.e. the same words the +ADD DEFECT dropdowns show
                const p = partBilingual(d), q = defectBilingual(d)
                const thLine = (p.th !== p.en || q.th !== q.en) ? `${p.th} // ${q.th || '—'}` : ''
                return (
                  <div className="text-[12.5px] leading-snug">
                    <span className="font-bold" style={{ color: tint.fg }}>{p.en}</span>
                    <span className="font-semibold" style={{ color: tint.fg }}> // {q.en || '—'}</span>
                    {isAccByd(d) && <span className="font-extrabold" style={{ color: '#16a34a' }}> · ACC BYD</span>}
                    {(d.remark || d.note) && <span className="font-semibold" style={{ color: 'var(--text)' }}> · {d.remark || d.note}</span>}
                    {thLine && <div className="text-[11.5px] font-normal mt-0.5" style={{ color: 'var(--muted)' }}>{thLine}</div>}
                  </div>
                )
              })()}
            </div>
            {right && <div className="shrink-0">{right}</div>}
          </div>
          <div className="flex items-center gap-x-3 gap-y-1 flex-wrap text-[11px]" style={{ color: 'var(--text)' }}>
            <span className="badge font-bold" style={{ fontSize: 10, background: 'rgba(37,99,235,0.1)', color: '#2563eb' }}>
              {stationLabel(d)}
            </span>
            <span className="flex items-center gap-1"><User size={11} /> {d.by || '—'}</span>
            <span className="flex items-center gap-1"><Clock size={11} /> {fmtDateTime(d.at).date} {fmtDateTime(d.at).time}</span>
            {(() => {
              // when it was actually repaired: the stamped repairDate, else the
              // Status-Repair audit trail's switch to Repaired
              const rd = d.repairDate
                ?? (d.repairHistory ?? []).filter((h) => h.status === 'Repaired').map((h) => h.at).pop()
              return rd
                ? <span className="flex items-center gap-1 font-semibold" style={{ color: '#15803d' }}>
                    <Wrench size={11} /> ซ่อมเสร็จ {fmtDateTime(rd).date}
                  </span>
                : null
            })()}
          </div>
          {photos.length > 0 && <div onClick={e => e.stopPropagation()}><DamagePhotoThumbs photos={photos} onOpen={i => setLb(i)} /></div>}
          {onOpen && (
            <div className="flex items-center justify-end gap-1 text-[11px] font-semibold" style={{ color: tint.fg }}>
              ดูรูปเต็ม · รายละเอียด <ChevronRight size={13} />
            </div>
          )}
        </div>
      </div>
      {lb != null && <PhotoLightbox photos={photos} index={lb} onClose={() => setLb(null)} />}
    </>
  )
}

/**
 * A car's defects in full (Check screen, 11/12): one block per defect — the photos large and every detail the
 * record has — stacked one under another and scrolled through, in the same bottom sheet as an EV charge's
 * detail. Opens by itself when a scanned car has defects; `focusId` scrolls to the one a card was tapped for.
 */
function DefectDetailSheet({ ds, focusId, vin, carLine, onClose }: { ds: Damage[]; focusId?: string; vin: string; carLine: string; onClose: () => void }) {
  const [view, setView] = useState<{ photos: string[]; i: number } | null>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!focusId) return
    const el = boxRef.current?.querySelector(`[data-defect-block="${CSS.escape(focusId)}"]`) as HTMLElement | null
    el?.scrollIntoView({ block: 'start' })
  }, [focusId])
  const when = (ts?: number) => (ts ? `${fmtDateTime(ts).date} ${fmtDateTime(ts).time}` : '—')
  const open = ds.filter(d => (d.statusRepair || 'Waiting Repair') === 'Waiting Repair').length
  // the viewer sits beside the backdrop, not inside it — its close button must not close this sheet too
  return createPortal(<>
    <div className="fixed inset-0 z-[80] flex items-end justify-center" style={{ background: 'rgba(15,23,42,0.45)' }} onClick={onClose}>
      <div ref={boxRef} className="w-full max-w-md rounded-t-2xl pb-6 pop" style={{ background: 'var(--panel)', maxHeight: '90vh', overflowY: 'auto' }}
        onClick={(e) => e.stopPropagation()} role="dialog" aria-label={`Defect ${vin}`} data-defect-detail={vin}>
        {/* the car stays on top while the defects scroll under it */}
        <div className="sticky top-0 z-[1] flex items-start gap-2 px-4 pt-4 pb-3" style={{ background: 'var(--panel)', borderBottom: '1px solid var(--line)' }}>
          <div className="min-w-0 flex-1">
            <div className="mono text-[15px] font-bold truncate">{vin}</div>
            <div className="text-[12px]" style={{ color: 'var(--muted)' }}>
              {carLine || '—'} · <b style={{ color: open ? 'var(--st-damage)' : '#15803d' }}>แผล {ds.length} รายการ{open ? ` · รอซ่อม ${open}` : ''}</b>
            </div>
          </div>
          <button onClick={onClose} aria-label="ปิด" className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0" style={{ border: '1px solid var(--line)' }}>
            <X size={15} />
          </button>
        </div>
        <div className="px-4 pt-3 space-y-6">
          {ds.map((d, n) => {
            const photos = d.photos?.length ? d.photos : (d.photo ? [d.photo] : [])
            const p = partBilingual(d), q = defectBilingual(d)
            const status = d.statusRepair || 'Waiting Repair'
            const resolved = status !== 'Waiting Repair'
            const repairedAt = d.repairDate ?? (d.repairHistory ?? []).filter((h) => h.status === 'Repaired').map((h) => h.at).pop()
            const info: [string, string][] = [
              ['พบที่', stationLabel(d)],
              ['ผู้พบ', d.by || '—'],
              ['วันที่พบ', when(d.at)],
              ['Cat NG', d.categoryNG || '—'],
              ['Cat (Repair)', d.categoryRepair || '—'],
              ['Incharge', d.incharge || '—'],
              ...(repairedAt || d.repairedBy ? [['ซ่อมเสร็จ', `${repairedAt ? fmtDateTime(repairedAt).date : '—'}${d.repairedBy ? ` · ${d.repairedBy}` : ''}`] as [string, string]] : []),
              ...((d.remark || d.note) ? [['Remark', [d.remark, d.note].filter(Boolean).join(' · ')] as [string, string]] : []),
            ]
            const history = [...(d.repairHistory ?? [])].sort((a, b) => b.at - a.at)
            return (
              <section key={d.id} className="space-y-3" data-defect-block={d.id} style={{ scrollMarginTop: 72 }}>
                {ds.length > 1 && <div className="text-[11px] font-bold uppercase tracking-wider" style={{ color: 'var(--muted)' }}>แผลที่ {n + 1} / {ds.length}</div>}
                <div className="flex items-start gap-2 rounded-xl p-3" style={resolved ? { background: 'rgba(22,163,74,0.06)', border: '1px solid rgba(22,163,74,0.2)' } : { background: 'rgba(239,68,68,0.05)', border: '1px solid rgba(239,68,68,0.14)' }}>
                  {resolved ? <CheckCircle2 size={17} className="shrink-0 mt-[2px]" style={{ color: '#15803d' }} /> : <AlertTriangle size={17} className="shrink-0 mt-[2px]" style={{ color: 'var(--st-damage)' }} />}
                  <div className="min-w-0 flex-1">
                    <div className="text-[15px] font-bold leading-snug" style={{ color: resolved ? '#15803d' : 'var(--st-damage)' }}>
                      {p.en} // {q.en || '—'}{isAccByd(d) && <span style={{ color: '#16a34a' }}> · ACC BYD</span>}
                    </div>
                    {(p.th !== p.en || q.th !== q.en) && <div className="text-[12.5px] mt-0.5" style={{ color: 'var(--muted)' }}>{p.th} // {q.th || '—'}</div>}
                  </div>
                  <span className="font-bold rounded-lg px-2.5 py-1.5 whitespace-nowrap shrink-0" style={{ ...defectStatusStyle(status), fontSize: 12 }}>{status}</span>
                </div>
                <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-[13px]" data-defect-detail-info>
                  {info.map(([k, v]) => (
                    <div key={k} className="contents">
                      <div style={{ color: 'var(--muted)' }}>{k}</div>
                      <div className="font-semibold min-w-0 break-words">{v}</div>
                    </div>
                  ))}
                </div>
                <div>
                  <div className="text-[12px] font-bold mb-1.5" style={{ color: 'var(--muted)' }}>รูปแผล {photos.length ? `(${photos.length})` : ''}</div>
                  {photos.length ? (
                    <div className={`grid gap-2 ${photos.length === 1 ? 'grid-cols-1' : 'grid-cols-2'}`} data-defect-detail-photos>
                      {photos.map((src, i) => (
                        <button key={i} onClick={() => setView({ photos, i })} className="block w-full cursor-zoom-in" aria-label={`ดูรูปที่ ${i + 1}`}>
                          <img src={src} alt={`รูปแผล ${i + 1}`} className="w-full rounded-xl object-cover"
                            style={{ aspectRatio: photos.length === 1 ? '4 / 3' : '3 / 4', border: '1px solid var(--line)' }} />
                        </button>
                      ))}
                    </div>
                  ) : (
                    <div className="rounded-xl p-4 text-center text-[12.5px]" style={{ background: 'var(--chip)', color: 'var(--muted)' }}>ไม่มีรูปของแผลนี้</div>
                  )}
                </div>
                {history.length > 0 && (
                  <div>
                    <div className="text-[12px] font-bold mb-1.5" style={{ color: 'var(--muted)' }}>ประวัติสถานะ</div>
                    <div className="space-y-1" data-defect-detail-history>
                      {history.map((h, i) => (
                        <div key={i} className="flex items-center gap-2 text-[12px]">
                          <span className="font-semibold rounded-md px-1.5 py-0.5 whitespace-nowrap" style={{ ...defectStatusStyle(h.status), fontSize: 11 }}>{h.status}</span>
                          <span className="min-w-0 flex-1 truncate" style={{ color: 'var(--muted)' }}>{h.from ? `จาก ${h.from} · ` : ''}{h.by || '—'}</span>
                          <span className="tabular whitespace-nowrap" style={{ color: 'var(--muted)' }}>{when(h.at)}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                {n < ds.length - 1 && <div style={{ height: 1, background: 'var(--line-strong)', marginTop: 20 }} />}
              </section>
            )
          })}
        </div>
      </div>
    </div>
    {view && <PhotoLightbox photos={view.photos} index={view.i} onClose={() => setView(null)} />}
  </>, document.body)
}

// legacy fallback when a damage predates the `station` field (derived from `source`)
const SOURCE_STATION_LABEL: Partial<Record<string, string>> = {
  walkaround: 'Gate-in', pdi: 'PDI', mechanic: 'ช่าง (Mechanic)', update: 'Update Damage',
  walkcheck: 'Walk Around Check',
  yardDefect: 'Co-Inspection (Yard)', factoryDefect: 'Co-Inspection (Factory)', whaleDefect: 'Co-Inspection (Whale)',
  manual: 'เพิ่มเอง (Manual)',
}
const stationLabel = (d: { station?: string; source?: string }) =>
  d.station || SOURCE_STATION_LABEL[d.source ?? 'walkaround'] || 'Gate-in'

const fmtDateTime = (ts: number) => {
  const d = new Date(ts)
  return {
    date: d.toLocaleDateString('th-TH', { day: '2-digit', month: 'short', year: '2-digit' }),
    time: `${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}`,
  }
}

// ── shared: quick multi-row damage form ──────────────────────────────────────
type DmgRow = { rid: string; area: string; detail: string; remark: string; severity: 'minor' | 'major'; photos: string[] }

// Maps display text → stored ID (for known entries)
const typeTextMap = () => Object.fromEntries(liveDefects().map((t) => [t.th, t.id]))
const areaTextMap = () => Object.fromEntries(liveParts().map((p) => [p.th, p.id]))

const mkRow = (): DmgRow => ({
  rid: `r${Date.now()}${Math.random().toString(36).slice(2)}`,
  area: '',    // blank — operator types the position (datalist still suggests)
  detail: '',  // blank — operator types the defect
  remark: '',
  severity: 'minor',
  photos: [],
})

/** Thumbnail strip: existing photos (tap × to remove) + two "add photo" tiles —
 *  camera (opens straight into the viewfinder, `capture`) and album (the OS
 *  gallery picker, no `capture`), so a photo taken earlier can be attached too. */
function PhotoStrip({ photos, onAdd, onRemove, busy }: {
  photos: string[]; onAdd: (files: FileList) => void; onRemove: (i: number) => void; busy: boolean
}) {
  const camRef = useRef<HTMLInputElement>(null)
  const albumRef = useRef<HTMLInputElement>(null)
  const tile = 'shrink-0 rounded-lg flex items-center justify-center border-2 border-dashed transition disabled:opacity-50'
  return (
    <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
      {photos.map((p, i) => (
        <div key={i} className="relative shrink-0" style={{ width: 44, height: 44 }}>
          <img src={p} alt="" className="w-full h-full rounded-lg object-cover" style={{ border: '1px solid var(--line)' }} />
          <button onClick={() => onRemove(i)}
            className="absolute -top-1.5 -right-1.5 w-4.5 h-4.5 rounded-full flex items-center justify-center"
            style={{ width: 18, height: 18, background: '#0f172a', color: '#fff' }}>
            <X size={10} />
          </button>
        </div>
      ))}
      <button onClick={() => camRef.current?.click()} disabled={busy} className={tile}
        title="ถ่ายรูป"
        style={{ width: 44, height: 44, borderColor: 'var(--line-strong)', color: 'var(--muted)' }}>
        <Camera size={16} />
      </button>
      <button onClick={() => albumRef.current?.click()} disabled={busy} className={tile}
        title="เลือกจากอัลบั้ม"
        style={{ width: 44, height: 44, borderColor: 'var(--line-strong)', color: 'var(--muted)' }}>
        <Images size={16} />
      </button>
      <input ref={camRef} type="file" accept="image/*" capture="environment" multiple className="hidden"
        onChange={e => { if (e.target.files?.length) onAdd(e.target.files); e.target.value = '' }} />
      <input ref={albumRef} type="file" accept="image/*" multiple className="hidden"
        onChange={e => { if (e.target.files?.length) onAdd(e.target.files); e.target.value = '' }} />
    </div>
  )
}

/** Single-photo capture row for the VIN label (Export Label) — camera + album
 *  tiles like PhotoStrip, but exactly one photo (บังคับครั้งแรกของคันนี้ครั้งเดียว). */
function VinPhotoCapture({ photo, busy, onAdd, onRemove }: {
  photo: string; busy: boolean; onAdd: (file: File) => void; onRemove: () => void
}) {
  const camRef = useRef<HTMLInputElement>(null)
  const albumRef = useRef<HTMLInputElement>(null)
  const tile = 'shrink-0 rounded-lg flex items-center justify-center border-2 border-dashed transition disabled:opacity-50'
  return (
    <div className="flex items-center gap-1.5 flex-wrap">
      {photo ? (
        <div className="relative shrink-0" style={{ width: 44, height: 44 }}>
          <img src={photo} alt="" className="w-full h-full rounded-lg object-cover" style={{ border: '1px solid var(--line)' }} />
          <button onClick={onRemove}
            className="absolute -top-1.5 -right-1.5 rounded-full flex items-center justify-center"
            style={{ width: 18, height: 18, background: '#0f172a', color: '#fff' }}>
            <X size={10} />
          </button>
        </div>
      ) : (
        <>
          <button onClick={() => camRef.current?.click()} disabled={busy} className={tile} title="ถ่ายรูปเลขวิน"
            style={{ width: 44, height: 44, borderColor: '#fca5a5', color: 'var(--st-damage)' }}>
            <Camera size={16} />
          </button>
          <button onClick={() => albumRef.current?.click()} disabled={busy} className={tile} title="เลือกรูปเลขวินจากอัลบั้ม"
            style={{ width: 44, height: 44, borderColor: '#fca5a5', color: 'var(--st-damage)' }}>
            <Images size={16} />
          </button>
          <span className="text-[11.5px]" style={{ color: 'var(--st-damage)' }}>
            บังคับถ่ายรูปเลขวิน 1 รูป (เฉพาะครั้งแรกของคันนี้)
          </span>
        </>
      )}
      <input ref={camRef} type="file" accept="image/*" capture="environment" className="hidden" data-vinphoto="1"
        onChange={e => { if (e.target.files?.[0]) onAdd(e.target.files[0]); e.target.value = '' }} />
      <input ref={albumRef} type="file" accept="image/*" className="hidden" data-vinphoto="album"
        onChange={e => { if (e.target.files?.[0]) onAdd(e.target.files[0]); e.target.value = '' }} />
    </div>
  )
}

function DamageForm({ onSaveAll, onCancel, vin }: {
  onSaveAll: (damages: DamageInput[]) => void
  onCancel: () => void
  /** VIN of the car being inspected — enables the once-per-car VIN-label photo
   *  (Export Label): required the FIRST time a defect is saved for this car, at
   *  whichever station records it first; every station after that just sees it. */
  vin?: string
}) {
  const toast = useYard((s) => s.toast)
  const [rows, setRows] = useState<DmgRow[]>([mkRow()])
  const masterParts = useMasterDefect((s) => s.parts)
  const masterDefects = useMasterDefect((s) => s.defects)
  const [busyRid, setBusyRid] = useState<string | null>(null)
  const [armed, setArmed] = useState<string | null>(null) // rid whose delete is armed (2-tap guard)
  // NG / HEAVY NG choice — NG is the default because that is what most defects
  // recorded on the field actually are; HEAVY NG is the deliberate escalation
  const [heavy, setHeavy] = useState(false)
  const [status, setStatus] = useState<string>('Waiting Repair') // repair status saved with the defects
  // ── VIN-label photo (Export Label), one per car ──
  const trackHasRow = useTracking(s => !!(vin && s.rows[vin]))
  const savedVinPhoto = useTracking(s => (vin ? s.rows[vin]?.cells[VIN_PHOTO_CELL] : undefined) || '')
  const [vinPhoto, setVinPhoto] = useState('') // captured in this form, saved with the defects
  const [vinBusy, setVinBusy] = useState(false)
  const needVinPhoto = trackHasRow && !savedVinPhoto // first defect of this car → must capture
  const vinPhotoOk = !needVinPhoto || !!vinPhoto
  const upd = (rid: string, k: keyof DmgRow, v: string) =>
    setRows(r => r.map(x => x.rid === rid ? { ...x, [k]: v } : x))
  const del = (rid: string) => { setRows(r => r.length > 1 ? r.filter(x => x.rid !== rid) : r); setArmed(null) }

  const addPhotos = async (rid: string, files: FileList) => {
    setBusyRid(rid)
    try {
      const compressed = await Promise.all(Array.from(files).map(f => compressImage(f)))
      setRows(r => r.map(x => x.rid === rid ? { ...x, photos: [...x.photos, ...compressed] } : x))
    } catch { toast('err', 'อ่านรูปไม่สำเร็จ') }
    setBusyRid(null)
  }
  const removePhoto = (rid: string, i: number) =>
    setRows(r => r.map(x => x.rid === rid ? { ...x, photos: x.photos.filter((_, pi) => pi !== i) } : x))

  // every defect must carry at least one photo before it can be saved
  const allPhotographed = rows.every(row => row.photos.length > 0)
  const lastSaveRef = useRef(0) // double-tap guard — each save mints new damage ids
  const save = () => {
    if (Date.now() - lastSaveRef.current < 1500) return
    if (busyRid || vinBusy) { toast('err', 'รอรูปอัปโหลดเสร็จก่อนบันทึก'); return }
    if (!allPhotographed) { toast('err', 'กรุณาถ่ายรูป Defect อย่างน้อย 1 รูปต่อรายการ'); return }
    if (!vinPhotoOk) { toast('err', 'กรุณาถ่ายรูปเลขวิน (Export Label) 1 รูป — บังคับเฉพาะครั้งแรกของคันนี้'); return }
    lastSaveRef.current = Date.now()
    // stash the once-per-car VIN-label shot on the tracking row (no history line —
    // the value can be a large data-URL) so every station + the photo report see it
    if (vin && vinPhoto && !savedVinPhoto) useTracking.getState().setCellNoHistory(vin, VIN_PHOTO_CELL, vinPhoto)
    onSaveAll(rows.map(row => {
    const part = resolvePart(row.area)     // { en, th } from the master Part list
    const def = resolveDefect(row.detail)  // { en, th } from the master Defect list
    return {
      area:   part.en,          // English part — primary (admin/report)
      areaTh: part.th,          // Thai part — shown below in admin
      item:   def.en,           // English defect — primary
      itemTh: def.th,           // Thai defect — shown below in admin
      type:   'scratch',        // legacy field kept for back-compat
      severity: (heavy ? 'major' : 'minor') as 'major' | 'minor',
      categoryNG: heavy ? 'HEAVY NG' : 'NG',
      statusRepair: status as DamageInput['statusRepair'],  // picker below NG/HEAVY NG
      remark: row.remark.trim() || undefined,
      photos: row.photos.length ? row.photos : undefined,
      photo: row.photos[0],
    }
  }))
  }

  return (
    <div className="panel fade-up" style={{ overflow: 'visible' }}>
      <div className="p-3 text-[13px] font-semibold flex items-center gap-2 border-b hairline rounded-t-2xl" style={{ background: '#fff8f8' }}>
        <AlertTriangle size={15} style={{ color: 'var(--st-damage)' }} />
        <span style={{ color: 'var(--st-damage)' }}>+ADD DEFECT</span>
      </div>
      <div className="p-4 space-y-2">
        {/* VIN-label photo (Export Label) — one per car, whichever station gets there
            first; after that every station just sees the saved shot */}
        {trackHasRow && (
          <div className="rounded-xl p-2.5 border" style={{ borderColor: savedVinPhoto || vinPhoto ? 'rgba(22,163,74,0.35)' : '#fca5a5', background: savedVinPhoto || vinPhoto ? 'rgba(22,163,74,0.05)' : '#fff8f8' }}>
            <div className="text-[10.5px] font-bold uppercase mb-1.5" style={{ color: savedVinPhoto || vinPhoto ? '#16a34a' : 'var(--st-damage)' }}>
              รูปเลขวิน (Export Label)
            </div>
            {savedVinPhoto ? (
              <div className="flex items-center gap-2">
                <img src={savedVinPhoto} alt="" className="rounded-lg object-cover" style={{ width: 44, height: 44, border: '1px solid var(--line)' }} />
                <span className="text-[11.5px] flex items-center gap-1" style={{ color: '#16a34a' }}>
                  <CheckCircle2 size={13} /> มีรูปเลขวินแล้ว — ใช้ร่วมกันทุกสถานี
                </span>
              </div>
            ) : (
              <VinPhotoCapture photo={vinPhoto} busy={vinBusy}
                onAdd={async (file) => {
                  setVinBusy(true)
                  try { setVinPhoto(await compressImage(file)) } catch { toast('err', 'อ่านรูปไม่สำเร็จ') }
                  setVinBusy(false)
                }}
                onRemove={() => setVinPhoto('')} />
            )}
          </div>
        )}
        {/* column headers */}
        <div className="grid gap-2 px-0.5 text-[10.5px] font-bold uppercase" style={{ gridTemplateColumns: '1fr 1fr 32px', color: 'var(--muted)' }}>
          <span>ตำแหน่ง</span><span>รายละเอียด Defect</span><span />
        </div>

        {/* damage rows — each field is a combobox: type freely or pick from list */}
        {rows.map(row => (
          <div key={row.rid} className="space-y-1.5 pb-1.5 border-b hairline last:border-b-0">
            <div className="grid gap-1.5 items-start" style={{ gridTemplateColumns: '1fr 1fr 32px' }}>
              <MasterCombo options={masterParts} placeholder="ตำแหน่ง…"
                value={row.area} onChange={v => upd(row.rid, 'area', v)} />
              <MasterCombo options={masterDefects} placeholder="รายละเอียด…"
                value={row.detail} onChange={v => upd(row.rid, 'detail', v)} />

              {/* delete guard: first tap arms (pencil → trash), second tap deletes */}
              <button
                onClick={() => (armed === row.rid ? del(row.rid) : setArmed(row.rid))}
                title={armed === row.rid ? 'กดอีกครั้งเพื่อลบ' : 'แก้ไข / ลบ'}
                className="w-8 h-8 rounded-lg flex items-center justify-center transition"
                style={armed === row.rid
                  ? { color: '#fff', background: '#dc2626' }
                  : { color: 'var(--muted)', background: 'var(--chip)' }}
              >
                {armed === row.rid ? <Trash2 size={12} /> : <Pencil size={12} />}
              </button>
            </div>

            {/* remark — free text (e.g. "Move From Main yard") */}
            <input
              className="input text-[12.5px] w-full"
              style={{ padding: '7px 8px' }}
              placeholder="Remark (หมายเหตุ)…"
              value={row.remark}
              onChange={e => upd(row.rid, 'remark', e.target.value)}
            />

            <PhotoStrip
              photos={row.photos}
              busy={busyRid === row.rid}
              onAdd={files => addPhotos(row.rid, files)}
              onRemove={i => removePhoto(row.rid, i)}
            />
          </div>
        ))}

        {/* severity choice: NG or HEAVY NG (pick one) */}
        <div className="flex gap-2 pt-0.5">
          <button onClick={() => setHeavy(false)}
            className="flex-1 py-2 rounded-xl text-[12px] font-bold transition flex items-center justify-center gap-1.5"
            style={!heavy
              ? { background: '#d97706', color: '#fff' }
              : { background: 'var(--chip)', color: 'var(--muted)', border: '1px dashed var(--line-strong)' }}>
            {!heavy && <CheckCircle2 size={14} />} NG
          </button>
          <button onClick={() => setHeavy(true)}
            className="flex-1 py-2 rounded-xl text-[12px] font-bold transition flex items-center justify-center gap-1.5"
            style={heavy
              ? { background: '#dc2626', color: '#fff' }
              : { background: 'var(--chip)', color: 'var(--muted)', border: '1px dashed var(--line-strong)' }}>
            {heavy && <CheckCircle2 size={14} />} HEAVY NG
          </button>
        </div>

        {/* repair status — same 5 options as the Defect status picker, and the
            same default (Waiting Repair) the ladder starts from */}
        <div className="pt-0.5">
          <div className="text-[10.5px] font-bold uppercase mb-1" style={{ color: 'var(--muted)' }}>Status</div>
          <div className="grid grid-cols-2 gap-1.5">
            {REPAIR_STATUSES.map(st => (
              <button key={st} onClick={() => setStatus(st)}
                className="py-2 rounded-xl text-[12px] font-bold transition flex items-center justify-center gap-1"
                style={status === st
                  ? { ...defectStatusStyle(st), border: `1.5px solid ${st === 'Waiting Repair' ? '#b45309' : '#16a34a'}` }
                  : { background: 'var(--chip)', color: 'var(--muted)', border: '1px dashed var(--line-strong)' }}>
                {status === st && <CheckCircle2 size={13} />} {st}
              </button>
            ))}
          </div>
        </div>

        {/* add row */}
        <button
          onClick={() => setRows(r => [...r, mkRow()])}
          className="w-full py-2.5 rounded-xl text-[13px] font-semibold flex items-center justify-center gap-1.5 border-2 border-dashed transition"
          style={{ color: 'var(--st-damage)', borderColor: '#fca5a5' }}
        >
          <Plus size={14} /> เพิ่มแผล
        </button>

        {/* photo requirement hint */}
        {!allPhotographed && (
          <div className="text-[11.5px] flex items-center gap-1.5 pt-0.5" style={{ color: 'var(--st-damage)' }}>
            <Camera size={13} /> ต้องถ่ายรูป Defect อย่างน้อย 1 รูปต่อรายการก่อนบันทึก
          </div>
        )}
        {allPhotographed && !vinPhotoOk && (
          <div className="text-[11.5px] flex items-center gap-1.5 pt-0.5" style={{ color: 'var(--st-damage)' }}>
            <Camera size={13} /> ต้องถ่ายรูปเลขวิน (Export Label) 1 รูปก่อนบันทึก — เฉพาะครั้งแรกของคันนี้
          </div>
        )}

        {/* actions */}
        <div className="grid grid-cols-2 gap-2 pt-1">
          <button className="btn py-3 text-[13.5px]" onClick={onCancel}>ยกเลิก</button>
          <button className="btn py-3 text-[13.5px] font-bold"
            onClick={save} disabled={!allPhotographed || !vinPhotoOk}
            style={{ background: allPhotographed && vinPhotoOk ? 'var(--st-damage)' : 'var(--chip)', color: allPhotographed && vinPhotoOk ? '#fff' : 'var(--faint)', border: 'none' }}>
            <Plus size={14} /> บันทึก {heavy ? 'HEAVY NG' : 'NG'}{rows.length > 1 ? ` (${rows.length})` : ''}
          </button>
        </div>
      </div>
    </div>
  )
}

// ── walk view ─────────────────────────────────────────────────────────────────
function WalkView() {
  const units = useSiteUnits()
  const masterParts = useMasterDefect((s) => s.parts)
  const masterDefects = useMasterDefect((s) => s.defects)
  const allUnits = useUnits() // global (all sites) — for pulling a car's Defect list even if its unit lives in another site
  const { gateIn, importUnits, addDamage, updateDamage, markTrailerArrived, toast, currentUser } = useYardPick('gateIn', 'importUnits', 'addDamage', 'updateDamage', 'markTrailerArrived', 'toast', 'currentUser')
  const allTrackingRows = useTrackingRows()
  const { loadFromIdb, updateCell, updateCells, claimPreGateInCandidate, transferToYard } = useTracking()
  const { toggleDone, reviveVin } = useOps()
  const { blockWith, modal: gateModal } = useNotGatedIn()
  const queues = useSiteQueues()
  const opsClosed = useOps(s => s.closed) // admin-archived lots leave this board
  const dismissedPreGateIn = useOps(s => s.dismissed) // cars the office says never came
  const sites = useYard(s => s.sites)
  const currentSite = useYard(s => s.currentSite)
  // this site's own rows, PLUS any still-unclaimed shared-shuttle row naming
  // this site as a candidate (see isPreGateInCandidate) — so a car nobody has
  // decided the yard for yet can still be scanned in HERE. A row drops out of
  // this extra set the instant Gate-in claims it (site gets set then), so it
  // stops appearing at every OTHER candidate site immediately.
  const trackingRows = useMemo(() => rowsForSite(allTrackingRows, currentSite, sites), [allTrackingRows, currentSite, sites])
  const [vin, setVin] = useState<string | null>(null)
  const [trackingVin, setTrackingVin] = useState<string | null>(null)
  const [selectedQueueId, setSelectedQueueId] = useState<string | null>(null)
  const [queueVisible, setQueueVisible] = useState(QUEUE_PAGE_SIZE)
  useEffect(() => setQueueVisible(QUEUE_PAGE_SIZE), [selectedQueueId])
  const [showDmg, setShowDmg] = useState(false)
  const [editId, setEditId] = useState<string | null>(null)
  const [editArea, setEditArea] = useState('')
  const [editDetail, setEditDetail] = useState('')
  const [editRemark, setEditRemark] = useState('')
  const [doneUnit, setDoneUnit] = useState<{ vin: string; modelName: string; color: string; colorHex?: string; inspector: string; gateInAt: number } | null>(null)
  const [lightbox, setLightbox] = useState<{ photos: string[]; index: number } | null>(null)
  // The gate now verifies the CAR against the sheet before it verifies its
  // condition: the model and the colour standing in front of the operator have
  // to be the ones the system expects. A mismatch means the paperwork and the
  // metal disagree — letting the car in anyway writes the wrong model into the
  // yard (and the parking policy is keyed by model), so the gate holds it until
  // the office corrects the data.
  const [modelOk, setModelOk] = useState<'OK' | 'NG' | null>(null)
  const [colorOk, setColorOk] = useState<'OK' | 'NG' | null>(null)

  useEffect(() => { loadFromIdb() }, [loadFromIdb])
  // reset every check per scanned car
  // รถที่ Gate-out ไปแล้วถูกยิงเข้าอีกครั้ง: ต้องติ๊กยืนยันว่ารถกลับเข้าลานจริง (ดู returningGateOut)
  const [returnOk, setReturnOk] = useState(false)
  // รถคลุมผ้า: หน้างานต้องเลือกทุกคัน (คลุม / ไม่คลุม) ก่อน Confirm Gate in — บันทึกลงช่อง Car Cover
  const [cover, setCover] = useState<CarCover | null>(null)
  // Self drive (09/12): a car that left another yard on a self drive is received with a dashboard photo
  // (the arrival); one that came by itself from somewhere without the app (factory) can be marked here
  const [sdOn, setSdOn] = useState(false)
  const [sdForm, setSdForm] = useState<SelfDriveForm>(() => blankSelfDrive(currentUser))
  const [sdMissing, setSdMissing] = useState(false)
  useEffect(() => { setModelOk(null); setColorOk(null); setReturnOk(false); setCover(null); setSdOn(false); setSdForm(blankSelfDrive(currentUser)); setSdMissing(false) }, [trackingVin, currentUser])

  // safety net: a Pre Gate-in car this station doesn't cover with any queue —
  // same fix as the admin Gate In/Out board's virtual card (PR #263). A device
  // that deletes its data and re-uploads a fresh file can end up with NEW Pre
  // Gate-in rows and no matching queue for them (the old queue for a prior
  // batch stays visible), so this station's own "เหลือ" undercounted against
  // the Dashboard's sitewide Pre Gate-in tally — collect every uncovered row
  // into one virtual entry so the two numbers can never disagree.
  const uncoveredPreGateIn = useMemo(() => {
    // Only a STILL-OPEN queue item covers a car. Counting every item — done ones
    // included — hid cars that came back to Pre Gate-in after their import batch
    // had been ticked off: the old queue is complete (so it is filtered off the
    // list) yet its VINs still looked "covered", so they appeared in no card at
    // all. That is exactly what an admin flipping Car Status back to Pre Gate-in
    // produces, and the station had no way to know the car was waiting.
    const queuedVins = new Set<string>()
    for (const q of queues) if (isPreGateInQueue(q)) for (const i of q.items) if (!gateInArrived(i, q)) queuedVins.add(i.vin)
    // …minus the cars the office took off the gate's board by hand ("ไม่ได้มา").
    // The two screens have to agree, or the station keeps asking for a car the
    // admin board already cleared.
    return trackingRows.filter(r => !queuedVins.has(r.vin) && !dismissedPreGateIn[r.vin] && deriveCarStatus(r.cells) === 'Pre Gate-in')
  }, [queues, trackingRows, dismissedPreGateIn])
  // Pre Gate-in queues "(M-D-N)" — process queues (PDI / PM / Wash) live under the
  // PDI role, not here. Completed queues stay listed so the station can still read
  // its own progress ("17/17 · เหลือ 0"), same as the Driver's delivery-run cards.
  const gateInQueues = useMemo(() => {
    // completed queues drop off the live Ops-Scan list (they've filed under their
    // day), and so do lots the admin has archived — an old arrival lot with one
    // car that never showed up (289/290) used to sit on the station board for
    // ever with no way for anyone to clear it.
    const real = queues.filter(q => isPreGateInQueue(q) && !isEmptyQueue(q) && !isQueueComplete(q) && !opsClosed[q.id])
    if (!uncoveredPreGateIn.length) return real
    const virtual: WorkQueue = {
      id: '__uncovered_pregatein', name: '(รอ Gate-in · ยังไม่มีคิวงาน)', createdAt: 0,
      items: uncoveredPreGateIn.map(r => ({ vin: r.vin, addedAt: 0, done: false })),
    }
    return [...real, virtual]
  }, [queues, uncoveredPreGateIn, opsClosed])
  // gateInQueues (not queues) — the selected card may be the virtual uncovered one
  const selectedQueue = selectedQueueId ? gateInQueues.find(q => q.id === selectedQueueId) ?? null : null
  // NG ⟺ the gate-in walk-around recorded damage on this car (what the operator
  // pressed OK / NG on) — not the imported "Status" column.
  const ngVins = useMemo(() => {
    const s = new Set<string>()
    for (const u of allUnits) if (walkAroundDamages(u).length > 0) s.add(u.vin)
    return s
  }, [allUnits])
  const remoteV = useRemoteRowsVersion(s => s.v) // yard_cars: รถที่ยังอยู่ยาร์ดต้นทาง — วาดใหม่เมื่อแคชคลาวด์เติม
  const queueCars = useMemo(() => {
    if (!selectedQueue) return [] as { vin: string; model: string; color: string; grouping: string; location: string; done: boolean; ng: boolean; doneAt?: number; doneBy?: string }[]
    // build lookups once — see the equivalent station queueCars for why
    // ทุกยาร์ด: รถในล็อตที่กำลังย้ายมา แถวยังเป็นของยาร์ดเดิม รุ่น/สีต้องขึ้นด้วย
    const rowByVin = new Map(allTrackingRows.map(r => [r.vin, r]))
    const unitByVin = new Map(allUnits.map(u => [u.vin, u]))
    return selectedQueue.items.map(i => {
      const row = rowByVin.get(i.vin) ?? remoteRowOf(i.vin) // yard_cars: รถที่ยังอยู่ยาร์ดต้นทาง (ระเบียนจากคลาวด์)
      const u = unitByVin.get(i.vin)
      // when the car was gate-in scanned: the queue item's doneAt, or the
      // "Gate In Time" cell that doTrackingGateIn stamps on the tracking row
      const gitCell = row?.cells['Gate In Time']
      return {
        vin: i.vin,
        model: row?.cells['Model'] ?? row?.cells['Model name'] ?? u?.modelName ?? '—',
        color: row?.cells['Color'] ?? u?.color ?? '—',
        grouping: row?.cells['Grouping  Number'] || '—',
        location: yardLocCode(u) || '—',
        done: gateInArrived(i, selectedQueue),
        ng: ngVins.has(i.vin),
        doneAt: i.doneAt ?? (gitCell ? parseInt(gitCell) || undefined : undefined),
        doneBy: i.doneBy ?? row?.cells['Gate In Inspector'] ?? '',
      }
    }).sort((a, b) => Number(a.done) - Number(b.done)) // ยังไม่สแกน ขึ้นก่อน
  }, [selectedQueue, allTrackingRows, allUnits, ngVins, remoteV]) // eslint-disable-line react-hooks/exhaustive-deps

  const unit = vin ? units.find(u => u.vin === vin) ?? null : null
  // อ่านจากแถวทั้งหมด ไม่ใช่แค่ของยาร์ดนี้ — รถของยาร์ดอื่นที่มาถึงประตูนี้ก็ต้อง
  // ขึ้นการ์ดรับรถได้ (ดู foreignRowOf) trackingVin ถูกตั้งจากการสแกนเท่านั้น
  const trackRow = trackingVin ? (allTrackingRows.find(r => r.vin === trackingVin) ?? null) : null
  const recent = useMemo(() => {
    // keyed by VIN so a vehicle that lives in BOTH stores (gate-in registers it
    // as a yard unit too) only shows once — prefer the tracking row (richer info)
    const byVin = new Map<string, { vin: string; time: number; inspector: string; modelName: string; isTracking: boolean }>()
    // tracking rows gate-in'd with a real timestamp (stamped by doTrackingGateIn)
    for (const r of trackingRows) {
      if (r.cells['Car Status'] !== 'Gate-in' || !r.cells['Gate In Time']) continue
      byVin.set(r.vin, {
        vin: r.vin,
        time: parseInt(r.cells['Gate In Time']!),
        inspector: r.cells['Gate In Inspector'] ?? '',
        modelName: r.cells['Model name'] ?? r.cells['Model'] ?? '',
        isTracking: true,
      })
    }
    // yard units — only add if the VIN isn't already represented by a tracking row
    for (const u of units) {
      if (!u.gateInAt || byVin.has(u.vin)) continue
      byVin.set(u.vin, {
        vin: u.vin,
        time: u.gateInAt,
        inspector: u.gateInBy ?? '',
        modelName: u.modelName,
        isTracking: false,
      })
    }
    return [...byVin.values()].sort((a, b) => b.time - a.time).slice(0, 8)
  }, [trackingRows, units])

  // A locally-cached unit can still read `status: 'EXPECTED'` after another
  // device already gated the car in (the `units` store only refreshes via the
  // cloud, unlike tracking rows which sync instantly through IndexedDB) — that
  // staleness let this station show the Gate-in confirm button for a car
  // that's already in the yard, so a second gate-in got recorded on top of the
  // first. The tracking sheet is the fast-syncing source of truth: if it says
  // this VIN already gated in and hasn't gone out since, refuse the scan here
  // instead of trusting the stale local unit, and self-heal the cache.
  /**
   * ชีตบันทึกไว้ไหมว่า "รถคันนี้ถูกยิงเข้าลานนี้แล้ว ในรอบนี้"
   *
   * ใช้ช่อง 'Gate In Time' ซึ่งมีแต่การยิงที่หน้าประตูเท่านั้นที่เขียน (เป็น
   * เวลาเป็นตัวเลข) และเป็นช่องที่ผูกกับ "รอบการมาเยือน" รอบนี้ — พอรถออกจาก
   * ลาน ช่องนี้ถูกเก็บเข้าประวัติรอบนั้นไปด้วย จึงไม่มีทางค้างจากรอบก่อน
   *
   * จงใจไม่ใช้แค่ช่องสถานะ "In Yard" เพราะไฟล์ import เขียนคำนี้ทับรถที่ไม่มี
   * ใครยิงเข้าลานเลยก็ได้ — รถแบบนั้นต้องได้ไปการ์ดรับรถเพื่อยิงเข้าจริง ๆ
   */
  const scannedInHere = scannedInThisRound

  const blockIfAlreadyGated = (u: Unit): boolean => {
    // DEPARTED ด้วย ไม่ใช่แค่ EXPECTED — รถที่ shuttle มาจากยาร์ดอื่นพกรายการ
    // ของยาร์ดเดิมมาเป็น DEPARTED ซึ่งก็เป็นรายการที่ล้าสมัยแบบเดียวกัน
    if (u.status !== 'EXPECTED' && u.status !== 'DEPARTED') return false
    const row = trackingRows.find(r => r.vin === u.vin)
    if (!row || !scannedInHere(row.cells)) return false
    fetchUnitFallback(u.vin) // correct the stale local cache in the background
    const gitCell = row.cells['Gate In Time']
    const at = gitCell ? new Date(parseInt(gitCell)) : null
    blockWith(u.vin, u.modelName, 'รถคันนี้ Gate-in แล้ว', (
      <>
        {at && <>เข้าลาน {at.toLocaleString('th-TH', { day: '2-digit', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit' })}<br /></>}
        {row.cells['Gate In Inspector'] && <>โดย {row.cells['Gate In Inspector']}<br /></>}
        ไม่สามารถ Gate-in ซ้ำได้ — รถต้อง <b style={{ color: 'var(--brand)' }}>Gate-out</b> ก่อน จึงจะ Gate-in ใหม่ได้
      </>
    ))
    return true
  }

  /**
   * Is the SHEET saying this car is waiting at the gate right now?
   *
   * A car that has been through this yard before keeps its yard-unit record
   * after it leaves (markDeparted only marks it DEPARTED and frees the slot).
   * When such a car comes back and the sheet is set to Pre Gate-in again, the
   * scan used to match that leftover unit first and open the YARD card — which,
   * for a DEPARTED unit, shows "รถเข้าลานแล้ว" and offers no Gate-in button at
   * all, so the gate simply could not take the car in. The sheet is the truth
   * about where a car stands; a stale unit row is not.
   */
  /**
   * Is this car still OUTSIDE this yard — i.e. the scan is an arrival?
   *
   * The arrival card is the only one that checks รุ่น/สี against the sheet
   * before it lets a car in, so every car that has not come in yet has to land
   * on it. The sheet saying "Pre Gate-in" is the usual sign, but a car shuttled
   * in from another yard also arrives carrying the unit record it had THERE —
   * EXPECTED (re-filed by the transfer) or DEPARTED (gated out and never
   * re-registered here). Those went to the plain unit card instead, which
   * gates a car in on one tap with nothing checked, and showed the old yard's
   * "ออกไปแล้ว" over a car standing at this one. A car already parked here
   * (PARKED / GATE_IN) is NOT an arrival and still takes the unit card, where
   * blockIfAlreadyGated guards against a second gate-in.
   */
  const needsArrival = (vin: string): boolean => {
    const r = trackingRows.find(x => x.vin === vin)
    if (!r) return false // no sheet row here → nothing to check the car against
    if (deriveCarStatus(r.cells) === 'Pre Gate-in') return true
    // ยิงเข้าลานนี้ไปแล้วในรอบนี้ = ไม่ใช่การมาถึง ต่อให้รายการรถในเครื่องนี้
    // ยังค้างเป็น EXPECTED/DEPARTED อยู่ก็ตาม
    //
    // นี่คืออาการที่หน้างานเจอ: ยิง gate-in คันหนึ่งผ่านแล้ว ไปยิงคันอื่น พอ
    // กลับมายิงคันเดิมอีกครั้ง การ์ดรับรถขึ้นมาใหม่เหมือนยังไม่เคยเข้าลาน
    // เพราะรายการรถบนเครื่องนี้ (ซิงก์ผ่านคลาวด์ ช้ากว่าชีตที่ซิงก์ผ่าน
    // IndexedDB ทันที) ยังไม่ทันอัปเดต หรือถูกตัวเก็บกวาดตั้งกลับเป็น EXPECTED
    // ชีตเป็นฝ่ายที่รู้เร็วกว่าและเป็นหลักฐานการยิงจริง จึงต้องเชื่อชีตก่อน
    // แล้วปล่อยให้ blockIfAlreadyGated เป็นคนบอกว่า "Gate-in ไปแล้วเมื่อไหร่"
    if (scannedInHere(r.cells)) return false
    const u = units.find(x => x.vin === vin)
    return !!u && (u.status === 'EXPECTED' || u.status === 'DEPARTED')
  }
  /** Open the arrival card for a car the sheet says is still waiting. */
  const openWaiting = (vin: string) => { setVin(null); setShowDmg(false); setTrackingVin(vin) }

  /**
   * รถของ "ยาร์ดอื่น" ที่มาถึงประตูนี้ — แถวมีอยู่ในเครื่อง แต่เป็นของยาร์ดอื่น
   *
   * ของเดิมสแกนแล้วได้แค่ป้ายเตือน "อยู่ site อื่น" (หรือถ้ารายการรถของยาร์ดนี้
   * มีคันนั้นค้างอยู่ ก็หลุดไปยิงรับแบบไม่แตะชีตเลย) หน้างานจึงยิงรับรถที่ย้าย
   * มาไม่ได้ หรือยิงได้แต่ยาร์ดเดิมกลับกลายเป็น In Yard ตาม — กฎ "แยกยาร์ด
   * แยกงาน": รถมาถึงประตูนี้ = ออกจากยาร์ดเดิมแล้ว ยิงรับที่นี่ต้องปิดรอบที่นั่น
   * (อ่านเป็น Gate-out) และเริ่มรอบใหม่ที่นี่ (ดู doTrackingGateIn / transferToYard)
   */
  /** a Self drive arriving at THIS gate: the row is already this yard's (awaitingArrival = it waits at the
   *  drive's destination). A car on a Self drive that turns up at another gate — its origin's, when the
   *  drive is called off — is received the ordinary way: no arrival is written for a trip not made. */
  const sdArrivingHere = (r: TrackRow) => awaitingArrival(r.cells) && (!currentSite || siteWorksWith(r, currentSite, sites))
  const foreignRowOf = (v: string): TrackRow | undefined => {
    if (!currentSite) return undefined
    let r = allTrackingRows.find(x => x.vin === v)
    if (!r && v.length <= 8) {
      const hits = allTrackingRows.filter(x => x.vin.endsWith(v))
      if (hits.length === 1) r = hits[0]
    }
    return r && !siteWorksWith(r, currentSite, sites) ? r : undefined
  }
  /** ล็อตรับรถที่เปิดอยู่ของยาร์ดนี้ ที่รอรถคันนี้ (แถวยังเป็นของยาร์ดอื่น) — ออฟฟิศประกาศไว้แล้วว่ารถย้ายมาที่นี่
   *  ประตูนี้จึงยิงรับได้ แม้ยาร์ดเดิมยังไม่ได้ยิงออก (ยิงรับ = บันทึก Gate-out ที่ยาร์ดเดิม ณ เวลานี้ ดู doTrackingGateIn) */
  const incomingLotOf = (v: string): WorkQueue | undefined =>
    currentSite
      ? queues.find(q => isPreGateInQueue(q) && q.site === currentSite && !opsClosed[q.id] && q.items.some(i => i.vin === v && isIncomingLotItem(i, q)))
      : undefined

  const onScanRef = useRef<(v: string) => void>(() => {})
  const scanNotFound = useCloudNotFound(onScanRef)
  const onScan = (v: string) => {
    setTrackingVin(null)
    // 0. รถของยาร์ดอื่นมาถึงประตูนี้ → การ์ดรับรถ (ตรวจรุ่น/สี แล้วยิงรับ = ย้ายมายาร์ดนี้)
    //    แต่ต้องยิง Gate-out จากยาร์ดเดิมมาก่อนจริง ๆ ถึงจะถือว่าเป็นการย้ายยาร์ด
    //    จริง — ถ้าชีตยังบอกว่ารถยิงเข้ายาร์ดเดิมอยู่ (ยังไม่ออก) การสแกนที่นี่คือ
    //    เลือกผิด Site หรือสแกนวินผิดคัน ไม่ใช่รถย้ายมาจริง ห้ามยิงรับ
    //    ยกเว้นรถที่อยู่ในล็อตรับรถของยาร์ดนี้ (incomingLotOf) — ออฟฟิศประกาศไว้แล้วว่ารถย้ายมาที่นี่
    const foreign = foreignRowOf(v)
    if (foreign) {
      if (scannedInHere(foreign.cells) && !incomingLotOf(foreign.vin)) {
        blockWith(foreign.vin, foreign.cells['Model name'] ?? foreign.cells['Model'], 'รถอยู่ยาร์ดอื่น', (
          <>รถคันนี้ยังอยู่ที่ <b style={{ color: 'var(--brand)' }}>{rowYardName(foreign, sites) || 'ยาร์ดอื่น'}</b> และยังไม่ได้ Gate-out จากยาร์ดนั้น<br />
          ตรวจสอบว่าเลือก Site ถูกต้อง หรือรถยังไม่ได้ออกจากยาร์ดเดิมจริง</>
        ))
        return
      }
      openWaiting(foreign.vin); return
    }
    // 1. exact yard unit — unless the sheet says the car is waiting to come IN,
    //    in which case this is a returning car and the arrival card is the one
    //    that can actually gate it in
    let u = units.find(x => x.vin === v)
    if (u) {
      if (needsArrival(u.vin)) { openWaiting(u.vin); return }
      if (blockIfAlreadyGated(u)) return
      setVin(u.vin); setShowDmg(false); return
    }
    setVin(null)
    // 2. exact tracking row
    const et = trackingRows.find(r => r.vin === v)
    if (et) { setTrackingVin(et.vin); return }
    // 3. suffix match (≤ 8 chars) — yard units first, then tracking
    if (v.length <= 8) {
      const unitHits = units.filter(x => x.vin.toUpperCase().endsWith(v))
      if (unitHits.length === 1) {
        if (needsArrival(unitHits[0].vin)) { openWaiting(unitHits[0].vin); return }
        if (blockIfAlreadyGated(unitHits[0])) return
        setVin(unitHits[0].vin); setShowDmg(false); return
      }
      if (unitHits.length > 1) { toast('err', `พบ ${unitHits.length} คัน ที่ลงท้าย ${v} — กรอกให้ยาวขึ้น`); return }
      const trackHits = trackingRows.filter(r => r.vin.endsWith(v))
      if (trackHits.length === 1) { setTrackingVin(trackHits[0].vin); return }
      if (trackHits.length > 1) { toast('err', `พบ ${trackHits.length} คัน ที่ลงท้าย ${v} — กรอกให้ยาวขึ้น`); return }
    }
    scanNotFound(v)
  }
  onScanRef.current = onScan

  const doGateIn = () => {
    if (!unit) return
    const snap = { vin: unit.vin, modelName: unit.modelName, color: unit.color ?? '', colorHex: unit.colorHex, inspector: currentUser, gateInAt: Date.now() }
    gateIn(unit.vin)
    markTrailerArrived(unit.trailer)
    setVin(null)
    setDoneUnit(snap)
  }

  /**
   * โหมด yard_cars — ถามคลาวด์ก่อนเขียนอะไร: รถยังอยู่ในลานอื่นไหม (ระเบียนเปิดที่เข้าลานแล้ว)
   * ยาร์ดนี้อาจถือระเบียน Pre Gate-in ของรถเอง (shuttle / ไฟล์ประกาศ) ขณะยาร์ดต้นทางยังไม่ Gate-out — การตรวจตอนสแกน
   * (foreignRowOf) ไม่เห็น และถ้าปล่อยยิง ฐานข้อมูลปฏิเสธทีหลัง (arrived_elsewhere) แต่ช่องจอด/ทะเบียนรถ/ล็อตถูกเขียนไปแล้ว
   *  - รถในล็อตรับรถของยาร์ดนี้ (ออฟฟิศประกาศแล้ว) → รับได้ ปิดระเบียนต้นทางให้ (กติกาเดียวกับโหมดเดิม 29 ต.ค.)
   *  - อื่น ๆ → ห้าม (ข้อตัดสินใจ 6.4) · แอดมินบังคับรับเข้าได้ — จดประวัติทั้งสองยาร์ด
   *  - ถามคลาวด์ไม่ได้ (สัญญาณหลุด) → ยิงต่อตามเดิม ฐานข้อมูลยังตรวจซ้ำ (และแจ้งเตือนถ้าไม่รับ)
   */
  const isAdmin = useYard((s) => s.appUsers.find((u) => u.id === s.loggedInUserId)?.role === 'admin')
  const confirmTrackingGateIn = async () => {
    if (!trackRow || !currentSite) { doTrackingGateIn(); return }
    let other: string | null = null
    try { other = await arrivedElsewhere(trackRow.vin, currentSite) } catch { other = null }
    if (other) {
      const otherName = sites.find(x => x.id === other)?.name ?? other
      const inLot = queues.some(q => isPreGateInQueue(q) && q.site === currentSite && !opsClosed[q.id] && q.items.some(i => i.vin === trackRow.vin && !i.done))
      if (inLot) noteMoveFrom(trackRow.vin, other, currentSite)
      else if (isAdmin && confirm(`รถคันนี้ยังอยู่ในลาน ${otherName} (ยังไม่ Gate-out)\n\nบังคับรับเข้าลานนี้? ระบบจะปิดรถที่ ${otherName} ให้ และจดว่า ${currentUser} บังคับรับเข้า`)) {
        noteForce(trackRow.vin, currentSite, currentUser)
        useTracking.getState().appendHistory(trackRow.vin, { at: Date.now(), by: `${currentUser} · บังคับรับเข้า`, field: 'Car Status', from: otherName, to: 'In Yard' })
      } else {
        blockWith(trackRow.vin, trackRow.cells['Model name'] ?? trackRow.cells['Model'], 'รถอยู่ยาร์ดอื่น', (
          <>รถคันนี้ยังอยู่ที่ <b style={{ color: 'var(--brand)' }}>{otherName}</b> และยังไม่ได้ Gate-out จากยาร์ดนั้น<br />
          ให้ต้นทาง Gate-out ก่อน{isAdmin ? '' : ' หรือให้แอดมินบังคับรับเข้า'}</>
        ))
        return
      }
    }
    doTrackingGateIn()
  }
  const doTrackingGateIn = (damages?: DamageInput[]) => {
    if (!trackRow) return
    // self drive: the arrival — must be complete before the car is received
    const sdArriving = sdArrivingHere(trackRow)
    // a Self drive still open on this car (called off, the car is back at a gate that is not its destination):
    // no "came by itself" record either — that would blank the open drive's departure
    // …nor over a drive the driver has already ended with "ถึงแล้ว" (15/12): it waits here for this Gate-in
    const drivenIn = drivenInAwaitingGate(trackRow.cells)
    const sdMode = sdArriving ? 'in' : sdOn && !awaitingArrival(trackRow.cells) && !drivenIn ? 'start' : null
    // receiving a Self drive needs nothing typed (15/12: no dashboard photo at Gate-in) — only "came by itself" asks
    if (sdMode === 'start' && !selfDriveReady(sdForm, sdMode)) { setSdMissing(true); toast('err', 'Self drive: ถ่ายรูปหน้าปัดและใส่เลขไมล์ก่อน'); return }
    // ก่อนย้ายแถว — หลังย้ายรถเป็นของยาร์ดนี้แล้ว จะไม่นับเป็นรถที่กำลังย้ายมาอีก
    const incomingLot = incomingLotOf(trackRow.vin)
    const now = new Date()
    const d = `${now.getDate().toString().padStart(2, '0')}/${(now.getMonth() + 1).toString().padStart(2, '0')}/${now.getFullYear()}`
    // รถของยาร์ดอื่น: ยิงรับที่นี่ = รถออกจากยาร์ดเดิม (ที่นั่นอ่านเป็น Gate-out
    // และเก็บข้อมูลรอบนั้นไว้ไม่ขยับตามเราอีก) แล้วเริ่มรอบใหม่ที่นี่ — ต้องย้าย
    // ก่อนเขียนอะไรลงแถว ไม่งั้นวันที่/ผู้ตรวจของเราไปทับรอบของยาร์ดเดิม
    // (แถวที่ยังไม่มีเจ้าของ = shared-shuttle candidate ไม่ใช่ของยาร์ดอื่น →
    //  ปล่อยให้ claimPreGateInCandidate ด้านล่างเป็นคนรับตามเดิม)
    if (currentSite && !siteWorksWith(trackRow, currentSite, sites)) transferToYard(trackRow.vin, currentSite, { queue: false })
    // a shared-shuttle candidate (see isPreGateInCandidate) has no site yet —
    // THIS scan is what decides it for real. Claim it before anything else
    // writes to the row, so every other candidate yard's board drops it too.
    if (!trackRow.site && currentSite) claimPreGateInCandidate(trackRow.vin, currentSite)
    // straight to "In Yard" — no separate "Gate-in" stage anymore; gateIn()
    // (called below) auto-parks the unit at the WCL staging block, so the
    // car really is in the yard the moment this scan completes
    updateCells(trackRow.vin, {
      'Car Status': 'In Yard',
      'Gate In (Rayong yard)': d,
      'Gate In Inspector': currentUser,
      'Gate In Time': String(now.getTime()),
      ...(cover ? { [CAR_COVER_KEY]: cover } : {}),
      ...(sdMode ? arriveCells({
        km: sdForm.km, soc: sdForm.soc, photo: sdForm.photo, at: now.getTime(),
        start: sdMode === 'start' ? { from: sdForm.from, driver: sdForm.driver, to: sites.find(x => x.id === currentSite)?.name ?? '' } : undefined,
      }) : {}),
    })
    if (sdMode && sdForm.photo.startsWith('data:')) useTracking.getState().setCellNoHistory(trackRow.vin, SD.inPhoto, sdForm.photo)
    // the driver's drive goes into the car's list of drives — again here: the driver's phone wrote it a moment
    // ago, and this phone's copy of the row may not have had it when it was uploaded
    if (sdMode || drivenIn) keepInLog(trackRow.vin)
    // the Self drive queue at the origin: this drive is over (the driver may not have pressed ถึงแล้ว)
    if ((sdArriving || drivenIn) && currentSite) useOps.getState().selfDriveDelivered(trackRow.vin, currentSite, selfDriveOf(trackRow.cells)?.outAt, selfDriveOf(trackRow.cells)?.driver)
    // register as yard unit so Driver can find it for parking assignment. ALWAYS
    // (re)register — a car that had a placeholder unit (e.g. a manual defect added
    // pre-gate-in, model '') would otherwise keep an empty model, and the parking
    // policy is keyed by model, so it would be allowed in ANY block instead of its
    // configured ones. importUnits refreshes model/modelName from the sheet.
    importUnits([{
      vin:     trackRow.vin,
      model:   trackRow.cells['Model name'] ?? trackRow.cells['Model'] ?? '',
      color:   trackRow.cells['Color'] ?? '',
      lot:     trackRow.cells['Lot transfer'] ?? undefined,
      trailer: parseInt(trackRow.cells['Grouping  Number'] ?? '0') || 0,
    }])
    gateIn(trackRow.vin)
    // NG walk-around damages captured during the gate-in inspection
    if (damages?.length) {
      damages.forEach(d => addDamage(trackRow.vin, { ...d, source: 'walkaround', station: 'Gate-in' }))
      updateCell(trackRow.vin, 'Status', 'NG')
    }
    setDoneUnit({
      vin: trackRow.vin,
      modelName: trackRow.cells['Model name'] ?? trackRow.cells['Model'] ?? '—',
      color: trackRow.cells['Color'] ?? '—',
      colorHex: undefined,
      inspector: currentUser,
      gateInAt: Date.now(),
    })
    // mark done only in Pre Gate-in (arrival-lot) queues that contain this VIN —
    // gate-in must never auto-complete other stations' queues (PDI, PM, Final,
    // Repair, ...), those only complete via their own station's check-in
    queues.forEach(q => {
      if (!isPreGateInQueue(q)) return
      const it = q.items.find(i => i.vin === trackRow.vin)
      if (!it) return
      // ล็อตของยาร์ดนี้ที่ระบบเคยตราว่า "มาแล้ว" ตอนรถยังอยู่ยาร์ดอื่น (ไม่มีชื่อคน) — ตราใหม่ด้วยการยิงรับครั้งนี้
      if (it.done && !it.doneBy && q.id === incomingLot?.id) { reviveVin(q.id, trackRow.vin); toggleDone(q.id, trackRow.vin, currentUser); return }
      if (!it.done) toggleDone(q.id, trackRow.vin, currentUser)
    })
    setTrackingVin(null)
  }

  return (
    <div className="space-y-4">
      {/* Gate-in success popup */}
      {doneUnit && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-6"
          style={{ background: 'rgba(0,0,0,0.45)', backdropFilter: 'blur(3px)' }}
          onClick={() => setDoneUnit(null)}
        >
          <div className="panel p-6 w-full max-w-xs text-center fade-up" onClick={e => e.stopPropagation()}>
            {/* Car image */}
            <div className="flex justify-center mb-1">
              <CarTopView color={doneUnit.colorHex ?? '#cfd6dd'} width={110} />
            </div>
            <div className="w-12 h-12 rounded-full flex items-center justify-center mx-auto mb-2"
              style={{ background: 'rgba(22,163,74,0.14)' }}>
              <CheckCircle2 size={28} style={{ color: '#16a34a' }} />
            </div>
            <div className="text-[20px] font-extrabold mb-0.5" style={{ color: '#16a34a' }}>เข้า Yard สำเร็จ!</div>
            <div className="text-[13px] mb-4" style={{ color: 'var(--muted)' }}>ตรวจรับรถเรียบร้อยแล้ว</div>
            <div className="rounded-xl p-4 text-left space-y-2 mb-5" style={{ background: '#f0fdf4', border: '1px solid #bbf7d0' }}>
              {([
                ['VIN',    doneUnit.vin],
                ['Model',  doneUnit.modelName],
                ['Color',  doneUnit.color],
                ['ผู้ตรวจ', doneUnit.inspector],
                ['เวลา',   new Date(doneUnit.gateInAt).toLocaleString('th-TH', { day: '2-digit', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit' })],
              ] as [string, string][]).map(([lbl, val]) => (
                <div key={lbl} className="flex items-baseline gap-3">
                  <span className="text-[11px] font-bold shrink-0" style={{ color: '#16a34a', width: 46 }}>{lbl}</span>
                  <span className={`text-[12.5px] font-bold break-all${lbl === 'VIN' ? ' vin' : ''}`} style={{ color: '#166534' }}>{val}</span>
                </div>
              ))}
            </div>
            <button
              onClick={() => setDoneUnit(null)}
              className="w-full py-3 rounded-xl text-[15px] font-bold text-white transition active:scale-95"
              style={{ background: '#16a34a' }}
            >
              ตกลง
            </button>
          </div>
        </div>
      )}

      <VinInput onScan={onScan} accent="var(--brand)" />
      {gateModal}

      {/* ── Pre Gate-in work queues — same card shape as the Driver's delivery runs:
             name · done/total · เหลือ N, expand to see every VIN and its OK / NG / รอ ── */}
      {gateInQueues.length > 0 && !unit && !trackRow && (
        <div className="space-y-2.5 fade-up">
          <div className="flex items-center gap-2 px-1">
            <ClipboardList size={14} style={{ color: 'var(--brand)' }} />
            <span className="text-[12.5px] font-bold">คิวงาน Pre Gate-in</span>
            <span className="badge ml-auto" style={{ background: 'rgba(37,99,235,0.1)', color: 'var(--brand)' }}>{gateInQueues.length} คิว</span>
          </div>
          {gateInQueues.map(q => {
            const total = q.items.length
            // นับจาก "สถานะรถ" ไม่ใช่ธงติ๊ก — กฎเดียวกับกระดานแอดมิน
            const done  = q.items.filter(i => gateInArrived(i, q)).length
            const ng    = q.items.filter(i => gateInArrived(i, q) && ngVins.has(i.vin)).length
            const isOpen = q.id === selectedQueueId
            return (
              <div key={q.id} className="panel overflow-hidden">
                <button className="w-full px-4 py-3 flex items-center gap-3 text-left"
                  onClick={() => setSelectedQueueId(isOpen ? null : q.id)}>
                  <div className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0"
                    style={{ background: 'var(--brand-soft,#eef4ff)', color: 'var(--brand)' }}>
                    <ClipboardList size={17} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="font-bold text-[12.5px]" style={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{q.name}</div>
                    <div className="text-[11px] mt-0.5 flex flex-wrap gap-x-1.5" style={{ color: 'var(--muted)' }}>
                      <span><b style={{ color: 'var(--text)' }}>{done}/{total}</b> คัน</span>
                      <span>· เหลือ <b style={{ color: total - done > 0 ? '#d97706' : '#16a34a' }}>{total - done}</b></span>
                      <span>· OK <b style={{ color: '#16a34a' }}>{done - ng}</b></span>
                      <span>· NG <b style={{ color: 'var(--st-damage)' }}>{ng}</b></span>
                    </div>
                  </div>
                  <ChevronLeft size={16} style={{ color: 'var(--muted)', transform: isOpen ? 'rotate(90deg)' : 'rotate(-90deg)', transition: 'transform .15s' }} />
                </button>
                {isOpen && (
                  <>
                    <div className="border-t hairline max-h-[65vh] overflow-y-auto divide-y" style={{ borderColor: 'var(--line)' }}>
                      {queueCars.slice(0, queueVisible).map(c => (
                        <button key={c.vin} onClick={() => openWaiting(c.vin)}
                          className="w-full px-4 py-2.5 flex items-center gap-3 text-left transition active:bg-chip"
                          style={c.done ? { opacity: 0.62 } : undefined}>
                          <div className="min-w-0 flex-1">
                            <div className="vin text-[12.5px] font-bold clip">{c.vin}</div>
                            <div className="text-[11px] mt-0.5 flex flex-wrap gap-x-2 gap-y-0.5" style={{ color: 'var(--muted)' }}>
                              <span>{c.model}</span><span>· {c.color}</span><span>· {c.grouping}</span>
                            </div>
                            {c.done && c.doneAt && (
                              <div className="text-[10.5px] mt-0.5 flex items-center gap-1" style={{ color: 'var(--faint)' }}>
                                <Clock size={10} />
                                <span>ตรวจ {new Date(c.doneAt).toLocaleString('th-TH', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>
                                {c.doneBy && <span>· {c.doneBy}</span>}
                              </div>
                            )}
                          </div>
                          <div className="text-right shrink-0">
                            <div className="tabular text-[12px] font-bold">{c.location}</div>
                            <span className="badge mt-0.5 inline-block" style={{ fontSize: 10, ...(!c.done
                              ? { background: '#fef9c3', color: '#854d0e' }
                              : c.ng
                                ? { background: 'rgba(255,59,48,0.12)', color: 'var(--st-damage)' }
                                : { background: 'rgba(22,163,74,0.12)', color: '#16a34a' }) }}>
                              {!c.done ? 'รอ' : c.ng ? 'NG' : 'OK'}
                            </span>
                          </div>
                        </button>
                      ))}
                    </div>
                    {queueVisible < queueCars.length && (
                      <button className="w-full py-2.5 border-t hairline text-[12.5px] font-semibold text-center"
                        style={{ borderColor: 'var(--line)', color: 'var(--brand)' }}
                        onClick={() => setQueueVisible(n => n + QUEUE_PAGE_SIZE)}>
                        โหลดเพิ่ม ({queueCars.length - queueVisible} คันที่เหลือ)
                      </button>
                    )}
                  </>
                )}
              </div>
            )
          })}
        </div>
      )}

      {/* tracking row (imported from Excel) gate-in card */}
      {trackRow && !unit && (() => {
        const damaged = isDamaged(trackRow.cells)
        // OK / NG straight beside the field it is judging — the operator reads
        // "ATTO 1" off the screen, looks at the car, and answers on that line.
        // still to come in: the sheet says so, OR this yard has no parked record
        // of the car yet — a shuttle from another yard arrives with that yard's
        // unit record (EXPECTED / DEPARTED) and sometimes a sheet already flipped
        // to "In Yard" by an import, and it still has to be checked in properly
        // here or it never gets a slot (see needsArrival).
        const uHere = units.find((u) => u.vin === trackRow.vin)
        // ชีตเป็นฝ่ายชี้ขาดก่อนเสมอ (เหมือน blockIfAlreadyGated/needsArrival
        // ด้านบน) — ถ้าชีตบอกว่ายิงเข้าลานนี้ไปแล้วในรอบนี้ ห้ามโชว์ปุ่ม Confirm
        // ซ้ำอีก ต่อให้ cache หน่วย (uHere) ของเครื่องนี้ยังไม่ทันซิงก์มา/ยังว่าง
        // อยู่ก็ตาม (เดิมเงื่อนไข !uHere ทำให้กรณีนี้ขึ้นปุ่ม Confirm ซ้ำได้)
        // รถที่กำลังย้ายมาจากยาร์ดอื่นในล็อตของยาร์ดนี้ — สถานะ In Yard / Pre Gate-out บนแถวเป็นของยาร์ดเดิม
        // ไม่ใช่ "เข้าลานนี้แล้ว" ต้องได้การ์ดรับรถ (ตรวจรุ่น/สี แล้วยิงรับ)
        const foreignRow = !!currentSite && !siteWorksWith(trackRow, currentSite, sites)
        const incomingLot = foreignRow ? incomingLotOf(trackRow.vin) : undefined
        // ยาร์ดที่รถกำลังย้ายออกมา = ยาร์ดของแถวตอนนี้ (ยังไม่ย้ายมาที่นี่จนกว่าจะยิงรับ)
        const fromYard = foreignRow ? rowYardName(trackRow, sites) || 'ยาร์ดอื่น' : ''
        const hereName = sites.find(s => s.id === currentSite)?.name || 'ยาร์ดนี้'
        const isPre = !!incomingLot || (!scannedInHere(trackRow.cells) && (
          (trackRow.cells['Car Status'] ?? 'Pre Gate-in') === 'Pre Gate-in'
          || !uHere || uHere.status === 'EXPECTED' || uHere.status === 'DEPARTED'
        ))
        const MatchPick = ({ value, onPick, what }: {
          value: 'OK' | 'NG' | null; onPick: (v: 'OK' | 'NG') => void; what: string
        }) => (
          <div className="flex gap-1 shrink-0">
            {(['OK', 'NG'] as const).map((v) => (
              <button key={v} onClick={() => onPick(v)} title={`${what} ${v === 'OK' ? 'ตรงกับในระบบ' : 'ไม่ตรงกับในระบบ'}`}
                className="px-2.5 py-1 rounded-lg text-[11.5px] font-bold transition active:scale-95"
                style={value === v
                  ? { background: v === 'OK' ? '#16a34a' : '#dc2626', color: '#fff' }
                  : { background: 'var(--chip)', color: 'var(--muted)' }}>
                {v}
              </button>
            ))}
          </div>
        )
        const mismatch = [modelOk === 'NG' && 'รุ่นรถ', colorOk === 'NG' && 'สีรถ'].filter(Boolean) as string[]
        const verified = modelOk === 'OK' && colorOk === 'OK'
        // ยาร์ดเดิมยิงออกแล้ว ≠ รถเคยออกจากลานนี้แล้วกลับมา — ไม่ต้องถามยืนยันกลับเข้าลาน
        const returning = isPre && !incomingLot ? returningGateOut(trackRow.cells, trackRow.history) : null
        const canConfirm = verified && !!cover && (!returning || returnOk)
        // รถของยาร์ดอื่นที่ออกจากยาร์ดนั้นแล้ว = ย้ายมาที่นี่ ไม่ใช่ "กลับเข้าลาน" (ลานนี้ไม่เคยยิงมันออก)
        const returnLine = returning
          ? [fromYard && `${fromYard} Gate-out แล้ว`, returning.at && `เมื่อ ${fmtGateOutStamp(returning.at)}`, returning.by && `โดย ${returning.by}`].filter(Boolean).join(' ')
          : ''
        // ── which arrival lot did this car come on? ──
        // The gate scans a VIN and gets a car, but the work is organised by lot
        // ("BIG MOTOR SALE 23 U") — the operator has to know which group the car
        // in front of them belongs to without going back to the lot list. Cars
        // still waiting come first; a car with no lot says so, because that is
        // the case the office has to fix.
        const lots = queues.filter(q => isPreGateInQueue(q) && q.items.some(i => i.vin === trackRow.vin))
        const lotName = (lots.find(q => q.items.some(i => i.vin === trackRow.vin && !gateInArrived(i, q))) ?? lots[0])?.name ?? null
        return (
          <div className="panel overflow-hidden fade-up">
            {/* ── row 1: status badge + VIN ── */}
            <div className="flex items-center gap-2 px-4 pt-4 pb-3">
              <span className="badge text-[11.5px] font-bold px-2.5 py-1"
                style={{ background: '#facc15', color: '#5b4a00' }}>
                {incomingLot ? 'Pre Gate-in' : trackRow.cells['Car Status'] ?? 'Pre Gate-in'}
              </span>
              <span className="vin text-[13px] font-bold flex-1 min-w-0 truncate">{trackRow.vin}</span>
            </div>

            {/* ── row 1b: the arrival lot this car belongs to ── */}
            <div className="mx-4 mb-3 flex items-center gap-2 rounded-2xl px-3.5 py-2"
              style={lotName
                ? { background: 'rgba(37,99,235,0.07)', border: '1px solid rgba(37,99,235,0.14)' }
                : { background: 'var(--chip)', border: '1px solid transparent' }}>
              <ClipboardList size={13} style={{ color: lotName ? '#2563eb' : 'var(--muted)', flexShrink: 0 }} />
              <span className="text-[10.5px] shrink-0" style={{ color: 'var(--muted)' }}>คิวงาน</span>
              <span className="text-[12.5px] font-bold flex-1 min-w-0 truncate"
                style={{ color: lotName ? '#1d4ed8' : 'var(--muted)' }}>
                {lotName ?? 'ยังไม่มีคิวงาน'}
              </span>
              {lots.length > 1 && (
                <span className="badge shrink-0" style={{ fontSize: 10, background: 'rgba(37,99,235,0.12)', color: '#1d4ed8' }}>
                  +{lots.length - 1}
                </span>
              )}
            </div>
            {incomingLot && (
              <div className="mx-4 mb-3 rounded-2xl px-3.5 py-2 text-[12px] leading-relaxed" data-incoming-from={fromYard}
                style={{ background: 'rgba(8,145,178,0.08)', color: '#0e7490', border: '1px solid rgba(8,145,178,0.22)' }}>
                ย้ายมาจาก <b>{fromYard}</b>
                {hasLeftGate(trackRow.cells)
                  ? <> · {fromYard} Gate-out แล้ว</>
                  : <> · {fromYard} ยังไม่ได้ยิงออก กด Confirm Gate in แล้วระบบบันทึก Gate-out ที่ {fromYard} เวลานี้ให้ด้วย</>}
              </div>
            )}

            {/* ── row 2: car image LEFT + info RIGHT ── */}
            <div className="flex gap-3 px-4 pb-3">
              {/* car image */}
              <div className="rounded-2xl flex items-center justify-center shrink-0"
                style={{ width: 118, minHeight: 118, background: 'linear-gradient(160deg,#e8f4fd,#f0f7ff)' }}>
                <CarTopView color="#4d8fdc" width={108} />
              </div>
              {/* info stack */}
              <div className="flex-1 min-w-0 space-y-2 text-[12px]">
                <div className="flex items-end gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="text-[10.5px]" style={{ color: 'var(--muted)' }}>Model</div>
                    <div className="font-bold leading-tight">{trackRow.cells['Model name'] ?? trackRow.cells['Model'] ?? '—'}</div>
                  </div>
                  {isPre && <MatchPick value={modelOk} onPick={setModelOk} what="รุ่นรถ" />}
                </div>
                <div>
                  <div className="text-[10.5px]" style={{ color: 'var(--muted)' }}>Sub-Model</div>
                  <div className="font-semibold leading-tight truncate">{trackRow.cells['Sub-Model'] ?? trackRow.cells['SubModel'] ?? '—'}</div>
                </div>
                <div className="flex items-end gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="text-[10.5px]" style={{ color: 'var(--muted)' }}>Color</div>
                    {(() => { const col = trackRow.cells['Color'] ?? ''; const sw = colorSwatch(col); return (
                      <div className="font-semibold truncate flex items-center gap-1.5">
                        {sw && <span className="rounded-full shrink-0" style={{ width: 11, height: 11, background: sw, border: '1px solid rgba(0,0,0,0.15)' }} />}
                        {col || '—'}
                      </div>
                    ) })()}
                  </div>
                  {isPre && <MatchPick value={colorOk} onPick={setColorOk} what="สีรถ" />}
                </div>
                <div>
                  <div className="text-[10.5px]" style={{ color: 'var(--muted)' }}>Company</div>
                  <div className="font-semibold truncate">{trackRow.cells['company'] ?? '—'}</div>
                </div>
                <div className="flex items-end gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="text-[10.5px]" style={{ color: 'var(--muted)' }}>Lot</div>
                    <div className="font-semibold leading-tight truncate">{trackRow.cells['Lot transfer'] ?? '—'}</div>
                  </div>
                  {/* รถคลุมผ้า — บังคับเลือก: คลุม = เขียว · ไม่คลุม = แดง */}
                  {isPre && (
                    <div className="shrink-0 text-right" data-car-cover>
                      <div className="text-[10px] font-bold mb-0.5" style={{ color: cover ? 'var(--muted)' : '#d97706' }}>รถคลุมผ้า</div>
                      <div className="flex gap-1">
                        {([COVERED, UNCOVERED] as const).map((v) => (
                          <button key={v} onClick={() => setCover(v)} data-cover={v}
                            className="px-2.5 py-1 rounded-lg text-[11.5px] font-bold transition active:scale-95"
                            style={cover === v
                              ? { background: v === COVERED ? '#16a34a' : '#dc2626', color: '#fff' }
                              : { background: 'var(--chip)', color: 'var(--muted)', boxShadow: cover ? undefined : 'inset 0 0 0 1px rgba(217,119,6,0.45)' }}>
                            {v}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
                <div>
                  <div className="text-[10.5px]" style={{ color: 'var(--muted)' }}>Remark</div>
                  <div className="font-semibold">{trackRow.cells['Remark'] ?? '—'}</div>
                </div>
                <div>
                  <div className="text-[10.5px]" style={{ color: 'var(--muted)' }}>Tax Payment Date</div>
                  <div className="font-semibold">{fmtSerialToDate(trackRow.cells['Tax Payment Date']) || '—'}</div>
                </div>
                <div>
                  <div className="text-[10.5px]" style={{ color: 'var(--muted)' }}>Tax Payment (STATUS)</div>
                  {(() => {
                    const st = (trackRow.cells['Tax Payment (STATUS)'] ?? trackRow.cells['Status Tax'] ?? '').trim()
                    if (!st) return <div className="font-semibold">—</div>
                    const t = st.toLowerCase()
                    const paid = /yes|already|paid|ชำระแล้ว|เสียแล้ว/.test(t)
                    const no   = /^no|ยังไม่|not/.test(t)
                    const color = paid ? '#16a34a' : no ? '#dc2626' : '#d97706'
                    const bg    = paid ? 'rgba(22,163,74,0.12)' : no ? 'rgba(220,38,38,0.1)' : 'rgba(217,119,6,0.12)'
                    return <span className="badge font-bold" style={{ fontSize: 10.5, background: bg, color }}>{st}</span>
                  })()}
                </div>
              </div>
            </div>

            {/* ── row 3: From → To ── */}
            {(trackRow.cells['From'] || trackRow.cells['To']) && (
              <div className="mx-4 mb-3 flex items-center gap-2 rounded-2xl px-3.5 py-2.5"
                style={{ background: 'rgba(37,99,235,0.07)', border: '1px solid rgba(37,99,235,0.14)' }}>
                <MapPin size={13} style={{ color: '#2563eb', flexShrink: 0 }} />
                <span className="text-[12.5px] font-bold" style={{ color: '#1d4ed8' }}>
                  {trackRow.cells['From'] ?? '—'}
                </span>
                <ArrowRight size={13} style={{ color: 'var(--muted)', flexShrink: 0 }} />
                <span className="text-[12.5px] font-bold flex-1 truncate" style={{ color: '#1d4ed8' }}>
                  {trackRow.cells['To'] ?? '—'}
                </span>
              </div>
            )}

            {/* ── row 4: mandatory damage check + gate-in ── */}
            <div className="px-4 pb-4">
              {isPre ? (
                <div className="space-y-3">
                  {/* the car itself must match the sheet before anything else —
                      a wrong model or colour is a data problem the office fixes,
                      not something the gate can wave through */}
                  {mismatch.length > 0 && (
                    <div className="rounded-2xl p-3 text-[12.5px] font-semibold leading-relaxed"
                      style={{ background: 'rgba(220,38,38,0.09)', color: '#b91c1c', border: '1px solid rgba(220,38,38,0.25)' }}>
                      <div className="flex items-center gap-1.5 text-[13px]">
                        <AlertTriangle size={15} /> หยุด — {mismatch.join(' และ ')}ไม่ตรงกับในระบบ
                      </div>
                      <div className="mt-1 font-normal">
                        Gate-in ไม่ได้จนกว่าข้อมูลจะตรง · แจ้งออฟฟิศแก้ข้อมูลรถคันนี้ แล้วสแกนใหม่อีกครั้ง
                      </div>
                    </div>
                  )}
                  {/* the gate now checks the car against the sheet and nothing
                      else: verify รุ่น, verify สี, confirm. The walk-around
                      damage step was taken out at the yard's request — defects
                      are recorded at the อัพเดท Defect station instead, so the
                      gate is not also a inspection queue. */}
                  {returning && (
                    <label data-return-box className="flex items-start gap-2.5 rounded-2xl p-3 text-[12.5px] leading-relaxed cursor-pointer"
                      style={{ background: 'rgba(245,158,11,0.12)', color: '#92400e', border: '1px solid rgba(245,158,11,0.35)' }}>
                      <input type="checkbox" checked={returnOk} onChange={(e) => setReturnOk(e.target.checked)}
                        className="mt-0.5 shrink-0" style={{ width: 18, height: 18 }} />
                      <span>
                        <span className="flex items-center gap-1.5 font-bold text-[13px]">
                          <AlertTriangle size={15} /> {fromYard ? `ย้ายมาจาก ${fromYard}` : 'รถคันนี้ Gate-out ไปแล้ว'}
                        </span>
                        <span className="block">
                          {returnLine ? `${returnLine} · ` : ''}ตรวจว่ารถอยู่ตรงหน้าจริง (VIN ตรงคัน)
                        </span>
                        <span className="block font-semibold">{fromYard ? `ติ๊กเพื่อยืนยันรับรถเข้า ${hereName}` : 'ติ๊กเพื่อยืนยันว่ารถกลับเข้าลาน'}</span>
                      </span>
                    </label>
                  )}
                  {/* self drive: arriving from another yard (recorded there), or came by itself (factory) */}
                  {sdArrivingHere(trackRow) ? (
                    <SelfDrivePanel mode="in" form={sdForm} onChange={setSdForm} drive={selfDriveOf(trackRow.cells)} showMissing={sdMissing} />
                  ) : awaitingArrival(trackRow.cells) ? null : drivenInAwaitingGate(trackRow.cells) ? (
                    <div className="text-[12.5px] font-semibold" data-sd-driven-in style={{ color: '#7c3aed' }}>
                      Self drive จาก {selfDriveOf(trackRow.cells)?.from || '—'} · คนขับ {selfDriveOf(trackRow.cells)?.driver || '—'} กดถึงแล้ว
                    </div>
                  ) : (
                    <>
                      <label className="flex items-center gap-2 text-[12.5px] font-semibold cursor-pointer select-none" data-self-drive-toggle
                        style={{ color: sdOn ? '#7c3aed' : 'var(--muted)' }}>
                        <input type="checkbox" checked={sdOn} onChange={(e) => setSdOn(e.target.checked)} style={{ width: 17, height: 17 }} />
                        รถขับมาเอง (Self drive) เช่น จาก Factory
                      </label>
                      {sdOn && <SelfDrivePanel mode="start" form={sdForm} onChange={setSdForm} showMissing={sdMissing} model={trackRow.cells['Model name'] || trackRow.cells['Model']} />}
                    </>
                  )}
                  <button
                    onClick={() => void confirmTrackingGateIn()}
                    disabled={!canConfirm}
                    className="w-full h-14 rounded-2xl text-[16px] font-bold flex items-center justify-center gap-2 active:scale-95 transition-all"
                    style={canConfirm
                      ? { background: '#16a34a', color: '#fff', boxShadow: '0 8px 24px -6px #16a34a80' }
                      : { background: 'var(--chip)', color: 'var(--faint)', cursor: 'not-allowed' }}>
                    <CheckCircle2 size={20} /> {
                      mismatch.length ? 'Gate-in ไม่ได้ — ข้อมูลไม่ตรง'
                        : !verified ? 'ยืนยันรุ่นและสีก่อน'
                        : !cover ? 'เลือกรถคลุมผ้า / ไม่คลุมก่อน'
                        : !canConfirm ? (fromYard ? 'ติ๊กยืนยันรับรถก่อน' : 'ติ๊กยืนยันว่ารถกลับเข้าลานก่อน')
                        : 'Confirm Gate in'
                    }
                  </button>
                  {/* back out of this car entirely — wrong scan, or the car is
                      being sent back to the office instead of into the yard */}
                  <button onClick={() => setTrackingVin(null)}
                    className="w-full py-2.5 rounded-2xl text-[13px] font-semibold active:scale-95 transition"
                    style={{ background: 'var(--chip)', color: 'var(--muted)' }}>
                    ยกเลิก
                  </button>
                </div>
              ) : (() => {
                // already gated-in — show the confirmation banner AND this car's Defect list
                const gatedUnit = allUnits.find(u => u.vin === trackRow.vin)
                const defects = gatedUnit?.damages ?? []
                return (
                  <div className="space-y-3">
                    <div className="rounded-2xl p-3 flex items-center gap-2 text-[13px] font-semibold"
                      style={{ background: 'rgba(22,163,74,0.09)', color: 'var(--st-yard)' }}>
                      <CheckCircle2 size={16} /> รถเข้าลานแล้ว
                    </div>

                    {/* ── Defect list ── */}
                    <div>
                      <div className="flex items-center gap-1.5 mb-2 text-[13px] font-semibold">
                        <AlertTriangle size={14} style={{ color: 'var(--st-damage)' }} />
                        รายการ Defect
                        {defects.length > 0 && <span className="badge" style={{ color: 'var(--st-damage)', background: '#fef2f2' }}>{defects.length}</span>}
                      </div>
                      {defects.length === 0 ? (
                        <div className="rounded-xl p-3 text-[12.5px] flex items-center gap-2" style={{ background: 'rgba(22,163,74,0.06)', color: 'var(--st-yard)' }}>
                          <CheckCircle2 size={14} /> ไม่มี Defect
                        </div>
                      ) : (
                        <div className="space-y-2">
                          {defects.map(d => {
                            const photos = d.photos?.length ? d.photos : (d.photo ? [d.photo] : [])
                            return (
                              <div key={d.id} className="rounded-xl overflow-hidden p-3 space-y-2" style={{ background: 'rgba(239,68,68,0.05)', border: '1px solid rgba(239,68,68,0.14)' }}>
                                <div className="flex items-start gap-2">
                                  <AlertTriangle size={14} style={{ color: 'var(--st-damage)', marginTop: 2, flexShrink: 0 }} />
                                  <div className="flex-1 min-w-0">
                                    <div className="text-[12.5px] leading-snug">
                                      <span className="font-bold" style={{ color: 'var(--st-damage)' }}>{partLabel(d, 'th')}</span>
                                      <span className="font-semibold" style={{ color: 'var(--st-damage)' }}> // {defectLabel(d, 'th') || '—'}</span>
                                      {d.note && <span className="font-semibold" style={{ color: 'var(--text)' }}> · {d.note}</span>}
                                    </div>
                                  </div>
                                  {d.severity === 'major' && <span className="badge shrink-0" style={{ fontSize: 10, background: '#fee2e2', color: '#b91c1c' }}>HEAVY NG</span>}
                                </div>
                                <div className="flex items-center gap-x-3 gap-y-1 flex-wrap text-[11px]" style={{ color: 'var(--text)' }}>
                                  <span className="flex items-center gap-1"><User size={11} /> {d.by || '—'}</span>
                                  <span className="flex items-center gap-1"><Clock size={11} /> {fmtDateTime(d.at).date} {fmtDateTime(d.at).time}</span>
                                  {d.statusRepair && <span className="badge" style={{ fontSize: 10, background: '#eef2ff', color: '#4338ca' }}>{d.statusRepair}</span>}
                                </div>
                                {photos.length > 0 && <DamagePhotoThumbs photos={photos} onOpen={i => setLightbox({ photos, index: i })} />}
                              </div>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  </div>
                )
              })()}
            </div>
          </div>
        )
      })()}

      {unit && (
        <div className="space-y-3 fade-up">
          <UnitCard unit={unit} accent="var(--brand)" />

          {unit.status === 'EXPECTED' ? (
            <button
              onClick={doGateIn}
              className="w-full h-16 rounded-2xl text-[17px] font-bold text-white flex items-center justify-center gap-2 active:scale-95 transition-all"
              style={{ background: '#16a34a', boxShadow: '0 8px 24px -6px #16a34a80' }}
            >
              <CheckCircle2 size={22} /> ยืนยันเข้าลาน (Gate In)
            </button>
          ) : (
            <div className="panel p-3 flex items-center gap-2 text-[13px] font-semibold" style={{ color: 'var(--st-yard)' }}>
              <CheckCircle2 size={16} /> รถเข้าลานแล้ว — บันทึก walk-around ได้
            </div>
          )}

          {/* damage section */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <span className="text-[13px] font-semibold flex items-center gap-1.5">
                <AlertTriangle size={14} style={{ color: 'var(--st-damage)' }} />
                Damage {realDefects(unit.damages).length > 0 && <span className="badge" style={{ color: 'var(--st-damage)', background: '#fef2f2' }}>{realDefects(unit.damages).length}</span>}
              </span>
              <button onClick={() => setShowDmg(v => !v)}
                className="btn btn-ghost text-[12px] py-1 px-2.5" style={{ color: 'var(--st-damage)' }}>
                <Plus size={13} /> add damage
              </button>
            </div>
            {showDmg && (
              <DamageForm
                key={unit.vin}
                vin={unit.vin}
                onSaveAll={damages => {
                  damages.forEach(d => addDamage(unit.vin, { ...d, source: 'walkaround', station: 'Gate-in' }))
                  toast('ok', damages.length > 1 ? `บันทึก Defect ${damages.length} รายการ` : 'บันทึก Defect แล้ว')
                  setShowDmg(false)
                }}
                onCancel={() => setShowDmg(false)}
              />
            )}
            {openDefectsFirst(realDefects(unit.damages)).map(d => (
              editId === d.id ? (
                <div key={d.id} className="rounded-xl mb-2 overflow-hidden" style={{ background: 'rgba(239,68,68,0.05)', border: '1px solid rgba(239,68,68,0.14)' }}>
                  <div className="p-3 space-y-2">
                    <div className="grid gap-1.5" style={{ gridTemplateColumns: '1fr 1fr' }}>
                      <div>
                        <div className="text-[10px] font-bold mb-1" style={{ color: 'var(--muted)' }}>Position</div>
                        <MasterCombo options={masterParts} placeholder="ตำแหน่ง…" value={editArea} onChange={setEditArea} />
                      </div>
                      <div>
                        <div className="text-[10px] font-bold mb-1" style={{ color: 'var(--muted)' }}>Defect/NG</div>
                        <MasterCombo options={masterDefects} placeholder="รายละเอียด…" value={editDetail} onChange={setEditDetail} />
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] font-bold mb-1" style={{ color: 'var(--muted)' }}>Remark (หมายเหตุ)</div>
                      <input className="input text-[12px] w-full" style={{ padding: '6px 8px' }}
                        placeholder="หมายเหตุ…" value={editRemark} onChange={e => setEditRemark(e.target.value)} />
                    </div>
                    <div className="flex gap-1.5">
                      <button className="btn flex-1 text-[12px] py-1.5" onClick={() => setEditId(null)}>ยกเลิก</button>
                      <button className="btn flex-1 text-[12px] py-1.5 font-bold"
                        style={{ background: 'var(--brand)', color: '#fff', border: 'none' }}
                        onClick={() => {
                          const p = resolvePart(editArea), df = resolveDefect(editDetail)
                          updateDamage(unit.vin, d.id, {
                            area: p.en || d.area, areaTh: p.th || d.areaTh,
                            item: df.en || d.item, itemTh: df.th || d.itemTh,
                            remark: editRemark.trim() || undefined,
                          })
                          setEditId(null)
                        }}>บันทึก</button>
                    </div>
                  </div>
                </div>
              ) : (
                <div key={d.id} className="mb-2">
                  <DefectCard d={d} right={
                    <button
                      onClick={() => { setEditId(d.id); setEditArea(partLabel(d, 'th')); setEditDetail(defectLabel(d, 'th')); setEditRemark(d.remark ?? '') }}
                      className="w-6 h-6 rounded-md flex items-center justify-center shrink-0"
                      style={{ background: 'rgba(255,255,255,0.8)', color: 'var(--muted)' }}>
                      <Pencil size={11} />
                    </button>
                  } />
                </div>
              )
            ))}
          </div>
        </div>
      )}

      {/* recent gate-in list */}
      {recent.length > 0 && !unit && !trackRow && (
        <div className="panel overflow-hidden">
          <div className="px-4 py-2.5 border-b hairline text-[12px] font-semibold" style={{ color: 'var(--muted)' }}>
            ตรวจรับล่าสุด
          </div>
          {recent.map(item => {
            const dt = new Date(item.time)
            const dateStr = `${dt.getDate().toString().padStart(2, '0')}/${(dt.getMonth() + 1).toString().padStart(2, '0')} ${dt.getHours().toString().padStart(2, '0')}:${dt.getMinutes().toString().padStart(2, '0')}`
            return (
              <button key={item.vin}
                onClick={() => item.isTracking ? setTrackingVin(item.vin) : setVin(item.vin)}
                className="w-full flex items-center gap-3 px-4 py-3 hover:bg-[#f8f9fb] transition-colors border-b hairline">
                <ScanLine size={14} style={{ color: 'var(--brand)', flexShrink: 0 }} />
                <div className="flex-1 min-w-0 text-left">
                  <div className="vin text-[12.5px] font-semibold">{item.vin}</div>
                  {item.modelName && (
                    <div className="text-[10.5px] truncate" style={{ color: 'var(--muted)' }}>{item.modelName}</div>
                  )}
                </div>
                <div className="text-right shrink-0">
                  <div className="text-[11px]" style={{ color: 'var(--faint)' }}>{dateStr}</div>
                  {item.inspector && (
                    <div className="text-[10.5px]" style={{ color: 'var(--muted)' }}>{item.inspector}</div>
                  )}
                </div>
              </button>
            )
          })}
        </div>
      )}
      {lightbox && <PhotoLightbox photos={lightbox.photos} index={lightbox.index} onClose={() => setLightbox(null)} />}
    </div>
  )
}

// ── driver view ───────────────────────────────────────────────────────────────
function DriveTimer({ since }: { since?: number }) {
  const [, tick] = useState(0)
  useEffect(() => { const i = setInterval(() => tick(x => x + 1), 1000); return () => clearInterval(i) }, [])
  if (!since) return null
  const s = Math.floor((Date.now() - since) / 1000)
  const m = Math.floor(s / 60)
  return (
    <span className="flex items-center gap-1 tabular font-mono text-[15px]">
      <Clock size={15} /> {m}:{String(s % 60).padStart(2, '0')}
    </span>
  )
}

// FROM → TO routing card for a process move (to a station or back to a slot)
function ProcRouteCard({ fromLabel, toLabel, result, badge, reason, accent, onStart, onAlt, altCount = 0 }: {
  fromLabel: string; toLabel: string; result?: 'OK' | 'NG'; badge: string; reason?: string
  accent: string; onStart: () => void; onAlt?: () => void; altCount?: number
}) {
  return (
    <div className="panel overflow-hidden">
      <div className="p-5" style={{ background: 'linear-gradient(135deg,#0d1f2c,#15324a)' }}>
        <div className="text-[11px] font-bold uppercase tracking-wider mb-4 flex items-center gap-1" style={{ color: 'rgba(255,255,255,0.5)' }}>
          <Route size={11} /> {badge}
          {result && <span className="ml-auto badge text-[10px]" style={{ color: result === 'OK' ? '#4ade80' : '#f87171', background: 'rgba(255,255,255,0.08)' }}>{result}</span>}
        </div>
        <div className="flex items-center justify-between gap-4">
          <div className="text-center">
            <div className="text-[10.5px] font-bold uppercase mb-1" style={{ color: 'rgba(255,255,255,0.45)' }}>FROM</div>
            <div className="text-[18px] font-bold text-white">{fromLabel}</div>
          </div>
          <ArrowRight size={24} style={{ color: 'rgba(255,255,255,0.3)', flexShrink: 0 }} />
          <div className="text-center">
            <div className="text-[10.5px] font-bold uppercase mb-1" style={{ color: 'rgba(255,255,255,0.45)' }}>TO</div>
            <div className="display text-[28px] font-black leading-none" style={{ color: accent }}>{toLabel}</div>
          </div>
        </div>
        {reason && <div className="mt-3 text-[11.5px] text-center" style={{ color: 'rgba(255,255,255,0.4)' }}>{reason}</div>}
      </div>
      <div className="p-4 space-y-2">
        <button onClick={onStart}
          className="w-full h-14 rounded-2xl text-[16px] font-bold flex items-center justify-center gap-2 transition-all active:scale-95"
          style={{ background: accent, color: '#fff', boxShadow: `0 6px 20px -4px ${accent}88` }}>
          <Navigation size={20} /> เริ่มขับ → {toLabel}
        </button>
        {onAlt && (
          <button onClick={onAlt} disabled={altCount < 2} className="w-full h-11 rounded-xl text-[13.5px] font-semibold btn">
            <RefreshCw size={15} /> ขอตำแหน่งอื่น
          </button>
        )}
      </div>
    </div>
  )
}

/** Browsable list of every station work queue (PDI / PM / FINAL CHECK / งานพิเศษ).
 *  Driver-only: a driver moves cars for all stations, so they need to see them
 *  all — the stations themselves stay strictly scoped to their own type. */
function AllQueuesBrowser({ queues, units, trackingRows, onPick, onExport }: {
  queues: WorkQueue[]; units: Unit[]; trackingRows: TrackRow[]; onPick: (vin: string) => void
  /** ออกไฟล์ Excel ของคิวนี้ (VIN + ผล OK/NG) — เฉพาะสถานีที่ตรวจแบบ OK/NG (งานพิเศษ) */
  onExport?: (q: WorkQueue) => void
}) {
  const [openId, setOpenId] = useState<string | null>(null)
  const rowByVin = useMemo(() => new Map(trackingRows.map(r => [r.vin, r])), [trackingRows])
  const unitByVin = useMemo(() => new Map(units.map(u => [u.vin, u])), [units])
  const listNow = Date.now() // "ขับมาแล้ว N นาที" of a car on the road — as of this render
  const [summaryId, setSummaryId] = useState<string | null>(null)
  // queues whose cars have been read from the cloud at least once (the popup says so until then)
  const [readDone, setReadDone] = useState<Set<string>>(() => new Set())
  // 16/12: the cars of an open Self drive queue that have left — this yard no longer holds their rows, and a phone
  // on an older build (or the destination's gate) may have ended the drive without recording it on the queue.
  // Their real state is read from the cloud: once when the queue is opened, then every 2 minutes while it is open.
  const [cloudRows, setCloudRows] = useState<Map<string, { site: string | null; cells: Record<string, string> }>>(() => new Map())
  const lastReadAt = useRef(new Map<string, number>())
  const listRef = useRef({ queues, rowByVin, cloudRows })
  listRef.current = { queues, rowByVin, cloudRows }
  useEffect(() => {
    // the สรุป popup needs the same data as the open card (16/12: opened on a closed card it counted only the
    // cars this phone itself saw arrive — 2 drivers out of 21)
    const readId = summaryId ?? openId
    if (!readId) return
    const read = async () => {
      // not while the phone is locked / the app is in the background — the list is not being looked at
      if (document.visibilityState === 'hidden') return
      const q = listRef.current.queues.find(x => x.id === readId)
      if (!q || !isSelfDriveQueue(q)) return
      // a car already read as arrived for this drive is not read again
      const known = listRef.current.cloudRows
      const vins = q.items.filter(i => i.done && !listRef.current.rowByVin.has(i.vin)
        && !(known.get(i.vin) && sdStateFromRow(i, known.get(i.vin)!.cells, selfDriveDestName(q))?.state === 'parked')).map(i => i.vin)
      const done = () => setReadDone(d => (d.has(readId) ? d : new Set(d).add(readId)))
      if (!vins.length) { done(); return }
      const got = await fetchTrackingCellsByVins(vins)
      // kept even when the card / popup closed meanwhile: the rows are per car, and the next open within a
      // minute (no new read) must not be left without them
      if (!got) { lastReadAt.current.delete(readId); return }
      done()
      setCloudRows(m => { const n = new Map(m); for (const r of got) n.set(r.vin, { site: r.site, cells: r.cells }); return n })
    }
    // reopening the same card within a minute shows what was read then
    const last = lastReadAt.current.get(readId) ?? 0
    if (Date.now() - last > 60_000) { lastReadAt.current.set(readId, Date.now()); void read() }
    const t = setInterval(() => { lastReadAt.current.set(readId, Date.now()); void read() }, 120_000)
    return () => clearInterval(t)
  }, [summaryId ?? openId])
  if (!queues.length) return null
  return (
    <div className="space-y-2.5 fade-up">
      <div className="text-[10.5px] font-bold uppercase tracking-wider px-1" style={{ color: 'var(--muted)' }}>คิวงานสถานี · ทุกประเภท</div>
      {queues.map(q => {
        const sdq = isSelfDriveQueue(q)
        const isOpen = q.id === openId
        // a Self drive queue keeps EVERY car on the list (16/12, admin): still to drive, who is driving it now,
        // and who drove it there ("จอดแล้ว") — the others list only what is still to do
        const toDrive = (i: QueueItem) => !i.done || selfDriveToDrive(q, i, rowByVin.get(i.vin))
        const sdDestName = sdq ? selfDriveDestName(q) : undefined
        const sdOrder = { driving: 0, wait: 1, left: 2, parked: 3 } as const
        const cars = q.items.filter(i => sdq || itemPendingIn(q, i)).map(i => {
          const u = unitByVin.get(i.vin)
          const row = rowByVin.get(i.vin)
          // read from the queue item alone — once a car has left, this yard holds neither its row nor its unit.
          // "ออกแล้ว" = left with no arrival recorded here (the driver closed the driving screen, it went another
          // way, or it arrived before the queue kept who drove it) — never called parked without that record
          // the cloud's copy only for a car not back in this yard (back here = this yard's own row decides)
          const cloud = sdq && !row ? cloudRows.get(i.vin) : undefined
          const fromCloud = cloud ? sdStateFromRow(i, cloud.cells, sdDestName) : null
          const cloudOut = fromCloud && fromCloud.state !== 'wait' ? fromCloud.outAt : undefined
          const sd: SdListState | undefined = !sdq ? undefined
            : toDrive(i) ? { state: 'wait' }
            : i.deliveredAt && !sdDriving(i) ? { state: 'parked', by: i.deliveredBy, at: i.deliveredAt, outAt: cloudOut ?? i.drivingAt ?? i.doneAt }
            : fromCloud
              ?? (sdDriving(i) ? { state: 'driving', by: i.drivingBy, at: i.drivingAt }
                : { state: 'left', at: i.doneAt })
          return {
            vin: i.vin,
            model: u?.modelName ?? row?.cells['Model name'] ?? row?.cells['Model'] ?? i.model ?? '—',
            location: yardLocCode(u) || '—',
            stage: stageOf(i),
            drivingBy: drivingNow(i),
            checkedBy: i.checkedBy ?? i.doneBy,
            checkedAt: i.checkedAt ?? i.doneAt,
            sd,
          }
        }).sort((a, b) => a.sd && b.sd && a.sd.state !== b.sd.state ? sdOrder[a.sd.state] - sdOrder[b.sd.state]
          : a.sd?.state === 'parked' && b.sd?.state === 'parked' ? (b.sd.at ?? 0) - (a.sd.at ?? 0)
          : byYardLocation(a.location, b.location))
        const sdCount = (st: SdListState['state']) => cars.filter(c => c.sd?.state === st).length
        // a Self drive queue counts what is left to DRIVE (a cancelled drive is to be driven again)
        const { done, total } = sdq ? { done: q.items.length - sdCount('wait'), total: q.items.length } : stationProgress(q)
        return (
          <div key={q.id} className="panel overflow-hidden">
            <div className="w-full px-4 py-3 flex items-center gap-3 cursor-pointer" role="button" tabIndex={0}
              onClick={() => setOpenId(isOpen ? null : q.id)}
              onKeyDown={e => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) setOpenId(isOpen ? null : q.id) }}>
              <div className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0" style={{ background: 'var(--chip)', color: 'var(--st-yard)' }}>
                <ClipboardList size={17} />
              </div>
              <div className="min-w-0 flex-1">
                <div className="font-bold text-[12.5px]" style={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{q.name}</div>
                <div className="text-[11px] mt-0.5 flex items-center gap-1.5 flex-wrap" style={{ color: 'var(--muted)' }}>
                  {queueTypeOf(q) === 'SELFDRIVE'
                    ? <span className="badge text-[9.5px] font-bold" style={{ background: 'rgba(124,58,237,0.12)', color: '#7c3aed' }}>Self drive</span>
                    : <span className="badge text-[9.5px] font-bold" style={{ background: 'rgba(22,163,74,0.1)', color: 'var(--st-yard)' }}>{queueTypeOf(q)}</span>}
                  {total === 0
                    ? <span style={{ color: '#d97706' }}>ยังไม่มีรถในคิว</span>
                    : <span><b style={{ color: 'var(--text)' }}>{done}/{total}</b> คัน · เหลือ <b style={{ color: total - done > 0 ? '#d97706' : '#16a34a' }}>{total - done}</b></span>}
                </div>
                {sdq && total > 0 && (
                  <div className="text-[11px] mt-1 flex items-center gap-3 flex-wrap font-semibold" data-sd-list-counts>
                    <span style={{ color: '#2563eb' }}>● กำลังขับ {sdCount('driving')}</span>
                    <span style={{ color: '#16a34a' }}>● จอดแล้ว {sdCount('parked')}</span>
                    {sdCount('left') > 0 && <span style={{ color: '#475569' }}>● ออกแล้ว {sdCount('left')}</span>}
                  </div>
                )}

              </div>
              {onExport && (
                <button title="Export Excel" onClick={e => { e.stopPropagation(); onExport(q) }}
                  className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0 transition active:scale-95"
                  style={{ background: 'rgba(147,51,234,0.1)', color: '#9333ea' }}>
                  <Download size={16} />
                </button>
              )}
              <div className="shrink-0 flex flex-col items-end gap-2">
                <ChevronLeft size={16} style={{ color: 'var(--muted)', transform: isOpen ? 'rotate(90deg)' : 'rotate(-90deg)', transition: 'transform .15s' }} />
                {/* 16/12 (admin): the run's pace — cars per hour, time per car, when it will be done */}
                {sdq && total > 0 && (
                  <button type="button" data-sd-summary-btn onClick={e => { e.stopPropagation(); setSummaryId(q.id) }}
                    className="px-3 py-1.5 rounded-lg text-[12px] font-bold flex items-center gap-1 active:scale-95 transition"
                    style={{ background: 'rgba(124,58,237,0.1)', color: '#7c3aed' }}>
                    <BarChart3 size={13} /> สรุป
                  </button>
                )}
              </div>
            </div>
            {/* outside the header: a click or key in the popup must not open / close the card */}
            {sdq && summaryId === q.id && (
              <SdRunSummary name={q.name} total={total} loading={!readDone.has(q.id) && q.items.some(i => i.done && !rowByVin.has(i.vin))} states={cars.map(c => c.sd).filter((x): x is SdListState => !!x)} onClose={() => setSummaryId(null)} />
            )}
            {isOpen && (cars.length > 0 ? (
              <div className="border-t hairline max-h-[60vh] overflow-y-auto divide-y" style={{ borderColor: 'var(--line)' }}>
                {cars.map(item => item.sd && item.sd.state !== 'wait' ? (
                  // on the road or already there: nothing for this phone to do with it — shown, not a button
                  <div key={item.vin} className="flex items-center gap-3 px-4 py-2.5 w-full" data-sd-list-row={item.sd.state}>
                    <div className="flex-1 min-w-0">
                      <div className="vin text-[12.5px] font-bold clip" style={{ color: item.sd.state === 'driving' ? undefined : 'var(--muted)' }}>{item.vin}</div>
                      <div className="text-[11px] mt-0.5" style={{ color: 'var(--muted)' }}>{item.model}</div>
                      <SdListTimes sd={item.sd} now={listNow} />
                    </div>
                    <div className="text-right shrink-0">
                      <SdListPill sd={item.sd} />
                    </div>
                  </div>
                ) : (
                  <button key={item.vin} onClick={() => onPick(item.vin)}
                    className="flex items-center gap-3 px-4 py-2.5 w-full text-left transition active:bg-chip">
                    <div className="flex-1 min-w-0">
                      <div className="vin text-[12.5px] font-bold clip">{item.vin}</div>
                      <div className="text-[11px] mt-0.5" style={{ color: 'var(--muted)' }}>{item.model}</div>
                    </div>
                    <div className="text-right shrink-0">
                      <div className="tabular text-[12px] font-bold">{item.location}</div>
                      {item.sd ? <SdListPill sd={item.sd} /> : <StagePill stage={item.stage} drivingBy={item.drivingBy} atStation="Parking" />}
                      {item.stage === 'checked' && <CheckedByLine by={item.checkedBy} at={item.checkedAt} />}
                    </div>
                  </button>
                ))}
              </div>
            ) : (
              <div className="px-4 py-3 border-t hairline text-[12px] font-semibold" style={{ color: total === 0 ? '#d97706' : '#16a34a' }}>
                {total === 0 ? 'ยังไม่มีรถในคิวนี้' : '✓ ส่งครบแล้ว'}
              </div>
            ))}
          </div>
        )
      })}
    </div>
  )
}

function DriverView() {
  const units = useSiteUnits()
  const trips = useTrips()
  const trackingRows = useSiteRows()
  const queues = useSiteQueues()
  const { loadFromIdb, updateCell } = useTracking()
  const { assign, confirmParked, resetParking, toast, currentUser, policies, groupModelsInRow, laneDepth, planMode, startTrip, endTrip, sites, currentSite, loadFromSupabase } =
    useYardPick('assign', 'confirmParked', 'resetParking', 'toast', 'currentUser', 'policies', 'groupModelsInRow', 'laneDepth', 'planMode', 'startTrip', 'endTrip', 'sites', 'currentSite', 'loadFromSupabase')
  const blocks = useBlocks()
  const { deliverToStation, returnToSlot, markAtWash, markAtLane, setDriving, selfDriveDelivered } = useOps()
  const { block: blockGate, modal: gateModal } = useNotGatedIn()
  useEffect(() => { loadFromIdb() }, [loadFromIdb])
  // ── resume a drive after the phone dropped the app (04/12): drivers lock the screen while driving, and
  // the page is gone when it comes back. The drive in progress is kept on the phone (lib/driveSession)
  // and this screen opens straight back on it — no re-scan.
  const [resume] = useState(() => loadDriveSession(Date.now(), currentUser, currentSite ?? null))
  const [vin, setVin] = useState<string | null>(resume?.vin ?? null)
  const [altIdx, setAltIdx] = useState(0)
  const [justParked, setJustParked] = useState<{ vin: string; sec: number } | null>(null)
  const [seqDone, setSeqDone] = useState<{ vin: string; label: string; sub: string } | null>(null)
  const driverName = currentUser // the logged-in employee IS the driver — no picker
  // active process drive (to a station or back to a slot) — runs on a PARKED car
  const [proc, setProc] = useState<{
    kind: 'to-station' | 'to-slot'; queueId: string; queueName: string
    fromLabel: string; destLabel: string; dest: { lat: number; lng: number } | null
    slot?: { block: string; row: number; slot: number }; prevStatus: string
  } | null>(resume?.proc ?? null)
  const [procDone, setProcDone] = useState<{ label: string; sub: string; accent: string } | null>(null)
  // ── free drive (01/12): เริ่มขับ → GPS + speed while driving → จอด → the driver types where the car
  // was parked (A01, M05 … — Block + column, same as Re-location) and the car takes the next free spot
  // in that column. For a car the plan has no slot for ("ไม่มีตำแหน่งว่างตามกฎ"), or one being moved.
  const [free, setFree] = useState<{ from: string; at: number; wasGateIn: boolean } | null>(resume?.free ?? null)
  const [parkAsk, setParkAsk] = useState(!!resume?.free && !!resume.parkAsk)
  // ── Self drive by queue (09/12): เริ่มขับ = Gate-out here, ถึงแล้ว → ยืนยันถึง = Gate-in at the other yard
  // and its WCL spot. Once started the car belongs to the destination, so this drive reads the car from
  // every yard's units (sdUnit), never from this yard's list.
  const [sd, setSd] = useState<SelfDriveTrip | null>(resume?.sd ?? null)
  const [sdArrive, setSdArrive] = useState(!!resume?.sd && !!resume.sdArrive)
  const [sdForm, setSdForm] = useState<SelfDriveForm>(() => blankSelfDrive(currentUser))
  const [sdMissing, setSdMissing] = useState(false)
  // readings out of range at the start (mileage over, soft tyre, low battery) — confirm before Gate-out
  // arrived and Gate-in done → the driver types where the car was parked at the destination
  const [sdPark, setSdPark] = useState<{ vin: string; destId: string; destName: string; blocks: Block[] } | null>(
    () => (resume?.sdPark ? { vin: resume.vin, ...resume.sdPark, blocks: useYard.getState().blocksBySite[resume.sdPark.destId] ?? [] } : null))
  const [sdBusy, setSdBusy] = useState(false)
  const [sdCancelAsk, setSdCancelAsk] = useState(false)
  // why the last เริ่มขับ / ยืนยันถึง did not go through — shown ON the step page (toasts sit under it)
  const [sdErr, setSdErr] = useState('')
  // the start pages put aside to reach the car's station task (a car held by a Self drive queue AND a station queue)
  const [sdMin, setSdMin] = useState(false)
  const sdShort = useShortScreen()
  const [sdDone, setSdDone] = useState<{ vin: string; destId: string; destName: string; colorHex?: string; spot?: { block: string; slot: number; row: number }; driven: number | null; used: number | null; gateFirst?: boolean; outAt?: number; inAt?: number; note?: string } | null>(null)
  const [sdParkSaving, setSdParkSaving] = useState(false)
  const sdUnit = useYard((st) => (vin ? st.units[vin] : undefined))
  const sdRow = useTracking((st) => (vin ? st.rows[vin] : undefined))
  // the car on the self-drive screens. This phone's own record of it is closed at Gate-out and (data kept
  // per yard) is not there after the app reopens — the sheet row is enough to show the car
  const sdCar = useMemo<Unit | undefined>(() => sdUnit ?? (vin && sdRow ? {
    vin, model: '', modelName: sdRow.cells['Model name'] || sdRow.cells['Model'] || '', color: sdRow.cells['Color'] || '—',
    status: 'EXPECTED', trailer: 0, damages: [], importedAt: 0,
  } as Unit : undefined), [sdUnit, sdRow, vin])
  // reopened in the middle of a self drive: the row now belongs to the destination — fetch it if it is not here
  useEffect(() => {
    if (!resume || !(resume.sd || resume.sdPark) || useTracking.getState().rows[resume.vin]) return
    fetchTrackingRowsByVins([resume.vin]).then((rs) => { if (rs.length) useTracking.getState().adoptCloudRows(rs.filter(r => !r.deletedAt)) }).catch(() => {})
  }, [resume])
  // the destination's layout for the location form (this phone holds only its own yard's)
  useEffect(() => {
    if (!sdPark || sdPark.blocks.length) return
    let dead = false
    fetchBlocks(sdPark.destId).then((b) => { if (!dead && b.length) setSdPark((p) => (p ? { ...p, blocks: b } : p)) }).catch(() => {})
    return () => { dead = true }
  }, [sdPark])

  // the trip that was just recorded (latest for the parked vin)
  const lastTrip = useMemo(() => {
    if (!justParked) return null
    for (let i = trips.length - 1; i >= 0; i--) if (trips[i].vin === justParked.vin) return trips[i]
    return null
  }, [trips, justParked])

  const siteUnit = vin ? units.find(u => u.vin === vin) ?? null : null
  const rawUnit = useYard(s => (vin ? s.units[vin] : undefined))
  // a VIN this yard has no record of on the phone: ask the cloud once, and remember that it has answered
  const [unitAsked, setUnitAsked] = useState<string | null>(null)
  useEffect(() => {
    if (!vin || siteUnit) return
    let live = true
    void refreshUnitFocus(vin).finally(() => { if (live) setUnitAsked(vin) })
    return () => { live = false }
  }, [vin, !!siteUnit]) // eslint-disable-line react-hooks/exhaustive-deps
  // A Self drive car this yard knows only from its sheet row: no yard record on this phone or in the cloud
  // (a car filed into the sheet without a gate scan), or a record filed under another yard (the destination's
  // announcement). The Self drive start works on the sheet row alone (selfDriveStartCheck / selfDriveGateOut),
  // so the car stands in from its row — the driver used to type the VIN and see nothing at all.
  // Only once the cloud has answered (the real record may just be late), only for a destination this phone
  // knows, and never for a car a delivery run holds: the stand-in is for the Self drive card alone.
  const sdStandIn = useMemo((): Unit | null => {
    if (siteUnit || !vin || !currentSite || unitAsked !== vin) return null
    const row = trackingRows.find(r => r.vin === vin) // this yard's rows only (useSiteRows)
    if (!row || findSeqItem(vin, queues)) return null
    const hit = selfDriveOffer(vin, queues, row)
    const dest = hit ? selfDriveDest(hit.queue) : undefined
    if (!hit || !dest || dest === currentSite || !sites.some(x => x.id === dest)) return null
    const c = row.cells
    const name = c['Model name'] || rawUnit?.modelName || c['Model'] || ''
    const color = c['Color'] || rawUnit?.color || ''
    return {
      vin, model: matchModel(name).id, modelName: name, color, colorHex: rawUnit?.colorHex ?? paintHex(color),
      trailer: rawUnit?.trailer ?? 0, status: 'PARKED', damages: rawUnit?.damages ?? [], site: currentSite,
      importedAt: rawUnit?.importedAt ?? 0,
    }
  }, [siteUnit, vin, currentSite, trackingRows, queues, rawUnit, unitAsked, sites])
  const unit = siteUnit ?? sdStandIn
  useEffect(() => setAltIdx(0), [vin])
  // a new car on the start card starts a clean form (not while a self drive is on the road)
  useEffect(() => { if (!sd) { setSdForm(blankSelfDrive(currentUser)); setSdMissing(false) } setSdErr(''); setSdMin(false) }, [vin, currentUser]) // eslint-disable-line react-hooks/exhaustive-deps

  // keep the drive in progress on the phone; forget it the moment it ends (parked / cancelled)
  const driveAt = useRef(resume?.at ?? 0)
  const unitStatus = unit?.status
  useEffect(() => {
    // a self drive that has arrived and is parked (or handed to the gate) is over — nothing to come back to
    if (sdDone) { driveAt.current = 0; saveDriveSession(null); return }
    // a self drive's car has left this yard's list on purpose — keep saving it, through the location form too
    const sdLive = !!sd || !!sdPark
    if (vin && !unit && !sdLive) return // the car is still loading after a reload — keep what was saved
    const driving = !!vin && (!!free || !!proc || sdLive || unitStatus === 'ASSIGNED')
    if (!driving) { driveAt.current = 0; saveDriveSession(null); return }
    if (!driveAt.current) driveAt.current = sd?.at ?? free?.at ?? Date.now()
    saveDriveSession({ vin: vin!, user: currentUser, site: currentSite ?? null, at: driveAt.current, free, parkAsk, proc, sd, sdArrive,
      sdPark: sdPark ? { destId: sdPark.destId, destName: sdPark.destName } : null })
  }, [vin, unit, unitStatus, free, proc, sd, sdArrive, sdPark, sdDone, parkAsk, currentUser, currentSite])
  // resumed a car this phone can no longer find (deleted / moved to another yard meanwhile) → drop the
  // drive after a short wait instead of leaving a driving screen armed for whatever is scanned next
  useEffect(() => {
    // never while a self drive is live (also one started later in this same screen): its car is not in this
    // yard's list by design, and dropping it would take the arrival away from the driver
    if (!resume || unit || sd || sdPark || sdDone) return
    const t = setTimeout(() => {
      setFree(null); setProc(null); setParkAsk(false); setSd(null); setSdArrive(false); setVin(v => (v === resume.vin ? null : v)); saveDriveSession(null)
    }, 12_000)
    return () => clearTimeout(t)
  }, [resume, unit, sd, sdPark, sdDone])
  // resumed, but the open trip did not survive on this phone → open one again so GPS keeps recording
  const resumeChecked = useRef(false)
  useEffect(() => {
    const car = resume?.sd ? sdCar : unit
    if (resumeChecked.current || !resume || !car) return
    resumeChecked.current = true
    const label = resume.sd ? { from: resume.sd.fromLabel, to: resume.sd.destName } : resume.free ? { from: resume.free.from, to: 'ตำแหน่งที่จอดจริง' } : resume.proc ? { from: resume.proc.fromLabel, to: resume.proc.destLabel } : null
    if (!label) return
    if (!useYard.getState().trips.some(t => t.vin === car.vin && !t.endedAt)) startTrip(car.vin, driverName, label.from, label.to)
    toast('ok', 'กลับมาที่การขับรถคันเดิม')
  }, [resume, unit, sdCar, startTrip, driverName, toast])

  // delivery-sequence step (Grouping to Dealer): scan #1 → Wash for sale, scan
  // #2 → the loading lane (laneLoad). Takes priority over the normal parking flow.
  const seqHit = useMemo(() => findSeqItem(vin, queues), [vin, queues])
  const doSeqWash = () => {
    if (!seqHit || !vin) return
    markAtWash(seqHit.queue.id, vin, driverName)
    updateCell(vin, 'Car Status', 'Wash for sale')
    setSeqDone({ vin, label: 'Wash for sale', sub: `${seqHit.item.dest || seqHit.queue.name} · สแกนอีกครั้งเพื่อส่งเข้า preload ${seqHit.item.laneLoad || ''}` })
    setVin(null)
  }
  const doSeqLane = () => {
    if (!seqHit || !vin) return
    const lane = seqHit.item.laneLoad || 'Loading lane'
    markAtLane(seqHit.queue.id, vin, driverName)
    updateCell(vin, 'Car Status', lane)
    setSeqDone({ vin, label: lane, sub: `ส่งถึง preload ${lane} แล้ว · รอ Gate-out` })
    setVin(null)
  }

  // ── delivery-sequence queues visible to the driver (browse + progress) ──
  // รันที่ถูกเก็บเข้าคลังแล้วต้องหายไปจากกระดานทุกหน้า ไม่ใช่แค่หน้า Operation
  const seqClosed = useOps(s => s.closed)
  const seqQueues = useMemo(() => queues.filter(q => isSequenceQueue(q) && !isEmptyQueue(q) && !isQueueComplete(q) && !seqClosed[q.id]), [queues, seqClosed])
  // the driver moves cars for EVERY station, so they see all work queues
  // (PDI / PM / FINAL CHECK / งานพิเศษ) — unlike the stations, which are
  // strictly scoped to their own type.
  const allWorkQueues = useMemo(
    // finished station work (every car done or checked) leaves the driver's
    // browser too — a "เหลือ 0" queue only blocked the screen
    // a Self drive queue stays while a car is still to be driven — also one whose drive was cancelled (the
    // departure reconciler has ticked it, but the car is back in this yard)
    () => {
      // one vin → row index, built only when a ticked Self drive car has to be looked up (old queues pile up)
      let byVin: Map<string, TrackRow> | null = null
      const rowOf = (vin: string) => (byVin ??= new Map(trackingRows.map(r => [r.vin, r]))).get(vin)
      return queues.filter(q => !isSequenceQueue(q) && !isPreGateInQueue(q) && !isEmptyQueue(q) && (isSelfDriveQueue(q)
        // …and while a car of it is on the road, or left / arrived within the last 12 h (16/12: the driven cars stay
        // on the list with who drove them, so the queue does not vanish the moment the last car leaves)
        ? q.items.some(i => !i.done || sdDriving(i) || Date.now() - Math.max(i.deliveredAt ?? 0, i.doneAt ?? 0) < SD_LIST_KEEP_MS || selfDriveToDrive(q, i, rowOf(i.vin)))
        : !isQueueComplete(q) && !isStationWorkComplete(q)))
    },
    [queues, trackingRows],
  )

  // the car's current station task (PDI / PM / Wash …), if any — Pre Gate-in
  // queues are NOT stations: matching them offered "ส่งเข้าสถานี · (Rayong·…)"
  // and wrote a bogus "PARKING (…)" Car Status
  // (a stand-in has no yard record to park or send to a station — it gets the Self drive card only)
  const activeProc = useMemo(() => (unit && !sdStandIn ? activeProcess(unit.vin, queues.filter(q => !isPreGateInQueue(q) && !isSelfDriveQueue(q))) : null), [unit, sdStandIn, queues])
  // this car's Self drive job, if a Self drive queue of this yard holds it and it has not left yet
  const sdHit = useMemo(() => {
    if (!unit) return null
    // an un-ticked car that has not started — or a ticked one (the departure reconciler ticks a car the
    // moment it leaves) whose drive the admin cancelled by putting the car back in this yard
    const row = trackingRows.find(r => r.vin === unit.vin)
    // (held by several Self drive queues: the one it was added to last — store/useOps selfDriveOffer)
    const hit = selfDriveOffer(unit.vin, queues, row)
    const dest = hit ? sites.find(x => x.id === selfDriveDest(hit.queue)) : undefined
    return hit && dest && dest.id !== currentSite ? { ...hit, dest } : null
  }, [unit, queues, sites, currentSite, trackingRows])
  const procStage = activeProc ? stageOf(activeProc.item) : null
  const originName = sites.find(x => x.id === currentSite)?.name ?? ''
  // the Self drive start pages are up (not while a planned-slot drive of the same car is on screen)
  const sdStart = !!unit && !!sdHit && !findSeqItem(vin, queues) && unit.status !== 'ASSIGNED' && !sdMin
  // a slot proposal is needed both for the gate-in first-park AND for returning a checked car
  // a gate-in car no longer gets a planned slot (01/12: the driver parks, then types the spot) — only a car
  // coming back from a station does
  const needsSlot = !!unit && unit.status === 'PARKED' && procStage === 'checked'
  // Resolve the model the parking policy is keyed by. ALWAYS run it through
  // matchModel (the same way the Rules page keys each policy) — trusting the
  // stored unit.model is unreliable: it can be empty (placeholder unit) OR a
  // non-canonical value ("BYD ATTO 2" instead of the id "ATTO2"), which makes
  // getPolicy fall back to "any block" and offer disallowed blocks.
  const unitForSlot = useMemo(() => {
    if (!unit) return null
    const cells = trackingRows.find(r => r.vin === unit.vin)?.cells
    const nm = unit.modelName || cells?.['Model name'] || cells?.['Model'] || unit.model || ''
    const model = matchModel(nm).id
    return model === unit.model ? unit : { ...unit, model }
  }, [unit, trackingRows])
  const cands = useMemo(
    () => (needsSlot && unitForSlot ? candidates(unitForSlot, blocks, policies, units, groupModelsInRow, laneDepth) : []),
    [needsSlot, unitForSlot, blocks, policies, units, groupModelsInRow, laneDepth],
  )
  const proposal = cands[Math.min(altIdx, Math.max(0, cands.length - 1))] ?? null

  const onScanRef = useRef<(v: string) => void>(() => {})
  const scanNotFound = useCloudNotFound(onScanRef)
  const onScan = (v: string) => {
    const res = resolveForUnit(v, units, trackingRows)
    if (res.type === 'ambiguous') { toast('err', `พบ ${res.count} คัน — พิมพ์ให้ยาวขึ้น`); return }
    if (res.type === 'none') { scanNotFound(v); return }
    if (res.type === 'notGated') { blockGate(res.vin, res.model); return }
    if (res.type === 'okPending') { toast('ok', 'กำลังโหลดข้อมูลรถ…'); fetchUnitFallback(res.vin) } // unit not synced yet
    setVin(res.vin)
  }
  onScanRef.current = onScan
  const doPark = () => {
    if (!unit) return
    const since = unit.drivingStartedAt
    const elapsed = since ? Math.floor((Date.now() - since) / 1000) : 0
    endTrip(unit.vin)
    confirmParked(unit.vin)
    // parked in a lane ⇒ the car is now In Yard. The physical slot shows in the
    // Location column (derived from block/slot/row) — Car Status must stay a
    // lifecycle status, not the slot code.
    updateCell(unit.vin, 'Car Status', 'In Yard')
    setJustParked({ vin: unit.vin, sec: elapsed })
    toast('ok', `จอดสำเร็จ · ${unit.vin}`)
  }
  const finishPark = () => { setJustParked(null); setVin(null) }
  const cancelDrive = () => {
    if (!unit) return
    endTrip(unit.vin)
    resetParking(unit.vin)
  }

  // ── process drive (PARKED car → station, or station → new slot) ──
  const startProc = (kind: 'to-station' | 'to-slot', slot?: { block: string; row: number; slot: number }) => {
    if (!unit || !activeProc) return
    // only a real lifecycle status is worth restoring on cancel — a legacy
    // "PARKING PM · PM20" would just be written straight back
    const cur = trackingRows.find(r => r.vin === unit.vin)?.cells['Car Status'] ?? ''
    const prevStatus = CAR_STATUS_META[cur] ? cur : YARD_STATUS
    const fromLabel = kind === 'to-station' ? slotLabelOf(unit) : activeProc.queue.name
    const destLabel = kind === 'to-station' ? activeProc.queue.name : `${blockCode(slot!.block)}${slot!.slot}.${slot!.row}`
    const dest = kind === 'to-slot' && slot ? slotToLatLng(slot.block, slot.row, slot.slot) : null
    updateCell(unit.vin, 'Car Status', MOVING_STATUS)
    startTrip(unit.vin, driverName, fromLabel, destLabel)
    // publish the driver on the queue item so every other phone can see who has
    // this car right now (cleared the moment it arrives)
    setDriving(activeProc.queue.id, unit.vin, driverName)
    setProc({ kind, queueId: activeProc.queue.id, queueName: activeProc.queue.name, fromLabel, destLabel, dest, slot, prevStatus })
  }
  const arriveProc = () => {
    if (!unit || !proc) return
    endTrip(unit.vin)
    // the car never leaves the yard on a station run — Car Status goes back to
    // In Yard either way; the station work itself lands on the Overview
    if (proc.kind === 'to-station') {
      deliverToStation(proc.queueId, unit.vin, proc.fromLabel, driverName)
      updateCell(unit.vin, 'Car Status', YARD_STATUS)
      setProcDone({ label: stationParkLabel(proc.queueName), sub: `ส่งเข้าสถานี ${proc.queueName} แล้ว · รอตรวจ`, accent: '#0ea5e9' })
    } else {
      if (proc.slot) {
        const from = unit.block && unit.row && unit.slot ? yardLocFull(unit) : ''
        const at = Date.now(), slot = proc.slot, vinNow = unit.vin
        // ประวัติลงหลังคลาวด์ตอบ และ confirmParked เฉพาะเมื่อ assign รับคำสั่งแล้ว (ช่องชน = ไม่มีอะไรถูกวาง ห้ามประกาศจอดที่ตำแหน่งเดิม)
        // — ทั้งสองเขียนผ่านคิวเขียนตำแหน่งเดียวกัน ลำดับ ASSIGNED → PARKED ถูกต้องเสมอ
        const placed = assign(vinNow, slot, driverName, planMode, () => {
          useTracking.getState().appendHistory(vinNow, {
            at, by: driverName, field: 'Location', src: 'scan',
            from, to: yardLocFull({ block: slot.block, slot: slot.slot, row: slot.row }),
          })
        })
        if (placed) confirmParked(vinNow)
      }
      returnToSlot(proc.queueId, unit.vin, driverName)
      updateCell(unit.vin, 'Car Status', YARD_STATUS)
      setProcDone({ label: proc.destLabel, sub: `${proc.queueName} เสร็จ · จอดที่ ${proc.destLabel}`, accent: 'var(--st-yard)' })
    }
    setProc(null)
  }
  const cancelProc = () => {
    if (unit && proc) {
      endTrip(unit.vin)
      updateCell(unit.vin, 'Car Status', proc.prevStatus)
      setDriving(proc.queueId, unit.vin, undefined) // nobody is driving it now
    }
    setProc(null)
  }
  const finishProc = () => { setProcDone(null); setVin(null) }

  const startFree = () => {
    if (!unit) return
    // the trip reads "Preload → M02" / "M02 → A08" in the car popup's Driver tab
    const from = unit.status === 'GATE_IN' || !unit.block ? 'Preload' : laneCodeOf(unit)
    startTrip(unit.vin, driverName, from, 'ตำแหน่งที่จอดจริง')
    setFree({ from, at: Date.now(), wasGateIn: unit.status === 'GATE_IN' })
    setParkAsk(false)
  }
  const cancelFree = () => {
    if (unit) endTrip(unit.vin)
    setFree(null); setParkAsk(false)
  }
  // ── Self drive: เริ่มขับ = Gate-out here (one row write, the same as the gate's yard transfer) ──
  const sdFail = (msg: string) => { setSdErr(msg); toast('err', msg) }
  // the car on screen right now — an answer that comes back after the driver left the car is dropped
  const vinNowRef = useRef(vin)
  vinNowRef.current = vin
  const startSelfDrive = async () => {
    if (!unit || !sdHit || sdBusy || !currentSite) return
    setSdErr('')
    // 15/12 (admin): scan → เริ่มขับ. No dashboard photo and no readings at the start any more (they were
    // required since 09/12) — the car keeps the readings it already has
    setSdBusy(true)
    const chk = await selfDriveStartCheck(unit.vin, currentSite)
    if (!chk.ok) { setSdBusy(false); sdFail(chk.why); return }
    // the check took a while and the driver has left this car meanwhile: nothing is written for it
    if (vinNowRef.current !== unit.vin) { setSdBusy(false); return }
    const fromLabel = sites.find(x => x.id === currentSite)?.name ?? ''
    const outAt = Date.now()
    const ok = selfDriveGateOut({ vin: unit.vin, originId: currentSite, destId: sdHit.dest.id, driver: driverName, form: { photo: '', km: '', soc: '', tire: {} }, lastLocation: yardLocCode(unit) || undefined, at: outAt })
    setSdBusy(false)
    if (!ok) { sdFail('Gate-out ไม่สำเร็จ — ยังไม่ได้ย้ายรถ ลองใหม่หรือแจ้งแอดมิน'); return }
    setDriving(sdHit.queue.id, unit.vin, driverName)
    startTrip(unit.vin, driverName, fromLabel, sdHit.dest.name)
    setSd({ queueId: sdHit.queue.id, destId: sdHit.dest.id, destName: sdHit.dest.name, fromLabel, at: outAt, outAt })
    setSdForm(blankSelfDrive(driverName)); setSdMissing(false); setSdArrive(false)
    toast('ok', `Gate-out แล้ว · ขับไป ${sdHit.dest.name}`)
  }
  // ── ถึงแล้ว = the drive is over (15/12, admin: "กดถึงแล้ว จบงานเลย … สถานะรถเมื่อถึงแล้วเป็น Pre Gate-in") ──
  // no arrival photo, readings, spot or done page: the car stays Pre Gate-in at the destination, whose
  // gate receives it and relocates it. The driver is back on the Driver home for the next car.
  const arriveSelfDrive = async () => {
    if (!sd || !vin || sdBusy) return
    setSdErr('')
    setSdBusy(true)
    const res = await selfDriveArrived({ vin, destId: sd.destId, driver: driverName, outAt: sd.outAt })
    setSdBusy(false)
    if (!res.ok) { sdFail(res.why ?? 'บันทึกไม่สำเร็จ'); return }
    selfDriveDelivered(vin, sd.destId, sd.outAt, driverName)
    endTrip(vin, sd.destName)
    toast('ok', `ถึง ${sd.destName} แล้ว · จบงาน รถรอ Gate-in ที่ปลายทาง`)
    setSd(null); setSdArrive(false); setSdForm(blankSelfDrive(driverName)); setVin(null)
  }
  /** the drive is over: the done screen, with what the car's own record says it drove and used */
  const finishSelfDrive = (v: string, dest: { destId: string; destName: string }, spot: { block: string; slot: number; row: number } | undefined, gateFirst = false, note?: string) => {
    const d = selfDriveOf(useTracking.getState().rows[v]?.cells)
    setSdDone({ vin: v, ...dest, colorHex: sdCar?.colorHex, spot, driven: d?.driven ?? null, used: d?.socUsed ?? null, gateFirst, outAt: d?.outAt, inAt: d?.inAt, note })
    setSdErr('')
    setSd(null); setSdArrive(false); setSdPark(null)
  }
  /** the spot the driver typed at the destination — same rules as a free drive's park, at THAT yard's lanes */
  const destUnits = useMemo(() => (sdPark ? Object.values(useYard.getState().units).filter(u => u.site === sdPark.destId) : []), [sdPark, sdUnit]) // eslint-disable-line react-hooks/exhaustive-deps
  const saveSdPark = async (want: { block: string; row: number; slot: number }) => {
    if (!sdPark || sdParkSaving) return
    const vinNow = sdPark.vin
    const code = `${blockCode(want.block)}${String(want.slot).padStart(2, '0')}`
    setSdParkSaving(true); setSdErr('')
    // the destination's record of the car and the cars in that lane are read from the cloud, and the spot is
    // written straight to it (lib/yardMove) — this phone does not hold or follow the destination's yard
    const res = await placeAtDestination({
      vin: vinNow, destId: sdPark.destId, driver: driverName, lane: { block: want.block, slot: want.slot },
      depth: sdPark.blocks.find(b => blockTag(b) === want.block)?.rows,
      pick: (laneUnits) => {
        const t = freeParkTarget(code, laneUnits, sdPark.blocks, vinNow)
        return t && t.ok ? { ok: true, spot: { block: t.block, slot: t.slot, row: t.row } } : { ok: false, why: t && !t.ok ? t.why : 'แถวนี้ใช้ไม่ได้' }
      },
    })
    setSdParkSaving(false)
    if (!res.ok) { sdFail(res.why); return }
    const slot = res.spot
    // (the park page and the done page cover the toasts — the warning rides to the done page)
    const fullNote = res.full ? `แถว ${laneCodeOf(slot)} มีรถจอดซ้ำช่องกัน และแถวเต็ม — แจ้งแอดมินแก้ตำแหน่ง` : undefined
    if (fullNote) toast('err', fullNote)
    if (res.kept) toast('info', `ที่ ${sdPark.destName} จัดที่ให้รถคันนี้แล้ว: ${laneCodeOf(slot)} คันที่ ${slot.row}`)
    else {
      if (slot.row !== want.row) toast('info', `แถว ${laneCodeOf(slot)} มีรถจอดอยู่แล้ว — บันทึกเป็นคันที่ ${slot.row}`)
      useTracking.getState().appendHistory(vinNow, { at: Date.now(), by: driverName, field: 'Location', src: 'scan', from: '', to: yardLocFull(slot) })
    }
    endTrip(vinNow, `${sdPark.destName} · ${laneCodeOf(slot)}`)
    finishSelfDrive(vinNow, { destId: sdPark.destId, destName: sdPark.destName }, slot, false, fullNote)
  }
  const skipSdPark = () => {
    if (!sdPark) return
    endTrip(sdPark.vin, 'รอจัดที่')
    finishSelfDrive(sdPark.vin, { destId: sdPark.destId, destName: sdPark.destName }, undefined)
  }
  const [parkSaving, setParkSaving] = useState(false)
  const saveFreePark = async (want: { block: string; row: number; slot: number }) => {
    if (!unit || !free || parkSaving) return
    const vinNow = unit.vin
    // ── no two cars on one spot (02/12 M1004): the spot is handed out from the CLOUD's view of the lane,
    // not this phone's — another driver may have parked in that lane a moment ago on another phone.
    // Can't read the lane (bad wifi) = don't guess, ask to save again.
    setParkSaving(true)
    let lane: Unit[]
    try { lane = await laneFromCloudStrict(units, currentSite ?? null, want.block, want.slot) }
    catch { setParkSaving(false); toast('err', 'อ่านแถวจากระบบไม่ได้ (สัญญาณไม่ดี) — กดบันทึกอีกครั้ง'); return }
    setParkSaving(false)
    const fresh = freeParkTarget(`${blockCode(want.block)}${String(want.slot).padStart(2, '0')}`, lane, blocks, vinNow)
    if (!fresh || !fresh.ok) { toast('err', fresh && !fresh.ok ? fresh.why : 'แถวนี้ใช้ไม่ได้'); return }
    const slot = { block: fresh.block, row: fresh.row, slot: fresh.slot }
    if (slot.row !== want.row) toast('info', `แถว ${laneCodeOf(slot)} มีคนจอดเพิ่มก่อนหน้า — บันทึกเป็นคันที่ ${slot.row}`)
    const from = unit.block && unit.row && unit.slot ? yardLocFull(unit) : ''
    const to = yardLocFull(slot)
    const at = Date.now()
    const depth = blocks.find((b) => blockTag(b) === slot.block)?.rows ?? 8
    // same write path as an AUTO-plan park: assign refuses a slot another car already holds (and says so);
    // the Location line is logged only once the cloud has answered
    const placed = assign(vinNow, slot, driverName, planMode, (status) => {
      useTracking.getState().appendHistory(vinNow, { at, by: driverName, field: 'Location', src: 'scan', from, to })
      // two phones saving into the same lane in the same second can still pick the same spot — check the
      // lane once more after this write landed: whoever was recorded first keeps it, the later car moves on
      if (status === 'ok') setTimeout(() => { void settleSameSpot(vinNow, depth) }, 1500)
    })
    if (!placed) return
    endTrip(vinNow, laneCodeOf(slot)) // the drive's real destination, known only now
    confirmParked(vinNow)
    // a car just through the gate is now In Yard; a car moved inside the yard keeps its status
    if (free.wasGateIn) updateCell(vinNow, 'Car Status', 'In Yard')
    setJustParked({ vin: vinNow, sec: Math.floor((Date.now() - free.at) / 1000) })
    setFree(null); setParkAsk(false)
    toast('ok', `จอดสำเร็จ · ${vinNow.slice(-6)} → ${laneCodeOf(slot)} คันที่ ${slot.row}`)
  }

  /** after a park: if another car holds the same spot and was recorded first, move this car to the lane's
   *  first free spot (compare-and-set, so a car somebody moved meanwhile is never dragged back) */
  const settleSameSpot = async (vinNow: string, depth: number) => {
    const me = useYard.getState().units[vinNow]
    if (!me?.block || !me.row || !me.slot) return
    let lane: Unit[]
    try { lane = await laneFromCloudStrict(Object.values(useYard.getState().units), me.site ?? currentSite ?? null, me.block, me.slot) } catch { return }
    const move = laterCarMove(lane, me, depth)
    if (move === null) return
    if (move === 'full') { toast('err', `แถว ${laneCodeOf(me)} มีรถจอดซ้ำช่องกัน และแถวเต็ม — แจ้งแอดมินแก้ตำแหน่ง`); return }
    const next: Unit = { ...me, row: move }
    const res = await updatePlacementIfUnchanged({ vin: vinNow, from: { block: me.block, row: me.row, slot: me.slot } }, next)
    if (!res.applied) return // the car was moved by someone else meanwhile — leave it
    useYard.setState((st) => ({ units: { ...st.units, [vinNow]: { ...(st.units[vinNow] ?? me), row: move } } }))
    useTracking.getState().appendHistory(vinNow, { at: Date.now(), by: driverName, field: 'Location', src: 'scan',
      from: yardLocFull(me), to: yardLocFull(next) })
    toast('info', `${laneCodeOf(me)} คันที่ ${me.row} มีรถคันอื่นบันทึกก่อน — ย้ายเป็นคันที่ ${move}`)
  }

  // summary after park
  if (justParked && unit) {
    const m = Math.floor(justParked.sec / 60)
    const s = String(justParked.sec % 60).padStart(2, '0')
    const color = unit.colorHex ?? '#cfd6dd'
    const path = lastTrip?.path ?? []
    const dist = lastTrip?.distanceM ?? 0
    const pts = path.length
    const maxSpeed = pts ? Math.max(0, ...path.map(p => p.speed ?? 0)) : 0
    const avgSpeed = justParked.sec > 0 ? Math.round((dist / justParked.sec) * 3.6) : 0
    const lastPt = path[pts - 1]
    return (
      <div className="fade-up space-y-3.5 pb-6">
        {/* hero — car .png + success badge */}
        <div className="flex flex-col items-center text-center pt-1">
          <div className="relative">
            <CarTopView color={color} width={118} />
            <div className="absolute bottom-1 right-0 w-9 h-9 rounded-full flex items-center justify-center pop"
              style={{ background: '#16a34a', border: '3px solid var(--app-bg)' }}>
              <CheckCircle2 size={18} color="#fff" />
            </div>
          </div>
          <div className="display text-[26px] font-bold mt-1.5">จอดสำเร็จ!</div>
          <div className="vin text-[12.5px] mt-0.5" style={{ color: 'var(--muted)' }}>{unit.vin}</div>
        </div>

        {/* parked slot */}
        <div className="panel p-4 text-center">
          <div className="text-[10.5px] font-bold uppercase tracking-wider" style={{ color: 'var(--muted)' }}>ตำแหน่งจอด</div>
          <div className="display text-[36px] font-black leading-none mt-1" style={{ color: 'var(--brand)' }}>
            {laneCodeOf(unit)}
          </div>
          <div className="text-[12px] mt-1.5" style={{ color: 'var(--muted)' }} data-park-done>Block {blockCode(unit.block ?? '')} · ช่อง {unit.slot} · คันที่ {unit.row}</div>
        </div>

        {/* driving summary */}
        <div className="panel overflow-hidden">
          <div className="px-4 py-2.5 border-b hairline flex items-center gap-2">
            <Gauge size={15} style={{ color: 'var(--st-yard)' }} />
            <span className="font-semibold text-[13.5px]">สรุปการขับขี่</span>
            <span className="ml-auto text-[11px] flex items-center gap-1" style={{ color: 'var(--muted)' }}>
              <Navigation size={11} /> {lastTrip?.from || 'Gate'} → {laneCodeOf(unit)}
            </span>
          </div>
          <div className="grid grid-cols-4 divide-x" style={{ borderColor: 'var(--line)' }}>
            {[
              { ic: <Clock size={14} />, label: 'เวลา', val: `${m}:${s}` },
              { ic: <Route size={14} />, label: 'ระยะทาง', val: dist >= 1000 ? `${(dist / 1000).toFixed(2)}กม.` : `${dist} ม.` },
              { ic: <Gauge size={14} />, label: 'เฉลี่ย', val: `${avgSpeed}`, unit: 'km/h' },
              { ic: <Zap size={14} />, label: 'สูงสุด', val: `${maxSpeed}`, unit: 'km/h' },
            ].map(x => (
              <div key={x.label} className="py-3 px-1 text-center">
                <div className="flex items-center justify-center gap-1 text-[10px] font-semibold mb-1" style={{ color: 'var(--muted)' }}>
                  {x.ic}{x.label}
                </div>
                <div className="text-[17px] font-bold tabular leading-none" style={{ color: 'var(--text)' }}>{x.val}</div>
                {x.unit && <div className="text-[9px] mt-0.5" style={{ color: 'var(--faint)' }}>{x.unit}</div>}
              </div>
            ))}
          </div>

          {/* GPS path map */}
          {path.length > 1 && lastPt && (
            <div className="p-2 pt-0">
              <div className="relative">
                <LiveTrackingMap
                  markers={[{ vin: unit.vin, lat: lastPt.lat, lng: lastPt.lng, color: 'var(--brand)', label: `${blockCode(unit.block ?? '')}${unit.slot}.${unit.row}` }]}
                  path={path} focusVin={unit.vin} height={140} compact
                />
                <div className="absolute top-2.5 left-2.5 px-2 py-1 rounded-md text-[10px] font-bold flex items-center gap-1 z-[500]"
                  style={{ background: 'rgba(6,10,20,0.7)', color: '#fff', backdropFilter: 'blur(4px)' }}>
                  <Route size={11} /> เส้นทางที่ขับ · {pts} จุด GPS
                </div>
              </div>
            </div>
          )}
        </div>

        {/* driver + model + accuracy */}
        <div className="panel p-4 space-y-2.5 text-[13px]">
          <div className="flex items-center justify-between">
            <span style={{ color: 'var(--muted)' }}>คนขับ</span>
            <span className="font-semibold flex items-center gap-1.5">
              <span className="w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold text-white" style={{ background: 'var(--st-yard)' }}>{driverName.slice(0, 1)}</span>
              {driverName}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span style={{ color: 'var(--muted)' }}>รุ่น / สี</span>
            <span className="font-semibold">{unit.modelName} · {unit.color}</span>
          </div>
          {lastPt && (
            <div className="flex items-center justify-between">
              <span style={{ color: 'var(--muted)' }}>พิกัดล่าสุด</span>
              <span className="font-semibold vin text-[12px] flex items-center gap-1">
                <Crosshair size={12} style={{ color: 'var(--brand)' }} />
                {lastPt.lat.toFixed(5)}, {lastPt.lng.toFixed(5)}
              </span>
            </div>
          )}
        </div>

        <button onClick={finishPark}
          className="w-full h-14 rounded-2xl text-[15px] font-bold flex items-center justify-center gap-2 transition-all active:scale-95"
          style={{ background: 'var(--st-yard)', color: '#fff', boxShadow: '0 8px 24px -6px rgba(22,163,74,0.5)' }}>
          <CheckCircle2 size={20} /> เสร็จสิ้น · ขับคันต่อไป
        </button>
      </div>
    )
  }

  // process-move success (delivered to station / parked back at a slot)
  if (procDone && unit) {
    return (
      <div className="fade-up space-y-4 pb-6 text-center pt-2">
        <div className="relative inline-block">
          <CarTopView color={unit.colorHex ?? '#cfd6dd'} width={112} />
          <div className="absolute bottom-1 right-0 w-9 h-9 rounded-full flex items-center justify-center pop"
            style={{ background: procDone.accent, border: '3px solid var(--app-bg)' }}>
            <CheckCircle2 size={18} color="#fff" />
          </div>
        </div>
        <div>
          <div className="display text-[24px] font-bold">สำเร็จ!</div>
          <div className="vin text-[12.5px] mt-0.5" style={{ color: 'var(--muted)' }}>{unit.vin}</div>
        </div>
        <div className="panel p-5">
          <div className="text-[10.5px] font-bold uppercase tracking-wider" style={{ color: 'var(--muted)' }}>Car Status</div>
          <div className="display text-[30px] font-black leading-none mt-1" style={{ color: procDone.accent }}>{procDone.label}</div>
          <div className="text-[12px] mt-2" style={{ color: 'var(--muted)' }}>{procDone.sub}</div>
        </div>
        <button onClick={finishProc}
          className="w-full h-14 rounded-2xl text-[15px] font-bold flex items-center justify-center gap-2 transition-all active:scale-95"
          style={{ background: 'var(--st-yard)', color: '#fff', boxShadow: '0 8px 24px -6px rgba(22,163,74,0.5)' }}>
          <CheckCircle2 size={20} /> เสร็จสิ้น · ขับคันต่อไป
        </button>
      </div>
    )
  }

  // Self drive: Gate-in done at the destination → where was it parked? (the destination's lanes)
  if (sdPark && sdCar) {
    return (
      <SdStepPage tag="park" title="ตำแหน่งที่จอด" from={originName} to={sdPark.destName} car={sdCar}>
        <div className="space-y-3" data-sd-park>
          <div className="panel px-4 py-2.5 text-[13px] font-semibold flex items-center gap-2" style={{ color: 'var(--st-yard)' }}>
            <CheckCircle2 size={16} className="shrink-0" /> Gate-in {sdPark.destName} แล้ว · ใส่ตำแหน่งที่จอดของ {sdPark.destName}
          </div>
          {sdErr && (
            <div className="rounded-xl px-3 py-2 text-[13px] font-semibold" data-sd-error style={{ background: '#fef2f2', color: '#b91c1c', border: '1px solid rgba(220,38,38,0.3)' }}>{sdErr}</div>
          )}
          {sdPark.blocks.length ? (
            <ParkLocationForm unit={sdCar} units={destUnits} blocks={sdPark.blocks} hideCar
              onSave={saveSdPark} saving={sdParkSaving} onBack={skipSdPark} onCancel={skipSdPark}
              backLabel="ใส่ตำแหน่งทีหลัง" />
          ) : (
            // without the destination's layout any lane code would be accepted — do not guess
            <div className="panel p-5 text-center space-y-3" data-sd-park-nolayout>
              <div className="text-[13.5px] font-semibold">ยังโหลดผังลานของ {sdPark.destName} ไม่ได้</div>
              <div className="text-[12px]" style={{ color: 'var(--muted)' }}>ถ้าสัญญาณไม่ดี ใส่ตำแหน่งทีหลังได้ รถ Gate-in แล้ว</div>
              <button onClick={() => setSdPark(p => (p ? { ...p } : p))} className="w-full h-11 rounded-xl text-[13px] font-bold btn justify-center" style={{ color: 'var(--brand)' }}>โหลดผังอีกครั้ง</button>
              <button onClick={skipSdPark} className="w-full h-11 rounded-xl text-[13px] font-semibold btn justify-center">ใส่ตำแหน่งทีหลัง</button>
            </div>
          )}
        </div>
      </SdStepPage>
    )
  }

  // Self drive done → Gate-in at the destination and the spot the driver typed
  if (sdDone) {
    // what the dashboard said at the arrival of THIS drive; the car's latest readings fill what it lacks
    const arrived = selfDriveOf(sdRow?.cells)
    const sdDoneCells: Record<string, string> = {
      ...(sdRow?.cells ?? {}),
      ...(arrived?.inAt ? {
        ...(arrived.inSoc != null ? { '% SOC': String(arrived.inSoc) } : {}),
        ...(arrived.inKm != null ? { Mileage: String(arrived.inKm) } : {}),
        ...(arrived.inTire ? { 'Tire Pressure': arrived.inTire, 'Tire Pressure FL': '', 'Tire Pressure FR': '', 'Tire Pressure RL': '', 'Tire Pressure RR': '' } : {}),
      } : {}),
    }
    return (
      <SdStepPage tag="done" title="เสร็จแล้ว" from={originName} to={sdDone.destName} car={{ vin: sdDone.vin, modelName: sdCar?.modelName, colorHex: sdDone.colorHex }}
        footer={
          <button onClick={() => { setSdDone(null); setVin(null) }} data-sd-done-next
            className="w-full h-14 rounded-2xl text-[15px] font-bold flex items-center justify-center gap-2 transition-all active:scale-95"
            style={{ background: '#7c3aed', color: '#fff', boxShadow: '0 8px 24px -6px rgba(124,58,237,0.5)' }}>
            <CheckCircle2 size={20} /> เสร็จสิ้น · ขับคันต่อไป
          </button>
        }>
      <div className={`fade-up ${sdShort ? 'space-y-2' : 'space-y-3'} my-auto`} data-selfdrive-done>
        {/* the car as it arrived (12/12): battery and mileage above, each tyre's pressure beside its wheel —
            the readings of this drive's arrival, or the car's latest when the gate received it first */}
        <div className={`rounded-2xl ${sdShort ? 'pt-2 pb-1.5' : 'pt-3 pb-2'}`} data-sd-done-readings style={{ background: 'linear-gradient(135deg,#0d1726,#1b2c45)' }}>
          <div className={`flex items-center justify-center gap-2 px-4 ${sdShort ? 'mb-1' : 'mb-2'} min-w-0`}>
            <CheckCircle2 size={18} className="shrink-0" style={{ color: '#4ade80' }} />
            <span className="display text-[17px] font-bold shrink-0" style={{ color: '#4ade80' }}>ถึงแล้ว</span>
            <span className="display text-[17px] font-bold text-white truncate">{sdDone.destName}</span>
          </div>
          <CarReadings tone="dark" className="w-full px-4" cells={sdDoneCells}>
            <CarTopView color={sdDone.colorHex ?? '#cfd6dd'} width={sdShort ? 40 : 68} />
          </CarReadings>
        </div>
        <div className={`panel ${sdShort ? 'p-2' : 'p-3'} text-center`}>
          <div className="text-[10.5px] font-bold uppercase tracking-wider" style={{ color: 'var(--muted)' }}>{sdDone.gateFirst ? 'ปลายทางรับรถไปก่อนแล้ว' : 'Gate-in แล้ว · ตำแหน่งจอด'}</div>
          <div className={`display ${sdShort ? 'text-[26px]' : 'text-[30px]'} font-black leading-none mt-1`} style={{ color: sdDone.spot ? 'var(--brand)' : '#d97706' }}>
            {sdDone.gateFirst ? 'บันทึกการถึงแล้ว' : sdDone.spot ? laneCodeOf(sdDone.spot) : 'รอจัดที่'}
          </div>
          <div className="text-[12px] mt-1" style={{ color: 'var(--muted)' }}>
            {sdDone.gateFirst ? 'ข้อมูลที่ปลายทางบันทึกไว้ไม่ถูกแก้'
              : sdDone.spot ? `Block ${blockCode(sdDone.spot.block)} · ช่อง ${sdDone.spot.slot} · คันที่ ${sdDone.spot.row} · ${sdDone.destName}`
              : `ยังไม่ได้ใส่ตำแหน่ง · ย้ายจอดได้จากหน้า Driver ของ ${sdDone.destName}`}
          </div>
        </div>
        {sdDone.note && (
          <div className="rounded-xl px-3 py-2 text-[13px] font-semibold" data-sd-done-note style={{ background: '#fef2f2', color: '#b91c1c', border: '1px solid rgba(220,38,38,0.3)' }}>{sdDone.note}</div>
        )}
        <SdDriveTimes outAt={sdDone.outAt} inAt={sdDone.inAt} compact={sdShort} />
        <div className="rounded-xl grid grid-cols-2" style={{ background: 'var(--panel)', border: '1px solid var(--line)' }}>
          <div className="py-2 text-center">
            <div className="text-[11px] font-semibold" style={{ color: 'var(--muted)' }}>วิ่งมา</div>
            <div className="text-[20px] font-black tabular" style={{ color: '#7c3aed' }}>{sdDone.driven != null ? `${sdDone.driven} km` : '—'}</div>
          </div>
          <div className="py-2 text-center" style={{ borderLeft: '1px solid var(--line)' }}>
            <div className="text-[11px] font-semibold" style={{ color: 'var(--muted)' }}>แบตลด</div>
            <div className="text-[20px] font-black tabular">{sdDone.used != null ? `${sdDone.used}%` : '—'}</div>
          </div>
        </div>
      </div>
      </SdStepPage>
    )
  }

  // Self drive on the road: the driving HUD, then the arrival sheet (photo, mileage, cover → ยืนยันถึง)
  if ((sd || sdPark) && !sdCar) {
    // reopened mid-drive and the car's data has not come back yet (no signal)
    return (
      <div className="panel p-6 text-center space-y-3" data-sd-loading>
        <div className="text-[14px] font-semibold">กำลังโหลดข้อมูลรถ Self drive…</div>
        <div className="vin text-[12.5px]" style={{ color: 'var(--muted)' }}>{vin}</div>
        <div className="text-[12px]" style={{ color: 'var(--muted)' }}>ถ้าไม่ขึ้น ให้ยามที่ {(sd ?? sdPark)!.destName} ยิงรับรถตามปกติ</div>
        <button className="btn w-full h-11 justify-center text-[13px] font-semibold" onClick={() => { setSd(null); setSdArrive(false); setSdPark(null); setVin(null) }}>ปิดหน้านี้</button>
      </div>
    )
  }
  if (sd && sdCar) {
    return (
      <>
        {/* on the road (11/12): a still page — the phone's GPS is not used, the driver can lock the screen */}
        <SdRoadPage car={sdCar} cells={sdRow?.cells} from={sd.fromLabel} to={sd.destName} driverName={driverName} outAt={sd.outAt ?? sd.at}
          busy={sdBusy} error={sdErr} onClearError={() => setSdErr('')} onArrive={() => { void arriveSelfDrive() }} onClose={() => setSdCancelAsk(true)} />
        {/* through a portal, above the driving screen (itself a portal on <body>, z-100) */}
        {sdCancelAsk && createPortal(
          <div className="fixed inset-0 z-[120] flex items-end sm:items-center justify-center p-4" style={{ background: 'rgba(0,0,0,0.55)' }} onClick={() => setSdCancelAsk(false)}>
            <div className="panel-solid w-full max-w-sm p-5 space-y-3 pop" onClick={e => e.stopPropagation()} data-sd-cancel>
              <div className="font-bold text-[16px]">รถ Gate-out ออกจาก {sd.fromLabel} แล้ว</div>
              <div className="text-[13px]" style={{ color: 'var(--muted)' }}>
                ปิดหน้าขับได้ รถยังรอรับที่ {sd.destName} (ยามที่นั่นยิงรับได้ตามปกติ) · ถ้ารถไม่ได้ออกจริง แจ้งแอดมินยกเลิก Gate-out
              </div>
              <div className="grid grid-cols-2 gap-2">
                <button className="btn py-2.5" onClick={() => setSdCancelAsk(false)}>ขับต่อ</button>
                <button className="btn py-2.5" style={{ color: '#dc2626' }} onClick={() => {
                  endTrip(sdCar.vin); setDriving(sd.queueId, sdCar.vin, undefined)
                  setSd(null); setSdArrive(false); setSdCancelAsk(false); setVin(null)
                }}>ปิดหน้าขับ</button>
              </div>
            </div>
          </div>, document.body)}
      </>
    )
  }

  // free drive: GPS / speed HUD, then the park-location form
  if (free && unit) {
    return parkAsk ? (
      <ParkLocationForm unit={unit} units={units} blocks={blocks}
        onSave={saveFreePark} saving={parkSaving} onBack={() => setParkAsk(false)} onCancel={cancelFree} />
    ) : (
      <DrivingScreen
        unit={unit}
        driverName={driverName}
        dest={null}
        destLabel="ตำแหน่งที่จอดจริง"
        fromLabel={free.from}
        arriveLabel="จอด · ใส่ตำแหน่งที่จอด"
        onArrive={() => setParkAsk(true)}
        onCancel={cancelFree}
      />
    )
  }

  // process drive screen (reuses the Tesla-style HUD; dest may be null for a station)
  if (proc && unit) {
    return (
      <DrivingScreen
        unit={unit}
        driverName={driverName}
        dest={proc.dest}
        destLabel={proc.destLabel}
        fromLabel={proc.fromLabel}
        onArrive={arriveProc}
        onCancel={cancelProc}
      />
    )
  }

  // delivery-sequence step confirmed → success, ready to scan the next car
  if (seqDone) {
    return (
      <div className="fade-up space-y-4 pb-6 text-center pt-4">
        <div className="w-16 h-16 rounded-full flex items-center justify-center mx-auto" style={{ background: 'rgba(22,163,74,0.14)' }}>
          <CheckCircle2 size={32} style={{ color: 'var(--st-yard)' }} />
        </div>
        <div>
          <div className="display text-[24px] font-bold">ยืนยันแล้ว!</div>
          <div className="vin text-[12.5px] mt-0.5" style={{ color: 'var(--muted)' }}>{seqDone.vin}</div>
        </div>
        <div className="panel p-5">
          <div className="text-[10.5px] font-bold uppercase tracking-wider" style={{ color: 'var(--muted)' }}>ตำแหน่งใหม่</div>
          <div className="display text-[30px] font-black leading-none mt-1" style={{ color: 'var(--st-yard)' }}>{seqDone.label}</div>
          <div className="text-[12px] mt-2" style={{ color: 'var(--muted)' }}>{seqDone.sub}</div>
        </div>
        <button onClick={() => setSeqDone(null)}
          className="w-full h-14 rounded-2xl text-[15px] font-bold flex items-center justify-center gap-2 transition-all active:scale-95"
          style={{ background: 'var(--st-yard)', color: '#fff', boxShadow: '0 8px 24px -6px rgba(22,163,74,0.5)' }}>
          <CheckCircle2 size={20} /> เสร็จสิ้น · สแกนคันต่อไป
        </button>
      </div>
    )
  }

  return (
    <div className="space-y-4">
      {/* driver = the logged-in employee (recorded automatically) */}
      <div className="panel px-4 py-2.5 flex items-center gap-3">
        <div className="w-8 h-8 rounded-full flex items-center justify-center font-bold text-white text-[12px] shrink-0"
          style={{ background: 'var(--st-yard)' }}>{driverName.slice(0, 1)}</div>
        <div className="min-w-0">
          <div className="text-[10.5px] font-bold uppercase" style={{ color: 'var(--muted)' }}>คนขับ</div>
          <div className="text-[14px] font-semibold clip">{driverName}</div>
        </div>
        <User size={16} style={{ color: 'var(--muted)' }} className="ml-auto shrink-0" />
      </div>

      <VinInput onScan={onScan} accent="var(--st-yard)" />
      {gateModal}

      {/* ── delivery-sequence queues (browse the run + car details before scanning) ── */}
      {/* a VIN was entered but this yard has no record of the car to show — say so instead of a blank screen */}
      {vin && !unit && !sd && !sdPark && (
        <div className="panel p-4 space-y-2" data-driver-no-unit>
          {unitAsked === vin ? (
            <>
              <div className="text-[13.5px] font-semibold">ไม่พบข้อมูลรถ <span className="vin">…{vin.slice(-8)}</span> ในลานนี้</div>
              <div className="text-[12px]" style={{ color: 'var(--muted)' }}>รถคันนี้ยังไม่ได้ Gate-in ที่ลานนี้ หรือสัญญาณไม่ดี — ให้ยามยิง Gate-in ก่อน ลองใหม่อีกครั้ง หรือแจ้งแอดมิน</div>
            </>
          ) : (
            <div className="text-[13.5px] font-semibold">กำลังโหลดข้อมูลรถ <span className="vin">…{vin.slice(-8)}</span></div>
          )}
          <button className="btn w-full h-10 justify-center text-[13px] font-semibold" onClick={() => setVin(null)}>ปิด</button>
        </div>
      )}
      {!unit && !seqHit && (
        <SeqQueuePicker queues={seqQueues} units={units} trackingRows={trackingRows} />
      )}

      {/* ── every station work queue — the driver serves them all ── */}
      {!unit && !seqHit && (
        <AllQueuesBrowser queues={allWorkQueues} units={units} trackingRows={trackingRows}
          onPick={v => setVin(v)} />
      )}

      {/* ── delivery-sequence step (takes over from the normal parking flow) ── */}
      {unit && seqHit && (() => {
        const st = seqStageOf(seqHit.item)
        const curSlot = unit.block ? `${blockCode(unit.block)}${unit.slot}.${unit.row}` : '—'
        const lane = seqHit.item.laneLoad || 'preload'
        const from = st === 'queued' ? curSlot : 'Wash for sale'
        const to = st === 'queued' ? 'Wash for sale' : `Preload ${lane}`
        const waiting = st === 'lane' || st === 'gateout'
        return (
          <div className="space-y-3 fade-up">
            <UnitCard unit={unit} accent="var(--st-yard)" />
            <div className="panel overflow-hidden">
              <div className="px-4 py-2.5 border-b hairline flex items-center gap-2">
                <ListChecks size={15} style={{ color: 'var(--brand)' }} />
                <span className="font-semibold text-[12.5px]" style={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{seqHit.queue.name}</span>
                {seqHit.item.laneLoad && <span className="badge ml-auto shrink-0" style={{ background: 'var(--brand-soft,#eef4ff)', color: 'var(--brand)' }}>{seqHit.item.laneLoad}</span>}
              </div>
              {waiting ? (
                <div className="p-6 text-center">
                  <div className="text-[13.5px] font-semibold" style={{ color: 'var(--st-yard)' }}>ส่งถึง preload {lane} แล้ว</div>
                  <div className="text-[12px] mt-1" style={{ color: 'var(--muted)' }}>รอ Gate-out เพื่อปิดงาน</div>
                </div>
              ) : (
                <>
                  <div className="p-5" style={{ background: 'linear-gradient(135deg,#0d1f0f,#1a3b1d)' }}>
                    <div className="flex items-center justify-between gap-4">
                      <div className="text-center">
                        <div className="text-[10.5px] font-bold uppercase mb-1" style={{ color: 'rgba(255,255,255,0.45)' }}>FROM</div>
                        <div className="text-[18px] font-bold text-white">{from}</div>
                      </div>
                      <ArrowRight size={24} style={{ color: 'rgba(255,255,255,0.3)', flexShrink: 0 }} />
                      <div className="text-center">
                        <div className="text-[10.5px] font-bold uppercase mb-1" style={{ color: 'rgba(255,255,255,0.45)' }}>TO</div>
                        <div className="text-[26px] font-black leading-none" style={{ color: '#4ade80' }}>{to}</div>
                      </div>
                    </div>
                    {seqHit.item.dest && <div className="mt-3 text-[11.5px] text-center clip" style={{ color: 'rgba(255,255,255,0.45)' }}>ปลายทาง: {seqHit.item.dest}</div>}
                  </div>
                  <div className="p-4">
                    <button onClick={st === 'queued' ? doSeqWash : doSeqLane}
                      className="w-full h-14 rounded-2xl text-[15px] font-bold text-white flex items-center justify-center gap-2 transition-all active:scale-95"
                      style={{ background: 'var(--st-yard)', boxShadow: '0 6px 20px -4px rgba(22,163,74,0.55)' }}>
                      <CheckCircle2 size={20} /> ยืนยัน · ส่งไป {to}
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        )
      })()}

      {unit && !seqHit && (
        <div className="space-y-3 fade-up">
          {/* gate-in car (01/12): the parking spot is not known before the drive — ONE button, เริ่มขับ.
              Preload → Parking; the driver types the real spot when parking (จอด). */}
{/* Self drive (15/12): the start is ONE full-screen page — the car, where it goes, เริ่มขับ (= Gate-out) */}
          {sdHit && sdStart && (
            <SdStartPage car={unit} cells={sdRow?.cells} from={originName} to={sdHit.dest.name} driverName={driverName} busy={sdBusy} error={sdErr}
              // not while เริ่มขับ is being checked with the cloud — the Gate-out would land after the car was closed
              onBack={() => { if (sdBusy) return; if (activeProc) setSdMin(true); else setVin(null) }} onStart={() => { void startSelfDrive() }} />
          )}
          {/* put aside for the car's station task: one card to come back to the Self drive pages */}
          {sdHit && !sdStart && unit.status !== 'ASSIGNED' && (
            <div className="panel overflow-hidden" data-selfdrive-start>
              <div className="p-4" style={{ background: 'linear-gradient(135deg,#1e1033,#3b1d6e)' }}>
                <div className="text-[11px] font-bold mb-1 clip" style={{ color: 'rgba(255,255,255,0.55)' }}>{sdHit.queue.name}</div>
                <div className="flex items-center gap-2 text-[15px] font-bold text-white min-w-0">
                  <span className="truncate">{originName}</span>
                  <ArrowRight size={16} style={{ color: 'rgba(255,255,255,0.4)', flexShrink: 0 }} />
                  <span className="truncate" style={{ color: '#c4b5fd' }}>{sdHit.dest.name}</span>
                </div>
              </div>
              <div className="p-3">
                <button onClick={() => setSdMin(false)} data-sd-open
                  className="w-full h-14 rounded-2xl text-[15.5px] font-bold flex items-center justify-center gap-2 transition-all active:scale-95"
                  style={{ background: '#7c3aed', color: '#fff', boxShadow: '0 6px 20px -4px rgba(124,58,237,0.55)' }}>
                  <Navigation size={20} /> Self drive · ขับไป {sdHit.dest.name}
                </button>
              </div>
            </div>
          )}

          {!sdHit && unit.status === 'GATE_IN' && (
            <div className="panel overflow-hidden" data-gatein-drive>
              <div className="p-5" style={{ background: 'linear-gradient(135deg,#0d1f0f,#1a3b1d)' }}>
                <div className="flex items-center justify-between gap-4">
                  <div className="text-center">
                    <div className="text-[10.5px] font-bold uppercase mb-1" style={{ color: 'rgba(255,255,255,0.45)' }}>FROM</div>
                    <div className="text-[18px] font-bold text-white">Preload</div>
                    <div className="text-[11px]" style={{ color: 'rgba(255,255,255,0.45)' }}>บริเวณ Gate</div>
                  </div>
                  <ArrowRight size={24} style={{ color: 'rgba(255,255,255,0.3)', flexShrink: 0 }} />
                  <div className="text-center">
                    <div className="text-[10.5px] font-bold uppercase mb-1" style={{ color: 'rgba(255,255,255,0.45)' }}>TO</div>
                    <div className="text-[24px] font-black leading-none" style={{ color: '#4ade80' }}>Parking</div>
                    <div className="text-[11px] mt-1" style={{ color: 'rgba(255,255,255,0.45)' }}>ใส่ตำแหน่งตอนจอด</div>
                  </div>
                </div>
              </div>
              <div className="p-4">
                <button onClick={startFree} data-free-drive
                  className="w-full h-14 rounded-2xl text-[16px] font-bold flex items-center justify-center gap-2 transition-all active:scale-95"
                  style={{ background: 'var(--st-yard)', color: '#fff', boxShadow: '0 6px 20px -4px rgba(22,163,74,0.5)' }}>
                  <Navigation size={20} /> เริ่มขับ · เลือกที่จอดเอง
                </button>
              </div>
            </div>
          )}

          <UnitCard unit={unit} accent="var(--st-yard)" />


          {unit.status === 'ASSIGNED' && (
            <DrivingScreen
              unit={unit}
              driverName={unit.driver ?? driverName}
              dest={slotToLatLng(unit.block, unit.row, unit.slot)}
              destLabel={`${blockCode(unit.block ?? '')}${unit.slot}.${unit.row}`}
              onArrive={doPark}
              onCancel={cancelDrive}
            />
          )}

          {/* ── process: deliver a parked car to its station (PDI / PM / Wash …) ── */}
          {unit.status === 'PARKED' && activeProc && procStage === 'queued' && (
            <ProcRouteCard
              badge={`ส่งเข้าสถานี · ${activeProc.queue.name}`}
              fromLabel={slotLabelOf(unit)}
              toLabel={activeProc.queue.name}
              accent="#0ea5e9"
              reason={`นำรถจาก ${slotLabelOf(unit)} ไปสถานี ${activeProc.queue.name}`}
              onStart={() => startProc('to-station')}
            />
          )}

          {/* ── process: car is at the station, waiting for staff to record ── */}
          {unit.status === 'PARKED' && activeProc && procStage === 'at-station' && (
            <div className="panel p-6 text-center" style={{ borderColor: '#0ea5e9' }}>
              <Clock size={30} className="mx-auto mb-2" style={{ color: '#0ea5e9' }} />
              <div className="font-bold text-[15px]">อยู่ที่สถานี {activeProc.queue.name}</div>
              <div className="text-[12.5px] mt-1" style={{ color: 'var(--muted)' }}>รอพนักงาน {activeProc.queue.name} สแกนบันทึก OK / NG</div>
            </div>
          )}

          {/* ── process: car checked → drive it back to a parking slot ── */}
          {unit.status === 'PARKED' && activeProc && procStage === 'checked' && proposal && (
            <ProcRouteCard
              badge={`${activeProc.queue.name} เสร็จ · นำกลับไปจอด`}
              fromLabel={activeProc.queue.name}
              toLabel={`${blockCode(proposal.block)}${proposal.slot}.${proposal.row}`}
              result={activeProc.item.result}
              reason={proposal.reason}
              accent="var(--st-yard)"
              onStart={() => startProc('to-slot', proposal)}
              onAlt={() => setAltIdx(i => (i + 1) % Math.max(1, cands.length))}
              altCount={cands.length}
            />
          )}
          {unit.status === 'PARKED' && activeProc && procStage === 'checked' && !proposal && (
            <div className="panel p-4 text-center space-y-3">
              <div className="text-[13.5px]" style={{ color: 'var(--st-damage)' }}>ไม่มีตำแหน่งว่างตามกฎ</div>
              <button onClick={startFree} data-free-drive
                  className="w-full h-12 rounded-xl text-[14px] font-bold flex items-center justify-center gap-2 transition-all active:scale-95"
                  style={{ background: 'var(--panel)', color: 'var(--st-yard)', border: '1.5px solid var(--st-yard)' }}>
                  <Navigation size={18} /> เริ่มขับ · เลือกที่จอดเอง
                </button>
            </div>
          )}

          {/* ── parked, no pending station task ── */}
          {unit.status === 'PARKED' && !activeProc && !sdHit && (
            <div className="panel p-6 text-center" style={{ borderColor: 'var(--st-yard)' }}>
              <CheckCircle2 size={32} className="mx-auto mb-2" style={{ color: 'var(--st-yard)' }} />
              <div className="font-bold text-[15px]">จอดแล้ว · {slotLabelOf(unit)}</div>
              <div className="text-[12px] mt-1 mb-3" style={{ color: 'var(--muted)' }}>ไม่มีคิวงานค้าง</div>
              <button onClick={startFree} data-free-drive
                  className="w-full h-12 rounded-xl text-[14px] font-bold flex items-center justify-center gap-2 transition-all active:scale-95"
                  style={{ background: 'var(--panel)', color: 'var(--st-yard)', border: '1.5px solid var(--st-yard)' }}>
                  <Navigation size={18} /> เริ่มขับ · ย้ายไปจอดที่อื่น
                </button>
            </div>
          )}

          {/* every drive of this car — when, who, from → to (02/12) */}
          {(unit.status === 'PARKED' || unit.status === 'GATE_IN') && (
            <DriverTripHistory vin={unit.vin} history={trackingRows.find(r => r.vin === unit.vin)?.history} />
          )}
        </div>
      )}
    </div>
  )
}

// ── Final Check / PDI inspection form ─────────────────────────────────────────
const FINAL_CHECK_ITEMS = [
  'ภายนอกตัวถัง', 'สี / พื้นผิว', 'ภายในห้องโดยสาร', 'ไฟส่องสว่าง', 'ยาง / ล้อ',
  'ระบบเบรก', 'ระบบไฟฟ้า', 'แบตเตอรี่ / การชาร์จ', 'ระบบปรับอากาศ', 'การทำงานทั่วไป', 'อื่นๆ',
]

// compressToDataUrl / compressImage moved to lib/photo.ts (shared, no circular import)

type NgEntry = { item: string; pos: string; remark: string; photo?: string }

/** One measurement input (SOC / Mileage / Voltage). Defined at module scope —
 *  NOT inside FinalCheckPanel — so it doesn't remount and drop focus on every
 *  keystroke (that let you type only one digit at a time). */
function FinalCheckPanel({ unit, row, activeProc, canRecord, onSaved, stationTitle, accent }: {
  unit: Unit
  row: TrackRow | null
  activeProc: { queue: WorkQueue; item: QueueItem } | null
  canRecord: boolean
  onSaved: (label: string, result: 'OK' | 'NG') => void
  stationTitle: string   // the station menu this panel is on — PDI / PM / FINAL CHECK
  accent: string
}) {
  const { addDamage, updateRepairStatus, setInspected, currentUser, toast } = useYardPick('addDamage', 'updateRepairStatus', 'setInspected', 'currentUser', 'toast')
  const { updateCell } = useTracking()
  const { recordCheck } = useOps()
  const [soc, setSoc] = useState('')
  const [mileage, setMileage] = useState('')
  const [voltage, setVoltage] = useState('')
  const [v12Missing, setV12Missing] = useState(false) // Save pressed without a valid 12V → the field turns red
  const [tire, setTire] = useState<Record<string, string>>({}) // per-wheel FL/FR/RL/RR
  // dashboard photo — required on every save, the evidence behind the readings
  const [dashPhoto, setDashPhoto] = useState('')
  const [dashMissing, setDashMissing] = useState(false)
  const [showNgForm, setShowNgForm] = useState(false)

  // tag the defect with the actual queue when the car is in one, else the station menu
  const stationName = activeProc?.queue.name ?? stationTitle
  // NG found at THIS station — match the exact queue name OR any queue of this
  // station's type (NGs recorded while in queue "FINAL CHECK 2" must still show
  // after that queue completes and the car is re-scanned station-only)
  const matchStation = (st?: string) => !!st && (st === stationName || st.toUpperCase().includes(stationTitle.toUpperCase()))
  const stationDmgs = realDefects(unit.damages).filter(d => d.source === 'pdi' && matchStation(d.station))
  // the OK/NG verdict counts only UNRESOLVED defects — a repaired NG must not
  // force this car to save NG forever
  const openDmgs = stationDmgs.filter(d => !d.statusRepair || d.statusRepair === 'Waiting Repair')

  const clearAll = () => { setSoc(''); setMileage(''); setVoltage(''); setV12Missing(false); setTire({}); setDashPhoto(''); setDashMissing(false); setShowNgForm(false) }

  const savedRef = useRef(false) // double-tap guard — a 2nd save burns another PM/RE-PDI date slot
  const [alertAsk, setAlertAsk] = useState<ReadingAlert[] | null>(null) // readings out of range, waiting for "ยืนยันบันทึก"
  const alertOkRef = useRef<string | null>(null)                         // the exact set the operator already confirmed
  // the AI just filled the form from the dashboard photo → warn right away if anything is out of range (07/12)
  const [readTick, setReadTick] = useState(0)
  const [readAlert, setReadAlert] = useState<ReadingAlert[] | null>(null)
  useEffect(() => {
    if (!readTick) return
    const bad = formAlerts({ soc, mileage, tire, model: row?.cells['Model name'] || row?.cells['Model'] })
    if (bad.length) setReadAlert(bad)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readTick])
  const save = () => {
    if (savedRef.current) return
    // แถวชีต tracking ของคันนี้ยังไม่ทันซิงก์มาที่เครื่องนี้ — ถ้าปล่อยให้บันทึก
    // ต่อไป วันที่ตรวจ + ค่าที่วัดได้จะเงียบๆ ไม่ถูกเขียนเลย (ดูคอมเมนต์ที่
    // PdiView) บล็อกไว้ก่อน ให้รอสักครู่แล้วลองใหม่ ดีกว่าให้ข้อมูลหายแบบกู้คืนไม่ได้
    if (!row) {
      toast('err', 'ยังโหลดข้อมูลรถคันนี้ไม่ครบ — รอสักครู่แล้วลองบันทึกใหม่ (ไม่งั้นวันที่ตรวจ/ค่าที่วัดจะหาย)')
      return
    }
    if (!dashPhoto) {
      setDashMissing(true)
      toast('err', 'กรุณาถ่ายรูปหน้าปัด 1 รูปก่อนบันทึก')
      return
    }
    // แบต 12V บังคับ และต้องเป็นรูป 13.24 (07/12 — พนักงานพิมพ์ 134)
    const v12Msg = v12Problem(voltage)
    if (v12Msg) { setV12Missing(true); toast('err', `แบต 12V: ${v12Msg}`); return }
    // ค่าผิดปกติ (แบต < 20% · ไมล์ > 35 km · ลมยางต่ำ) → ถามก่อนบันทึก: พิมพ์ผิดก็กลับไปแก้ ถ้าเป็นค่าจริงก็ยืนยัน
    const bad = formAlerts({ soc, mileage, tire, model: row?.cells['Model name'] || row?.cells['Model'] })
    if (bad.length && alertOkRef.current !== alertsKey(bad)) { setAlertAsk(bad); return }
    savedRef.current = true
    // measurements → tracking cells
    if (row) {
      if (soc.trim())     updateCell(row.vin, '% SOC', soc.trim())
      if (mileage.trim()) updateCell(row.vin, 'Mileage', mileage.trim())
      if (voltage.trim()) updateCell(row.vin, 'Voltage of 12V', voltage.trim())
      // per-wheel readings + the combined cell, same as the PDI / Final Check sheet
      const wheels = TIRE_WHEELS.filter(w => (tire[w.key] ?? '').trim())
      for (const w of wheels) updateCell(row.vin, w.key, tire[w.key].trim())
      if (wheels.length) updateCell(row.vin, 'Tire Pressure', joinTirePressure(tire))
      // the dashboard photo goes in the history next to these readings; a
      // data-URL (upload failed) is too big for a history line
      if (dashPhoto.startsWith('data:')) useTracking.getState().setCellNoHistory(row.vin, DASH_PHOTO_CELL, dashPhoto)
      else updateCell(row.vin, DASH_PHOTO_CELL, dashPhoto)
    }
    const result: 'OK' | 'NG' = openDmgs.length > 0 ? 'NG' : 'OK'
    if (activeProc) {
      // record even when the item was already checked — a corrected re-save must
      // update the queue's result (recordCheck's `stamped` guard prevents a
      // second date stamp), else the queue said OK while the sheet said NG
      recordCheck(activeProc.queue.id, unit.vin, result, currentUser)
    } else {
      setInspected(unit.vin, result === 'OK')
      // no queue → still stamp the date ladder (PM → PM1/PM2…, FINAL → Final check date)
      stampStationDate(unit.vin, stationTitle === 'PM' ? 'PM' : stationTitle === 'FINAL CHECK' ? 'FINAL' : 'PDI')
    }
    // Car Status stays a lifecycle value — the inspection itself is recorded on
    // the Overview date ladder and in the queue. Only heal a row still carrying
    // a legacy station string ("PARKING PM · PM20", "PM · PM20 OK"), which no
    // in-yard count recognises.
    if (row && !CAR_STATUS_META[(row.cells['Car Status'] || '').trim()]) updateCell(row.vin, 'Car Status', YARD_STATUS)
    onSaved(stationResultLabel(stationName, result), result)
  }

  return (
    <div className="panel overflow-hidden">
      <div className="px-4 py-2.5 border-b hairline flex items-center gap-2" style={{ background: `linear-gradient(135deg, ${accent}, ${accent}cc)` }}>
        <ShieldCheck size={15} color="#fff" />
        <span className="font-bold text-[13.5px] text-white">{stationTitle}</span>
      </div>

      {/* measurements — MeasurementField (not the single-value Meas): the PM
          crew asked for the trend, not just the last number — tap the value on
          the right to unfold every earlier reading with its date, same as the
          PDI / FINAL CHECK sheet */}
      <div className="p-4 space-y-3 border-b hairline">
        <div className="text-[10.5px] font-bold uppercase tracking-wider" style={{ color: 'var(--muted)' }}>ค่าที่วัดได้ <span style={{ color: 'var(--faint)' }}>· ล่าสุดทางขวา — แตะเพื่อดูค่าที่บันทึกไว้ทั้งหมด</span></div>
        <DashCapture photo={dashPhoto} onPhoto={setDashPhoto} accent={accent} missing={dashMissing}
          onRead={(r) => {
            // AI reading of the photo → only the fields still empty (what was typed stays)
            const v = readingValues(r)
            setSoc(x => x.trim() ? x : v['% SOC'])
            setMileage(x => x.trim() ? x : v['Mileage'])
            setTire(t => fillFromReading(t, { ...r, soc: null, odoKm: null }).values)
            setReadTick(t => t + 1)
          }} />
        <MeasurementField label="% SOC" cellKey="% SOC" row={row}
          value={soc} onChange={setSoc} />
        <MeasurementField label="Mileage (กม.)" cellKey="Mileage" row={row}
          value={mileage} onChange={setMileage} />
        <MeasurementField label="Voltage of 12V" cellKey="Voltage of 12V" row={row}
          value={voltage} onChange={setVoltage} showMissing={v12Missing} />
        <TirePressureField label={TIRE_LABEL} row={row} values={tire}
          onChange={(k, v) => setTire(s => ({ ...s, [k]: v }))} />
      </div>

      {/* NG entry — same Defect form as Gate-in (bilingual dropdowns / photos / remark) */}
      <div className="p-4 space-y-2.5 border-b hairline" style={{ background: '#fbfaff' }}>
        <div className="flex items-center justify-between">
          <div className="badge text-[11px]" style={{ background: `${accent}1a`, color: accent }}>NG · เพิ่มรายการตรวจพบ{stationDmgs.length ? ` (${stationDmgs.length})` : ''}</div>
          <button onClick={() => setShowNgForm(v => !v)} className="btn btn-ghost text-[12px] py-1 px-2.5" style={{ color: '#dc2626' }}>
            <Plus size={13} /> เพิ่ม NG
          </button>
        </div>
        {showNgForm && (
          <DamageForm
            vin={unit.vin}
            onSaveAll={dmgs => {
              dmgs.forEach(dg => addDamage(unit.vin, { ...dg, source: 'pdi', station: stationName }))
              setShowNgForm(false)
              toast('ok', dmgs.length > 1 ? `บันทึก Defect ${dmgs.length} รายการ` : 'บันทึก Defect แล้ว')
            }}
            onCancel={() => setShowNgForm(false)}
          />
        )}
        <PhotoLoadHint vin={unit.vin} damages={unit.damages} />
        {stationDmgs.length === 0 && !showNgForm
          ? <div className="py-6 text-center text-[12.5px]" style={{ color: 'var(--faint)' }}>— ยังไม่มีรายการ NG —</div>
          : openDefectsFirst(stationDmgs).map(d => (
              <DefectCard key={d.id} d={d}
                right={<DefectStatusSelect d={d} onChange={s => updateRepairStatus(unit.vin, d.id, s)} />} />
            ))}
      </div>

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
      {/* actions */}
      <div className="p-3 grid grid-cols-2 gap-2">
        <button onClick={clearAll} className="btn py-3 text-[13.5px]">Clear</button>
        <button onClick={save} className="btn py-3 text-[13.5px] font-bold" style={{ background: openDmgs.length ? '#dc2626' : 'var(--st-yard)', color: '#fff', border: 'none' }}>
          <CheckCircle2 size={16} /> Save {openDmgs.length ? `· NG (${openDmgs.length})` : '· OK'}
        </button>
      </div>
    </div>
  )
}

// ── pdi view ──────────────────────────────────────────────────────────────────
function PdiView({ types, accent, title }: { types: QueueType[]; accent: string; title: string }) {
  const units = useSiteUnits()
  const trackingRows = useSiteRows()
  const allQueues = useSiteQueues()
  const sites = useYard(s => s.sites)
  const currentSite = useYard(s => s.currentSite)
  const { loadFromIdb } = useTracking()
  const { setInspected, removeDamage, updateRepairStatus, toast, loadFromSupabase } = useYardPick('setInspected', 'removeDamage', 'updateRepairStatus', 'toast', 'loadFromSupabase')
  const { block: blockGate, blockWith, modal: gateModal } = useNotGatedIn()
  // pull tracking rows (IDB) AND units (cloud) on entry so a scan right after
  // opening the station finds the car instead of racing the initial load.
  useEffect(() => { loadFromIdb(); loadFromSupabase() }, [loadFromIdb, loadFromSupabase])
  const [vin, setVin] = useState<string | null>(null)
  const [mileAck, setMileAck] = useState<string | null>(null) // VIN whose readings warning was acknowledged
  useEffect(() => { if (!vin) setMileAck(null) }, [vin]) // scanning the car again warns again
  const [justOk, setJustOk] = useState(false)
  const [okLabel, setOkLabel] = useState('OK')
  const [okResult, setOkResult] = useState<'OK' | 'NG'>('OK')
  const [selectedQueueId, setSelectedQueueId] = useState<string | null>(null)
  const [queueVisible, setQueueVisible] = useState(QUEUE_PAGE_SIZE)
  useEffect(() => setQueueVisible(QUEUE_PAGE_SIZE), [selectedQueueId])

  // STRICTLY this station's own queues. Delivery-sequence (Grouping) runs and
  // every other work type belong to their own screens — a station must never
  // list another station's work.
  const typeKey = types.join(',')
  const queues = useMemo(
    () => allQueues.filter(q => !isSequenceQueue(q) && types.includes(queueTypeOf(q))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [allQueues, typeKey],
  )
  // completed queues drop off the live list (they've filed under their day) —
  // including queues whose STATION work is finished (every car done/checked)
  // while some cars still wait for the drive back to a slot ("เหลือ 0" cards).
  // A just-created queue with no cars yet IS shown (it used to vanish, so an
  // operator who had just created it thought the queue never arrived).
  const procQueues = useMemo(() => queues.filter(q => !isPreGateInQueue(q) && !isEmptyQueue(q) && !isQueueComplete(q) && !isStationWorkComplete(q)), [queues])
  // scan should resolve against the queue(s) already on screen first — a
  // handful of VINs, not the whole site's units/tracking rows — so it's
  // instant for the common case (the car being worked is in this station's
  // own queue); falls back to a full search only when the scan misses here
  const queueVins = useMemo(() => {
    const s = new Set<string>()
    for (const q of procQueues) for (const it of q.items) if (!it.done) s.add(it.vin)
    return s
  }, [procQueues])
  const queueUnits = useMemo(() => units.filter(u => queueVins.has(u.vin)), [units, queueVins])
  const queueRows = useMemo(() => trackingRows.filter(r => queueVins.has(r.vin)), [trackingRows, queueVins])
  const selectedQueue = selectedQueueId ? queues.find(q => q.id === selectedQueueId) ?? null : null
  // Every car in the queue — the ones still waiting AND the ones already
  // inspected. The finished cars used to be filtered out, so a station reading
  // "20/263" had no way to see WHICH 20 were done, let alone how they came out;
  // the result is the whole point of the station's work, so it belongs on the
  // same list, marked green for OK and red for NG.
  const queueCars = useMemo(() => {
    if (!selectedQueue) return []
    // a queue of hundreds of items × a site of thousands of units/rows used to
    // re-scan both arrays with .find() for EVERY item on every render — build
    // the lookup once instead (O(units+rows) instead of O(items×(units+rows)))
    const unitByVin = new Map(units.map(u => [u.vin, u]))
    const rowByVin = new Map(trackingRows.map(r => [r.vin, r]))
    return selectedQueue.items.map(i => {
      const u = unitByVin.get(i.vin)
      const row = rowByVin.get(i.vin)
      return {
        vin: i.vin,
        model: u?.modelName ?? row?.cells['Model name'] ?? row?.cells['Model'] ?? '—',
        color: row?.cells['Color'] ?? u?.color ?? '—',
        grouping: row?.cells['Grouping  Number'] || '—',
        location: yardLocCode(u) || '—',
        stage: stageOf(i),
        drivingBy: drivingNow(i),
        // same rule the card's counter uses, so the list and "20/263" agree
        done: i.done || stageOf(i) === 'checked',
        // ผลตรวจของสถานี — undefined when the tick came from somewhere that
        // never inspected the car (a gate-out closure, an imported file)
        result: i.result,
        // ผู้ตรวจ + เวลา — recorded when the station saved OK/NG
        checkedBy: i.checkedBy ?? i.doneBy,
        checkedAt: i.checkedAt ?? i.doneAt,
      }
    }).sort((a, b) =>
      // ยังไม่ตรวจขึ้นก่อน (นั่นคืองานที่เหลือ) เรียงตามตำแหน่งในลาน
      // ตรวจแล้วอยู่ล่าง เรียงจากคันที่เพิ่งตรวจล่าสุด
      Number(a.done) - Number(b.done) ||
      (a.done ? (b.checkedAt ?? 0) - (a.checkedAt ?? 0) : byYardLocation(a.location, b.location)))
  }, [selectedQueue, units, trackingRows])

  const unit = vin ? units.find(u => u.vin === vin) ?? null : null
  // a scanned car whose unit row hasn't landed yet: keep trying the light,
  // one-VIN fetch on its own — no need to wait for the operator to notice the
  // spinner and tap "ลองใหม่" themselves, and no need to hurry the entire
  // site's units for one car
  // …and refresh EVERY focused car, even when a local copy exists — a stale
  // copy (defect recorded on another device; car since gated out, which every
  // site pull filters away) is precisely what made saved defects invisible.
  useEffect(() => {
    if (!vin) return
    let cancelled = false
    let tries = 0
    const attempt = () => {
      if (cancelled) return
      tries++
      fetchUnitFallback(vin).then((found) => {
        if (!found && !cancelled && tries < 4) setTimeout(attempt, 1500 * tries)
      })
    }
    attempt()
    return () => { cancelled = true }
  }, [vin])
  // สถานี PDI/FINAL/PM เขียนวันที่ตรวจ + ค่าที่วัดได้ (SOC/แรงดัน/เลขไมล์/ลมยาง)
  // ลง "แถวชีต tracking" ของรถคันนั้นตรงๆ (คนละที่กับ unit) — ถ้าเครื่องนี้ยัง
  // ไม่มีแถวของ VIN ที่กำลังโฟกัสอยู่ (unit โหลดมาแล้วจนตรวจได้ แต่แถวชีตยังไม่
  // ทันซิงก์มา) ตอนกด Save ช่องพวกนี้จะเงียบๆ ไม่ถูกเขียนเลย ทั้งที่ Event log /
  // Defect ยังบันทึกได้ตามปกติ (คนละ store กัน) — ต้องรีบดึงแถวมาก่อน เหมือนที่
  // ทำกับ unit ด้านบน ไม่งั้นค่าที่ inspector พิมพ์ไว้จะหายไปโดยไม่มีทางกู้คืน
  useEffect(() => {
    if (!vin || !isConfigured()) return
    if (trackingRows.some(r => r.vin === vin)) return
    let cancelled = false
    let tries = 0
    const attempt = () => {
      if (cancelled) return
      tries++
      fetchTrackingRowsByVin(vin).then((rows) => {
        if (rows.length) { useTracking.getState().adoptCloudRows(rows); return }
        if (!cancelled && tries < 4) setTimeout(attempt, 1500 * tries)
      }).catch(() => {})
    }
    attempt()
    return () => { cancelled = true }
  }, [vin, trackingRows])
  // the station task this car is currently in (PDI / FINAL PM / Wash …)
  const activeProc = useMemo(() => (unit ? activeProcess(unit.vin, queues) : null), [unit, queues])
  const procStage = activeProc ? stageOf(activeProc.item) : null
  const canRecord = !!activeProc && procStage !== 'checked'   // station task not yet recorded
  const walkDmgs = unit ? walkAroundDamages(unit) : []                              // found at gate-in
  const otherDmgs = unit ? realDefects(unit.damages).filter(d => d.source && d.source !== 'walkaround') : [] // PDI / ช่าง

  const onScanRef = useRef<(v: string) => void>(() => {})
  const scanNotFound = useCloudNotFound(onScanRef)
  const onScan = (v: string) => {
    // fast path: match against this station's own queue(s) first
    let res = resolveForUnit(v, queueUnits, queueRows)
    if (res.type === 'none') res = resolveForUnit(v, units, trackingRows) // not in a queue here — full site search
    if (res.type === 'ambiguous') { toast('err', `พบ ${res.count} คัน — พิมพ์ให้ยาวขึ้น`); return }
    if (res.type === 'none') { scanNotFound(v); return }
    if (res.type === 'notGated') { blockGate(res.vin, res.model); return }
    // a car already Gate-out has no station work left to do — a stale PM/PDI/
    // FINAL queue item left over from before it departed must not be usable to
    // record a check that never actually happened at this station today.
    const row = trackingRows.find(r => r.vin === res.vin)
    const modelOf = () => units.find(u => u.vin === res.vin)?.modelName ?? row?.cells['Model name'] ?? row?.cells['Model'] ?? ''
    if (row && hasGoneOut(row.cells)) {
      blockWith(res.vin, modelOf(), 'รถออกจากลานแล้ว',
        <>รถคันนี้ <b style={{ color: '#dc2626' }}>Gate-out</b> ไปแล้ว จึงไม่มีงานสถานีให้ทำอีก</>)
      return
    }
    // PM ต้องมีคิวงาน PM ที่กำลังทำงานอยู่รออยู่เท่านั้น — ห้ามสแกนอิสระแบบที่
    // PDI/FINAL ทำได้ (สแกนแล้วประทับวันที่ลงชีทแม้ไม่มีคิว) เพราะ Plan PM ผูก
    // กับคิวงานเสมอ รถที่ไม่อยู่ในแผนไม่ควรถูกตี OK/NG ที่สถานีนี้
    if (types.includes('PM') && (res.type === 'ok' || res.type === 'okPending')
        && !procQueues.some(q => q.items.some(i => i.vin === res.vin))) {
      blockWith(res.vin, modelOf(), 'ไม่มีคิว PM',
        <>รถคันนี้ไม่อยู่ในคิวงาน PM ที่กำลังทำงานอยู่<br />ต้องเพิ่มรถเข้าคิวงาน PM ที่หน้า Operation ก่อน จึงจะตรวจที่สถานีนี้ได้</>)
      return
    }
    if (res.type === 'okPending') fetchUnitFallback(res.vin) // unit not synced yet — hurry just this one car
    setVin(res.vin); setJustOk(false)
  }
  onScanRef.current = onScan
  // called by FinalCheckPanel after it records the inspection (OK / NG)
  const onSaved = (label: string, result: 'OK' | 'NG') => {
    setOkLabel(label); setOkResult(result)
    toast(result === 'NG' ? 'err' : 'ok', `${label} · ${vin ?? ''}`)
    setJustOk(true)
    setTimeout(() => { setJustOk(false); setVin(null) }, 2600)
  }
  const doReleaseNg = (id: string) => {
    if (!unit) return
    removeDamage(unit.vin, id)
    if (unit.damages.length === 1) setInspected(unit.vin, true)
    toast('ok', 'ปลด NG แล้ว')
  }

  if (justOk && unit) {
    const ng = okResult === 'NG'
    return (
      <div className="flex flex-col items-center gap-5 py-10 fade-up text-center">
        <div className="w-24 h-24 rounded-full flex items-center justify-center pop" style={{ background: ng ? 'rgba(220,38,38,0.14)' : 'rgba(22,163,74,0.15)' }}>
          {ng ? <XCircle size={44} style={{ color: 'var(--st-damage)' }} /> : <ShieldCheck size={44} style={{ color: 'var(--st-yard)' }} />}
        </div>
        <div>
          <div className="display text-[28px] font-bold" style={{ color: ng ? 'var(--st-damage)' : 'var(--st-yard)' }}>{okLabel} {ng ? '' : '✓'}</div>
          <div className="text-[14px] mt-1" style={{ color: 'var(--muted)' }}>{unit.vin.slice(-8)} · {unit.modelName}</div>
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-4">
      {/* VIN input sits ABOVE the queues (same order as the Gate-in station) */}
      <VinInput onScan={onScan} accent={accent} />
      {gateModal}

      {/* ── process queues (PDI / FINAL PM / Wash …) — vertical stacked cards
             that expand into their car list, same shape as the Gate-out runs ── */}
      {procQueues.length > 0 && !unit && (
        <div className="space-y-2.5 fade-up">
          {procQueues.map(q => {
            // the station's own progress: counted at OK/NG, not at the driver's
            // return trip (which is a different person's job)
            const { done, total, remaining } = stationProgress(q)
            // ผลตรวจของคันที่ทำไปแล้ว — เขียว OK / แดง NG อยู่บนหัวการ์ด
            // หน้างานจะได้รู้ทันทีโดยไม่ต้องกางรายการ
            const ng = q.items.filter(i => i.result === 'NG').length
            const okCount = q.items.filter(i => i.result === 'OK').length
            const isOpen = q.id === selectedQueueId
            return (
              <div key={q.id} className="panel overflow-hidden">
                <button className="w-full px-4 py-3 flex items-center gap-3 text-left" onClick={() => setSelectedQueueId(isOpen ? null : q.id)}>
                  <div className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0" style={{ background: 'var(--brand-soft,#eef4ff)', color: '#7c3aed' }}>
                    <ClipboardList size={17} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="font-bold text-[12.5px]" style={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{q.name}</div>
                    <div className="text-[11px] mt-0.5 flex items-center gap-1.5 flex-wrap" style={{ color: 'var(--muted)' }}>
                      <span className="badge text-[9.5px] font-bold" style={{ background: `${accent}1a`, color: accent }}>{queueTypeOf(q)}</span>
                      {total === 0
                        ? <span style={{ color: '#d97706' }}>ยังไม่มีรถในคิว</span>
                        : <>
                          <span><b style={{ color: 'var(--text)' }}>{done}/{total}</b> คัน · เหลือ <b style={{ color: remaining > 0 ? '#d97706' : '#16a34a' }}>{remaining}</b></span>
                          {done > 0 && <span>· OK <b style={{ color: '#16a34a' }}>{okCount}</b> · NG <b style={{ color: 'var(--st-damage)' }}>{ng}</b></span>}
                        </>}
                    </div>
                  </div>
                  <ChevronLeft size={16} style={{ color: 'var(--muted)', transform: isOpen ? 'rotate(90deg)' : 'rotate(-90deg)', transition: 'transform .15s' }} />
                </button>
                {isOpen && (queueCars.length === 0 ? (
                  <div className="px-4 py-3 border-t hairline text-[12px] font-semibold" style={{ color: '#d97706' }}>
                    ยังไม่มีรถในคิวนี้ — เพิ่มรถได้ที่หน้า Operation (คิวงาน)
                  </div>
                ) : (() => {
                  const visibleCars = queueCars.slice(0, queueVisible)
                  return (
                  <>
                  <div className="border-t hairline max-h-[65vh] overflow-y-auto divide-y" style={{ borderColor: 'var(--line)' }}>
                    {remaining === 0 && (
                      <div className="px-4 py-2.5 text-[12px] font-semibold" style={{ color: '#16a34a' }}>✓ เสร็จครบแล้ว!</div>
                    )}
                    {visibleCars.map((item, idx) => (
                      <div key={item.vin}>
                        {/* เส้นคั่นก่อนคันแรกที่ตรวจแล้ว — ด้านบนคือ "งานที่เหลือ" */}
                        {item.done && !visibleCars[idx - 1]?.done && (
                          <div className="px-4 py-1.5 text-[10.5px] font-bold uppercase tracking-wider"
                            style={{ background: 'var(--chip)', color: 'var(--muted)' }}>
                            ตรวจแล้ว {done} คัน
                          </div>
                        )}
                        <button onClick={() => { setVin(item.vin); setJustOk(false) }}
                          className="flex items-center gap-3 px-4 py-2.5 w-full text-left transition active:bg-chip"
                          style={item.done ? { opacity: 0.72 } : undefined}>
                          <div className="flex-1 min-w-0">
                            <div className="vin text-[12.5px] font-bold clip">{item.vin}</div>
                            <div className="text-[11px] mt-0.5 flex flex-wrap gap-x-2 gap-y-0.5" style={{ color: 'var(--muted)' }}>
                              <span>{item.model}</span><span>· {item.color}</span><span>· {item.grouping}</span>
                            </div>
                          </div>
                          <div className="text-right shrink-0">
                            <div className="tabular text-[12px] font-bold">{item.location}</div>
                            {item.done ? (
                              <span className="badge mt-0.5 inline-block font-bold" style={{ fontSize: 10, ...(item.result === 'NG'
                                ? { background: 'rgba(255,59,48,0.12)', color: 'var(--st-damage)' }
                                : item.result === 'OK'
                                  ? { background: 'rgba(22,163,74,0.12)', color: '#16a34a' }
                                  // ติ๊กแล้วแต่ไม่มีผลตรวจ (ปิดจากทางอื่น) — บอกตามจริง
                                  : { background: 'var(--chip)', color: 'var(--muted)' }) }}>
                                {item.result ?? 'เสร็จแล้ว'}
                              </span>
                            ) : (
                              <StagePill stage={item.stage} drivingBy={item.drivingBy} atStation="พร้อมตรวจ" />
                            )}
                            {item.done && <CheckedByLine by={item.checkedBy} at={item.checkedAt}
                              tone={item.result === 'NG' ? 'var(--st-damage)' : item.result === 'OK' ? '#16a34a' : 'var(--muted)'} />}
                          </div>
                        </button>
                      </div>
                    ))}
                  </div>
                  {queueVisible < queueCars.length && (
                    <button className="w-full py-2.5 border-t hairline text-[12.5px] font-semibold text-center"
                      style={{ borderColor: 'var(--line)', color: 'var(--brand)' }}
                      onClick={() => setQueueVisible(n => n + QUEUE_PAGE_SIZE)}>
                      โหลดเพิ่ม ({queueCars.length - queueVisible} คันที่เหลือ)
                    </button>
                  )}
                  </>
                  )
                })())}
              </div>
            )
          })}
        </div>
      )}

      {/* VIN chosen but the unit row is still syncing from the cloud (fresh app
          load) — show a loader instead of a blank screen; it fills in on arrival. */}
      {vin && !unit && !justOk && (
        <div className="panel p-5 fade-up text-center" style={{ color: 'var(--muted)' }}>
          <div className="flex items-center justify-center gap-2.5">
            <RefreshCw size={16} className="animate-spin" />
            <span className="text-[13px] font-semibold">กำลังโหลดข้อมูลรถ {vin.slice(-6)}…</span>
          </div>
          <button onClick={() => fetchUnitFallback(vin)} className="btn btn-ghost mt-3 text-[12px] py-1.5 px-3">
            โหลดช้า? กดลองใหม่
          </button>
        </div>
      )}

      {unit && (
        <div className="space-y-3 fade-up">
          <UnitCard unit={unit} accent={accent} readings={trackingRows.find(r => r.vin === unit.vin)?.cells ?? {}} />
          {/* ค่าที่บันทึกไว้ผิดปกติ (แบต < 20% · ไมล์ > 35 km · ลมยางต่ำ) → เตือนครั้งเดียวต่อการสแกน (07/12) */}
          {(() => {
            const bad = readingAlerts(trackingRows.find(r => r.vin === unit.vin)?.cells)
            return bad.length && mileAck !== unit.vin
              ? <ReadingsAlert vin={unit.vin} model={unit.modelName} alerts={bad} onConfirm={() => setMileAck(unit.vin)} />
              : null
          })()}

          {/* station context — which queue this scan records into (one compact card:
              label · queue name that wraps normally · status pill on the right) */}
          {activeProc && (
            <div className="panel p-3" style={{ borderLeft: '4px solid #7c3aed' }}>
              <div className="flex items-start gap-2.5">
                <ClipboardList size={16} className="shrink-0" style={{ color: '#7c3aed', marginTop: 2 }} />
                <div className="flex-1 min-w-0">
                  <div className="text-[10.5px] font-bold uppercase tracking-wide" style={{ color: '#7c3aed' }}>สถานี</div>
                  <div className="font-bold text-[13px] leading-snug break-words mt-0.5">{activeProc.queue.name}</div>
                </div>
                {procStage === 'checked' ? (
                  <span className="badge shrink-0 font-bold text-[11px] flex items-center gap-1"
                    style={{ background: activeProc.item.result === 'NG' ? 'rgba(220,38,38,0.1)' : 'rgba(22,163,74,0.12)', color: activeProc.item.result === 'NG' ? 'var(--st-damage)' : 'var(--st-yard)' }}>
                    {activeProc.item.result === 'NG' ? <XCircle size={13} /> : <ShieldCheck size={13} />}{activeProc.item.result}
                  </span>
                ) : drivingNow(activeProc.item) ? (
                  <span className="badge shrink-0 font-bold text-[11px] flex items-center gap-1"
                    style={{ background: 'rgba(37,99,235,0.12)', color: '#2563eb' }}>
                    <Navigation size={12} />Driving
                  </span>
                ) : (
                  <span className="badge shrink-0 font-bold text-[11px] flex items-center gap-1"
                    style={{ background: 'rgba(217,119,6,0.12)', color: '#d97706' }}>
                    <Clock size={12} />Waiting
                  </span>
                )}
              </div>
              <div className="text-[11.5px] mt-2 pl-[26px]" style={{ color: 'var(--muted)' }}>
                {procStage === 'checked'
                  ? <>บันทึกแล้ว · ผล <b style={{ color: activeProc.item.result === 'NG' ? '#dc2626' : 'var(--st-yard)' }}>{activeProc.item.result}</b></>
                  : drivingNow(activeProc.item)
                    ? <>กำลังขับโดย <b style={{ color: '#2563eb' }}>{drivingNow(activeProc.item)}</b></>
                    : procStage === 'at-station' ? 'รถถึงสถานีแล้ว · พร้อมบันทึก OK / NG' : 'ยังไม่ได้นำรถเข้าสถานี (บันทึกได้)'}
              </div>
            </div>
          )}
          {!activeProc && unit.inspected && realDefects(unit.damages).length === 0 && (
            <div className="panel p-3 flex items-center gap-2 font-semibold text-[13.5px]" style={{ color: 'var(--st-yard)' }}>
              <ShieldCheck size={17} /> ผ่านการตรวจแล้ว (OK)
            </div>
          )}

          {/* ── Walk around (gate-in) result — so PDI sees the damages found ── */}
          <PhotoLoadHint vin={unit.vin} damages={unit.damages} />
          {walkDmgs.length === 0 ? (
            <div className="panel p-3 flex items-center gap-2 font-semibold text-[13.5px]" style={{ color: 'var(--st-yard)' }}>
              <ShieldCheck size={17} /> Walk around · OK
            </div>
          ) : (
            <div className="panel overflow-hidden">
              <div className="px-4 py-2.5 border-b hairline text-[12.5px] font-bold flex items-center gap-2"
                style={{ background: '#fff8f8', color: 'var(--st-damage)' }}>
                <AlertTriangle size={14} /> Walk around · NG ({walkDmgs.length})
              </div>
              <div className="p-3 space-y-2">
                {openDefectsFirst(walkDmgs).map(d => (
                  <DefectCard key={d.id} d={d}
                    right={<DefectStatusSelect d={d} onChange={s => updateRepairStatus(unit.vin, d.id, s)} />} />
                ))}
              </div>
            </div>
          )}

          {/* Inspection form — PDI and FINAL CHECK share the full station sheet
              AND the same checklist tabs (Overall inspection · Control Stock
              Sheet · Additional Accessories · NG); PM keeps the lighter panel. */}
          {/* key={vin} — the panels hold local form state (checklist ticks,
              measurements); without a key, scanning the next car keeps the
              previous car's entries and saves them onto the wrong VIN. */}
          {types.includes('PDI') || types.includes('FINAL') ? (
            <StationSheet
              key={unit.vin}
              unit={unit}
              row={trackingRows.find(r => r.vin === unit.vin) ?? null}
              activeProc={activeProc}
              onSaved={onSaved}
              stationTitle={title}
              accent={accent}
              tabs={FINAL_CHECK_TABS}
              stationType={types.includes('PDI') ? 'PDI' : 'FINAL'}
            />
          ) : (
            <FinalCheckPanel
              key={unit.vin}
              unit={unit}
              row={trackingRows.find(r => r.vin === unit.vin) ?? null}
              activeProc={activeProc}
              canRecord={canRecord}
              onSaved={onSaved}
              stationTitle={title}
              accent={accent}
            />
          )}

          {/* NG added later at PDI / by mechanic (walk-around NG is shown above) */}
          {otherDmgs.length > 0 && (
            <div className="panel overflow-hidden">
              <div className="px-4 py-2.5 border-b hairline text-[12px] font-semibold flex items-center gap-2"
                style={{ background: '#fff8f8', color: 'var(--st-damage)' }}>
                <AlertTriangle size={13} /> NG เพิ่มเติม · PDI / ช่าง ({otherDmgs.length})
              </div>
              <div className="p-3 space-y-2">
                {openDefectsFirst(otherDmgs).map(d => (
                  <DefectCard key={d.id} d={d}
                    right={<DefectStatusSelect d={d} onChange={s => updateRepairStatus(unit.vin, d.id, s)} />} />
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// ── mechanic view ─────────────────────────────────────────────────────────────
/** ช่าง (REPAIR) and งานพิเศษ (SPECIAL) are separate menu tiles — same free-form
 *  "assigned queue → scan → fix NG" screen, scoped to just the ONE queue type
 *  each tile is for, so a mechanic isn't shown special-work cars and vice versa. */
function MechanicView({ types, accent, stationLabel, emptyLabel, okNgMode = false }: {
  types: Extract<QueueType, 'REPAIR' | 'SPECIAL'>[]
  accent: string
  stationLabel: string
  emptyLabel: string
  /** งานพิเศษ (lot inspection, e.g. "ตรวจสอบแผ่น PGF ATTO2") is a pass/fail
   *  count, not a defect-repair queue — scanning a car shows just OK / NG
   *  against its own queue item (recordCheck), same as PDI/PM/FINAL, instead
   *  of the free-form "+ADD DEFECT" form ช่าง (REPAIR) uses. */
  okNgMode?: boolean
}) {
  const units = useSiteUnits()
  const trackingRows = useSiteRows()
  const allQueues = useSiteQueues()
  const { loadFromIdb } = useTracking()
  const { addDamage, removeDamage, updateRepairStatus, setInspected, toast, loadFromSupabase, currentUser } = useYardPick('addDamage', 'removeDamage', 'updateRepairStatus', 'setInspected', 'toast', 'loadFromSupabase', 'currentUser')
  const { recordCheck } = useOps()
  const { block: blockGate, modal: gateModal } = useNotGatedIn()
  const sites = useYard(s => s.sites)
  const currentSite = useYard(s => s.currentSite)
  useEffect(() => { loadFromIdb() }, [loadFromIdb])
  const [vin, setVin] = useState<string | null>(null)
  const [showForm, setShowForm] = useState(false)

  const unit = vin ? units.find(u => u.vin === vin) ?? null : null

  // ONLY assigned queues from the Operation page appear here, and only this
  // tile's own queue type (types). The old auto-generated "every in-yard car
  // with an open NG" list flooded the screen with hundreds of VINs nobody was
  // assigned to fix today; scanning a car still opens its NG list directly.
  const repairQueues = useMemo(
    () => allQueues.filter(q => {
      if (isSequenceQueue(q) || isPreGateInQueue(q) || isEmptyQueue(q) || isQueueComplete(q)) return false
      return types.includes(queueTypeOf(q) as 'REPAIR' | 'SPECIAL')
    }),
    [allQueues, types],
  )
  // scan should resolve against this station's own assigned queue(s) first —
  // a handful of VINs, not the whole site — falling back to a full search
  // only when the scan misses here
  const repairQueueVins = useMemo(() => {
    const s = new Set<string>()
    for (const q of repairQueues) for (const it of q.items) if (itemPendingIn(q, it)) s.add(it.vin)
    return s
  }, [repairQueues])
  const repairQueueUnits = useMemo(() => units.filter(u => repairQueueVins.has(u.vin)), [units, repairQueueVins])
  const repairQueueRows = useMemo(() => trackingRows.filter(r => repairQueueVins.has(r.vin)), [trackingRows, repairQueueVins])
  // งานพิเศษ only: which queue item (of this tile's own type) this car is
  // waiting on — recordCheck needs the queue id, not just the VIN
  // งานพิเศษ: รถที่คนขับคืนช่องแล้ว (done) แต่ยังไม่ได้บันทึกที่เมนูนี้ ยังบันทึกได้ (itemPendingIn)
  const activeProc = useMemo(() => (okNgMode && unit ? activeProcess(unit.vin, repairQueues, itemPendingIn) : null), [okNgMode, unit, repairQueues])
  const [justChecked, setJustChecked] = useState<'OK' | 'NG' | null>(null)

  const onExportQueue = (q: WorkQueue) => {
    exportSpecialQueue(q, trackingRows).catch(e => { console.error('[db] exportSpecialQueue', e); toast('err', 'ออกไฟล์ไม่สำเร็จ ลองใหม่อีกครั้ง') })
  }

  const onScanRef = useRef<(v: string) => void>(() => {})
  const scanNotFound = useCloudNotFound(onScanRef)
  const onScan = (v: string) => {
    let res = resolveForUnit(v, repairQueueUnits, repairQueueRows)
    if (res.type === 'none') res = resolveForUnit(v, units, trackingRows) // not in a queue here — full site search
    if (res.type === 'ambiguous') { toast('err', `พบ ${res.count} คัน — พิมพ์ให้ยาวขึ้น`); return }
    if (res.type === 'none') { scanNotFound(v); return }
    if (res.type === 'notGated') { blockGate(res.vin, res.model); return }
    if (res.type === 'okPending') { toast('ok', 'กำลังโหลดข้อมูลรถ…'); fetchUnitFallback(res.vin) } // unit not synced yet
    setVin(res.vin); setShowForm(false); setJustChecked(null)
  }
  onScanRef.current = onScan
  const saveOkNg = (result: 'OK' | 'NG') => {
    if (!activeProc || !unit) return
    recordCheck(activeProc.queue.id, unit.vin, result, currentUser)
    toast(result === 'OK' ? 'ok' : 'err', `${stationLabel} · ${result} · ${unit.vin.slice(-6)}`)
    setJustChecked(result)
    setTimeout(() => { setVin(null); setJustChecked(null) }, 1200)
  }
  const doRelease = (id: string) => {
    if (!unit) return
    removeDamage(unit.vin, id)
    toast('ok', 'ปลด NG · แก้ไขแล้ว')
    if (unit.damages.length === 1) {
      setInspected(unit.vin, true)
      setTimeout(() => setVin(null), 1500)
    }
  }

  return (
    <div className="space-y-4">
      <VinInput onScan={onScan} accent={accent} />
      {gateModal}

      {/* assigned queues from the Operation page — this tile's own type only */}
      {!unit && (repairQueues.length > 0 ? (
        <AllQueuesBrowser queues={repairQueues} units={units} trackingRows={trackingRows}
          onPick={v => { setVin(v); setShowForm(false); setJustChecked(null) }}
          onExport={okNgMode ? onExportQueue : undefined} />
      ) : (
        <div className="panel p-6 text-center fade-up" style={{ color: 'var(--faint)' }}>
          <Wrench size={26} className="mx-auto mb-2" style={{ color: 'var(--line-strong)' }} />
          <div className="text-[13px] font-semibold" style={{ color: 'var(--muted)' }}>{emptyLabel}</div>
          <div className="text-[12px] mt-1">แอดมินสร้างคิวได้ที่หน้า Operation — หรือสแกน VIN เพื่อเปิดรายการ NG ของคันนั้นได้เลย</div>
        </div>
      ))}

      {unit && okNgMode ? (
        <div className="space-y-3 fade-up">
          <UnitCard unit={unit} accent={accent} />

          {activeProc ? (
            <div className="panel overflow-hidden">
              <div className="px-4 py-3 border-b hairline flex items-center justify-between" style={{ background: `${accent}0d` }}>
                <span className="text-[12.5px] font-semibold" style={{ color: accent }}>{activeProc.queue.name}</span>
                {activeProc.item.stage === 'checked' && (
                  <span className="badge text-[11px] font-bold" style={{
                    background: activeProc.item.result === 'NG' ? 'rgba(220,38,38,0.1)' : 'rgba(22,163,74,0.12)',
                    color: activeProc.item.result === 'NG' ? '#dc2626' : 'var(--st-yard)' }}>
                    ตรวจแล้ว · {activeProc.item.result}
                  </span>
                )}
              </div>
              <div className="p-4 grid grid-cols-2 gap-3">
                <button onClick={() => saveOkNg('OK')}
                  className="h-16 rounded-2xl text-[16px] font-bold flex items-center justify-center gap-2 transition-all active:scale-95"
                  style={justChecked === 'OK' ? { background: '#16a34a', color: '#fff' } : { background: 'rgba(22,163,74,0.1)', color: '#16a34a' }}>
                  <CheckCircle2 size={20} /> OK
                </button>
                <button onClick={() => saveOkNg('NG')}
                  className="h-16 rounded-2xl text-[16px] font-bold flex items-center justify-center gap-2 transition-all active:scale-95"
                  style={justChecked === 'NG' ? { background: '#dc2626', color: '#fff' } : { background: 'rgba(220,38,38,0.1)', color: '#dc2626' }}>
                  <XCircle size={20} /> NG
                </button>
              </div>
            </div>
          ) : (
            <div className="panel p-5 text-center" style={{ color: '#b45309' }}>
              <AlertTriangle size={24} className="mx-auto mb-2" />
              <div className="font-semibold text-[13.5px]">รถคันนี้ไม่อยู่ในคิว{stationLabel}ที่กำลังทำงานอยู่</div>
              <div className="text-[12px] mt-1" style={{ color: 'var(--muted)' }}>ต้องเพิ่มรถเข้าคิวที่หน้า Operation ก่อน จึงจะตรวจ OK / NG ได้</div>
            </div>
          )}
        </div>
      ) : unit && (
        <div className="space-y-3 fade-up">
          <UnitCard unit={unit} accent={accent} />

          <PhotoLoadHint vin={unit.vin} damages={unit.damages} />
          {realDefects(unit.damages).length === 0 ? (
            <div className="panel p-5 text-center" style={{ color: 'var(--st-yard)' }}>
              <CheckCircle2 size={28} className="mx-auto mb-2" />
              <div className="font-semibold text-[13.5px]">ไม่มี NG — รถสภาพดี</div>
            </div>
          ) : (
            <div className="panel overflow-hidden">
              <div className="px-4 py-3 border-b hairline flex items-center justify-between"
                style={{ background: '#fff8f0' }}>
                <span className="text-[12.5px] font-semibold flex items-center gap-1.5" style={{ color: accent }}>
                  <Wrench size={14} /> รายการ NG ที่ต้องแก้ ({realDefects(unit.damages).length})
                </span>
              </div>
              <div className="p-3 space-y-2">
                {openDefectsFirst(realDefects(unit.damages)).map(d => (
                  <DefectCard key={d.id} d={d}
                    right={<DefectStatusSelect d={d} onChange={s => updateRepairStatus(unit.vin, d.id, s)} />} />
                ))}
              </div>
            </div>
          )}

          {!showForm ? (
            <button onClick={() => setShowForm(true)}
              className="w-full h-12 rounded-2xl text-[14px] font-bold flex items-center justify-center gap-2 transition-all active:scale-95"
              style={{ background: '#dc2626', color: '#fff' }}>
              <Plus size={17} /> เพิ่ม NG ใหม่
            </button>
          ) : (
            <DamageForm
              key={unit.vin}
              vin={unit.vin}
              onSaveAll={damages => {
                damages.forEach(d => addDamage(unit.vin, { ...d, source: 'mechanic', station: stationLabel }))
                setInspected(unit.vin, false)
                toast('err', `เพิ่ม NG ${damages.length} รายการ · ${unit.vin}`)
                setShowForm(false)
              }}
              onCancel={() => setShowForm(false)}
            />
          )}
        </div>
      )}
    </div>
  )
}

// ── Gate-out view ────────────────────────────────────────────────────────────
function GateOutView({ day }: { day: string }) {
  const trackingRows = useSiteRows()
  const units = useSiteUnits()
  const queues = useSiteQueues()
  const { loadFromIdb, updateCell, startNewTrip, transferToYard } = useTracking()
  const { toast, currentUser, sites, currentSite, markDeparted } = useYardPick('toast', 'currentUser', 'sites', 'currentSite', 'markDeparted')
  const { confirmSeqGateOut, createGateInQueue } = useOps()
  const { block: blockGate, blockWith, modal: gateModal } = useNotGatedIn()
  const [vin, setVin] = useState<string | null>(null)
  const [dn, setDn] = useState<string | null>(null)      // scanned DN / grouping number
  // a scanned car that belongs to a DIFFERENT grouping — the popup that stops a
  // driver from dispatching a car with the wrong group
  const [wrongGroup, setWrongGroup] = useState<{ vin: string; group: string; plan?: string } | null>(null)
  // one DN number, two kinds of work (lib/groupRuns): the dealer plan and a move to another yard can
  // carry the same number here. The scan asks which one first (dnPick); the DN then lists and accepts
  // only that plan's cars (dnScope). null scope = the number names one kind of work, as always
  const [dnPick, setDnPick] = useState<{ group: string; choices: GroupChoice[] } | null>(null)
  const [dnScope, setDnScope] = useState<GroupChoice | null>(null)
  const [done, setDone] = useState<{ vin: string; label: string } | { group: number } | null>(null)
  // VINs gated out SINCE this DN was opened — a re-scanned Note whose cars all
  // left earlier gets a grey, dead "already recorded" button, not a second green
  // "confirm the group" that re-records a dispatch that already happened
  const [sessionOut, setSessionOut] = useState<string[]>([])

  useEffect(() => { loadFromIdb() }, [loadFromIdb])

  const seqClosed = useOps(s => s.closed)
  // the run list follows the date picked in the station header: every delivery run planned for that
  // day stays listed — finished (gated-out cars grey) or archived alike — so the gate can look back.
  // On today, runs still unfinished from earlier days sit behind a button (current work, not history)
  const seqAll = useMemo(() => queues.filter(q => isSequenceQueue(q) && !isEmptyQueue(q)), [queues])
  const seqQueues = useMemo(() => seqAll.filter(q => seqPlanDay(q.name, q.createdAt) === day)
    .sort((a, b) => Number(isQueueComplete(a)) - Number(isQueueComplete(b)) || b.createdAt - a.createdAt), [seqAll, day])
  const isToday = day === dayKeyOf(new Date())
  const seqCarried = useMemo(() => (isToday
    ? seqAll.filter(q => seqPlanDay(q.name, q.createdAt) < day && !isQueueComplete(q) && !seqClosed[q.id]).sort((a, b) => b.createdAt - a.createdAt)
    : []), [seqAll, isToday, day, seqClosed])
  const [showCarried, setShowCarried] = useState(false)
  const row = vin ? (trackingRows.find(r => r.vin === vin) ?? null) : null
  const seqHit = useMemo(() => findSeqItem(vin, queues), [vin, queues])
  // for bulk DN matching below — see buildSeqGroupIndex
  const seqGroupIndex = useMemo(() => buildSeqGroupIndex(queues), [queues])
  // grouping code → the open delivery run that carries it in this yard (first wins, same as the
  // queue reconciler's runOfGroup). A car whose sheet row puts it on that DN but that has no open
  // item there — the item was stamped "gone" by an earlier gate-out that was later undone (those
  // stamps are permanent), or the car once left this yard and came back so the reconciler never
  // re-adds it — is put back on that run when it is scanned at the gate (see restoreToRun)
  const runOfGroup = useMemo(() => {
    const m = new Map<string, WorkQueue>()
    for (const q of queues) {
      if (!isSequenceQueue(q) || seqClosed[q.id]) continue
      for (const i of q.items) { const g = normGroup(i.group); if (g && !m.has(g)) m.set(g, q) }
    }
    return m
  }, [queues, seqClosed])
  // where the car actually stands, so the gate can go fetch it — the yard name
  // alone ("NYB2 Phase 2") never told anyone which lane to walk to
  const parked = vin ? units.find(u => u.vin === vin) : undefined
  const parkedAt = parked?.block && parked.row && parked.slot
    ? `${blockCode(parked.block)}${String(parked.slot).padStart(2, '0')}.${parked.row}`
    : ''

  // ── DN (grouping) scan → every car on that Delivery Note ──────────────────
  // The DN's Trip No barcode carries the grouping number, so one scan of the
  // printed sheet lists the whole run and the gate ticks off what actually left.
  // แผนของ DN นี้ (รายการในคิวส่งรถที่ยังเปิดของยาร์ดนี้ ที่ group ตรง) — ใบ DN ที่พิมพ์จากหน้า Grouping
  // พิมพ์ตามแผนนี้ รถทุกคันบนกระดาษจึงต้องขึ้นที่สถานีด้วย ไม่ว่าแถวรถจะเป็นของยาร์ดไหน
  // (30 ต.ค.: DN SJWD261029-071 กระดาษ 7 คัน สถานีขึ้น 4 — คันที่แถวยังเป็นของยาร์ดอื่นถูกซ่อนไปเฉย ๆ)
  const allRows = useTracking(s => s.rows)
  const dnPlan = useMemo(() => {
    const m = new Map<string, QueueItem>()
    if (!dn) return m
    for (const q of queues) {
      if (!isSequenceQueue(q) || seqClosed[q.id] || (dnScope && !dnScope.runIds.includes(q.id))) continue
      for (const i of q.items) if (normGroup(i.group) === dn && !m.has(i.vin)) m.set(i.vin, i)
    }
    return m
  }, [dn, queues, seqClosed, dnScope])
  const scopeVins = useMemo(() => (dnScope ? new Set(dnScope.vins) : null), [dnScope])
  const dnCars = useMemo(() => {
    if (!dn) return []
    const here = trackingRows.filter(r => rowGroupFast(r, seqGroupIndex) === dn && (!scopeVins || scopeVins.has(r.vin)))
    const siteVins = new Set(trackingRows.map(r => r.vin))
    // รถในแผนที่แถวไม่ได้เป็นของยาร์ดนี้ — ขึ้นในรายการพร้อมเหตุผล ยิงออกจากที่นี่ไม่ได้จนกว่าจะ Gate-in ที่นี่
    // (แถวของยาร์ดนี้ที่เลข Grouping เป็นของกลุ่มอื่นไม่นับ — ตัวซิงก์คิวย้ายรถตามเลขในชีต และด่านผิด Grouping ยังกันไว้)
    const away = [...dnPlan.entries()].filter(([vin]) => !siteVins.has(vin)).map(([vin, item]) => {
      const fr = allRows[vin]
      const gone = !!item.gatedOut || (!!fr && departedFromSite(fr.cells, currentSite, sites))
      const yard = fr ? rowYardName(fr, sites) || 'ยาร์ดอื่น' : ''
      // ช่องตำแหน่งบอกชื่อยาร์ดของแถวอยู่แล้ว ป้ายจึงสั้นพอสำหรับจอมือถือ
      const reason = gone ? '' : fr ? 'ยังไม่ Gate-in ที่นี่' : 'ไม่พบข้อมูลรถ'
      return {
        vin,
        model: fr?.cells['Model name'] || fr?.cells['Model'] || item.model || '—',
        color: fr?.cells['Color'] || item.color || '—',
        location: yard || '—',
        // ออกจากยาร์ดนี้ไปแล้ว = Gate-out ของยาร์ดนี้ (สถานะในแถวตอนนี้เป็นของยาร์ดปลายทาง)
        status: gone ? 'Gate-out' : (fr?.cells['Car Status'] ?? '').trim() || '—',
        gone,
        ready: false,
        reason,
      }
    })
    return here
      .map(r => {
        const u = units.find(x => x.vin === r.vin)
        const status = (r.cells['Car Status'] ?? '').trim()
        const gone = hasLeftGate(r.cells) // shared rule — also catches import-only gate-outs
        // a car with no open item still counts as planned when its DN has an open run here —
        // scanning it puts it back on that run (restoreToRun)
        const inSeq = seqGroupIndex.has(r.vin) || runOfGroup.has(dn)
        // same rule as the single-VIN scan: only a car planned in an open
        // Grouping-to-Dealer queue, and actually gated in, may leave
        const reason = gone ? '' : !inSeq ? 'ไม่มีคิวงาน' : !isGatedInStatus(status) ? 'ยังไม่ Gate-in' : ''
        return {
          vin: r.vin,
          model: r.cells['Model name'] || r.cells['Model'] || u?.modelName || '—',
          color: r.cells['Color'] || u?.color || '—',
          location: yardLocFull(u) || r.cells['Location yard'] || '—',
          status: status || '—',
          gone,
          ready: !gone && !reason,
          reason,
        }
      })
      .concat(away)
      .sort((a, b) => byYardLocation(a.location, b.location))
  }, [dn, trackingRows, units, seqGroupIndex, runOfGroup, dnPlan, allRows, currentSite, sites, scopeVins])

  // dnCars can only .filter() rows that already exist HERE — a car whose queue
  // item carries this DN's group but whose tracking row never synced to this
  // device is invisible to it no matter how the matching logic is written.
  // Ask the cloud for exactly those rows once the DN opens, same fallback
  // fetchTrackingRowsByVin/adoptCloudRows cloudRescan already uses on a failed
  // single-VIN scan — dnCars re-filters itself once the row lands.
  useEffect(() => {
    if (!dn || !isConfigured()) return
    // แถวที่เครื่องนี้มีอยู่แล้ว (ยาร์ดไหนก็ได้) ไม่ต้องดึงซ้ำ — รถในแผนที่แถวเป็นของยาร์ดอื่นขึ้นในรายการจากแถวนั้น
    const known = new Set(Object.keys(useTracking.getState().rows))
    for (const q of queues) {
      if (!isSequenceQueue(q) || (dnScope && !dnScope.runIds.includes(q.id))) continue
      for (const i of q.items) {
        if (i.done || known.has(i.vin) || normGroup(i.group) !== dn) continue
        const last = cloudLookups.get(i.vin) ?? 0
        if (Date.now() - last < 8000) continue
        cloudLookups.set(i.vin, Date.now())
        fetchTrackingRowsByVin(i.vin)
          .then(rows => { if (rows.length) useTracking.getState().adoptCloudRows(rows) })
          .catch(() => {})
      }
    }
  }, [dn, queues, trackingRows, dnScope])

  const dnGone = dnCars.filter(c => c.gone).length

  const onScanDn = (raw: string) => {
    const g = normGroup(raw)
    if (!g) return
    const n = trackingRows.filter(r => rowGroupFast(r, seqGroupIndex) === g).length
      + queues.reduce((k, q) => k + (isSequenceQueue(q) && !seqClosed[q.id] ? q.items.filter(i => normGroup(i.group) === g).length : 0), 0)
    if (!n) { toast('err', `ไม่พบ DN / เลข Grouping: ${raw}`); return }
    // the same number on a dealer plan AND a move to another yard → ask which one before listing cars
    const choices = groupChoices(queues.filter(q => isSequenceQueue(q) && !seqClosed[q.id]), g, sites)
    if (choices.length > 1) { setDnPick({ group: g, choices }); return }
    openDn(g, null)
  }
  const openDn = (g: string, scope: GroupChoice | null) => {
    setDnPick(null); setVin(null); setDn(g); setDnScope(scope); setSessionOut([])
  }
  const closeDn = () => { setDn(null); setDnScope(null) }

  /** Put a car the open DN plans back on that DN's run (fresh waiting item, the run's lane / dealer). */
  const restoreToRun = (vinToRestore: string): boolean => {
    // a DN opened for one plan puts the car back on THAT plan's run, never on the other kind's
    const run = !dn ? undefined : dnScope
      ? (queues.find(q => dnScope.runIds.includes(q.id) && q.items.some(i => i.vin === vinToRestore))
        ?? queues.find(q => q.id === dnScope.runIds[0]))
      : runOfGroup.get(dn)
    if (!run) return false
    const mate = run.items.find(i => normGroup(i.group) === dn)
    const ok = useOps.getState().reviveVin(run.id, vinToRestore, { group: mate?.group || dn || undefined, laneLoad: mate?.laneLoad, dest: mate?.dest })
    if (ok) toast('ok', `ใส่ ${vinToRestore.slice(-6)} กลับเข้าคิวงาน ${run.name} แล้ว`)
    return ok
  }

  const onScanRef = useRef<(v: string) => void>(() => {})
  const scanNotFound = useCloudNotFound(onScanRef)
  // VIN scan INSIDE a scanned DN — the operator walks to the physical car and
  // scans it there, so what leaves the gate is exactly what the Note says.
  const onScan = (v: string) => {
    if (!dn) return
    // the DN barcode shot into this field switches to that Note
    if (trackingRows.some(r => normGroup(r.cells[GROUP_KEY]) === normGroup(v))) { onScanDn(v); return }
    // 19/12: inside a DN a few last digits are enough — they are matched against THIS DN's cars first (6–7 cars,
    // where 3–4 digits are already unique), so a code that will not scan at night is typed in a second
    if (/^\d{3,8}$/.test(v) && !trackingRows.some(x => x.vin === v)) {
      const inDn = dnCars.filter(c => c.vin.endsWith(v))
      if (inDn.length === 1) { onScan(inDn[0].vin); return }
      if (inDn.length > 1) { toast('err', `ใน DN นี้มี ${inDn.length} คันที่ลงท้าย ${v} — พิมพ์เพิ่มอีกตัว`); return }
    }
    let r = trackingRows.find(x => x.vin === v)
    if (!r && v.length <= 8) {
      const hits = trackingRows.filter(x => x.vin.endsWith(v))
      if (hits.length === 1) r = hits[0]
      else if (hits.length > 1) { toast('err', `พบ ${hits.length} คัน — พิมพ์ให้ยาวขึ้น`); return }
    }
    if (!r) {
      // รถที่ DN นี้วางแผนไว้ แต่แถวยังเป็นของยาร์ดอื่น — บอกตรง ๆ ว่าต้อง Gate-in ที่นี่ก่อน
      const planned = [...dnPlan.keys()].find(x => x === v || (v.length <= 8 && x.endsWith(v)))
      const fr = planned ? allRows[planned] : undefined
      if (planned && fr) {
        blockWith(planned, fr.cells['Model name'] ?? fr.cells['Model'] ?? '', 'รถยังไม่ Gate-in ที่ยาร์ดนี้',
          <>รถคันนี้อยู่ใน DN <b style={{ color: 'var(--brand)' }}>{dn}</b> แต่ข้อมูลรถยังเป็นของ <b style={{ color: 'var(--brand)' }}>{rowYardName(fr, sites) || 'ยาร์ดอื่น'}</b><br />
            ให้ยิง Gate-in ที่สถานี Gate-in ของยาร์ดนี้ก่อน แล้วจึงยิง Gate-out</>)
        return
      }
      scanNotFound(v); return
    }
    // the whole point of scanning at the car: a car whose grouping is not THIS
    // DN must never slip into the load — stop it with a popup, not a quiet toast
    if (rowGroup(r, queues) !== dn) {
      setWrongGroup({ vin: r.vin, group: (r.cells[GROUP_KEY] ?? '').trim() || (findSeqItem(r.vin, queues)?.item.group ?? '') })
      return
    }
    // same number, other plan: a DN opened as "Grouping for delivery" must not load a car of the move
    // to another yard that happens to share the number (or the other way round). A car on neither run
    // still passes when its own Delivery Location is this plan's kind (restoreToRun puts it back)
    if (dnScope && !dnScope.vins.includes(r.vin)) {
      const dl = (r.cells['Dealer Location'] ?? '').trim()
      if (!dl || destPurpose(dl, sites) !== dnScope.purpose) {
        const other = groupChoices(queues.filter(q => isSequenceQueue(q) && !seqClosed[q.id]), dn, sites).find(c => c.vins.includes(r.vin))
        setWrongGroup({ vin: r.vin, group: dn, plan: other?.label ?? (dl ? purposeLabel(destPurpose(dl, sites), sites) : undefined) })
        return
      }
    }
    const model = r.cells['Model name'] ?? r.cells['Model'] ?? ''
    const status = (r.cells['Car Status'] ?? '').trim()
    // a car the gate already released must never be stamped out a second time —
    // the popup names who scanned it and when, and the block only lifts once
    // the car's status is back to In Yard (a re-scan would re-run doGateOut:
    // fresh timestamp, queue re-confirm, another slot release)
    if (hasLeftGate(r.cells)) {
      // no field-name matching needed: only a Car Status change ever writes
      // these values, and reversed order finds the LATEST gate-out
      const ev = [...roundHistory(r)].reverse()
        .find(h => h.to === 'Pre Gate-out' || h.to === 'Gate-out')
      const when = ev?.at ? fmtHistAt(ev.at)
        : (r.cells['Gate Out time stamp'] || r.cells['Gate Out Date'] || '').trim()
      blockWith(r.vin, model, 'รถ Gate-out ไปแล้ว',
        <>รถคันนี้ถูกยิง Gate-out ไปแล้ว{ev?.by ? <> โดย <b style={{ color: 'var(--brand)' }}>{ev.by}</b></> : null}
          {when ? <><br />วันที่ <b style={{ color: 'var(--brand)' }}>{when}</b></> : null}<br />
          ไม่สามารถยิงซ้ำได้ จนกว่าสถานะรถจะกลับเป็น <b style={{ color: 'var(--brand)' }}>In Yard</b></>)
      return
    }
    // Gate-out follows the delivery run: only a car listed in an open
    // Grouping-to-Dealer queue may leave, so nothing walks out of the yard
    // without being planned. A car this DN plans (its sheet row carries the
    // number, checked above) whose own item went missing is put back on the run.
    const inSeq = !!findSeqItem(r.vin, queues) || restoreToRun(r.vin)
    if (!inSeq) {
      blockWith(r.vin, model, 'ไม่มีคิวงาน Gate-out',
        <>Grouping <b style={{ color: 'var(--brand)' }}>{dn}</b> ยังไม่มีคิวงานส่งมอบ (<b style={{ color: 'var(--brand)' }}>Grouping to Dealer</b>) ที่เปิดอยู่ในยาร์ดนี้<br />
          ให้แอดมินนำเข้าไฟล์ Grouping แล้วสร้างคิวงานในหน้า Grouping ก่อน จึงจะ Gate-out ได้</>)
      return
    }
    // cars in a delivery sequence may sit at Wash/lane statuses that aren't in
    // the generic "gated-in" set — those are fine; a car that never gated in is not
    if (!isGatedInStatus(status)) { blockGate(r.vin, model); return }
    setVin(r.vin) // dn stays — after this car confirms, the next scan continues the Note
  }
  onScanRef.current = onScan

  // Ops-scan gate-out → "Gate-out" right away (admin 17/11). It used to write "Pre Gate-out", which only
  // became Gate-out at the next 09:30 flush; a car the gate has scanned out has left. A car that is staying
  // in the preload lane for its truck is confirmed Preload instead (the button under this one), and a
  // mistaken gate-out is undone from the Unit List (ยกเลิก Gate-out → In Yard). Cars already sitting at
  // "Pre Gate-out" from before still flush at 09:30 as they always did (deriveCarStatus).
  const stamp = (now: Date) =>
    `${now.getDate().toString().padStart(2, '0')}/${(now.getMonth() + 1).toString().padStart(2, '0')}/${now.getFullYear()} ${now.getHours().toString().padStart(2, '0')}:${now.getMinutes().toString().padStart(2, '0')}`

  // ปลายทางเป็น yard อื่นของแอปเอง (ไม่ใช่ดีลเลอร์จริง) → ย้ายรถเข้า Pre Gate-in ที่ปลายทางในคราวเดียว
  // ให้ปลายทางยิงรับรถได้เลย · ดีลเลอร์จริงก็ Gate-out ทันทีเช่นกัน (17/11)
  const transferDest = row ? deliveryDestinationSite(row.cells['Dealer Location'] || '', sites) : undefined
  const curSiteOfRow = row ? (row.site ?? siteIdForLocation(row.cells, sites)) : undefined
  const isYardTransfer = !!transferDest && transferDest.id !== curSiteOfRow
  // Self drive (09/12): the car is driven to the other yard by a person — dashboard photo, mileage, battery
  // and who drives are recorded at this gate, and the destination's Gate-in records the arrival
  const [selfDrive, setSelfDrive] = useState(false)
  const [sdForm, setSdForm] = useState<SelfDriveForm>(() => blankSelfDrive(currentUser))
  const [sdMissing, setSdMissing] = useState(false)
  useEffect(() => { setSelfDrive(false); setSdForm(blankSelfDrive(currentUser)); setSdMissing(false) }, [vin, currentUser])

  // ค่าผิดปกติ (แบต < 20% · ไมล์ > 35 km · ลมยางต่ำ): Gate-out ต้องกดยืนยันอีกครั้งใน popup ก่อนปล่อยรถ (07/12)
  const [mileOut, setMileOut] = useState<ReadingAlert[] | null>(null)
  const askGateOut = () => {
    if (!row) return
    if (isYardTransfer && selfDrive && !selfDriveReady(sdForm, 'out')) { setSdMissing(true); toast('err', 'Self drive: ถ่ายรูปหน้าปัด ใส่เลขไมล์ และชื่อคนขับก่อน'); return }
    const bad = readingAlerts(row.cells)
    if (bad.length) { setMileOut(bad); return }
    doGateOut()
  }
  const doGateOut = () => {
    if (!row) return
    const now = new Date()
    const ts = stamp(now)
    // snapshot the slot this car is leaving BEFORE markDeparted clears it — a
    // reprinted Grouping / find-car sheet still needs to say where it stood
    const lastLoc = yardLocCode(parked)
    // ข้ามยาร์ด: เขียนแถวครั้งเดียว (Gate-out + ปิดรอบ + ย้ายป้ายไซต์ + ป้ายต้นทาง) ผ่าน transferToYard
    // เดิมเป็น updateCell หลายครั้ง + startNewTrip ต่อกัน แต่ละครั้งส่งขึ้นคลาวด์แยก — แถวกลางทางที่ป้ายยังเป็นยาร์ดนี้
    // ถึงปลายทางทีหลังแถวสุดท้ายได้ ยาร์ดนี้เลยเห็นรถเป็น Pre Gate-in ของตัวเองอีกรอบ
    // ป้ายต้นทาง (GATE_OUT_ORIGIN_*) transferRow จดให้เอง จึงไม่ต้องเขียนที่นี่
    // ปล่อยช่องจอดก่อนย้ายป้ายเสมอ (เหมือนลำดับเดิม): moveUnitsToSite ตั้ง unit เป็น EXPECTED ของยาร์ดปลายทาง
    // ถ้า markDeparted มาทีหลังจะเขียน DEPARTED ทับ unit ของปลายทาง
    if (isYardTransfer) {
      markDeparted(row.vin)
      if (seqHit) confirmSeqGateOut(seqHit.queue.id, row.vin, currentUser)
    }
    let transferred = false
    // self drive: the departure rides in the same single write as the Gate-out (transferToYard opts.cells)
    const sdCells = isYardTransfer && selfDrive
      ? departCells({ from: sites.find(x => x.id === currentSite)?.name ?? '', to: transferDest!.name, driver: sdForm.driver, km: sdForm.km, soc: sdForm.soc, photo: sdForm.photo, at: now.getTime() })
      : undefined
    if (isYardTransfer) {
      transferred = transferToYard(row.vin, transferDest!.id, {
        at: now.getTime(), queue: false,
        gateOut: { stampText: ts, at: now.getTime(), lastLocation: lastLoc || undefined },
        cells: sdCells,
        // marks the destination's waiting round as this drive's own (lib/selfDrive awaitingArrival)
        after: sdCells ? openDriveMark(now.getTime()) : undefined,
      })
      if (transferred && sdCells && sdForm.photo.startsWith('data:')) useTracking.getState().setCellNoHistory(row.vin, SD.outPhoto, sdForm.photo)
    }
    if (!transferred) {
      updateCell(row.vin, 'Car Status', 'Gate-out')
      updateCell(row.vin, 'Gate Out time stamp', ts)
      updateCell(row.vin, 'Gate Out Time', String(now.getTime())) // epoch of the scan
      if (lastLoc) updateCell(row.vin, LAST_LOCATION_KEY, lastLoc)
    }
    if (!isYardTransfer) {
      markDeparted(row.vin) // release the parking slot — the car left it for the preload lane
      // close the delivery-sequence item too, if this car belongs to one
      if (seqHit) confirmSeqGateOut(seqHit.queue.id, row.vin, currentUser)
    }
    // yard-to-yard: the gate operator's tap is what the other yard's Pre Gate-in
    // board is waiting on, not the next 60-วิ sweep tick (App.tsx still catches
    // any case that slips through here)
    if (isYardTransfer) {
      if (!transferred) {
        // ทางถอย: ย้ายแบบก้อนเดียวไม่สำเร็จ (เช่นไม่รู้จักยาร์ดปลายทาง) → ลำดับเดิม
        updateCell(row.vin, GATE_OUT_ORIGIN_SITE_KEY, currentSite ?? '')
        updateCell(row.vin, GATE_OUT_ORIGIN_AT_KEY, String(now.getTime()))
        startNewTrip(row.vin, { yard: transferDest!.name, keepQueueProgress: true })
        // the fallback did not carry the Self drive departure — write it on the new waiting round
        if (sdCells) useTracking.getState().updateCells(row.vin, { ...sdCells, ...openDriveMark(now.getTime()) })
      }
      // แปะเข้าคิวงาน Gate-in ที่ปลายทางด้วย ไม่งั้นการ์ด "Pre Gate-in" ที่นั่น
      // จะเห็นแค่ "(รอ Gate-in · ยังไม่มีคิวงาน)" เหมือนรถลอยไม่มีที่มา —
      // createGateInQueue หาคิวชื่อเดียวกันที่ยังเปิดอยู่แล้วแปะเพิ่ม ไม่สร้างซ้ำ
      // ชื่อคิวขึ้นต้นด้วยยาร์ด "เจ้าของคิว" เสมอ — คิวนี้เป็นของปลายทาง
      const originName = sites.find(s => s.id === currentSite)?.name ?? currentSite ?? ''
      createGateInQueue(`(${transferDest!.name} · shuttle · จาก ${originName})`, [row.vin], currentUser, transferDest!.id)
    }
    setSessionOut(prev => [...prev, row.vin]) // this Note session did real work
    setDone({ vin: row.vin, label: 'Gate-out' }); setVin(null)
  }

  // Confirm Preload → the car has NOT left; it stays parked in the preload lane waiting for its truck.
  const doPreload = () => {
    if (!row) return
    updateCell(row.vin, 'Car Status', 'Preload')
    setDone({ vin: row.vin, label: 'Preload' }); setVin(null)
  }

  return (
    <div className="space-y-4">
      {done && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-6"
          style={{ background: 'rgba(0,0,0,0.45)', backdropFilter: 'blur(3px)' }}
          onClick={() => setDone(null)}>
          <div className="panel p-6 w-full max-w-xs text-center fade-up" onClick={e => e.stopPropagation()}>
            {'group' in done ? (
              <>
                <div className="w-14 h-14 rounded-full flex items-center justify-center mx-auto mb-3"
                  style={{ background: 'rgba(22,163,74,0.15)' }}>
                  <CheckCircle2 size={28} style={{ color: '#16a34a' }} />
                </div>
                <div className="text-[20px] font-extrabold mb-1" style={{ color: '#16a34a' }}>ยืนยัน Gate-out ครบกลุ่มแล้ว!</div>
                <div className="text-[14px] font-bold mb-5" style={{ color: 'var(--muted)' }}>{done.group} คัน</div>
              </>
            ) : (
              <>
                <div className="w-14 h-14 rounded-full flex items-center justify-center mx-auto mb-3"
                  style={{ background: 'rgba(100,116,139,0.15)' }}>
                  <LogOut size={28} style={{ color: '#64748b' }} />
                </div>
                <div className="text-[20px] font-extrabold mb-1" style={{ color: '#475569' }}>{done.label} สำเร็จ!</div>
                <div className="vin text-[14px] font-bold mb-5" style={{ color: 'var(--muted)' }}>{done.vin}</div>
              </>
            )}
            <button onClick={() => setDone(null)}
              className="w-full py-3 rounded-2xl text-[15px] font-bold text-white active:scale-95 transition-all"
              style={{ background: 'group' in done ? '#16a34a' : '#64748b' }}>ตกลง</button>
          </div>
        </div>
      )}
      {gateModal}

      {/* wrong grouping — the popup that stops a mixed-up load at the gate */}
      {wrongGroup && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-6"
          style={{ background: 'rgba(0,0,0,0.45)', backdropFilter: 'blur(3px)' }}
          onClick={() => setWrongGroup(null)}>
          <div className="panel p-6 w-full max-w-xs text-center fade-up" onClick={e => e.stopPropagation()}>
            <div className="w-14 h-14 rounded-full flex items-center justify-center mx-auto mb-3"
              style={{ background: '#fee2e2' }}>
              <AlertTriangle size={28} style={{ color: '#dc2626' }} />
            </div>
            <div className="text-[17px] font-extrabold mb-1" style={{ color: '#dc2626' }}>กรุณาตรวจสอบ</div>
            <div className="text-[14px] font-bold mb-1">รถไม่อยู่ใน Grouping นี้</div>
            <div className="vin text-[12.5px] font-bold" style={{ color: 'var(--muted)' }}>{wrongGroup.vin}</div>
            <div className="text-[12px] mt-1 mb-5" style={{ color: 'var(--muted)' }}>
              คันนี้อยู่ group <b style={{ color: '#b45309' }}>{wrongGroup.group || '— (ไม่มีเลข grouping)'}</b>
              {wrongGroup.plan && <> ของ <b style={{ color: '#b45309' }} data-wrong-plan>{wrongGroup.plan}</b></>}<br />
              DN ที่กำลังทำ: <b style={{ color: '#b45309' }}>{dn}</b>
              {dnScope && <> · <b style={{ color: '#b45309' }}>{dnScope.label}</b></>}
            </div>
            <button onClick={() => setWrongGroup(null)}
              className="w-full py-3 rounded-2xl text-[15px] font-bold text-white active:scale-95 transition-all"
              style={{ background: '#dc2626' }}>ตกลง</button>
          </div>
        </div>
      )}

      {/* one number, two plans — pick which one this DN is before any car is listed */}
      {dnPick && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-6"
          style={{ background: 'rgba(0,0,0,0.45)', backdropFilter: 'blur(3px)' }}
          onClick={() => setDnPick(null)} data-dn-pick>
          <div className="panel p-5 w-full max-w-sm fade-up" onClick={e => e.stopPropagation()}>
            <div className="text-center">
              <div className="w-14 h-14 rounded-full flex items-center justify-center mx-auto mb-3" style={{ background: 'rgba(245,158,11,0.15)' }}>
                <ClipboardList size={26} style={{ color: '#d97706' }} />
              </div>
              <div className="text-[17px] font-extrabold mb-1">เลือกคิวงานก่อน</div>
              <div className="text-[12.5px]" style={{ color: 'var(--muted)' }}>
                เลข Grouping <b className="vin" style={{ color: '#b45309' }}>{dnPick.group}</b> มีใน {dnPick.choices.length} คิวงาน
              </div>
            </div>
            <div className="mt-4 space-y-2">
              {dnPick.choices.map(c => (
                <button key={c.purpose} onClick={() => openDn(dnPick.group, c)} data-dn-choice={c.label}
                  className="w-full text-left rounded-2xl px-4 py-3 border active:scale-[0.98] transition-all"
                  style={c.purpose
                    ? { borderColor: 'rgba(124,58,237,0.35)', background: 'rgba(124,58,237,0.08)' }
                    : { borderColor: 'rgba(217,119,6,0.35)', background: 'rgba(245,158,11,0.10)' }}>
                  <div className="text-[15px] font-extrabold" style={{ color: c.purpose ? '#6d28d9' : '#b45309' }}>{c.label}</div>
                  <div className="text-[12px] mt-0.5 font-semibold" style={{ color: 'var(--muted)' }}>
                    {c.purpose ? 'ย้ายลาน' : 'ส่งดีลเลอร์'} · {c.vins.length} คัน
                  </div>
                  <div className="text-[11px] mt-0.5 clip" style={{ color: 'var(--faint)' }}>{c.runNames.join(' · ')}</div>
                </button>
              ))}
            </div>
            <button onClick={() => setDnPick(null)}
              className="w-full mt-3 py-2.5 rounded-2xl text-[14px] font-bold active:scale-95 transition-all"
              style={{ background: 'rgba(0,0,0,0.06)', color: 'var(--muted)' }}>ยกเลิก</button>
          </div>
        </div>
      )}

      {/* step 1 — scan the DN: only the DN field and the work queues live here */}
      {!row && !dn && (
        <div className="panel p-3.5 space-y-2.5">
          <div className="flex items-center gap-2">
            <ClipboardList size={15} style={{ color: '#f59e0b' }} />
            <span className="text-[12.5px] font-bold">สแกน DN · เลข Grouping</span>
            <span className="text-[11px] ml-auto" style={{ color: 'var(--muted)' }}>เช่น ATL260804-12</span>
          </div>
          <VinInput
            onScan={onScanDn}
            accent="#f59e0b"
            placeholder="เลข Grouping / DN…"
            action="เรียกรถทั้ง DN"
            camTitle="สแกน Barcode DN"
            camHint="จ่อกล้องไปที่ barcode Trip No บนใบ DN"
          />
        </div>
      )}

      {/* step 2 — inside the DN: scan each car AT the car, one by one */}
      {!row && dn && (
        <>
          <div className="panel p-3.5 space-y-2.5">
            <div className="flex items-center gap-2">
              <LogOut size={15} style={{ color: '#64748b' }} />
              <span className="text-[12.5px] font-bold">Gate-out · สแกนที่ตัวรถทีละคัน</span>
              <span className="text-[11px] ml-auto tabular font-bold" style={{ color: '#16a34a' }}>ออกแล้ว {dnGone}/{dnCars.length}</span>
            </div>
            <VinInput
              onScan={onScan}
              accent="#64748b"
              placeholder="สแกน หรือพิมพ์ 4 ตัวท้าย VIN"
              action="สแกน / ค้นหา VIN"
              inputMode="numeric"
            />
          </div>

          <div className="panel overflow-hidden fade-up">
            <div className="px-4 py-3 flex items-center gap-3" style={{ background: 'rgba(245,158,11,0.10)' }}>
              <div className="min-w-0 flex-1">
                <div className="text-[10.5px]" style={{ color: 'var(--muted)' }}>DN · Grouping</div>
                <div className="vin text-[14px] font-extrabold clip" style={{ color: '#b45309' }}>{dn}</div>
                {dnScope && (
                  <div className="text-[11.5px] font-bold mt-0.5" style={{ color: dnScope.purpose ? '#6d28d9' : '#b45309' }} data-dn-scope>
                    {dnScope.label} · {dnScope.purpose ? 'ย้ายลาน' : 'ส่งดีลเลอร์'}
                  </div>
                )}
                <div className="text-[11px] mt-0.5" style={{ color: 'var(--muted)' }}>
                  ทั้งหมด <b style={{ color: 'var(--text)' }}>{dnCars.length}</b> คัน
                  {' · '}ออกแล้ว <b style={{ color: '#16a34a' }}>{dnGone}</b>
                  {' · '}เหลือ <b style={{ color: '#d97706' }}>{dnCars.length - dnGone}</b>
                </div>
              </div>
              <button onClick={closeDn}
                className="w-8 h-8 rounded-full flex items-center justify-center shrink-0"
                style={{ background: 'rgba(0,0,0,0.06)', color: 'var(--muted)' }}>
                <X size={16} />
              </button>
            </div>

            <div className="border-t hairline divide-y" style={{ borderColor: 'var(--line)' }}>
              {dnCars.map(c => (
                <div key={c.vin} className="px-4 py-2.5 flex items-center gap-3"
                  style={c.gone ? { opacity: 0.55 } : undefined}>
                  {c.gone
                    ? <CheckCircle2 size={17} style={{ color: '#16a34a' }} className="shrink-0" />
                    : <span className="w-[17px] shrink-0" />}
                  <div className="min-w-0 flex-1">
                    <div className="vin text-[12.5px] font-bold clip">{c.vin}</div>
                    <div className="text-[11px] mt-0.5 flex flex-wrap gap-x-2" style={{ color: 'var(--muted)' }}>
                      <span>{c.model}</span><span>· {c.color}</span>
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="tabular text-[12px] font-bold">{c.location}</div>
                    <span className="badge mt-0.5 inline-block" style={c.gone
                      ? { background: 'rgba(22,163,74,0.12)', color: '#16a34a', fontSize: 10 }
                      : c.reason
                        ? { background: '#fee2e2', color: '#b91c1c', fontSize: 10 }
                        : { background: 'rgba(245,158,11,0.15)', color: '#b45309', fontSize: 10 }}>
                      {c.gone ? c.status : c.reason || 'รอสแกน'}
                    </span>
                  </div>
                </div>
              ))}
            </div>
            {dnCars.length > 0 && dnGone === dnCars.length && (
              // last-mile safety checkpoint: every car in the Note is confirmed
              // individually above, but the group itself isn't "done" until the
              // operator deliberately presses this — a quiet screen full of green
              // checks is easy to walk away from believing the DN dispatched when
              // it hasn't; this makes the final confirmation an explicit action.
              <div className="px-4 py-3 border-t hairline">
                {sessionOut.length > 0 ? (
                  <button
                    onClick={() => { setDone({ group: dnCars.length }); closeDn() }}
                    className="w-full py-3 rounded-2xl text-[15px] font-bold text-white flex items-center justify-center gap-2 transition-all active:scale-95"
                    style={{ background: '#16a34a' }}>
                    <CheckCircle2 size={18} /> ยืนยัน Gate-out ครบกลุ่ม {dnCars.length} คัน
                  </button>
                ) : (
                  // every car left in an EARLIER session — the group's dispatch is
                  // already on record, so the confirm is a dead grey plaque here
                  <>
                    <button disabled
                      className="w-full py-3 rounded-2xl text-[15px] font-bold flex items-center justify-center gap-2"
                      style={{ background: '#cbd5e1', color: '#64748b', cursor: 'not-allowed' }}>
                      <CheckCircle2 size={18} /> ยืนยัน Gate-out ครบกลุ่ม {dnCars.length} คัน
                    </button>
                    <div className="text-[11px] text-center mt-1.5" style={{ color: 'var(--muted)' }}>
                      กลุ่มนี้บันทึก Gate-out ครบไปแล้ว — กดซ้ำไม่ได้
                    </div>
                  </>
                )}
              </div>
            )}
            <div className="px-4 py-2.5 border-t hairline text-[10.5px] text-center leading-snug" style={{ color: 'var(--muted)', borderColor: 'var(--line)' }}>
              เดินไปสแกน VIN ที่ตัวรถทีละคัน · รถนอก group นี้จะถูกเตือนทันที · ยิงแล้วสถานะเป็น Gate-out ทันที
            </div>
          </div>
        </>
      )}

      {/* delivery-sequence runs of the day picked in the header — finished ones stay (cars grey) */}
      {!row && !dn && (
        <div className="space-y-2.5" data-gateout-day={day}>
          <div className="flex items-center gap-2 px-1 pt-1 text-[11px] font-bold uppercase tracking-wider" style={{ color: 'var(--muted)' }}>
            <CalendarDays size={12} /> คิวงานส่งมอบ {day.split('-').reverse().join('/')} · {seqQueues.length} คิว
          </div>
          {seqQueues.length
            ? <SeqQueuePicker queues={seqQueues} units={units} trackingRows={trackingRows} closed={seqClosed} />
            : <div className="panel p-4 text-center text-[12.5px]" style={{ color: 'var(--faint)' }} data-gateout-empty>ไม่มีคิวงานส่งมอบของวันนี้ · เลือกวันอื่นที่ช่องวันที่ด้านบน</div>}
          {seqCarried.length > 0 && (showCarried ? (
            <>
              <div className="flex items-center gap-2 px-1 pt-2 text-[11px] font-bold uppercase tracking-wider" style={{ color: '#d97706' }}>
                ยังไม่ครบ จากวันก่อน · {seqCarried.length} คิว
                <button className="ml-auto normal-case font-semibold" style={{ color: 'var(--brand)' }} onClick={() => setShowCarried(false)}>ซ่อน</button>
              </div>
              <SeqQueuePicker queues={seqCarried} units={units} trackingRows={trackingRows} />
            </>
          ) : (
            <button className="w-full panel px-4 py-2.5 text-[12.5px] font-semibold text-left flex items-center gap-2" style={{ color: '#d97706' }}
              onClick={() => setShowCarried(true)} data-gateout-carried={seqCarried.length}>
              <Clock size={14} /> คิวที่ยังไม่ครบ จากวันก่อน {seqCarried.length} คิว · แตะเพื่อดู
            </button>
          ))}
        </div>
      )}

      {row && (
        <div className="panel p-4 space-y-4 fade-up">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="badge text-[12px] font-semibold px-2.5 py-1"
              style={{ background: '#e2e8f0', color: '#475569' }}>
              {row.cells['Car Status'] ?? '—'}
            </span>
            <span className="vin text-[13.5px] font-bold">{row.vin}</span>
            {seqHit && (
              <span className="badge ml-auto shrink-0" style={{ background: 'var(--brand-soft,#eef4ff)', color: 'var(--brand)' }}>
                <ListChecks size={11} /> ลำดับงาน{seqHit.item.laneLoad ? ` · ${seqHit.item.laneLoad}` : ''}
              </span>
            )}
          </div>
          {seqHit && (
            <div className="text-[11.5px] rounded-lg px-3 py-2" style={{ background: 'var(--brand-soft,#eef4ff)', color: 'var(--brand)' }}>
              {seqHit.queue.name}
            </div>
          )}
          {/* the car with its last readings — battery %, 12V, mileage, tyre pressure (04/12) */}
          <div className="rounded-xl py-3" style={{ background: 'linear-gradient(180deg,#eef6fd,#e3f0fb)' }} data-gateout-readings>
            <CarReadings cells={row.cells}><CarTopView color={parked?.colorHex ?? '#cfd6dd'} width={110} /></CarReadings>
          </div>
          <div className="grid grid-cols-2 gap-x-4 gap-y-2.5 text-[12.5px]">
            {([
              ['Model',    row.cells['Model name'] ?? row.cells['Model'] ?? '—'],
              ['Company',  row.cells['company'] ?? '—'],
              ['Location', parkedAt || row.cells['Location yard'] || row.cells['storage Yard'] || '—'],
              ['Lot',      row.cells['Lot transfer'] ?? '—'],
            ] as [string, string][]).map(([k, v]) => (
              <div key={k}>
                <div className="text-[11px]" style={{ color: 'var(--muted)' }}>{k}</div>
                <div className="font-semibold mt-0.5">{v}</div>
              </div>
            ))}
          </div>
          {(row.cells['Car Status'] ?? '') === 'Gate-out' ? (
            <div className="text-center py-3 text-[13.5px] font-semibold" style={{ color: '#64748b' }}>
              รถ Gate-out แล้ว
            </div>
          ) : (
            <div className="space-y-2">
              {/* to another yard of the app: by trailer (as before) or driven there by a person */}
              {isYardTransfer && (
                <div className="grid grid-cols-2 gap-1.5" data-transfer-how>
                  {([[false, 'รถเทรลเลอร์ / รถลาก'], [true, 'Self drive · ขับไปเอง']] as const).map(([v, label]) => (
                    <button key={label} type="button" onClick={() => setSelfDrive(v)}
                      className="py-2 rounded-xl text-[12.5px] font-bold transition"
                      style={selfDrive === v ? { background: v ? '#7c3aed' : '#475569', color: '#fff' } : { background: 'var(--chip)', color: 'var(--muted)' }}>
                      {label}
                    </button>
                  ))}
                </div>
              )}
              {isYardTransfer && selfDrive && (
                <SelfDrivePanel mode="out" form={sdForm} onChange={setSdForm} to={transferDest!.name} showMissing={sdMissing} baseCells={row.cells} />
              )}
              <button onClick={askGateOut}
                className="w-full py-3 rounded-2xl text-[15px] font-bold text-white flex items-center justify-center gap-2 transition-all active:scale-95"
                style={{ background: isYardTransfer && selfDrive ? '#7c3aed' : '#f59e0b' }}>
                <LogOut size={18} /> {isYardTransfer && selfDrive ? `ยืนยัน Gate-out · Self drive ไป ${transferDest!.name}` : 'ยืนยัน Gate-out'}
              </button>
              {mileOut && (
                <ReadingsAlert vin={row.vin} model={row.cells['Model name'] ?? row.cells['Model']} alerts={mileOut}
                  note="รถคันนี้มีค่าผิดปกติ · ยืนยันว่าจะปล่อยรถออก (Gate-out) หรือไม่"
                  confirmLabel="ยืนยัน Gate-out" cancelLabel="ยกเลิก"
                  onConfirm={() => { setMileOut(null); doGateOut() }}
                  onCancel={() => setMileOut(null)} />
              )}
              <button onClick={doPreload}
                className="w-full py-2.5 rounded-2xl text-[14px] font-bold text-white flex items-center justify-center gap-2 transition-all active:scale-95"
                style={{ background: '#0d9488' }}>
                <Clock size={16} /> Confirm Preload · จอดต่อรอรับ
              </button>
              <div className="text-[10.5px] text-center leading-snug" style={{ color: 'var(--muted)' }}>
                {isYardTransfer
                  ? `Gate-out → รถออกทันที เข้า Pre Gate-in ที่ ${transferDest!.name} เลย · Preload → ยังจอดอยู่รอรถมารับ`
                  : 'Gate-out → สถานะเป็น Gate-out ทันที · Preload → ยังจอดอยู่รอรถมารับ'}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// ── Driver: where was the car parked? (after a free drive) ─────────────────────
function ParkLocationForm({ unit, units, blocks, onSave, saving, onBack, onCancel, backLabel, hideCar }: {
  unit: Unit; units: Unit[]; blocks: Block[]
  /** the page around the form already says which car this is */
  hideCar?: boolean
  onSave: (slot: { block: string; row: number; slot: number }) => void
  saving?: boolean
  onBack: () => void; onCancel: () => void
  /** a Self drive arrival: one "later" button instead of back-to-driving / cancel */
  backLabel?: string
}) {
  const [code, setCode] = useState('')
  const target = freeParkTarget(code, units, blocks, unit.vin)
  const ok = target?.ok === true && !saving
  const save = () => { if (target?.ok && !saving) onSave({ block: target.block, row: target.row, slot: target.slot }) }
  return (
    <div className="space-y-4 fade-up">
      {!hideCar && <UnitCard unit={unit} accent="var(--st-yard)" />}
      <div className="panel p-4 space-y-3">
        <div className="text-[15px] font-bold flex items-center gap-2"><MapPin size={17} style={{ color: 'var(--st-yard)' }} /> จอดที่ไหน?</div>
        <input autoFocus data-park-code value={code} onChange={(e) => setCode(e.target.value.toUpperCase())}
          onKeyDown={(e) => { if (e.key === 'Enter') save() }}
          placeholder="เช่น A01, M05" autoCapitalize="characters" autoComplete="off" spellCheck={false}
          className="input vin text-center text-[22px] font-bold tracking-widest" style={{ height: 56 }} />
        <div className="text-[12px]" style={{ color: 'var(--muted)' }}>Block + เลขช่อง แบบเดียวกับ Re-location · ระบบใส่เป็นคันถัดไปในแถวนั้นให้</div>
        {target && (target.ok
          ? <div className="rounded-xl p-3 text-center" style={{ background: 'rgba(22,163,74,0.1)' }}>
              <div className="text-[11px] font-bold uppercase" style={{ color: 'var(--muted)' }}>ตำแหน่งที่จะบันทึก</div>
              <div className="display text-[30px] font-black leading-none mt-1" style={{ color: 'var(--st-yard)' }} data-park-target>{target.label} <span className="text-[16px] font-bold">· คันที่ {target.row}</span></div>
              <div className="text-[11.5px] mt-1" style={{ color: 'var(--muted)' }}>Block {blockCode(target.block)} · ช่อง {target.slot} · คันที่ {target.row}</div>
            </div>
          : <div className="rounded-xl p-3 text-center text-[13px] font-semibold" style={{ background: 'rgba(220,38,38,0.08)', color: '#b91c1c' }} data-park-error>{target.why}</div>)}
        <button onClick={save} disabled={!ok}
          className="w-full h-14 rounded-2xl text-[16px] font-bold flex items-center justify-center gap-2 transition-all active:scale-95"
          style={ok ? { background: 'var(--st-yard)', color: '#fff', boxShadow: '0 6px 20px -4px rgba(22,163,74,0.5)' } : { background: 'var(--chip)', color: 'var(--faint)', cursor: 'not-allowed' }}>
          <CheckCircle2 size={20} /> {saving ? 'กำลังตรวจแถว…' : 'บันทึกตำแหน่ง · จอดเสร็จ'}
        </button>
        {backLabel ? (
          <button onClick={onBack} className="w-full h-11 rounded-xl text-[13px] font-semibold btn justify-center">{backLabel}</button>
        ) : (
        <div className="grid grid-cols-2 gap-2">
          <button onClick={onBack} className="h-11 rounded-xl text-[13px] font-semibold btn justify-center">กลับไปขับต่อ</button>
          <button onClick={onCancel} className="h-11 rounded-xl text-[13px] font-semibold btn justify-center" style={{ color: 'var(--st-damage)' }}>ยกเลิกการขับ</button>
        </div>
        )}
      </div>
    </div>
  )
}

// ── Re-location view ──────────────────────────────────────────────────────────
/** Cars a given unit list parks in one lane (block + column), shallowest first. */
function laneOccupants(list: Unit[], blockId: string, slot: number, exceptVin?: string): Unit[] {
  if (!blockId || !slot) return []
  return list
    .filter(u => u.vin !== exceptVin && u.block && u.slot === slot && blockKeyOfTag(u.block) === blockId)
    .sort((a, b) => (a.row ?? 0) - (b.row ?? 0))
}


function RelocationView() {
  const trackingRows = useSiteRows()
  const siteUnits = useSiteUnits()
  const blocks = useBlocks()
  const { loadFromIdb, appendHistory } = useTracking()
  const { toast, currentSite, currentUser, updateLocations } = useYardPick('toast', 'currentSite', 'currentUser', 'updateLocations')
  const { block: blockGate, blockWith: blockGate2, modal: gateModal } = useNotGatedIn()
  // ── ยิงตามแถว: pick a lane once (e.g. A10), then scan car after car in the
  // order they stand — the scan order IS the lane order (คันแรกที่ยิง = คันที่ 1) ──
  const [laneStr, setLaneStr] = useState('')
  const [laneAdded, setLaneAdded] = useState<{ vin: string; code: string }[]>([])
  // ผลตรวจทานหลังเขียนเสร็จ (ดู verifyLane): อ่านเลนจากคลาวด์มาเทียบกับที่ยิง ถ้ามี
  // ช่องซ้อน/คันหาย/เลขคันไม่ตรง ขึ้นเตือนตรงนี้ให้คนยิงแก้ทันที แทนไปเจอในผังทีหลัง
  const [laneIssue, setLaneIssue] = useState<string | null>(null)
  const lastLaneHit = useRef({ v: '', at: 0 }) // double-fire guard: lane scans
  // scan order of THIS round (oldest first) — the scan sequence IS the lane
  // order: 1st scan parks as คันที่ 1, 2nd as คันที่ 2, … (ref: scans arrive
  // faster than state flushes)
  const laneOrderRef = useRef<string[]>([])
  // rebuild generation: each scan supersedes the WHOLE lane layout, so an
  // async (cloud-verified) rebuild only applies if no newer scan happened —
  // a late verify from an earlier scan must not overwrite a newer rebuild
  const laneGenRef = useRef(0)
  // รถที่ยิงแล้วแต่ยังไม่ได้ลง "ยิงล่าสุด" (reloc:save) — ลงหลังคลาวด์ตอบ โดยชุดเขียนใดก็ตามที่ครอบรถคันนั้น (รอบที่ถูกรอบใหม่แทนที่
  // ไม่เคยเขียน แต่รอบใหม่ครอบทั้ง seq จึงลงให้) vin → ตัวช่วยเรียกตอนเสร็จ
  const lanePendingRecentRef = useRef<Set<string>>(new Set())
  // รถในรอบนี้ที่ถูกส่งเขียนแล้ว (หรืออยู่ตำแหน่งนั้นอยู่แล้ว) — อ่านเลนจากคลาวด์ไม่ได้ จะถอนเฉพาะคันที่ยังไม่ถูกเขียนออกจากลำดับ
  const laneSavedRef = useRef<Set<string>>(new Set())
  // walking direction: 'head' = 1st scan is คันที่ 1 · 'tail' = the worker
  // walks tail→head in ONE pass, so each NEW scan becomes คันที่ 1 and the
  // earlier scans slide down — the FIRST scan ends up last
  const [laneDir, setLaneDir] = useState<'head' | 'tail'>('head')
  const laneDirRef = useRef(laneDir)
  laneDirRef.current = laneDir
  const switchLaneDir = (d: 'head' | 'tail') => {
    if (d === laneDir) return
    setLaneDir(d)
    laneOrderRef.current = []
    lanePendingRecentRef.current.clear()
    laneSavedRef.current.clear()
    laneGenRef.current++
    setLaneAdded([])
    toast('info', d === 'tail' ? 'ยิงจากท้ายแถว — คันที่ยิงล่าสุดจะเป็นคันที่ 1' : 'ยิงจากหัวแถว — คันแรกที่ยิงเป็นคันที่ 1')
  }

  useEffect(() => { loadFromIdb() }, [loadFromIdb])


  // The Car Status CELL can lag reality: a unit standing in the yard (placed by
  // gate-in on another device, or a lane/plan import) while the sheet still says
  // Pre Gate-in. A physically-present unit IS gated-in — trust it over the stale
  // cell and heal the cell so counts/filters agree from now on.
  const unitGated = (vin: string) => {
    const u = siteUnits.find(x => x.vin === vin)
    // DEPARTED is the record another yard left on a car it shuttled here — it
    // has never come through THIS gate (see needsArrival), exactly like
    // EXPECTED. A real slot still counts as present: a lane/plan import can
    // place a car before any scan.
    return !!u && ((u.status !== 'EXPECTED' && u.status !== 'DEPARTED') || !!(u.block && u.row && u.slot))
  }
  const passGateGuard = (r: TrackRow): boolean => {
    // the YARD's own record decides, not the sheet: an import can write
    // "In Yard" onto a car nobody ever scanned in, and moving such a car is
    // exactly what this guard exists to stop. The sheet is only healed after
    // the unit has already vouched for the car being here.
    if (!unitGated(r.vin)) {
      // สำเนา unit ล้าสมัย แต่แถวรอบนี้มีรอยยิงที่ประตู → ผ่าน และดึง unit ตัวจริงมาแก้
      if (!scannedInThisRound(r.cells)) return false
      fetchUnitFallback(r.vin)
    }
    if (!isGatedInStatus(r.cells['Car Status'])) useTracking.getState().updateCell(r.vin, 'Car Status', 'In Yard')
    return true
  }


  /** "T1201" — block name + column + which car down it, the yard's own form. */
  const codeOf = (b: string, col: number, depth: number) =>
    `${blockCode(b)}${String(col).padStart(2, '0')}${String(depth).padStart(2, '0')}`

  // ── ยิงตามแถว derived state — a PURE function of the lane string, so the
  // scan handler can evaluate any lane text directly (no stale-closure state)
  const laneInfoOf = (str: string) => {
    const parsed = parseLane(str.trim())
    const blk = parsed ? resolveBlockByName(parsed.block, blocks) : null
    const blockId = parsed ? (blk ? blockTag(blk) : blockKeyOfTag(parsed.block)) : ''
    const slot = parsed?.row ?? 0
    const slotOk = slot >= 1 && (!blk || slot <= blk.cols)
    const blockOk = !!blockId && (blocks.length === 0 || !!blk)
    const ready = blockOk && slotOk
    const depth = blk?.rows ?? 8
    const cars = ready
      ? siteUnits.filter(u => u.block && u.slot === slot && blockKeyOfTag(u.block) === blockId)
          .sort((a, b) => (a.row ?? 0) - (b.row ?? 0))
      : []
    const taken = new Set(cars.map(u => u.row))
    let next: number | null = null
    if (ready) for (let r = 1; r <= depth; r++) if (!taken.has(r)) { next = r; break }
    return { parsed, blk, blockOk, ready, blockId, slot, depth, cars, next }
  }
  const laneCur = useMemo(() => laneInfoOf(laneStr), [laneStr, siteUnits, blocks]) // eslint-disable-line react-hooks/exhaustive-deps
  const laneParsed = laneCur.parsed
  const laneBlk = laneCur.blk
  const laneBlockOk = laneCur.blockOk
  const laneReady = laneCur.ready
  const laneBlockId = laneCur.blockId
  const laneSlot = laneCur.slot
  const laneDepthMax = laneCur.depth
  const laneCars = laneCur.cars
  const laneNextRow = laneCur.next

  // a handheld with focus still in the LANE box types the whole VIN there —
  // once the keystroke burst settles, split "A10<VIN17>" back into lane + VIN
  // and route the VIN to the scan handler (evaluating mid-burst split wrong)
  useEffect(() => {
    const t = setTimeout(() => {
      const m = /^(.*?)([A-HJ-NPR-Z0-9]{17})$/.exec(laneStr)
      // route with the LANE PART as an explicit override — the state update
      // hasn't landed yet, so the handler must not read laneStr itself
      if (m) { setLaneStr(m[1]); onLaneScan(m[2], m[1]) }
    }, 250)
    return () => clearTimeout(t)
  }, [laneStr]) // eslint-disable-line react-hooks/exhaustive-deps

  const onLaneScanRef = useRef<(v: string) => void>(() => {})
  const laneNotFound = useCloudNotFound(onLaneScanRef)
  const onLaneScan = (v: string, laneOverride?: string) => {
    const L = laneOverride != null ? laneInfoOf(laneOverride) : laneCur
    if (!L.ready) { toast('err', 'ใส่แถวก่อน — Block + เลขช่อง เช่น A10'); return }
    let r = trackingRows.find(x => x.vin === v)
    if (!r && v.length <= 8) {
      const hits = trackingRows.filter(x => x.vin.endsWith(v))
      if (hits.length === 1) r = hits[0]
      else if (hits.length > 1) { toast('err', `พบ ${hits.length} คัน — พิมพ์ให้ยาวขึ้น`); return }
    }
    if (!r) { laneNotFound(v); return }
    if (hasGoneOut(r.cells)) {
      blockGate2(r.vin, r.cells['Model name'] ?? r.cells['Model'] ?? '', 'รถออกจากลานแล้ว',
        <>รถคันนี้ <b style={{ color: '#dc2626' }}>Gate-out</b> ไปแล้ว จึงไม่มีตำแหน่งในลานให้ย้าย</>)
      return
    }
    if (!passGateGuard(r)) { blockGate(r.vin, r.cells['Model name'] ?? r.cells['Model'] ?? ''); return }
    // the same scan can reach here twice (wedge + debounce racing) before the
    // store re-renders — the second pass would double-place with stale data
    if (lastLaneHit.current.v === r.vin && Date.now() - lastLaneHit.current.at < 1500) return
    lastLaneHit.current = { v: r.vin, at: Date.now() }

    // ── the SCAN SEQUENCE is the lane order ─────────────────────────────────
    // 1st scan parks as คันที่ 1, 2nd as คันที่ 2, … — even a car already in
    // this lane moves to its scan position; cars in the lane NOT yet scanned
    // slide to the END (their relative order kept). The worker walks the row
    // scanning car after car and the system mirrors the physical order.
    const ord = laneOrderRef.current
    const dir = laneDirRef.current
    if (ord.includes(r.vin)) {
      const seq0 = dir === 'tail' ? [...ord].reverse() : ord
      const dupPos = seq0.indexOf(r.vin) + 1
      const u = siteUnits.find(x => x.vin === r!.vin)
      // ยิงซ้ำ = "ตรวจแล้วซ่อม": ตอบแค่ "ยิงคันนี้แล้ว" โดยไม่ดูว่ารถอยู่ที่นั่นจริงไหม ทำให้คันที่ถูกเด้งไปที่อื่น
      // (ข้อความตำแหน่งเก่า/เขียนไม่ถึงคลาวด์) ยิงกี่ครั้งก็ไม่กลับ — คนหน้างานไม่มีทางรู้ว่าต้องเปลี่ยนแถวแล้วเปลี่ยนกลับ
      // ตรงตำแหน่งแล้ว → ข้อความเดิม · ไม่ตรง → เขียนตำแหน่งที่ยิงไว้ใหม่ (คันที่สแกนคือความจริง ไม่มี `from`)
      const here = !!(u && u.block && blockKeyOfTag(u.block) === L.blockId && u.slot === L.slot && u.row === dupPos)
      if (here) { toast('info', `ยิงคันนี้แล้ว — คันที่ ${dupPos}`); return }
      const was = u?.block && u.row && u.slot ? yardLocFull(u) : ''
      const code = codeOf(L.blockId, L.slot, dupPos)
      const gen2 = laneGenRef.current
      const seq2 = seq0.slice()
      updateLocations([{ vin: r.vin, block: L.blockId, row: dupPos, slot: L.slot,
        modelName: u?.modelName || r.cells['Model name'] || r.cells['Model'] || undefined, color: u?.color || r.cells['Color'] || undefined }],
      (results) => {
        const r0 = results.find(x => x.vin === r!.vin)
        if (r0?.status === 'lost') { toast('err', `แก้ตำแหน่ง ${code} ไม่สำเร็จ — กรุณายิงใหม่`); return }
        appendHistory(r!.vin, { at: Date.now(), by: currentUser, field: 'Location', src: 'scan', from: was, to: code })
        toast('ok', `${code} · คันที่ ${dupPos} · ${r!.vin.slice(-6)} — แก้ตำแหน่งให้แล้ว${was ? ` (เดิม ${was})` : ''}`)
        void verifyLane(gen2, L, seq2, [], results)
      })
      return
    }
    const incumbents = L.cars.filter(x => !ord.includes(x.vin) && x.vin !== r!.vin)
    if (ord.length + 1 + incumbents.length > L.depth) {
      toast('err', `แถว ${L.blockId}${L.slot} เต็มแล้ว (${L.depth} คัน)`)
      return
    }
    ord.push(r.vin)
    // 'tail' = worker walks from the END of the row toward the front in one
    // pass, so the LATEST scan is always คันที่ 1 and earlier scans slide down
    const seq = dir === 'tail' ? [...ord].reverse() : ord
    const pos = seq.indexOf(r.vin) + 1
    // ยิงแล้วรถอยู่ตรงตำแหน่งนี้อยู่แล้ว → ไม่ต้องเขียนตำแหน่ง แต่ลงประวัติ "ยืนยันตำแหน่ง" (X → X) ชื่อคนยิงรอบนี้
    // เดิมไม่ลงอะไร รายการเลนจึงยังขึ้นชื่อ/เวลาของคนที่ย้ายเข้าช่องครั้งก่อน ทั้งที่คนนี้เพิ่งยิงยืนยัน (R5 17 ต.ค.)
    if (isAtLanePos(siteUnits.find(x => x.vin === r!.vin), L.blockId, L.slot, pos)) {
      const here = codeOf(L.blockId, L.slot, pos)
      appendHistory(r.vin, { at: Date.now(), by: currentUser, field: 'Location', src: 'scan', from: here, to: here })
    }
    // rebuild the whole lane: scanned cars at 1..k in direction order, then
    // the not-yet-scanned cars after them
    // The whole lane is rebuilt in ONE updateLocations batch (splitting it
    // breaks the rebuild's atomicity — cells collide mid-way). Incumbents come
    // from THIS device's view of the lane, which can be stale: another device
    // may have already relocated one of them elsewhere, and sliding it here
    // would silently teleport it back (the T5004→W0101 class of bug). So the
    // incumbent list is verified against the CLOUD first — only cars the cloud
    // still parks in this lane slide — then the batch applies. Offline (or no
    // cloud configured) keeps the old trust-local behavior.
    const gen = ++laneGenRef.current
    const scannedAt = Date.now()
    lanePendingRecentRef.current.add(r.vin)
    const codeAtPos = (vin: string) => codeOf(L.blockId, L.slot, seq.indexOf(vin) + 1)
    // ลง "ยิงล่าสุด" ให้รถที่ยิงแล้วและมีใน seq ของชุดนี้ (ยกเว้นคันที่ถูกเครื่องอื่นย้ายไปก่อน) — เรียกหลังคลาวด์ตอบ/หรือไม่ต้องเขียนอะไร
    const settleRecent = (results: PlacementResult[]) => {
      for (const vin of [...lanePendingRecentRef.current]) {
        if (!seq.includes(vin)) continue
        if (results.some(x => x.vin === vin && x.status === 'lost')) { lanePendingRecentRef.current.delete(vin); continue }
        lanePendingRecentRef.current.delete(vin)
        recordRecent('reloc:save', vin, `ย้ายไป ${codeAtPos(vin)}`)
      }
    }
    /** Scanned cars (`seq`) are written exactly where the worker put them — no
     *  `from` compare-and-set: the scan IS the truth. Only the incumbents
     *  sliding down behind them (cars nobody scanned) keep the guard, so a car
     *  another phone moved away meanwhile is not dragged back into this lane.
     *
     *  ประวัติการย้าย ("Location") ของทุกคันที่ถูกย้ายจริง (คันที่ยิง + คันที่ถูกเลื่อน) ลงหลังคลาวด์ตอบแล้วเท่านั้น (ok / รอส่ง)
     *  ไม่ใช่ตอนกดยิง — เดิมลงทันทีก่อนเขียน เขียนล้ม/ถูกข้ามแล้วประวัติยังบอกว่าย้ายแล้ว (ประวัติไม่ตรงตำแหน่ง, ยิง 5 เห็น 4) */
    const buildAndApply = (inc: typeof incumbents) => {
      if (gen !== laneGenRef.current) return // a newer scan supersedes this rebuild (รอบใหม่ครอบทั้ง seq และลงประวัติ/ยิงล่าสุดให้)
      const { updates, drafts } = planLaneUpdates({
        seq, inc, blockId: L.blockId, slot: L.slot,
        unitOf: (vin) => siteUnits.find(x => x.vin === vin),
        rowOf: (vin) => (vin === r!.vin ? r : trackingRows.find(x => x.vin === vin)),
        codeOf, locOf: yardLocFull,
      })
      for (const v of seq) laneSavedRef.current.add(v) // ชุดนี้ครอบทั้ง seq (เขียน หรืออยู่ตำแหน่งนั้นแล้ว)
      if (!updates.length) { settleRecent([]); return } // ทุกคันอยู่ตำแหน่งที่ยิงอยู่แล้ว — ไม่มีอะไรต้องเขียน/ลงประวัติ
      // ตรวจทานหลังคลาวด์รับชุดนี้แล้ว — เฉพาะชุดล่าสุด (gen) ของการยิงรัวชุดนี้
      updateLocations(updates, (results) => {
        for (const d of recordableDrafts(drafts, results)) {
          appendHistory(d.vin, { at: scannedAt, by: currentUser, field: 'Location', src: 'scan', from: d.from, to: d.to, ...(d.pushed ? { pushed: true as const } : {}) })
        }
        settleRecent(results)
        if (results.some(x => x.status === 'queued')) toast('info', 'สัญญาณไม่ดี — บันทึกตำแหน่งไว้ในเครื่องแล้ว กำลังรอส่งขึ้นระบบ')
        void verifyLane(gen, L, seq, inc, results)
      })
    }
    // The incumbent list is derived from THIS device's units, and that cuts both
    // ways: a car it still shows here may have been relocated elsewhere (sliding
    // it back would teleport it — the T5004→W0101 bug), and a car it has never
    // loaded is invisible, so the rebuild stacks a scanned car on top of it and
    // two cars end up claiming one square. Ask the cloud for the whole lane and
    // rebuild from that. No cloud answer (offline / slow wifi) = no write, see onLaneReadFail.
    // อ่านเลนจากคลาวด์ไม่ได้ (สัญญาณไม่ดี) → ไม่เดาจากข้อมูลในเครื่อง (อาจไม่มีรถเดิมของเลน → วางทับ, P05 17 ต.ค.)
    // ถอนคันที่ยังไม่ถูกเขียนออกจากลำดับ แล้วให้ยิงใหม่ — ยกเว้นมีการยิงใหม่กว่าแล้ว (รอบนั้นครอบคันนี้ไปเอง)
    const onLaneReadFail = () => {
      if (gen !== laneGenRef.current) return
      const unsaved = ord.filter(v => !laneSavedRef.current.has(v))
      if (!unsaved.length) return
      laneOrderRef.current.splice(0, laneOrderRef.current.length, ...ord.filter(v => laneSavedRef.current.has(v)))
      for (const v of unsaved) lanePendingRecentRef.current.delete(v)
      lastLaneHit.current = { v: '', at: 0 } // ยิงคันเดิมซ้ำได้ทันที
      const kept = laneDirRef.current === 'tail' ? [...laneOrderRef.current].reverse() : laneOrderRef.current
      setLaneAdded(kept.map((vin, i) => ({ vin, code: codeOf(L.blockId, L.slot, i + 1) })))
      toast('err', `สัญญาณไม่ดี — ตรวจแถว ${L.blockId}${L.slot} จากระบบไม่ได้ ยังไม่บันทึก ${unsaved.map(v => '…' + v.slice(-6)).join(', ')} — ยิงใหม่`)
    }
    if (!isConfigured()) buildAndApply(incumbents)
    else laneFromCloudStrict(siteUnits, currentSite, L.blockId, L.slot)
      .then((lane) => buildAndApply(laneOccupants(lane, L.blockId, L.slot).filter(u => !ord.includes(u.vin) && u.vin !== r!.vin)), (e) => {
        console.error('[lane] cloud lane read failed', e)
        onLaneReadFail()
      })
      .catch((e) => {
        // เดิมไม่มี .catch — buildAndApply โยน error แล้วการยิงหายเงียบ ๆ (ประวัติ/แจ้งสำเร็จไปแล้วแต่ไม่มีอะไรถูกเขียน)
        console.error('[lane] rebuild failed', e)
        toast('err', 'คำนวณแถวจากระบบไม่สำเร็จ — ใช้ข้อมูลในเครื่องแทน ตรวจตำแหน่งอีกครั้ง')
        try { buildAndApply(incumbents) } catch (e2) { console.error('[lane] local rebuild failed', e2); toast('err', 'บันทึกตำแหน่งไม่สำเร็จ — ยิงคันนั้นใหม่') }
      })
    setLaneIssue(null) // การยิงใหม่เริ่มรอบตรวจทานใหม่
    setLaneAdded(seq.map((vin, i) => ({ vin, code: codeOf(L.blockId, L.slot, i + 1) })))
    // ตอบรับทันทีเพื่อให้ยิงคันถัดไปต่อได้ แต่ไม่อ้างว่า "สำเร็จ" — ประวัติ/ยิงล่าสุดลงหลังคลาวด์ตอบ (ดู buildAndApply)
    toast('info', `${codeOf(L.blockId, L.slot, pos)} · คันที่ ${pos} · ${r.vin.slice(-6)} — รับแล้ว กำลังบันทึก ยิงคันถัดไปต่อได้เลย`)
  }
  onLaneScanRef.current = onLaneScan

  /**
   * ตรวจทานเลนหลังเขียนเสร็จ (ข้อ C): อ่านเลนจริงจากคลาวด์มาเทียบกับที่ยิง —
   * 2 คันทับช่องเดียว (อีกเครื่องยิงเลนเดียวกันพร้อมกัน) · คันที่ยิงไม่อยู่ในเลน ·
   * เลขคันไม่ตรง — แจ้งคนยิงทันทีบนจอ ทำเฉพาะชุดล่าสุดของการยิงรัว (gen) และ
   * ข้ามเมื่อยังมีการเขียนที่รอส่ง (สัญญาณไม่ดี) เพราะคลาวด์ยังไม่ใช่ความจริงตอนนั้น
   */
  const verifyLane = async (
    gen: number, L: ReturnType<typeof laneInfoOf>, seq: string[], inc: Unit[], results: PlacementResult[],
  ) => {
    if (!isConfigured() || gen !== laneGenRef.current) return
    if (results.some(x => x.status === 'queued')) return
    const lost = new Set(results.filter(x => x.status === 'lost').map(x => x.vin))
    await new Promise(res => setTimeout(res, 400))
    if (gen !== laneGenRef.current) return
    let cloud: Unit[]
    try { cloud = await fetchUnitsInLane(currentSite, L.slot) } catch { return }
    if (gen !== laneGenRef.current) return
    const lane = laneOccupants(cloud, L.blockId, L.slot)
    const want = new Map<string, number>()
    seq.forEach((vin, i) => want.set(vin, i + 1))
    inc.forEach((cu, i) => { if (!lost.has(cu.vin)) want.set(cu.vin, seq.length + 1 + i) })
    const problems: string[] = []
    const byRow = new Map<number, string[]>()
    for (const u of lane) { const a = byRow.get(u.row ?? 0) ?? []; a.push(u.vin); byRow.set(u.row ?? 0, a) }
    for (const [row, vins] of byRow) if (vins.length > 1) problems.push(`คันที่ ${row} มี ${vins.length} คันทับกัน (${vins.map(v => '…' + v.slice(-6)).join(', ')})`)
    for (const [vin, row] of want) {
      const c = lane.find(u => u.vin === vin)
      if (!c) { if (seq.includes(vin)) problems.push(`…${vin.slice(-6)} ไม่อยู่ในแถวนี้บนระบบ`); continue }
      if (c.row !== row) problems.push(`…${vin.slice(-6)} ระบบบันทึกเป็นคันที่ ${c.row} (ยิงเป็นคันที่ ${row})`)
    }
    if (!problems.length) { setLaneIssue(null); return }
    const msg = `แถว ${L.blockId}${L.slot}: ${problems.join(' · ')} — กรุณายิงคันนั้นใหม่`
    setLaneIssue(msg)
    toast('err', msg)
  }


  return (
    <div className="space-y-4">
      <div className="space-y-4 fade-up">
        <div className="panel p-4 space-y-2.5">
          <div className="text-[11px] font-semibold" style={{ color: 'var(--muted)' }}>แถวปลายทาง (Block + เลขช่อง)</div>
          <input
            className="input w-full font-bold text-center text-[17px] uppercase tabular"
            placeholder="A10" autoCapitalize="characters" autoCorrect="off" spellCheck={false}
            value={laneStr}
            onChange={e => {
              const v = e.target.value.toUpperCase().replace(/\s+/g, '')
              setLaneStr(v)
              // reset the scan round only on a real lane edit — a handheld
              // burst appending a VIN here is NOT a lane change
              if (v === '' || parseLane(v)) { setLaneAdded([]); laneOrderRef.current = []; lanePendingRecentRef.current.clear(); laneSavedRef.current.clear(); laneGenRef.current++ }
            }}
          />
          {laneReady ? (
            <div className="text-[12px] font-semibold flex items-center gap-1.5" style={{ color: '#0284c7' }}>
              <MapPin size={13} /> Block {laneBlockId} ช่อง {laneSlot} · มีรถ {laneCars.length}/{laneDepthMax} คัน
              {laneNextRow !== null
                ? <span style={{ color: 'var(--muted)', fontWeight: 500 }}>· ยิงตั้งแต่คันที่ 1 ตามลำดับที่จอดจริง ให้ครบทั้งแถว</span>
                : <span style={{ color: '#dc2626' }}>· แถวเต็มแล้ว</span>}
            </div>
          ) : laneStr.trim() ? (
            <div className="text-[12px] font-semibold flex items-center gap-1.5" style={{ color: '#dc2626' }}>
              <AlertTriangle size={13} />
              {!laneParsed ? 'รูปแบบไม่ถูกต้อง — พิมพ์ Block ตามด้วยเลขช่อง เช่น A10'
                : !laneBlockOk ? `ไม่มี Block ${laneParsed.block} ในผังลานนี้`
                : laneBlk ? `Block ${blockTag(laneBlk)} มีช่อง 1–${laneBlk.cols}` : 'เลขช่องไม่ถูกต้อง'}
            </div>
          ) : (
            <div className="text-[11px]" style={{ color: 'var(--faint)' }}>
              ใส่แถวครั้งเดียว แล้วยิงทุกคันในแถวตามลำดับที่จอดจริง — คันที่เคยอยู่แถวนี้แต่ไม่ได้ยิง จะต่อท้าย
            </div>
          )}

          {/* walking direction — tail mode lets the worker loop the row once
              without walking back to the head before scanning */}
          <div className="grid grid-cols-2 gap-2 pt-0.5">
            <button onClick={() => switchLaneDir('head')}
              className="py-2 rounded-xl text-[12px] font-bold transition"
              style={laneDir === 'head' ? { background: '#16a34a', color: '#fff' } : { background: 'var(--chip)', color: 'var(--muted)' }}>
              ยิงจากหัวแถว
              <div className="text-[10px] font-medium" style={{ opacity: 0.85 }}>คันแรกที่ยิง = คันที่ 1</div>
            </button>
            <button onClick={() => switchLaneDir('tail')}
              className="py-2 rounded-xl text-[12px] font-bold transition"
              style={laneDir === 'tail' ? { background: '#dc2626', color: '#fff' } : { background: 'var(--chip)', color: 'var(--muted)' }}>
              ยิงจากท้ายแถว
              <div className="text-[10px] font-medium" style={{ opacity: 0.85 }}>คันล่าสุดที่ยิง = คันที่ 1</div>
            </button>
          </div>
        </div>

        {/* autoFocus off: this input MOUNTS the moment the lane string turns
            valid ("A1" while typing "A12") — grabbing focus mid-keystroke
            yanked the cursor out of the lane field */}
        {laneReady && <VinInput onScan={onLaneScan} accent="#0ea5e9" autoFocus={false} />}

        {laneIssue && (
          <div data-testid="lane-issue" className="panel p-3 flex items-start gap-2 text-[12.5px] font-semibold fade-up"
            style={{ background: '#fef2f2', color: '#b91c1c', border: '1px solid #fecaca' }}>
            <AlertTriangle size={15} className="shrink-0 mt-0.5" />
            <span>{laneIssue}</span>
          </div>
        )}

        {/* live view of the lane, depth order — just-scanned cars highlighted ·
            cars nobody scanned (pushed behind the scanned ones) listed apart as ประวัติเก่า */}
        {laneReady && (laneCars.length > 0 || laneAdded.length > 0) && (() => {
          const entries = laneCars.map(u => {
            const fresh = laneAdded.some(a => a.vin === u.vin)
            const tr = trackingRows.find(x => x.vin === u.vin)
            // who recorded this car's LAST move and when — the car's ประวัติการย้าย
            const lastMove = (tr ? roundHistory(tr) : []).filter(e => e.field === 'Location' || e.field === LOCATION_KEY).pop()
            const old = !fresh && laneEntryKind(lastMove, codeOf(laneBlockId, laneSlot, u.row ?? 0)) === 'old'
            return { u, tr, fresh, lastMove, old }
          })
          const confirmed = entries.filter(e => !e.old)
          const stale = entries.filter(e => e.old)
          const rowOf = ({ u, tr, fresh, lastMove, old }: (typeof entries)[number]) => (
            <div key={u.vin} className="px-4 py-2 flex items-center gap-3"
              style={fresh ? { background: 'rgba(22,163,74,0.07)' } : old ? { opacity: 0.55 } : undefined}>
              <span className="tabular font-bold text-[13px] shrink-0" style={{ color: old ? 'var(--muted)' : '#0284c7', width: 30 }}>{u.row}</span>
              <div className="min-w-0 flex-1">
                <div className="vin text-[12.5px] font-bold clip">{u.vin}</div>
                <div className="text-[11px] flex flex-wrap gap-x-1.5" style={{ color: 'var(--muted)' }}>
                  <span>{u.modelName || '—'}</span><span>· {u.color || tr?.cells['Color'] || '—'}</span>
                </div>
              </div>
              <div className="text-right shrink-0">
                {old && <span className="badge inline-block mb-0.5" style={{ background: 'var(--chip)', color: 'var(--muted)', fontSize: 10 }}>ประวัติเก่า</span>}
                {lastMove ? (
                  <div className="text-[10.5px] leading-tight" style={{ color: 'var(--muted)' }}>
                    <div className="font-semibold" style={{ color: fresh ? '#16a34a' : 'var(--text)' }}>{lastMove.by || '—'}</div>
                    <div className="tabular">{fmtCheckedAt(lastMove.at)}</div>
                  </div>
                ) : (
                  <span className="text-[10.5px]" style={{ color: 'var(--faint)' }}>—</span>
                )}
              </div>
              {fresh && <CheckCircle2 size={15} className="shrink-0" style={{ color: '#16a34a' }} />}
            </div>
          )
          return (
            <div className="panel overflow-hidden fade-up">
              <div className="px-4 py-2.5 border-b hairline text-[12px] font-bold" style={{ background: 'var(--chip)' }}>
                รถในแถว {laneBlockId}{laneSlot} ({laneCars.length}/{laneDepthMax})
                <span className="ml-1.5 font-semibold" style={{ color: 'var(--muted)' }}>· ยิงยืนยัน {confirmed.length}{stale.length > 0 && ` · ประวัติเก่า ${stale.length}`}</span>
                {laneAdded.length > 0 && <span className="ml-1.5" style={{ color: '#16a34a' }}>· ยิงรอบนี้ {laneAdded.length} คัน</span>}
              </div>
              <div className="divide-y max-h-[45vh] overflow-y-auto" style={{ borderColor: 'var(--line)' }}>
                {confirmed.map(rowOf)}
                {stale.length > 0 && (
                  <div data-testid="lane-old-history" className="px-4 py-1.5 text-[11px] font-semibold" style={{ background: 'var(--chip)', color: 'var(--muted)' }}>
                    ประวัติเก่า — ไม่พบตอนยิงแถวครั้งล่าสุด
                  </div>
                )}
                {stale.map(rowOf)}
              </div>
            </div>
          )
        })()}
      </div>
      {gateModal}
    </div>
  )
}

// ── Check view ────────────────────────────────────────────────────────────────
// ── Update Damage ─────────────────────────────────────────────────────────────
function UpdateDamageView({ accent = '#dc2626', stationName = 'Update Damage', source = 'update', recentKey = 'damage', richCard = false, showStockCheck = false }:
  { accent?: string; stationName?: string; source?: DamageSource; recentKey?: string; richCard?: boolean; showStockCheck?: boolean } = {}) {
  const units = useSiteUnits()
  const trackingRows = useSiteRows()
  const { loadFromIdb } = useTracking()
  const { addDamage, updateRepairStatus, toast, importUnits } = useYardPick('addDamage', 'updateRepairStatus', 'toast', 'importUnits')
  const { block: blockGate, blockWith, modal: gateModal } = useNotGatedIn()
  const [vin, setVin] = useState<string | null>(null)
  const [showAdd, setShowAdd] = useState(false)
  // guards the async save below. A ref, not state: the cloud read can outlast
  // DamageForm's own 1500 ms double-tap guard, and a state flag read inside the
  // already-created closure would still be false on the second tap.
  const savingRef = useRef(false)

  useEffect(() => { loadFromIdb() }, [loadFromIdb])

  // raw-store fallback: a car that gated out is dropped from the site-scoped
  // list, but its adopted cloud copy (below) still lives in the store — its
  // defects must stay visible here (repair follow-ups outlive the gate-out)
  const rawUnit = useYard(s => (vin ? s.units[vin] : undefined))
  const unit = vin ? units.find(u => u.vin === vin) ?? rawUnit ?? null : null
  const trackRow = vin ? trackingRows.find(r => r.vin === vin) ?? null : null
  // Defect list ของสถานีนี้ = แผลบนตัวรถเท่านั้น · ของประจำรถที่ติ๊ก NG ไว้
  // (Control Stock Sheet / Additional Accessories) เป็นการนับของ ไม่ใช่แผล
  // เอามารวมแล้วรายการจริงจมหาย — ข้อมูลยังอยู่ครบ ดูได้ที่แท็บ Accessory
  const damages = useMemo(() => realDefects(unit?.damages ?? []), [unit])

  // refresh EVERY focused car from the cloud (one row, damages included) — the
  // local copy can be stale (defect recorded on another device) or frozen (a
  // gated-out car no site pull ever refreshes again); both hid saved defects
  useEffect(() => {
    if (!vin) return
    let cancelled = false
    let tries = 0
    const attempt = () => {
      if (cancelled) return
      tries++
      refreshUnitFocus(vin).then((found) => {
        if (!found && !cancelled && tries < 4) setTimeout(attempt, 1500 * tries)
      })
    }
    attempt()
    return () => { cancelled = true }
  }, [vin])

  /**
   * Save the form's defects, fetching or creating the car's unit row first.
   *
   * addDamage() drops the defect on the floor when this device has no unit for
   * the VIN, so this station used to refuse the save and ask the operator to
   * wait and press again — with a site-wide reload as the only remedy. That
   * reload cannot help in the two cases that actually happen: the car is
   * DEPARTED (the site pull filters those out, so it never arrives no matter
   * how long you wait) and the site pull itself is failing or slow. The
   * operator was left holding photos they could not file.
   *
   * A per-VIN cloud read answers both — it carries no status filter and costs
   * one row — and if the cloud genuinely has no unit for a car the tracking
   * sheet knows, we register one from the sheet. importUnits never writes
   * placement columns, so neither path can overwrite a position another device
   * set.
   */
  const saveDefects = async (dmgs: DamageInput[]) => {
    if (!vin) return
    let target = unit
    if (!target && isConfigured()) {
      try {
        const [cloud] = await fetchUnitsByVins([vin])
        if (cloud) {
          // never let the cloud copy erase a defect still queued locally
          useYard.setState(s => ({ units: { ...s.units, [cloud.vin]: attachPendingDamages(s.pendingDamages, cloud) } }))
          target = cloud
        }
      } catch (e) { console.error('[db] saveDefects fetch unit', e) }
    }
    if (!target && trackRow) {
      importUnits([{
        vin: trackRow.vin,
        model: trackRow.cells['Model name'] ?? trackRow.cells['Model'] ?? '',
        color: trackRow.cells['Color'] ?? '',
        lot: trackRow.cells['Lot transfer'] ?? undefined,
        trailer: parseInt(trackRow.cells['Grouping  Number'] ?? '0') || 0,
      }])
      target = useYard.getState().units[vin] ?? null
    }
    if (!target) {
      // keep the form (and its photos) exactly as it is — nothing was consumed
      toast('err', 'บันทึกไม่สำเร็จ — ไม่พบข้อมูลรถคันนี้ กรุณาลองใหม่อีกครั้ง')
      return
    }
    dmgs.forEach(d => addDamage(target.vin, { ...d, source, station: stationName }))
    recordRecent(`${recentKey}:save`, target.vin, dmgs.length > 1 ? `บันทึก Defect ${dmgs.length} รายการ` : 'บันทึก Defect 1 รายการ')
    setShowAdd(false)
    toast('ok', dmgs.length > 1 ? `บันทึก Defect ${dmgs.length} รายการ` : 'บันทึก Defect แล้ว')
  }
  const onSaveAll = (dmgs: DamageInput[]) => {
    if (savingRef.current) return
    savingRef.current = true
    saveDefects(dmgs).finally(() => { savingRef.current = false })
  }

  // รูป Defect ของคันนี้มาเฉพาะตอนเปิดดู (ดู useCarPhotos)
  useCarPhotos(unit?.vin, unit?.damages.length ?? 0)

  const onScanRef = useRef<(v: string) => void>(() => {})
  const scanNotFound = useCloudNotFound(onScanRef)
  const onScan = (v: string) => {
    let found: string | null = null
    const eu = units.find(u => u.vin === v); if (eu) found = eu.vin
    const et = trackingRows.find(r => r.vin === v); if (et && !found) found = et.vin
    if (!found && v.length <= 8) {
      const uh = units.filter(u => u.vin.endsWith(v))
      if (uh.length === 1) found = uh[0].vin
      else if (uh.length > 1) { toast('err', `พบ ${uh.length} คัน`); return }
      if (!found) {
        const th = trackingRows.filter(r => r.vin.endsWith(v))
        if (th.length === 1) found = th[0].vin
        else if (th.length > 1) { toast('err', `พบ ${th.length} คัน`); return }
      }
    }
    if (!found) { scanNotFound(v); return }
    const fu = units.find(u => u.vin === found)
    const fr = trackingRows.find(r => r.vin === found)
    // the yard's own record of the car standing here decides. DEPARTED is what
    // another yard left on a car it shuttled over — never gated in HERE (see
    // needsArrival) — and the sheet alone can read "In Yard" from an import
    // that no one ever scanned. Only fall back to the sheet when this device
    // has no unit for the car at all (units load from the cloud, rows from IDB).
    const modelOf = () => fu?.modelName ?? fr?.cells['Model name'] ?? fr?.cells['Model'] ?? ''
    // "ออกจากลานไปแล้ว" ต้องถามก่อน "ยังไม่เคยเข้าลาน" — รถที่ gate-out ไปแล้ว
    // ถูกปล่อยเป็น DEPARTED เหมือนกัน ถ้าไม่แยกสองเรื่องนี้ หน้าจอจะบอกเหตุผล
    // ผิด (ไล่ไปยิง Gate-in ทั้งที่รถไม่ได้อยู่ในลานแล้ว) เหมือนที่ Re-location
    // แยกไว้อยู่แล้ว
    if (fr && hasGoneOut(fr.cells)) {
      blockWith(found, modelOf(), 'รถออกจากลานแล้ว',
        <>รถคันนี้ <b style={{ color: '#dc2626' }}>Gate-out</b> ไปแล้ว จึงไม่มีงานสถานีให้ทำอีก<br />
          หากรถกลับเข้าลาน ต้องทำ <b>Gate-in</b> ใหม่ก่อน</>)
      return
    }
    let gated = fu
      ? (fu.status !== 'EXPECTED' && fu.status !== 'DEPARTED')
      : !!fr && isGatedInStatus(fr.cells['Car Status'])
    // สำเนา unit บนเครื่องนี้ยังไม่รู้ว่ายิงเข้าแล้ว แต่แถวรอบนี้มีรอยยิงที่ประตู → ผ่าน
    // และดึง unit ตัวจริงมาแก้สำเนาเบื้องหลัง — หลักฐานเดียวกับที่สถานี Gate-in ใช้
    // ปฏิเสธการยิงซ้ำ ไม่งั้นรถติด: ที่นี่บอก "ยังไม่ Gate-in" ที่ประตูบอก "Gate-in แล้ว"
    if (!gated && fr && scannedInThisRound(fr.cells)) { gated = true; fetchUnitFallback(found) }
    if (!gated) { blockGate(found, modelOf()); return }
    setVin(found); setShowAdd(false)
    recordRecent(`${recentKey}:search`, found)
  }
  onScanRef.current = onScan

  const fmt = (ts: number) => {
    const d = new Date(ts)
    return `${d.getDate().toString().padStart(2,'0')}/${(d.getMonth()+1).toString().padStart(2,'0')} ${d.getHours().toString().padStart(2,'0')}:${d.getMinutes().toString().padStart(2,'0')}`
  }

  return (
    <div className="space-y-4">
      <VinInput onScan={onScan} accent={accent} />
      {gateModal}
      {!vin && <RecentPanel station={recentKey} accent={accent} onPick={onScan} />}

      {/* full car card (top-view + VIN/Model/Color/ผู้ตรวจ/เวลา) — same card
          Gate-in shows, once the unit has synced. Falls through to the compact
          panel below when only the tracking row has landed so far. */}
      {richCard && unit && vin ? (
        <div className="space-y-3 fade-up">
          <UnitCard unit={unit} accent={accent} />
          {showStockCheck && (
            <StockAccessoryCheck key={vin} vin={vin} accent={accent} station={stationName} />
          )}
          <div>
            <div className="flex items-center justify-between mb-2">
              <span className="text-[13px] font-semibold flex items-center gap-1.5">
                <AlertTriangle size={14} style={{ color: accent }} />
                Damage {damages.length > 0 && <span className="badge" style={{ color: accent, background: accent + '14' }}>{damages.length}</span>}
              </span>
              <button onClick={() => setShowAdd(v => !v)}
                className="btn btn-ghost text-[12px] py-1 px-2.5" style={{ color: accent }}>
                <Plus size={13} /> add damage
              </button>
            </div>
            {showAdd && (
              <div className="mb-2">
                <DamageForm
                  key={vin}
                  vin={vin}
                  onSaveAll={onSaveAll}
                  onCancel={() => setShowAdd(false)}
                />
              </div>
            )}
            {damages.length > 0 && (
              <div className="space-y-2">
                <PhotoLoadHint vin={vin} damages={damages} />
                {openDefectsFirst(damages).map(d => (
                  <DefectCard key={d.id} d={d}
                    right={<DefectStatusSelect d={d} onChange={s => updateRepairStatus(vin, d.id, s)} />} />
                ))}
              </div>
            )}
          </div>
        </div>
      ) : (unit || trackRow) && vin && (
        <div className="panel overflow-hidden fade-up">
          {/* header */}
          <div className="px-4 py-3 border-b hairline flex items-center gap-2" style={{ background: accent + '0d' }}>
            <AlertTriangle size={15} style={{ color: accent }} />
            <div className="flex-1 min-w-0">
              <div className="vin text-[13px] font-bold truncate">{vin}</div>
              <div className="text-[11px]" style={{ color: 'var(--muted)' }}>
                {unit?.modelName ?? trackRow?.cells['Model name'] ?? '—'}
              </div>
            </div>
            <span className="badge font-bold" style={{ background: damages.length > 0 ? accent + '1a' : 'rgba(22,163,74,0.1)', color: damages.length > 0 ? accent : '#16a34a' }}>
              {damages.length > 0 ? `${damages.length} damage` : 'OK'}
            </span>
          </div>

          {/* existing damages */}
          {damages.length > 0 && (
            <div className="p-3 space-y-2">
              <PhotoLoadHint vin={vin} damages={damages} />
              {openDefectsFirst(damages).map(d => (
                <DefectCard key={d.id} d={d}
                  right={<DefectStatusSelect d={d} onChange={s => updateRepairStatus(vin, d.id, s)} />} />
              ))}
            </div>
          )}

          {/* add new damage form — same dropdowns / photos / remark as Gate-in */}
          {showAdd ? (
            <div className="border-t hairline p-3" style={{ background: accent + '08' }}>
              <DamageForm
                key={vin ?? 'none'}
                vin={vin ?? undefined}
                onSaveAll={onSaveAll}
                onCancel={() => setShowAdd(false)}
              />
            </div>
          ) : (
            <div className="px-4 py-3 border-t hairline">
              <button onClick={() => setShowAdd(true)}
                className="w-full py-2.5 rounded-xl text-[13px] font-bold transition active:scale-95 flex items-center justify-center gap-2"
                style={{ background: accent + '14', color: accent, border: `1px dashed ${accent}4d` }}>
                <Plus size={15} /> เพิ่มความเสียหาย
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// ── CheckView's own layout helpers — hoisted to module scope ────────────────
// These used to be declared INSIDE CheckView's render body. A component
// defined inside another component's render is a NEW function identity every
// render, so React treats it as a different element TYPE each time and
// unmounts + remounts the whole subtree under it — including any DefectCard
// with an open PhotoLightbox. CheckView calls the un-selectored `useYard()`
// (subscribes to the ENTIRE store), so literally ANY store change anywhere
// in the app — an unrelated toast, a background sync, anything — re-rendered
// it and silently closed a photo the operator was just looking at, with zero
// interaction from them ("คลิ๊กที่รูปเพื่อดูรูป รูปแสดงขึ้นมา สักพักแล้ว
// รูปปิดไปเอง ... ไม่ได้แตะอะไรเลย").
function CheckSec({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="px-4 py-2 text-[10.5px] font-bold uppercase tracking-wider"
        style={{ background: 'var(--chip)', color: 'var(--muted)' }}>{title}</div>
      {children}
    </div>
  )
}
function CheckRow({ label, value, accent }: { label: string; value: string; accent?: string }) {
  return (
    <div className="flex items-center px-4 py-2.5 gap-3 border-b hairline">
      <span className="text-[11.5px] shrink-0" style={{ color: 'var(--muted)', width: 96 }}>{label}</span>
      <span className="text-[12.5px] font-semibold flex-1 text-right" style={accent ? { color: accent } : {}}>{value}</span>
    </div>
  )
}
// one line in a station's driver/inspector timeline
function CheckHistLine({ icon, label, who, time, color }: { icon: React.ReactNode; label: string; who: string; time?: number; color: string }) {
  const timeLabel = time != null
    ? (() => { const d = new Date(time); return `${d.getDate().toString().padStart(2, '0')}/${(d.getMonth() + 1).toString().padStart(2, '0')} ${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}` })()
    : null
  return (
    <div className="flex items-center gap-2 text-[11.5px]">
      <span style={{ color }} className="shrink-0 flex">{icon}</span>
      <span className="shrink-0" style={{ color: 'var(--muted)', width: 82 }}>{label}</span>
      <span className="font-semibold flex-1 truncate">{who}</span>
      {timeLabel && <span className="text-[10.5px] shrink-0" style={{ color: 'var(--faint)' }}>{timeLabel}</span>}
    </div>
  )
}

function CheckView() {
  const trackingRows = useSiteRows()
  const units = useSiteUnits()
  const allTrips = useTrips()
  const queues = useSiteQueues()
  const { loadFromIdb } = useTracking()
  const columns = useTracking(s => s.columns)
  const { toast, loadFromSupabase } = useYardPick('toast', 'loadFromSupabase')
  const [vin, setVin] = useState<string | null>(null)
  const [ctab, setCtab] = useState<'info' | 'location' | 'work' | 'event' | 'accessory'>('info')

  // pull units + damages from the cloud too — Check is read-only and often sits
  // open while OTHER devices record PDI defects; local state alone showed
  // "NG — มี Defect" (from the sheet) with no defect cards under it
  useEffect(() => { loadFromIdb(); loadFromSupabase() }, [loadFromIdb, loadFromSupabase])

  const row  = vin ? (trackingRows.find(r => r.vin === vin) ?? null) : null
  // ค่าผิดปกติ (แบต < 20% · ไมล์ > 35 km · ลมยางต่ำ) → popup + เสียงเตือนครั้งเดียวต่อการสแกน (07/12)
  const [alertAck, setAlertAck] = useState<string | null>(null)
  useEffect(() => { if (!vin) setAlertAck(null) }, [vin]) // scanning the car again warns again
  const checkAlerts = useMemo(() => readingAlerts(row?.cells), [row?.cells])
  // raw-store fallback — a gated-out car falls off the site-scoped list, but
  // its adopted cloud copy must still show here (defects included)
  const rawUnit = useYard(s => (vin ? s.units[vin] : undefined))
  const unit = vin ? (units.find(u => u.vin === vin) ?? rawUnit ?? null) : null
  // a defect opened in full (photos large + every detail)
  // the car's defects in full — opens by itself once per scan when the car has any (photos large + every detail);
  // a card tapped later opens it at that defect. `focus` '' = from the top.
  const [defectOpen, setDefectOpen] = useState<{ focus: string } | null>(null)
  const sheetShownFor = useRef<string | null>(null)
  const carDefects = useMemo(() => (unit ? openDefectsFirst(realDefects(unit.damages)) : []), [unit])
  useEffect(() => { setDefectOpen(null); sheetShownFor.current = null }, [vin])
  useEffect(() => {
    // the defects may arrive from the cloud a moment after the scan — open as soon as they are there
    if (!vin || !carDefects.length || sheetShownFor.current === vin) return
    sheetShownFor.current = vin
    setDefectOpen({ focus: '' })
  }, [vin, carDefects.length])

  // the site-wide pull above can take a while on 17k units; the scanned car's
  // own slot should not wait for it (without the unit, the Location tab could
  // only show the yard NAME, never the "V3703" the driver walks to)
  // …and refresh EVERY focused car, even when a local copy exists — a stale
  // copy (defect recorded on another device; car since gated out, which every
  // site pull filters away) is precisely what made saved defects invisible.
  useEffect(() => {
    if (!vin) return
    let cancelled = false
    let tries = 0
    const attempt = () => {
      if (cancelled) return
      tries++
      fetchUnitFallback(vin).then((found) => {
        if (!found && !cancelled && tries < 4) setTimeout(attempt, 1500 * tries)
      })
    }
    attempt()
    return () => { cancelled = true }
  }, [vin])

  const onScanRef = useRef<(v: string) => void>(() => {})
  const scanNotFound = useCloudNotFound(onScanRef)
  const onScan = (v: string) => {
    let found: string | null = null
    const et = trackingRows.find(r => r.vin === v); if (et) found = et.vin
    const eu = units.find(u => u.vin === v);         if (eu && !found) found = eu.vin
    if (!found && v.length <= 8) {
      const th = trackingRows.filter(r => r.vin.endsWith(v))
      if (th.length === 1) { found = th[0].vin }
      else if (th.length > 1) { toast('err', `พบ ${th.length} คัน — พิมพ์ให้ยาวขึ้น`); return }
      if (!found) {
        const uh = units.filter(u => u.vin.endsWith(v))
        if (uh.length === 1) { found = uh[0].vin }
        else if (uh.length > 1) { toast('err', `พบ ${uh.length} คัน — พิมพ์ให้ยาวขึ้น`); return }
      }
    }
    if (!found) { scanNotFound(v); return }
    setVin(found)
    setCtab('info')
    recordRecent('check:search', found)
    // refresh from the cloud so defects recorded moments ago on another
    // device (PDI tablet) appear on this scan, not the next app restart
    loadFromSupabase().catch(() => {})
  }
  onScanRef.current = onScan

  // Work checklist + Event log — the SAME data the admin Unit detail shows,
  // built by the shared lib so หน้างาน reads the identical history
  const workData = row ? buildWorkRows(row, unit ?? undefined, columns) : null
  const eventLog = row ? buildEventLog(row, unit?.damages ?? [], queues, row.vin, zoneLabel) : []
  // movement history: sheet yard-moves (Move from → Transfer) + in-yard position
  // moves from Re-location / Update Location (who + when)
  const sheetMoves: { from: string; to: string }[] = []
  if (row) for (let i = 1; i <= 4; i++) {
    const from = row.cells[`Move from  ${i}`] || '', to = row.cells[`Transfer ${i}`] || ''
    if (from || to) sheetMoves.push({ from, to })
  }
  const posMoves = row ? histOf(row, columns, LOCATION_KEY, 'Location') : []

  // derived data
  const vinTrips   = vin ? allTrips.filter(t => t.vin === vin).sort((a, b) => b.startedAt - a.startedAt) : []
  const vinQueues  = vin ? queues.map(q => ({ q, item: q.items.find(i => i.vin === vin) })).filter(x => x.item) : []
  const damaged    = row ? isDamaged(row.cells) : (unit ? realDefects(unit.damages).length > 0 : false)
  // ของประจำรถที่พนักงานติ๊ก NG (Control Stock Sheet / Additional Accessories)
  // — ของที่ขาด ไม่ใช่แผลบนตัวรถ จึงแยกมาไว้แท็บของตัวเอง ใหม่สุดขึ้นก่อน
  const accDmgs    = useMemo(() => accessoryEntries(unit?.damages ?? []).slice().sort((a, b) => b.at - a.at), [unit])
  const carStatus  = row?.cells['Car Status'] ?? (unit ? unit.status : null)
  const model      = row?.cells['Model name'] ?? row?.cells['Model'] ?? unit?.modelName ?? '—'
  const colorHex   = unit?.colorHex ?? '#cfd6dd'

  const fmt = (ts: number) => {
    const d = new Date(ts)
    return `${d.getDate().toString().padStart(2,'0')}/${(d.getMonth()+1).toString().padStart(2,'0')} ${d.getHours().toString().padStart(2,'0')}:${d.getMinutes().toString().padStart(2,'0')}`
  }

  return (
    <div className="space-y-4">
      <VinInput onScan={onScan} accent="#0891b2" />
      {!vin && <RecentPanel station="check" accent="#0891b2" onPick={onScan} />}

      {/* tabs — ข้อมูล / Location / Work / Event / Accessory, same history the
          admin detail shows. Accessory is its own tab because a Control Stock
          Sheet / Additional Accessories tick is a stock count, not a defect —
          mixing them into Damage buried the real findings (see realDefects). */}
      {(row || unit) && vin && (
        <div className="flex gap-1.5">
          {([['info', 'ข้อมูล'], ['location', 'Location'], ['work', `Work${workData ? ` ${workData.done}/${workData.rows.length}` : ''}`], ['event', `Event${eventLog.length ? ` ${eventLog.length}` : ''}`], ['accessory', `Accessory${accDmgs.length ? ` ${accDmgs.length}` : ''}`]] as ['info' | 'location' | 'work' | 'event' | 'accessory', string][]).map(([id, label]) => (
            <button key={id} onClick={() => setCtab(id)}
              className="flex-1 py-2 rounded-xl text-[11.5px] font-bold transition"
              style={ctab === id ? { background: '#0891b2', color: '#fff' } : { background: 'var(--chip)', color: 'var(--muted)' }}>
              {label}
            </button>
          ))}
        </div>
      )}

      {/* ── Location tab — current position + every move ── */}
      {(row || unit) && vin && ctab === 'location' && (
        <div className="panel p-4 fade-up space-y-2.5">
          {/* current position first — what the driver actually walks to */}
          <div className="rounded-xl px-3.5 py-3 flex items-center gap-2.5" style={{ background: 'rgba(8,145,178,0.08)', border: '1px solid rgba(8,145,178,0.2)' }}>
            <MapPin size={16} style={{ color: '#0891b2' }} />
            <div>
              <div className="text-[10.5px]" style={{ color: 'var(--muted)' }}>ตำแหน่งปัจจุบัน</div>
              <div className="text-[15px] font-extrabold tabular" style={{ color: '#0891b2' }}>
                {(unit && yardLocFull(unit)) || row?.cells['Location yard'] || '—'}
                {unit && yardLocFull(unit) && row?.cells['Location yard'] ? <span className="text-[11.5px] font-semibold ml-1.5" style={{ color: 'var(--muted)' }}>· {row.cells['Location yard']}</span> : null}
              </div>
            </div>
          </div>
          {sheetMoves.length === 0 && posMoves.length === 0 ? (
            <div className="py-4 text-center text-[12.5px]" style={{ color: 'var(--faint)' }}>— ไม่มีประวัติการย้าย —</div>
          ) : (
            <div className="space-y-2">
              {sheetMoves.map((m, i) => (
                <div key={i} className="flex items-center gap-2 text-[13px]">
                  <span className="badge" style={{ background: 'var(--chip)', color: 'var(--muted)' }}>{i + 1}</span>
                  <span className="font-medium">{m.from || '—'}</span>
                  <ArrowRight size={13} style={{ color: 'var(--faint)' }} />
                  <span className="font-medium" style={{ color: '#0891b2' }}>{m.to || '—'}</span>
                </div>
              ))}
              {posMoves.map((h, i) => (
                <div key={`p${i}`} className="text-[13px]">
                  <div className="flex items-center gap-2">
                    <span className="badge" style={{ background: 'var(--chip)', color: 'var(--muted)' }}>{sheetMoves.length + i + 1}</span>
                    <span className="font-medium tabular">{h.from || '—'}</span>
                    <ArrowRight size={13} style={{ color: 'var(--faint)' }} />
                    <span className="font-medium tabular" style={{ color: '#0891b2' }}>{h.to || '—'}</span>
                  </div>
                  <div className="text-[11px] mt-0.5 pl-8" style={{ color: 'var(--faint)' }}>{fmtHistAt(h.at)} · {h.by || '—'}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ── Work tab — the car's whole workflow with dates / status / user ── */}
      {(row || unit) && vin && ctab === 'work' && workData && (
        <div className="panel overflow-hidden fade-up">
          <div className="divide-y" style={{ borderColor: 'var(--line)' }}>
            {workData.rows.map((w, i) => (
              <div key={w.code} className="px-3.5 py-2.5">
                <div className="flex items-center gap-2.5">
                  <span className="text-[11px] font-bold tabular shrink-0" style={{ color: 'var(--faint)', width: 18 }}>{i + 1}</span>
                  <span className="text-[11.5px] font-bold tabular shrink-0" style={{ color: '#0891b2', width: 34 }}>{w.code}</span>
                  <div className="min-w-0 flex-1">
                    <span className="text-[13px] font-semibold">{w.name}</span>
                    {w.value && <span className="ml-1.5 tabular font-bold text-[13px]" style={{ color: '#0891b2' }}>{w.value}</span>}
                    {w.note && <span className="ml-1.5 text-[10.5px]" style={{ color: 'var(--faint)' }}>{w.note}</span>}
                  </div>
                  {w.done
                    ? <span className="inline-flex w-5 h-5 rounded-full items-center justify-center shrink-0" style={{ background: '#16a34a' }}><Check size={13} color="#fff" strokeWidth={3} /></span>
                    : <span className="inline-flex w-5 h-5 rounded-full items-center justify-center shrink-0" style={{ background: '#ef4444' }}><X size={12} color="#fff" strokeWidth={3} /></span>}
                </div>
                {(w.date || w.user) && (
                  <div className="text-[11px] mt-0.5 pl-[52px]" style={{ color: 'var(--muted)' }}>
                    {w.date || '—'}{w.user ? ` · ${w.user}` : ''}
                  </div>
                )}
                {/* this step at every yard the car has been in */}
                {w.yards && w.yards.length > 0 && (
                  <div className="mt-1 pl-[52px] space-y-0.5">
                    {w.yards.map((y, yi) => (
                      <div key={yi} className="flex items-baseline gap-2 text-[11.5px]">
                        {y.label && <span className="font-bold shrink-0" style={{ color: 'var(--muted)' }}>{y.label}</span>}
                        <span className="font-semibold">{y.yard}</span>
                        <span className="ml-auto text-right tabular" style={{ color: 'var(--muted)' }}>{y.date}{y.by ? ` · ${y.by}` : ''}</span>
                      </div>
                    ))}
                  </div>
                )}
                {/* SOC / Tire Pressure — every recorded value */}
                {w.sub && w.sub.length > 0 && (
                  <div className="mt-1 pl-[52px] space-y-0.5">
                    {[...w.sub].reverse().map((v, vi) => (
                      <div key={vi} className="flex items-baseline gap-2 text-[11.5px]">
                        <span className="font-bold tabular">{v.value}</span>
                        <span className="ml-auto text-right" style={{ color: 'var(--faint)' }}>
                          {v.at ? fmtHistAt(v.at) : 'จากไฟล์นำเข้า'}{v.by ? ` · ${v.by}` : ''}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ── Event tab — every recorded action, newest first ── */}
      {(row || unit) && vin && ctab === 'event' && (
        <div className="panel overflow-hidden fade-up">
          {eventLog.length === 0 ? (
            <div className="py-8 text-center text-[12.5px]" style={{ color: 'var(--faint)' }}>— ไม่มีเหตุการณ์ —</div>
          ) : (
            <div className="divide-y" style={{ borderColor: 'var(--line)' }}>
              {eventLog.map((e, i) => (
                <div key={i} className="px-3.5 py-2.5">
                  <div className="text-[12.5px] leading-snug" style={e.accent ? { color: e.accent, fontWeight: 600 } : undefined}>{e.text}</div>
                  <div className="text-[11px] mt-0.5 flex items-center gap-1.5 flex-wrap" style={{ color: 'var(--muted)' }}>
                    {e.station && <span className="badge" style={{ background: 'var(--chip)', color: 'var(--muted)', fontSize: 10 }}>{e.station}</span>}
                    <span>{fmtHistAt(e.at)}</span><span>· {e.by || '—'}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ── Accessory — ของประจำรถที่ติ๊ก NG ไว้ (ไม่นับเป็น Defect) ── */}
      {(row || unit) && vin && ctab === 'accessory' && (
        <div className="panel overflow-hidden fade-up">
          <div className="px-3.5 py-2.5 border-b hairline">
            <div className="text-[12.5px] font-bold">ของประจำรถที่ติ๊ก NG</div>
            <div className="text-[11px] mt-0.5" style={{ color: 'var(--muted)' }}>
              Control Stock Sheet · Additional Accessories — ของที่ขาด/ไม่ครบ ไม่นับรวมกับ Defect
            </div>
          </div>
          {accDmgs.length === 0 ? (
            <div className="py-8 text-center text-[12.5px]" style={{ color: 'var(--st-yard)' }}>
              <CheckCircle2 size={26} className="mx-auto mb-2" />
              ของประจำรถครบ — ไม่มีรายการ NG
            </div>
          ) : (
            <div className="divide-y" style={{ borderColor: 'var(--line)' }}>
              {accDmgs.map((d) => {
                const heavy = String(d.categoryNG ?? '').toUpperCase().includes('HEAVY')
                return (
                  <div key={d.id} className="px-3.5 py-2.5">
                    <div className="flex items-start gap-2">
                      <span className="badge shrink-0" style={{ background: heavy ? '#dc2626' : '#fee2e2', color: heavy ? '#fff' : '#dc2626', fontSize: 10, fontWeight: 700 }}>
                        {heavy ? 'HEAVY NG' : 'NG'}
                      </span>
                      <div className="min-w-0">
                        <div className="text-[12.5px] font-semibold leading-snug" style={{ color: '#dc2626' }}>
                          {d.areaTh || d.area}
                        </div>
                        {d.areaTh && d.area && d.area !== d.areaTh && (
                          <div className="text-[11px] leading-snug" style={{ color: 'var(--muted)' }}>{d.area}</div>
                        )}
                        <div className="text-[11px] mt-0.5" style={{ color: 'var(--faint)' }}>{d.item}</div>
                        {d.remark && <div className="text-[11px] mt-0.5" style={{ color: 'var(--muted)' }}>{d.remark}</div>}
                      </div>
                    </div>
                    <div className="text-[11px] mt-1 flex items-center gap-1.5 flex-wrap" style={{ color: 'var(--muted)' }}>
                      {d.station && <span className="badge" style={{ background: 'var(--chip)', color: 'var(--muted)', fontSize: 10 }}>{d.station}</span>}
                      <span>{fmtHistAt(d.at)}</span><span>· {d.by || '—'}</span>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}

      {vin && checkAlerts.length > 0 && alertAck !== vin && (
        <ReadingsAlert vin={vin} model={unit?.modelName ?? row?.cells['Model name'] ?? row?.cells['Model']} alerts={checkAlerts}
          onConfirm={() => setAlertAck(vin)} />
      )}
      {(row || unit) && vin && ctab === 'info' && (
        <div className="panel overflow-hidden fade-up">

          {/* ── Car image header ── */}
          <div className="relative flex flex-col items-center pt-5 pb-3 gap-2"
            style={{ background: 'linear-gradient(180deg,#e0f2fe,#f0f9ff)' }}>
            <CarReadings cells={row?.cells}>
              <CarTopView color={colorHex} width={140} />
            </CarReadings>
            <div className="flex items-center gap-2 mt-1">
              {carStatus && (
                <span className="badge text-[11px] font-bold px-2.5 py-1"
                  style={{ background: '#0891b2', color: '#fff' }}>{carStatus}</span>
              )}
              {/* where the car stands, in the yard's lane code (e.g. R0502) */}
              {unit?.block && unit.row && unit.slot && (
                <span className="badge text-[11px] font-bold px-2.5 py-1 tabular flex items-center gap-1"
                  style={{ background: '#0f172a', color: '#fff' }}>
                  <MapPin size={10} /> {yardLocFull(unit)}
                </span>
              )}
              <span className="vin text-[12.5px] font-bold">{vin}</span>
              <button onClick={() => copyVin(vin, toast)} title="คัดลอก VIN"
                className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0 transition active:scale-90"
                style={{ background: 'rgba(8,145,178,0.12)', color: '#0891b2' }}>
                <Copy size={13} />
              </button>
            </div>
          </div>

          {/* ── Identity ── */}
          <CheckSec title="ข้อมูลรถ">
            <CheckRow label="Model"       value={model} />
            {/* a car on its 2nd+ visit — the earlier visits' data is filed away,
                not mixed into this one; the Event log below lists them */}
            {row && roundOf(row.cells) > 1 && <CheckRow label="รอบที่" value={String(roundOf(row.cells))} />}
            {row?.cells['company']   && <CheckRow label="Company"  value={row.cells['company']} />}
            {/* the sheet first: a unit registered by an older defect import
                carries the MODEL as its colour (see importDefects), and the
                sheet's Color cell is the one the office actually maintains */}
            {(row?.cells['Color'] || unit?.color) && <CheckRow label="Color" value={row?.cells['Color'] || unit?.color || '—'} />}
            {row?.cells['Lot transfer'] && <CheckRow label="Lot" value={row.cells['Lot transfer']} />}
            {row?.cells['moving date']  && <CheckRow label="Moving Date" value={row.cells['moving date']} />}
            {/* always shown — the gate uses this screen to CHECK whether the car
                has an allocation yet, so an empty date must read "—", not vanish */}
            {row && <CheckRow label="Allocation Date" value={row.cells['Allocation Date']?.trim() || '—'} />}
            {row?.cells['Grouping  Number'] && <CheckRow label="Group No." value={row.cells['Grouping  Number']} />}
          </CheckSec>

          {/* ── Route ── */}
          {(row?.cells['From'] || row?.cells['To']) && (
            <CheckSec title="เส้นทาง">
              <div className="flex items-center gap-2 mx-4 my-2.5 rounded-2xl px-3.5 py-2.5"
                style={{ background: 'rgba(37,99,235,0.07)', border: '1px solid rgba(37,99,235,0.14)' }}>
                <MapPin size={13} style={{ color: '#2563eb', flexShrink: 0 }} />
                <span className="text-[12.5px] font-bold" style={{ color: '#1d4ed8' }}>{row?.cells['From'] ?? '—'}</span>
                <ArrowRight size={13} style={{ color: 'var(--muted)', flexShrink: 0 }} />
                <span className="text-[12.5px] font-bold flex-1 truncate" style={{ color: '#1d4ed8' }}>{row?.cells['To'] ?? '—'}</span>
              </div>
            </CheckSec>
          )}

          {/* ── Gate-in / Location ── */}
          <CheckSec title="Gate-in / ตำแหน่ง">
            {row?.cells['Gate In (Rayong yard)'] && <CheckRow label="Gate In Date" value={row.cells['Gate In (Rayong yard)']} />}
            {row?.cells['Gate In Inspector']      && <CheckRow label="ผู้ตรวจรับ"  value={row.cells['Gate In Inspector']} />}
            {row?.cells['Gate Out time stamp']     && <CheckRow label="Gate Out"    value={row.cells['Gate Out time stamp']} />}
            {(unit?.block || row?.cells['Location yard'] || row?.cells['storage Yard']) && (
              <CheckRow label="Location" value={yardLocFull(unit) || row?.cells['Location yard'] || row?.cells['storage Yard'] || '—'} />
            )}
            {unit?.lastPos && (
              <div className="flex items-center px-4 py-2.5 gap-3 border-b hairline">
                <span className="text-[11.5px] shrink-0" style={{ color: 'var(--muted)', width: 96 }}>GPS ล่าสุด</span>
                <div className="flex-1 text-right">
                  <div className="text-[12px] font-semibold">{unit.lastPos.lat.toFixed(5)}, {unit.lastPos.lng.toFixed(5)}</div>
                  <div className="text-[10.5px]" style={{ color: 'var(--muted)' }}>{fmt(unit.lastPos.t)}</div>
                </div>
              </div>
            )}
          </CheckSec>

          {/* ── Status / Damage ── */}
          <CheckSec title="สถานะ / ความเสียหาย">
            {row?.cells['Final Status'] && <CheckRow label="Final Status" value={row.cells['Final Status']} />}
            {row?.cells['Status']       && <CheckRow label="Status (Excel)" value={row.cells['Status']} />}
            {row?.cells['PIC (PDI)']    && <CheckRow label="PIC (PDI)" value={row.cells['PIC (PDI)']} />}
            <CheckRow label="Damage" value={damaged ? 'NG — มี Defect' : 'OK — ปกติ'} accent={damaged ? '#dc2626' : '#16a34a'} />
            {/* same DefectCard as Gate-in: bilingual labels, photo strip with
                full-screen lightbox, and a read-only repair-status badge */}
            {unit && realDefects(unit.damages).length > 0 && (
              <div className="p-3 space-y-2">
                <PhotoLoadHint vin={unit.vin} damages={unit.damages} />
                {openDefectsFirst(realDefects(unit.damages)).map(d => (
                  <DefectCard key={d.id} d={d} onOpen={() => setDefectOpen({ focus: d.id })} right={
                    <span className="font-bold rounded-lg px-2.5 py-1.5 whitespace-nowrap shrink-0"
                      style={{ ...defectStatusStyle(d.statusRepair || 'Waiting Repair'), fontSize: 11.5 }}>
                      {d.statusRepair || 'Waiting Repair'}
                    </span>
                  } />
                ))}
              </div>
            )}
          </CheckSec>

          {/* ── Station work + driver history (per station) ── */}
          {vinQueues.length > 0 && (
            <CheckSec title="งานสถานี · ประวัติคนขับ">
              {vinQueues.map(({ q, item }) => item && (
                <div key={q.id} className="px-4 py-3 border-b hairline">
                  <div className="flex items-center gap-2 mb-1.5">
                    <span className="text-[12.5px] font-bold">{q.name}</span>
                    {item.fromSlot && <span className="text-[10.5px]" style={{ color: 'var(--faint)' }}>· จาก {item.fromSlot}</span>}
                    <span className="ml-auto badge text-[10px]" style={
                      item.done ? { color: '#16a34a', background: 'rgba(22,163,74,0.12)' }
                      : item.result === 'NG' ? { color: '#dc2626', background: 'rgba(220,38,38,0.1)' }
                      : item.result === 'OK' ? { color: '#16a34a', background: 'rgba(22,163,74,0.12)' }
                      : { color: '#d97706', background: 'rgba(217,119,6,0.12)' }}>
                      {item.done ? 'เสร็จ' : item.result ?? (stageOf(item) === 'at-station' ? 'อยู่สถานี' : 'รอ')}
                    </span>
                  </div>
                  <div className="space-y-1">
                    {item.deliveredBy && <CheckHistLine icon={<Car size={13} />} label="ส่งเข้าสถานี" who={item.deliveredBy} time={item.deliveredAt} color="var(--st-yard)" />}
                    {item.checkedBy && <CheckHistLine icon={<ShieldCheck size={13} />} label={`ตรวจ · ${item.result ?? ''}`} who={item.checkedBy} time={item.checkedAt} color="#7c3aed" />}
                    {item.returnedBy && <CheckHistLine icon={<Car size={13} />} label="นำกลับไปจอด" who={item.returnedBy} time={item.returnedAt} color="var(--st-yard)" />}
                    {!item.deliveredBy && !item.checkedBy && !item.returnedBy && (
                      <div className="text-[11.5px]" style={{ color: 'var(--muted)' }}>
                        {item.done ? <>✓ เสร็จแล้ว{item.doneBy ? ` · ${item.doneBy}` : ''}</> : '⏳ ยังไม่เริ่ม'}
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </CheckSec>
          )}

          {/* ── Driver Trips ── */}
          {vinTrips.length > 0 && (
            <CheckSec title={`ประวัติการขับ (${vinTrips.length} ครั้ง)`}>
              {vinTrips.slice(0, 5).map((trip, i) => (
                <div key={trip.id} className="flex items-start gap-3 px-4 py-2.5 border-b hairline">
                  <div className="w-5 h-5 rounded-full flex items-center justify-center shrink-0 text-[10px] font-bold text-white mt-0.5"
                    style={{ background: '#0891b2' }}>{i + 1}</div>
                  <div className="flex-1 min-w-0">
                    <div className="text-[12.5px] font-semibold">{trip.driver}</div>
                    {(trip.from || trip.to) && (
                      <div className="text-[11px] flex items-center gap-1" style={{ color: 'var(--muted)' }}>
                        {trip.from ?? '?'} <ArrowRight size={10} /> {trip.to ?? '?'}
                      </div>
                    )}
                    <div className="text-[10.5px]" style={{ color: 'var(--faint)' }}>{fmt(trip.startedAt)}</div>
                  </div>
                  <div className="text-right shrink-0">
                    {trip.distanceM != null && (
                      <div className="text-[11.5px] font-semibold" style={{ color: 'var(--muted)' }}>{trip.distanceM}m</div>
                    )}
                    {trip.sim && <div className="text-[10px]" style={{ color: 'var(--faint)' }}>sim</div>}
                  </div>
                </div>
              ))}
            </CheckSec>
          )}

        </div>
      )}
      {defectOpen && unit && carDefects.length > 0 && (
        <DefectDetailSheet ds={carDefects} focusId={defectOpen.focus || undefined} vin={unit.vin} onClose={() => setDefectOpen(null)}
          carLine={[row?.cells['Model'] || unit.modelName, row?.cells['Color'] || unit.color].filter(Boolean).join(' · ')} />
      )}
    </div>
  )
}

// ── EV Charging: สแกนวิน → ก่อนชาร์จ / หลังชาร์จ (ดู components/EvChargeStation) ──
// ชาร์จได้ทุกเวลาที่รถอยู่ในยาร์ดนี้ จึงไม่บังคับสถานะ Gate-in เหมือนสถานีตรวจ
function EvView() {
  const trackingRows = useSiteRows()
  const units = useSiteUnits()
  const toast = useYard((s) => s.toast)
  const [vin, setVin] = useState<string | null>(null)
  useEvStationLoad()

  const onScanRef = useRef<(v: string) => void>(() => {})
  const scanNotFound = useCloudNotFound(onScanRef)
  const onScan = (v: string) => {
    let found: string | null = trackingRows.find(r => r.vin === v)?.vin ?? units.find(u => u.vin === v)?.vin ?? null
    if (!found && v.length <= 8) {
      const hits = new Set([...trackingRows.filter(r => r.vin.endsWith(v)).map(r => r.vin), ...units.filter(u => u.vin.endsWith(v)).map(u => u.vin)])
      if (hits.size > 1) { toast('err', `พบ ${hits.size} คัน — พิมพ์ให้ยาวขึ้น`); return }
      found = [...hits][0] ?? null
    }
    if (!found) { scanNotFound(v); return }
    setVin(found)
    recordRecent('ev', found)
  }
  onScanRef.current = onScan

  const row = vin ? trackingRows.find(r => r.vin === vin) : undefined
  const unit = vin ? units.find(u => u.vin === vin) : undefined
  return (
    <div className="space-y-4">
      <VinInput onScan={onScan} accent={EV_ACCENT} />
      {vin
        ? <EvChargePanel key={vin} vin={vin} cells={row?.cells ?? {}} unitModel={unit?.modelName} unitColor={unit?.color}
            // closes THIS car only: a start / resume waits on the cloud for a moment, and the worker may have opened another car by then
            onClose={() => setVin((cur) => (cur === vin ? null : cur))}
            onOpen={(v) => { setVin(v); recordRecent('ev', v) }} />
        // a car on the charging list is already known by its charge record — open it directly, no sheet lookup
        : <EvStationHome onPick={(v) => { setVin(v); recordRecent('ev', v) }} />}
    </div>
  )
}

// ── main: role selector + router ──────────────────────────────────────────────
// The open station survives a page reload: field tablets reload every time the
// operator app-switches (LINE → back), and losing the screen mid-shift meant
// re-navigating for every chat reply. Stored per device; the back button clears it.
const STATION_KEY = 'sjwd-ops-station'
const savedStation = (): RoleKey | null => {
  try {
    const v = localStorage.getItem(STATION_KEY)
    return v && ROLES.some(r => r.key === v) ? (v as RoleKey) : null
  } catch { return null }
}

export function YardOps() {
  const currentUser = useYard((s) => s.currentUser)
  const [role, setRoleState] = useState<RoleKey | null>(savedStation)
  const setRole = (r: RoleKey | null) => {
    setRoleState(r)
    try { r ? localStorage.setItem(STATION_KEY, r) : localStorage.removeItem(STATION_KEY) } catch { /* private mode */ }
  }

  // pending-work count per station menu — the iOS-style red badge on each tile
  const queues = useSiteQueues()
  const trackingRows = useSiteRows()
  const dismissedPreGateIn = useOps(s => s.dismissed)
  const closedQueues = useOps(s => s.closed) // admin-archived lots leave the Gate-in board
  // EV Charging: rounds still open in this yard — work the station has to finish. A paused car counts
  // here (it still needs its after-charge record) though it does not hold a charger (lib/evChargers)
  useEvStationLoad()
  const evSite = useYard((s) => s.currentSite)
  const evCharges = useEvCharging((s) => s.charges)
  const evOpen = useMemo(
    () => Object.values(evCharges).filter((c) => isCharging(c) && (!evSite || !c.site || c.site === evSite)).length,
    [evCharges, evSite])
  const menuBadges = useMemo(() => {
    const n: Partial<Record<RoleKey, number>> = {}
    const add = (k: RoleKey, v: number) => { if (v > 0) n[k] = (n[k] ?? 0) + v }
    // only OPEN items count as covered — same rule as the station's own list.
    // A CLOSED lot still marks its VINs covered (so they don't fall through to
    // the uncovered safety net below) even though its own count is skipped —
    // the admin archived it on purpose, same as gateInQueues excludes it.
    const queuedPreGateInVins = new Set<string>()
    for (const q of queues) if (isPreGateInQueue(q)) for (const i of q.items) if (!gateInArrived(i, q)) queuedPreGateInVins.add(i.vin)
    for (const q of queues) {
      if (isQueueComplete(q)) continue
      if (isSequenceQueue(q)) {
        // delivery run: cars not yet gated out → Gate-out; not yet at their
        // loading lane → Driver still has moves to make
        add('gateout', q.items.filter(i => !i.done && !i.gatedOut).length)
        add('driver', q.items.filter(i => !i.done && !i.atLaneAt).length)
        continue
      }
      // an admin-closed lot dropped off the Gate-in station's own list
      // (gateInQueues filters !opsClosed) — its still-waiting cars should no
      // longer swell the tile's badge either, or the two numbers disagree
      // forever, exactly as they did here (admin board 274 · badge 505)
      if (isPreGateInQueue(q)) { if (!closedQueues[q.id]) add('walk', gateInPendingItems(q).length); continue }
      const t = queueTypeOf(q)
      // the station's own count: cars whose check hasn't been recorded yet
      const unchecked = q.items.filter(i => !i.done && stageOf(i) !== 'checked').length
      if (t === 'PDI') add('pdi', unchecked)
      else if (t === 'PM') add('pm', unchecked)
      else if (t === 'FINAL') add('fc', unchecked)
      else if (t === 'REPAIR') add('mechanic', unchecked)
      else if (t === 'SPECIAL') add('special', unchecked)
      // the driver moves cars in (queued) and back out (checked)
      add('driver', q.items.filter(i => !i.done && (stageOf(i) === 'queued' || stageOf(i) === 'checked')).length)
    }
    // same safety net as the Gate-in station's own list (and the admin Gate
    // In/Out board): a Pre Gate-in row with no queue at all must still count,
    // or this badge undercounts against both the in-station list and the
    // Dashboard's sitewide Pre Gate-in tally
    add('walk', trackingRows.filter(r => !queuedPreGateInVins.has(r.vin) && !dismissedPreGateIn[r.vin]
      && deriveCarStatus(r.cells) === 'Pre Gate-in').length)
    add('ev', evOpen)
    return n
  }, [queues, trackingRows, dismissedPreGateIn, closedQueues, evOpen])

  const activeRole = ROLES.find(r => r.key === role)
  // Gate-out station: which day's delivery runs it lists (today unless the gate looks back)
  const [gateOutDay, setGateOutDay] = useState(() => dayKeyOf(new Date()))

  return (
    <div className="max-w-md mx-auto pb-10">

      {/* header */}
      <div className="flex items-center gap-3 mb-5">
        {role ? (
          <button onClick={() => setRole(null)}
            className="w-9 h-9 rounded-xl flex items-center justify-center transition-all hover:bg-[var(--chip)]"
            style={{ border: '1px solid var(--line)' }}>
            <ChevronLeft size={18} />
          </button>
        ) : (
          <LogoMark size={36} />
        )}
        <div>
          <div className="display text-[19px] font-bold leading-tight">
            {activeRole ? activeRole.th : 'Yard Ops'}
          </div>
          <div className="text-[11.5px]" style={{ color: 'var(--muted)' }}>
            {activeRole ? activeRole.desc : `Mobile Station · ${currentUser}`}
          </div>
        </div>
        {/* Gate-out: the day whose delivery runs the station lists — pick an earlier one to look back */}
        {role === 'gateout' && (
          <label className="ml-auto flex items-center gap-1.5 pl-2.5 pr-2 py-1.5 rounded-xl shrink-0" style={{ background: 'var(--chip)' }}>
            <CalendarDays size={14} style={{ color: 'var(--muted)' }} />
            <input type="date" value={gateOutDay} max={dayKeyOf(new Date())} aria-label="วันที่ของคิวงาน Gate-out" data-gateout-date
              onChange={(e) => setGateOutDay(e.target.value || dayKeyOf(new Date()))}
              className="bg-transparent outline-none text-[12.5px] font-bold tabular" style={{ color: 'var(--brand)', width: 118 }} />
          </label>
        )}
        {activeRole && (
          <div className={`${role === 'gateout' ? '' : 'ml-auto '}w-9 h-9 rounded-xl flex items-center justify-center shrink-0`}
            style={{ background: activeRole.color + '18', color: activeRole.color }}>
            {activeRole.icon && <span style={{ transform: 'scale(0.7)' }}>{activeRole.icon}</span>}
          </div>
        )}
      </div>

      {/* role picker */}
      {!role && (
        <div className="space-y-3 page-in">
          <div className="text-[11px] font-bold uppercase tracking-wider mb-3" style={{ color: 'var(--muted)' }}>
            เลือกตำแหน่งงาน
          </div>
          <div className="grid grid-cols-2 gap-3">
            {ROLES.map(r => (
              <button
                key={r.key}
                onClick={() => setRole(r.key)}
                className="panel p-5 text-left flex flex-col gap-3 transition-all active:scale-95 relative"
                style={{ touchAction: 'manipulation' }}
              >
                {/* pending-work badge — iOS-style red count, top-right of the tile */}
                {(menuBadges[r.key] ?? 0) > 0 && (
                  <span className="absolute flex items-center justify-center font-bold text-white tabular"
                    style={{ top: 10, right: 10, minWidth: 24, height: 24, borderRadius: 12, padding: '0 7px',
                      fontSize: 12.5, background: '#ef4444', boxShadow: '0 2px 8px -2px rgba(239,68,68,0.6)' }}>
                    {menuBadges[r.key]! > 999 ? '999+' : menuBadges[r.key]}
                  </span>
                )}
                <div className="w-14 h-14 flex items-center justify-center"
                  style={{ background: r.color + '18', color: r.color, borderRadius: 'var(--radius)' }}>
                  {r.icon}
                </div>
                <div>
                  <div className="font-bold text-[15px] leading-tight">{r.th}</div>
                  <div className="text-[11.5px] mt-1" style={{ color: 'var(--muted)' }}>{r.desc}</div>
                </div>
              </button>
            ))}
          </div>

          {/* status strip */}
          <div className="panel p-4 mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
            <div className="flex items-center gap-1.5 text-[12px] font-medium"
              style={{ color: 'var(--st-yard)' }}>
              <span className="live">●</span> Live
            </div>
            <div className="text-[12px]" style={{ color: 'var(--muted)' }}>SJWD Yard Control · {currentUser}</div>
            <BuildStamp className="w-full" />
          </div>
        </div>
      )}

      {/* role views — เข้าสถานีแล้วจางเข้า (.page-in) */}
      {role && <div key={role} className="page-in">
      {role === 'walk'       && <WalkView />}
      {role === 'gateout'    && <GateOutView day={gateOutDay} />}
      {role === 'updatedmg'  && <UpdateDamageView />}
      {role === 'walkcheck'  && <UpdateDamageView accent="#0d9488" stationName="Walk Around Check" source="walkcheck" recentKey="walkcheck" richCard showStockCheck />}
      {role === 'driver'     && <DriverView />}
      {role === 'relocation' && <RelocationView />}
      {role === 'pdi'        && <PdiView types={['PDI']} accent="#7c3aed" title="PDI" />}
      {role === 'pm'         && <PdiView types={['PM']} accent="#2563eb" title="PM" />}
      {role === 'fc'         && <PdiView types={['FINAL']} accent="#059669" title="FINAL CHECK" />}
      {role === 'check'      && <CheckView />}
      {role === 'mechanic'   && <MechanicView types={['REPAIR']} accent="#c2680b" stationLabel="ช่าง (Mechanic)" emptyLabel="ยังไม่มีคิวงานซ่อม" />}
      {role === 'special'    && <MechanicView types={['SPECIAL']} accent="#9333ea" stationLabel="งานพิเศษ" emptyLabel="ยังไม่มีคิวงานพิเศษ" okNgMode />}
      {role === 'ev'         && <EvView />}
      </div>}
    </div>
  )
}
