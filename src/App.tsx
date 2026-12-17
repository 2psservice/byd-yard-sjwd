import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { Layout } from './components/Layout'
import { LoginScreen } from './components/LoginScreen'
import { BootScreen } from './components/LogoLoader'
import { Toaster } from './components/ui'
import { NavProgress } from './components/NavProgress'
import { usePageSwitch } from './lib/pageSwitch'
import { SelectSiteModal } from './components/SelectSiteModal'
import { OpsShell } from './components/OpsShell'
import { SiteLoadGate, useSiteLoad } from './components/SiteLoadGate'
import { useYard, useMe, isOpsOnlyRole, checkUnitsMode, reloadForUnitsMode } from './store/useYard'
import { useTrackingRows, useTracking, cloudSyncedThisSession } from './store/useTracking'
import { isConfigured } from './lib/supabase'
import { NYB2_LOST_LOCATION_20261011, NYB2_LOST_LOCATION_20261016, NYB2_RECHECK_20261016, THUNGKRAT_LOST_LOCATION_20261028, LCB_LOST_LOCATION_20261028 } from './lib/restoreSets'
import { siteIdForLocation } from './lib/siteScope'
import { useOps, repairMissingStationDates } from './store/useOps'
import { useVisits } from './store/useVisits'
import { startSyncBus, stopSyncBus } from './lib/syncBus'
import { startKeyboardGuard } from './lib/keyboardGuard'
import { deriveCarStatus, gateOutPredatesArrival } from './lib/carStatus'
import { yardLocCode, LAST_LOCATION_KEY } from './lib/groupingImport'
import { matchModel } from './lib/sampleData'
import { isPhone } from './lib/device'
import { buildHeartbeat, deviceId, shouldSendHeartbeat } from './lib/heartbeat'
import { reportHeartbeat, logDeviceReport, upsertDriverTrips, getCarsMode } from './lib/db'
import { tripsToBackfill } from './lib/driverTrips'
import { readDeviceInfo, dailyReportDue, markDailyReport, compactMarks, getLongTasks, startWedgeWatch } from './lib/deviceInfo'
import { getBootMarks } from './lib/loadMarks'
import { useMasterDefect } from './store/useMasterDefect'
import type { View } from './types'

// Every page used to be a static import, so a phone opening ONLY Yard Ops
// still paid to parse/compile every admin page (Dashboard, Report, Import…)
// bundled into the same ~1.4 MB chunk before anything could render — a real
// cost on weak CPUs, not just a download-speed one. Each page is its own
// chunk now, fetched the first time its view is actually opened (Suspense
// fallback below) — a phone that only ever opens opsOnly's <YardOps/> now
// loads just that one page's code.
const Dashboard = lazy(() => import('./pages/Dashboard').then((m) => ({ default: m.Dashboard })))
const ImportPage = lazy(() => import('./pages/ImportPage').then((m) => ({ default: m.ImportPage })))
const Report = lazy(() => import('./pages/Report').then((m) => ({ default: m.Report })))
const Report2ps = lazy(() => import('./pages/Report2ps').then((m) => ({ default: m.Report2ps })))
const GateIn = lazy(() => import('./pages/GateIn').then((m) => ({ default: m.GateIn })))
const Driver = lazy(() => import('./pages/Driver').then((m) => ({ default: m.Driver })))
const YardPlan = lazy(() => import('./pages/YardPlan').then((m) => ({ default: m.YardPlan })))
const Units = lazy(() => import('./pages/Units').then((m) => ({ default: m.Units })))
const Rules = lazy(() => import('./pages/Rules').then((m) => ({ default: m.Rules })))
const YardOps = lazy(() => import('./pages/YardOps').then((m) => ({ default: m.YardOps })))
const Tracking = lazy(() => import('./pages/Tracking').then((m) => ({ default: m.Tracking })))
const Operation = lazy(() => import('./pages/Operation').then((m) => ({ default: m.Operation })))
const PmPlan = lazy(() => import('./pages/PmPlan').then((m) => ({ default: m.PmPlan })))
const EvCharging = lazy(() => import('./pages/EvCharging').then((m) => ({ default: m.EvCharging })))
const PdiBoard = lazy(() => import('./pages/PdiBoard').then((m) => ({ default: m.PdiBoard })))
const Damages = lazy(() => import('./pages/Damages').then((m) => ({ default: m.Damages })))
const Grouping = lazy(() => import('./pages/Grouping').then((m) => ({ default: m.Grouping })))
const Settings = lazy(() => import('./pages/Settings').then((m) => ({ default: m.Settings })))

// โหลดไฟล์ของหน้าล่วงหน้าตอนหน้าเดิมกำลังจางออก (lib/pageSwitch) — import เดียวกับ lazy ด้านบน
// โมดูลถูกเก็บไว้ครั้งเดียว พอ lazy ขอจริงก็ได้ทันที ไม่ต้องขึ้นโลโก้โหลดเต็มจอ
const PAGE_CHUNKS: Partial<Record<View, () => Promise<unknown>>> = {
  dashboard: () => import('./pages/Dashboard'), import: () => import('./pages/ImportPage'),
  trailers: () => import('./pages/Report'), report: () => import('./pages/Report'), report2ps: () => import('./pages/Report2ps'),
  gatein: () => import('./pages/GateIn'), driver: () => import('./pages/Driver'), yard: () => import('./pages/YardPlan'),
  units: () => import('./pages/Units'), rules: () => import('./pages/Rules'), yardops: () => import('./pages/YardOps'),
  tracking: () => import('./pages/Tracking'), operation: () => import('./pages/Operation'), pm: () => import('./pages/PmPlan'),
  ev: () => import('./pages/EvCharging'), pdi: () => import('./pages/PdiBoard'), damages: () => import('./pages/Damages'),
  grouping: () => import('./pages/Grouping'), settings: () => import('./pages/Settings'),
}
const prefetchPage = (v: View) => { PAGE_CHUNKS[v]?.().catch(() => {}) }

/** บอกตัวสลับหน้าว่าหน้าใหม่ขึ้นจอแล้ว — อยู่ใน Suspense เดียวกับหน้า จึงทำงานหลังไฟล์ของหน้าโหลดเสร็จเท่านั้น */
function PageReady({ onReady }: { onReady: () => void }) {
  useEffect(() => { onReady() }, [onReady])
  return null
}

// same local calendar day? (device-local time — matches how the yard works shifts)
const sameDay = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString()

// placeholder codes from a Vin List file's template rows ("QAQANYB2000001") —
// not real VINs (a real VIN never contains the letter Q, and no WMI starts
// with QAQ), so anything in this family is import junk to purge everywhere
const isJunkVin = (v: string) => v.startsWith('QAQA')

/** มี unit อย่างน้อย 1 คันไหม — จำผลต่อก้อน units (WeakMap) ดู hasUnits ใน App */
const hasAnyUnitCache = new WeakMap<object, boolean>()
function hasAnyUnit(units: Record<string, unknown>): boolean {
  let v = hasAnyUnitCache.get(units)
  if (v === undefined) { v = false; for (const _k in units) { v = true; break } hasAnyUnitCache.set(units, v) }
  return v
}

/** งานคืนตำแหน่งครั้งเดียวต่อเครื่อง (ดู effect "คืนตำแหน่งครั้งเดียว" ด้านล่าง) — ทำเฉพาะ
 *  เมื่อเครื่องแอดมินเลือกยาร์ดนั้นอยู่ ธงใน localStorage กันทำซ้ำ
 *  - 6 ต.ค. 60 RAI บล็อก F/L/N: ตัวกวาด "ป้ายยาร์ดไม่ตรง → ย้ายยาร์ด/ล้างช่องเอง" (ถอดแล้ว)
 *    ล้างช่องของรถที่เพิ่งยิง Relocation ทั้งสามบล็อกโดยไม่ลงประวัติ
 *  - 8–9 ต.ค. 3D LCB บล็อก B/C/D: In Yard 434 แต่ "ยังไม่มีตำแหน่ง" 260 คัน (C ว่างทั้งบล็อก) — คืนเฉพาะ
 *    B/C/D ตามที่สั่ง รวมคันที่ unit ค้างช่องของยาร์ดอื่น/บล็อกนอกผัง (offMap) · คันที่ยิงล่าสุดเป็นบล็อกอื่น
 *    (A/WCL) ไม่แตะ แค่รายงานจำนวน · คันที่ไม่มีบรรทัดยิงในรอบนี้ไม่เดา (รายงานแทน)
 *  - 9 ต.ค. 60 RAI บล็อก L/D/C: ตำแหน่งหายอีกรอบ — คืนด้วยวิธีเดียวกับ 3D LCB (offMap) ·
 *    ยาร์ดเดียวมีได้หลายงาน: ทำตามลำดับในรายการ ธงใครธงมัน
 *  - 11 ต.ค. NYB2 Phase 2: ช่อง Location ว่างตั้งแต่ 8 ต.ค. 09:53 — คืนเฉพาะชุด VIN ที่แอดมินระบุ ทุกบล็อกที่ผังวาด
 *    (blocks: ['*']) รายงานทุกคันในชุด: คืน/ชน/ไม่มีประวัติ/สถานะไม่ใช่ In Yard (เช่น Gate-out)/ไม่พบแถว/มีช่องแล้ว
 *  - 16 ต.ค. NYB2: ชุดที่ 2 อีก 270 คัน (ช่อง Location ว่างอีกรอบ) — วิธีเดียวกับชุด 11 ต.ค. ธงแยกต่างหาก
 *  - 28 ต.ค. 3D THUNGKRAT: 545 คันที่แอดมินระบุ — ใส่ตามบรรทัด Location ล่าสุดใน Event แบบชุดตรวจซ้ำ NYB2
 *    (anyBlock) และสำรองตำแหน่งเดิมของทุกคันที่จะเขียนลง app_config ก่อน (backup)
 *  - 28 ต.ค. 3D LCB: 8 คันจากไฟล์ off-plan — วิธีเดียวกับ 3D THUNGKRAT + แจ้งเหตุรายคันที่ใส่ไม่ได้ (detail) */
const ONE_SHOT_RESTORES: { key: string; yards: string[]; blocks: string[]; offMap?: boolean; anyBlock?: boolean; detail?: boolean; backup?: boolean; vins?: string[]; label: string }[] = [
  { key: 'sjwd-restore-fln-60rai-20261006', yards: ['60 RAI'], blocks: ['F', 'L', 'N'], label: 'บล็อก F/L/N ของ 60 RAI' },
  { key: 'sjwd-restore-bcd-3dlcb-20261009', yards: ['3D LCB'], blocks: ['B', 'C', 'D'], offMap: true, label: 'บล็อก B/C/D ของ 3D LCB' },
  { key: 'sjwd-restore-ldc-60rai-20261009', yards: ['60 RAI'], blocks: ['L', 'D', 'C'], offMap: true, label: 'บล็อก L/D/C ของ 60 RAI' },
  // '*' = ทุกบล็อกที่ผังของยาร์ดนั้นวาด · vins = คืนเฉพาะชุดที่แอดมินระบุ · ชื่อยาร์ดลองทั้งชื่อเต็มและรหัส
  { key: 'sjwd-restore-set-nyb2-20261011', yards: ['NYB2 Phase 2', 'NYB2'], blocks: ['*'], offMap: true, vins: NYB2_LOST_LOCATION_20261011, label: `ชุดที่ระบุ ${NYB2_LOST_LOCATION_20261011.length} คันของ NYB2 Phase 2` },
  { key: 'sjwd-restore-set-nyb2-20261016', yards: ['NYB2 Phase 2', 'NYB2'], blocks: ['*'], offMap: true, vins: NYB2_LOST_LOCATION_20261016, label: `ชุดที่ระบุ ${NYB2_LOST_LOCATION_20261016.length} คันของ NYB2` },
  // รอบ 2 ของชุด 16 ต.ค.: 40 คันที่ยังไม่มีตำแหน่ง — ใส่ตามบรรทัด Location ล่าสุดใน Event แม้บล็อกนั้นผังไม่วาด (anyBlock) · detail = แจ้งเหตุรายคันที่ใส่ไม่ได้
  { key: 'sjwd-restore-recheck-nyb2-20261016', yards: ['NYB2 Phase 2', 'NYB2'], blocks: ['*'], offMap: true, anyBlock: true, detail: true, vins: NYB2_RECHECK_20261016, label: `ชุดตรวจซ้ำ ${NYB2_RECHECK_20261016.length} คันของ NYB2` },
  // ชุดใหญ่ — สรุปเป็นยอด (ไม่ไล่รายคัน) · ไม่ offMap: รถที่มีช่องในยาร์ดนี้แล้ว (แม้บล็อกนอกผัง) ไม่แตะเลย · ชื่อยาร์ดตามที่แอดมินพิมพ์ด้วย
  { key: 'sjwd-restore-set-3dlcb-20261028', yards: ['3D LCB'], blocks: ['*'], anyBlock: true, backup: true, detail: true, vins: LCB_LOST_LOCATION_20261028, label: `ชุดที่ระบุ ${LCB_LOST_LOCATION_20261028.length} คันของ 3D LCB` },
  { key: 'sjwd-restore-set-3dtk-20261028', yards: ['3D THUNGKRAT', '3D THUNGKART'], blocks: ['*'], anyBlock: true, backup: true, vins: THUNGKRAT_LOST_LOCATION_20261028, label: `ชุดที่ระบุ ${THUNGKRAT_LOST_LOCATION_20261028.length} คันของ 3D THUNGKRAT` },
]

/** ครั้งล่าสุดที่รายงานเวอร์ชันแอป (ทั้งแอปใช้ร่วม ไม่ผูกกับรอบ render) */
let heartbeatLast: { at: number; key: string } | null = null

export default function App() {
  const loggedInUserId = useYard((s) => s.loggedInUserId)
  const me = useMe()
  // a phone only ever gets the Yard Ops station — the admin screens are wide
  // data tables, unusable on a handset — so the gate is the device, not the role
  const opsOnly = isOpsOnlyRole(me?.role) || isPhone
  const view = useYard((s) => s.view)
  // หน้าที่แสดงจริง: หน้าเดิมจางออกก่อนแล้วค่อยสลับ (lib/pageSwitch) — เมนูซ้ายยังเปลี่ยนทันทีตาม view
  const page = usePageSwitch(view, prefetchPage)
  const ensureUnitSites = useYard((s) => s.ensureUnitSites)
  const runPendingSiteCleanup = useYard((s) => s.runPendingSiteCleanup)
  const sites = useYard((s) => s.sites)
  const purgeNonTracking = useYard((s) => s.purgeNonTracking)
  const loadFromSupabase = useYard((s) => s.loadFromSupabase)
  const subscribeUnits = useYard((s) => s.subscribeRealtime)
  const unsubscribeUnits = useYard((s) => s.unsubscribeRealtime)
  // ตัวเลือกนี้รันใหม่ทุกครั้งที่ store เปลี่ยน (หลายร้อยครั้งระหว่างโหลดยาร์ด) — `Object.keys(units)`
  // และแม้แต่ for-in นับ/เตรียมคีย์ 3,000 ตัวทุกครั้ง (โปรไฟล์บนซีพียูช้า: 3-4 วิ ตอนกล้องกำลังเปิด)
  // จำคำตอบไว้ต่อ "ก้อน units" (เปลี่ยนก้อนเฉพาะตอน units เปลี่ยนจริง) จึงนับแค่ครั้งละก้อน
  const hasUnits = useYard((s) => hasAnyUnit(s.units))
  const currentSite = useYard((s) => s.currentSite)
  const currentUserName = useYard((s) => s.currentUser)

  // ── รายงานเวอร์ชันแอปของเครื่องนี้ (ตาราง app_heartbeats — ดู lib/heartbeat) ──
  // ตอนล็อกอิน / เปลี่ยนยาร์ด / ทุก 15 นาทีที่หน้าเปิดอยู่ / ตอนกลับมาเห็นแอป — ใช้ตามหาเครื่องที่ยังไม่อัปเดต
  useEffect(() => {
    if (!loggedInUserId) return
    const key = `${loggedInUserId}|${currentSite ?? ''}`
    const send = () => {
      if (document.visibilityState === 'hidden') return
      const now = Date.now()
      if (!shouldSendHeartbeat(now, heartbeatLast, key)) return
      heartbeatLast = { at: now, key }
      const standalone = window.matchMedia?.('(display-mode: standalone)').matches ?? false
      void reportHeartbeat(buildHeartbeat({
        deviceId: deviceId(), userId: loggedInUserId, userName: currentUserName || null, siteId: currentSite ?? null,
        build: __BUILD__, userAgent: navigator.userAgent, standalone,
      })).then((ok) => { if (!ok) heartbeatLast = null }) // ล้ม → ลองใหม่รอบถัดไป
    }
    send()
    const iv = setInterval(send, 60_000)
    document.addEventListener('visibilitychange', send)
    return () => { clearInterval(iv); document.removeEventListener('visibilitychange', send) }
  }, [loggedInUserId, currentUserName, currentSite])
  const unitsCloudDone = useYard((s) => s.unitsCloudDone)
  const openSiteModal = useYard((s) => s.openSiteModal)
  const trackingLoaded = useTracking((s) => s.loaded)
  // แถวรอบในเครื่อง + คลาวด์รอบแรกครบแล้ว — ตัวแปลงย้อนหลัง (__trips → visits) รอสิ่งนี้
  const visitsReady = useVisits((s) => s.loaded && (s.cloudReady || !isConfigured()))
  const loadFromIdb = useTracking((s) => s.loadFromIdb)
  const subscribeTracking = useTracking((s) => s.subscribeRealtime)
  const unsubscribeTracking = useTracking((s) => s.unsubscribeRealtime)
  const purgedRef = useRef(false)

  // ── แป้นพิมพ์มือถือต้องไม่บังกล่องยืนยัน ──
  // after a scan the field still holds focus, so the keyboard stays up and the
  // result box ("Pre Gate-out สำเร็จ!") opens behind it with its ตกลง button
  // covered. Blur the field whenever a full-screen box appears.
  useEffect(() => startKeyboardGuard(), [])

  // ── Supabase Realtime: live status / yard-plan / ops updates across all devices ──
  useEffect(() => {
    if (!loggedInUserId) return
    startSyncBus() // broadcast bus: yard-plan blocks + ops queues + trailers
    return () => { stopSyncBus() }
  }, [loggedInUserId])

  // yard-position AND car-status updates are filtered to the current yard on the
  // server (billed per message), so both channels re-open whenever the yard changes
  useEffect(() => {
    if (!loggedInUserId) return
    subscribeUnits()
    subscribeTracking()
    return () => { unsubscribeUnits(); unsubscribeTracking() }
  }, [loggedInUserId, currentSite, subscribeUnits, unsubscribeUnits, subscribeTracking, unsubscribeTracking])

  // ── seed this device's Unit-List view (columns + filters) from the shared
  //    admin default, then restore the USER's own saved view (บันทึก) — the
  //    newer of the two wins, so a refresh never loses a saved customization ──
  useEffect(() => {
    if (!loggedInUserId) return
    const t = useTracking.getState()
    t.seedViewDefault().catch(() => {}).then(() => t.loadMyView()).catch(() => {})
  }, [loggedInUserId])

  // ── login roster: fetch BEFORE showing the login screen, logged-in or not —
  //    a field account created on the admin's computer must be able to log in
  //    from its own phone, which never had that account in its local cache. ──
  //    …but a device that ALREADY holds a roster must not sit on the loading
  //    screen re-confirming it: on flaky yard wifi that held the whole app —
  //    yard plan included — for seconds before anything drew. Open straight
  //    away when we have a local roster; the fetch still runs and refreshes it
  //    the moment it lands. A first-ever device (no roster) still waits, but
  //    never longer than 4s.
  const [usersReady, setUsersReady] = useState(() => useYard.getState().appUsers.length > 0)
  useEffect(() => {
    let cancelled = false
    useYard.getState().loadAppUsersFromCloud()
      .catch((e) => console.error('[App] appUsers load', e))
      .finally(() => { if (!cancelled) setUsersReady(true) })
    const t = setTimeout(() => { if (!cancelled) setUsersReady(true) }, 4000)
    return () => { cancelled = true; clearTimeout(t) }
  }, [])

  // ── branded boot loader: fetches data from Supabase on login,
  //    shows SCGJWD fill animation while loading.
  //    StrictMode-safe: cleanup cancels the in-flight load. ──
  const [booting, setBooting] = useState(() => useYard.getState().loggedInUserId != null)
  useEffect(() => {
    if (!loggedInUserId) return
    let cancelled = false
    setBooting(true)
    // units + damages are heavy (~8 MB / ~15k rows) — load them in the BACKGROUND.
    // The Unit List + Dashboard render from tracking rows, so the splash only needs
    // a brief beat; it also lifts as soon as trackingLoaded flips (local-first).
    loadFromSupabase().catch((e) => console.error('[App] background units load', e))
    useOps.getState().loadFromCloud().catch((e) => console.error('[App] ops queues load', e))
    useMasterDefect.getState().loadFromCloud().catch((e) => console.error('[App] master defect list load', e))
    useYard.getState().loadPolicies().catch((e) => console.error('[App] parking policies load', e))
    const t = setTimeout(() => { if (!cancelled) setBooting(false) }, 600)
    return () => { cancelled = true; clearTimeout(t) }
  }, [loggedInUserId, loadFromSupabase])

  // require site selection after login
  useEffect(() => {
    if (!currentSite) openSiteModal()
  }, [currentSite, openSiteModal])

  // stale-session cleanup: if the signed-in account was deleted/deactivated
  // while this device was open, clear the session state too (the render gate
  // below already fails closed — this keeps loggedInUserId consistent).
  useEffect(() => {
    if (loggedInUserId && (!me || !me.active)) useYard.getState().logout()
  }, [loggedInUserId, me])

  // ── daily session expiry: any session that crossed midnight is logged out
  //    (all roles, admin included). Checked at mount, every minute, and when
  //    the tab becomes visible again (PWA left open overnight on a phone). ──
  useEffect(() => {
    if (!loggedInUserId) return
    let warned = false
    const check = () => {
      const { loggedInUserId: uid, loginAt, logout, toast } = useYard.getState()
      if (!uid) return
      // heads-up 10 min before the midnight cutoff so a night-shift inspector
      // can finish/save instead of losing an in-progress checklist to the logout
      const now = new Date()
      if (!warned && now.getHours() === 23 && now.getMinutes() >= 50) {
        warned = true
        toast('err', 'ระบบจะหมดเวลาใช้งานตอนเที่ยงคืน — กรุณาบันทึกงานที่ค้างไว้')
      }
      if (!loginAt || !sameDay(loginAt, Date.now())) {
        logout()
        toast('info', 'ครบกำหนดการใช้งานรายวัน — กรุณาเข้าสู่ระบบใหม่')
      }
    }
    check()
    const iv = setInterval(check, 60_000)
    const onVis = () => { if (document.visibilityState === 'visible') check() }
    document.addEventListener('visibilitychange', onVis)
    return () => { clearInterval(iv); document.removeEventListener('visibilitychange', onVis) }
  }, [loggedInUserId])

  // load real tracking data from IndexedDB on startup
  // tracking rows AND the yard-plan units both boot from IndexedDB — the plan
  // paints its cars from the local cache before any network answer
  useEffect(() => { loadFromIdb(); useYard.getState().loadUnitsFromIdb(); useVisits.getState().load().catch(() => {}) }, [loadFromIdb])
  // เที่ยวขับเก่าที่ยังอยู่ในเครื่องนี้ (ก่อนมีตาราง driver_trips, 01/12) → ส่งขึ้นคลาวด์ครั้งเดียวต่อเที่ยว
  // เฉพาะรถจริงที่มีแถวในชีต (ข้อมูลตัวอย่าง/เดโมไม่ส่ง) · ส่งไม่ได้ (ยังไม่มีตาราง/ออฟไลน์) = รอบหน้าลองใหม่
  useEffect(() => {
    if (!loggedInUserId || !trackingLoaded) return
    const t = setTimeout(() => {
      const rows = useTracking.getState().rows
      const ys = useYard.getState()
      const todo = tripsToBackfill(ys.trips, (vin) => !!rows[vin] || (getCarsMode() === 'yard_cars' && !!ys.units[vin])) // yard_cars: เครื่องไม่ถือแถวยาร์ดอื่น
      if (!todo.length) return
      void upsertDriverTrips(todo.map((trip) => ({ trip, site: ys.units[trip.vin]?.site ?? rows[trip.vin]?.site ?? ys.currentSite })))
        .then((ok) => { if (ok) console.info(`[trips] uploaded ${todo.length} earlier drive(s) from this device`) })
    }, 8_000)
    return () => clearTimeout(t)
  }, [loggedInUserId, trackingLoaded])

  // แยกยาร์ด แยกงาน ขั้นที่ 1: รอบที่ปิดไปแล้วซึ่งยังซ่อนอยู่ในก้อน __trips ของแถวสด
  // → สร้างเป็นแถวรอบจริงของยาร์ดต้นทาง (ทำซ้ำได้ ไม่สร้างซ้ำ) — รันหลังแถวสดโหลดแล้ว
  // และรันซ้ำหลังซิงก์คลาวด์ครั้งแรก เผื่อแถวที่เพิ่งมาถึง · รอแถวรอบโหลดครบก่อน (ดู useVisits.migrateFromTrips)
  useEffect(() => {
    if (!trackingLoaded || !visitsReady) return
    const run = () => {
      const rows = Object.values(useTracking.getState().rows)
      const sites = useYard.getState().sites
      if (!rows.length || !sites.length) return
      const n = useVisits.getState().migrateFromTrips(rows, sites)
      if (n) console.info(`[visits] migrated ${n} closed round(s)`)
    }
    run()
    const t = setTimeout(run, 30_000)
    return () => clearTimeout(t)
  }, [trackingLoaded, visitsReady])

  // ── a gated-out car must not keep holding a parking slot ──────────────────
  // Cars leave through several paths (ops-scan + 09:30 flush, Co-Inspection
  // import, restored gate-out history) and only the ops-scan path released its
  // slot — the rest stayed painted into their lane, blocking the row. Sweep on
  // boot and every minute (the flush is clock-driven, no data change fires it):
  // any positioned unit whose sheet derives Gate-out is marked departed — the
  // slot frees, the lane closes up, and the tracking row's history stays.
  useEffect(() => {
    if (!loggedInUserId) return
    const sweep = () => {
      // ห้ามเขียนจากสำเนาที่อาจเก่า: เครื่องที่เพิ่งเปิด/ตื่นจากหลับถือสำเนา units/rows จาก IndexedDB ที่เก่าเป็นชั่วโมง และตัวกวางานนี้ "เขียนทั้งแถว"
      // ขึ้นคลาวด์ด้วยเวลาใหม่ (updateCell) — ทับค่าที่เครื่องอื่นเพิ่งแก้ (N05 → N08 → N05 สลับกันเองทั้งที่ไม่มีใครย้ายรถ)
      // จึงรอจนเซสชันนี้ซิงก์แถวกับดึงรถของยาร์ดนี้จากคลาวด์เสร็จ และไม่ทำงานตอนแท็บถูกซ่อน (ไทเมอร์ที่ถูกหน่วง/ข้อมูลเก่าสุด)
      // (กติกาเดียวกับ reconcileVinOfStatus ใน useTracking) ออฟไลน์/ไม่ได้ตั้งค่าคลาวด์ = ทำงานตามเดิม
      if (document.visibilityState !== 'visible') return
      if (isConfigured() && (!useYard.getState().unitsCloudDone || !cloudSyncedThisSession())) return
      const { units } = useYard.getState()
      const { rows } = useTracking.getState()
      const gone: string[] = []
      // ── ระบบห้ามย้ายรถข้ามยาร์ดเอง ─────────────────────────────────────────
      // ตรงนี้เคยมีกฎ "heal" ที่เดาจากหลักฐานบนแถว (ไซต์ที่ยืนยันสถานะ · เวลาออก
      // กับเวลายิงรับ · ล็อตรับรถของยาร์ดอื่น · ชื่อยาร์ดใน Dealer Location) แล้ว
      // เรียก transferToYard ให้เองทุก 60 วิ บนทุกเครื่อง — รถที่ย้าย 3D LCB →
      // 60 Rai ถูกต้องแล้วทุกคันผ่านด่านครึ่งแรกของกฎนั้นอยู่แล้ว (มีรอยออกจาก
      // ต้นทาง + ยิงรับที่ปลายทาง) เหลือแค่ข้อมูลชิ้นเดียวที่บอกว่า "ปลายทางถัดไป
      // = 3D LCB" ก็โดนปิดรอบที่ 60 Rai (อ่านเป็น Gate-out) เปิดรอบ Pre Gate-in
      // ที่ 3D LCB และล้างตำแหน่งจอดทิ้งทั้งล็อต 79 คันพร้อมกัน โดยไม่มีใครทำ
      // ยาร์ดเปลี่ยนได้จากคนเท่านั้น: ยิง Gate-out ปลายทางยาร์ดเรา (doGateOut) ·
      // ยิง Gate-in ที่ปลายทาง (doTrackingGateIn) · แอดมินแก้ช่อง Location yard
      // (applyYardMove) — ไฟล์ระบบกลางก็ย้ายรถที่ยาร์ดนี้รับไปแล้วไม่ได้เช่นกัน
      // (ดู commitCoInspection) กฎเดียวกับตำแหน่งจอด: ระบบไม่ปรับข้อมูลเอง

      // ── ตัวกวาด "ยาร์ดของ unit ต้องตรงกับป้ายยาร์ดของแถวชีต" ถูกถอดออก (6 ต.ค.) ──
      // เดิม: ป้ายไม่ตรง → moveUnitsToSite ให้เอง ซึ่ง "ล้างช่องจอดทิ้ง + ตั้ง EXPECTED
      // + เขียนคลาวด์" โดยไม่ลงประวัติ Location — รถที่เพิ่งยิง Relocation ที่ 60 RAI
      // (unit ประทับยาร์ดของเครื่องที่ยิง) แต่แถวชีตยังติดป้ายยาร์ดอื่น จึงหายจากผัง
      // ภายใน 60 วิ ทั้งบล็อก F/L/N โดยไม่มีใครสั่ง ยาร์ดเปลี่ยนได้จากคนเท่านั้น
      // (ดูคอมเมนต์ด้านบน) ป้ายที่ไม่ตรงปล่อยไว้ให้แอดมินตัดสิน — ตำแหน่งที่คนยิงคง
      // อยู่ตามที่ยิง (คืนตำแหน่งที่เคยถูกล้าง: Settings → คืนตำแหน่งตามบล็อก)
      for (const vin in units) {
        const u = units[vin]
        const r = rows[vin]
        if (!r) continue
        // กฎ "ปล่อยช่องจอดคืน" ใช้กับรถที่กินช่องอยู่เท่านั้น — รถที่ไม่มีช่อง
        // ก็ไม่มีอะไรให้ปล่อย
        const positioned = u.block != null || u.row != null || u.slot != null
        // Gate-out ที่เกิดก่อนรถ Gate-in รอบนี้ = แถวรถในเครื่องเป็นสำเนาเก่าของรถที่กลับเข้ามาแล้ว ไม่ปล่อยช่อง
        if (positioned && deriveCarStatus(r.cells) === 'Gate-out' && !gateOutPredatesArrival(r.cells, u.gateInAt)) gone.push(vin)
      }
      // snapshot each car's last slot before it is cleared — this path (unlike
      // the ops-scan gate-out) never ran doGateOut, so it never got its own
      // snapshot; without this a reprinted Grouping / find-car sheet would
      // show "ไม่พบ" for every car this sweep releases
      //
      // เขียนได้เฉพาะเมื่อช่องยังว่าง — ห้ามทับค่าที่มีอยู่ เครื่องแต่ละเครื่องถือสำเนา
      // ตำแหน่งเก่าของรถคันเดียวกันคนละค่า (เครื่องที่พลาด realtime ตอนหลับ และการดึง
      // units ตอนเข้ายาร์ดกรองรถที่ออกแล้วทิ้ง สำเนาเก่าจึงไม่เคยถูกแก้) ตัวเก็บกวาดของ
      // ทุกเครื่องเลยผลัดกันเขียน N05 → N08 → N05 … ขึ้นประวัติในชื่อคนที่ล็อกอินอยู่
      // ทั้งที่ไม่มีใครย้ายรถ และทุกครั้งคือการส่งทั้งแถวจากสำเนาเก่าขึ้นคลาวด์ด้วย
      const snapshotSlot = (vin: string) => {
        const loc = yardLocCode(units[vin])
        if (!loc) return
        if ((rows[vin]?.cells[LAST_LOCATION_KEY] ?? '').trim()) return // มีค่าอยู่แล้ว — ของจริงคือค่าที่เขียนตอนยิงออก
        useTracking.getState().updateCell(vin, LAST_LOCATION_KEY, loc)
      }
      if (gone.length) {
        for (const vin of gone) snapshotSlot(vin)
        useYard.getState().markDepartedMany(gone)
      }

      // (ตรงนี้เคยมี "auto-transfer": รถที่สถานะอ่านเป็น Gate-out และ Dealer
      // Location สะกดชื่อยาร์ดของเรา → เปิดรอบ Pre Gate-in ที่ยาร์ดนั้นให้เอง —
      // ตัดออกด้วยเหตุผลเดียวกับด้านบน ยิง Gate-out ที่ประตู (doGateOut) ย้ายรถ
      // ให้เองอยู่แล้วตอนกดปุ่ม ส่วน Gate-out ที่แอดมินตั้งเองที่ Unit List ปลายทาง
      // รับได้ด้วยการยิง Gate-in ตามปกติ ไม่ต้องให้ระบบเดาจากชื่อใน Dealer Location)

      // ── model heal: the sheet's รุ่น is the truth — a unit created from an
      // older file keeps a stale class forever (a SEAL 5 painted "SEAL" on the
      // yard plan). Re-derive the class from the row's model text and fix any
      // mismatch (importUnits re-runs matchModel + pushes to cloud). Unknown
      // text (OTHER) never overwrites a unit's existing class.
      // ทุก 60 วิเคยวน matchModel ทุกคันแม้ไม่มีอะไรเปลี่ยน (handheld ค้าง) — ข้ามเมื่อ units/rows ยังเป็นชุดเดิมกับรอบก่อน
      if (useYard.getState().units !== healSeen.units || rows !== healSeen.rows) {
        healSeen = { units: useYard.getState().units, rows }
        const allU = useYard.getState().units
        const fixes: { vin: string; model: string; color: string }[] = []
        for (const vin in allU) {
          const u = allU[vin]
          const txt = (rows[vin]?.cells['Model name'] || rows[vin]?.cells['Model'] || '').trim()
          if (!txt) continue
          const m = matchModel(txt)
          // the sheet's Color is the truth too — a unit an older defect import
          // registered carries the MODEL text as its colour ("SEALION 7");
          // re-stamp it from the sheet wherever the two disagree
          const sheetColor = (rows[vin]?.cells['Color'] || '').trim()
          const badColor = !!sheetColor && u.color !== sheetColor
          const badModel = m.id !== 'OTHER' && m.id !== u.model
          // a colour-only fix re-sends the unit's OWN model name, so unknown
          // sheet text still never overwrites an existing class
          if (badModel || badColor) fixes.push({ vin, model: badModel ? txt : u.modelName, color: badColor ? sheetColor : '' })
        }
        if (fixes.length) useYard.getState().importUnits(fixes)
      }
    }
    let healSeen: { units: unknown; rows: unknown } = { units: null, rows: null }
    const t = setTimeout(sweep, 9000) // let the boot loads settle first
    const iv = setInterval(sweep, 60_000)
    // dev-only: let automated tests trigger this sweep on demand instead of
    // waiting on real timers (same pattern as the __yard/__ops/__tracking hooks)
    if (import.meta.env.DEV) (window as unknown as { __sweepNow?: () => void }).__sweepNow = sweep
    return () => { clearTimeout(t); clearInterval(iv) }
  }, [loggedInUserId])

  // ── รายงานเครื่อง (รุ่น/RAM/เวลาโหลด/งานที่ทำให้จอค้าง) — แยก handheld ออกจากมือถือ (ดู lib/deviceInfo)
  // 'boot' 15 วิหลังล็อกอิน (ไม่รอซิงก์ — เครื่องที่ค้างแล้วถูกปิดก่อนซิงก์เสร็จก็ยังส่งได้) · 'synced' หลังซิงก์แถวรอบแรกเสร็จ
  // อย่างละครั้งต่อวัน จดว่าส่งแล้วเฉพาะเมื่อส่งสำเร็จ
  useEffect(() => {
    if (!loggedInUserId || !isConfigured()) return
    startWedgeWatch()
    const sent = new Set<string>()
    const report = (kind: 'boot' | 'synced') => {
      const today = new Date().toLocaleDateString('en-CA')
      if (sent.has(kind) || !dailyReportDue(kind, today)) return
      sent.add(kind)
      const tr = useTracking.getState()
      readDeviceInfo().then((info) => logDeviceReport({
        kind, ...info,
        site: useYard.getState().currentSite,
        rows: Object.keys(tr.rows).length,
        units: Object.keys(useYard.getState().units).length,
        lastSyncAgeH: tr.lastSync ? Math.round((Date.now() - tr.lastSync) / 360_000) / 10 : null,
        purged: tr.sysHistoryPurged ?? null,
        synced: cloudSyncedThisSession(),
        long: getLongTasks(),
        marks: compactMarks(getBootMarks()),
      })).then((ok) => { if (ok) markDailyReport(kind, today); else sent.delete(kind) }).catch(() => sent.delete(kind))
    }
    const t = setTimeout(() => report('boot'), 15_000)
    const iv = setInterval(() => { if (cloudSyncedThisSession()) { report('synced'); clearInterval(iv) } }, 10_000)
    return () => { clearTimeout(t); clearInterval(iv) }
  }, [loggedInUserId])

  // ── คืนตำแหน่งครั้งเดียวต่อเครื่อง (ONE_SHOT_RESTORES — รายการต่อยาร์ด) ──────
  // ประวัติ Location ของรอบนี้ยังอยู่ครบ จึงคืนจากบรรทัดล่าสุดที่คนบันทึก
  // (restorePositionsInBlocks) ทำครั้งเดียวต่อเครื่อง เฉพาะเครื่องแอดมินที่เลือกยาร์ด
  // นั้นอยู่ หลังรถและแถวชีตโหลดครบ ไม่ทับช่องที่มีรถอื่นจอด ไม่แตะรถที่มีช่องบนผัง
  // แล้ว ไม่เดาตำแหน่งให้รถที่ไม่มีบรรทัดยิง ทำซ้ำบนเครื่องอื่นก็ไม่มีอะไรให้แก้เพิ่ม
  useEffect(() => {
    if (!loggedInUserId || opsOnly || !trackingLoaded || !unitsCloudDone || !currentSite) return
    // งานของยาร์ดที่เลือกอยู่ที่ยังไม่มีธง (เครื่องไม่ให้เก็บธง = ไม่ทำ ไม่งั้นวนทุกครั้งที่เปิด)
    let pending: typeof ONE_SHOT_RESTORES
    try {
      pending = ONE_SHOT_RESTORES.filter((j) => j.yards.some((y) => siteIdForLocation({ 'Location yard': y }, sites) === currentSite) && !localStorage.getItem(j.key))
    } catch { return }
    if (!pending.length) return
    let cancelled = false
    let t: ReturnType<typeof setTimeout>
    const run = async () => {
      if (cancelled) return
      // แถวชีต/ประวัติในเครื่องมาจาก IDB ก่อนซิงก์ — ห้ามตัดสินจากสำเนาเก่า (กติกาเดียวกับตัวกวาดด้านบน)
      // ยังซิงก์ไม่เสร็จ → รอแล้วลองใหม่ทุก 10 วิ จนกว่าจะเสร็จ (ปิดแท็บ/เปลี่ยนยาร์ด = หยุด)
      if (isConfigured() && !cloudSyncedThisSession()) { t = setTimeout(run, 10_000); return }
      for (const job of pending) {
        if (cancelled) return
        await runJob(job)
      }
    }
    const runJob = async (job: (typeof ONE_SHOT_RESTORES)[number]) => {
      // say it is running — the admin is often sitting on this page waiting for it, and a job that found
      // nothing to do or failed used to look exactly like one that never started
      useYard.getState().toast('info', `กำลังคืนตำแหน่งรถ${job.label}… อย่าเพิ่งปิดหน้านี้`, 15_000)
      try {
        const res = await useTracking.getState().restorePositionsInBlocks(job.blocks, { offMap: job.offMap, onlyVins: job.vins, anyBlock: job.anyBlock, backupKey: job.backup ? `restore_backup:${job.key}` : undefined })
        // งานเสร็จแล้วจริง (คลาวด์รับแล้ว) — ตั้งธง/แจ้งผลเสมอ แม้ effect ถูกเริ่มใหม่ระหว่างรอ (unitsCloudDone
        // กระพริบตอน catch-up / sites เปลี่ยน) ไม่งั้นรอบถัดไปจะวิ่งซ้ำแล้วแจ้ง "คืน 0 คัน" ทั้งที่คืนไปแล้ว
        try { localStorage.setItem(job.key, String(Date.now())) } catch { /* เครื่องไม่ให้เก็บ — รอบหน้าก็ไม่มีอะไรให้แก้แล้ว */ }
        console.info('[restore]', job.label, res)
        const notInYardN = Object.values(res.notInYard).reduce((a, b) => a + b, 0)
        const detailN = job.detail ? res.reasons.length : 0
        if (res.fixed || res.collided.length || res.movedSince.length || res.noHistory || notInYardN || res.notFound || detailN) {
          const parts = [`คืนตำแหน่งรถ${job.label} ${res.fixed} คัน`]
          if (res.collided.length) parts.push(`ช่องถูกจอดทับ ${res.collided.length} คัน: ${res.collided.slice(0, 8).map((c) => `${c.vin.slice(-6)}→${c.want}`).join(', ')}${res.collided.length > 8 ? ' …' : ''}`)
          if (res.movedSince.length) parts.push(`ถือช่องอื่นอยู่ไม่เก่ากว่าการยิง ${res.movedSince.length} คัน (ไม่ทับ ให้คนตัดสิน)`)
          if (res.noHistory) parts.push(`ไม่มีประวัติยิงในรอบนี้ ${res.noHistory} คัน (ต้องยิงใหม่)`)
          if (res.otherBlock) parts.push(`ยิงล่าสุดเป็นบล็อกนอกรายการ ${res.otherBlock} คัน`)
          if (res.unreached) parts.push(`ยกเลิกขับก่อนถึงช่อง ${res.unreached} คัน (ไม่คืน)`)
          if (res.skipped) parts.push(`ไม่มีข้อมูลรถ ${res.skipped} คัน`)
          if (job.vins) {
            if (res.alreadyPlaced) parts.push(`มีช่องบนผังแล้ว ${res.alreadyPlaced} คัน (มีคนยิงใหม่แล้ว)`)
            if (notInYardN) parts.push(`ชีตไม่ใช่ In Yard ${notInYardN} คัน (${Object.entries(res.notInYard).map(([k, n]) => `${k} ${n}`).join(', ')}) ไม่คืน ต้องแก้สถานะก่อน`)
            if (res.notFound) parts.push(`ไม่พบแถวในยาร์ดนี้ ${res.notFound} คัน`)
          }
          // งานแบบ detail: แจ้งเหตุรายคันที่ใส่ไม่ได้ (ท้าย VIN + เหตุผล) แทนยอดรวม — แอดมินเห็นว่าคันไหนต้องทำอะไรต่อ
          if (detailN) parts.splice(1, parts.length, `ใส่ไม่ได้ ${detailN} คัน → ${res.reasons.map((x) => `${x.vin.slice(-6)} ${x.why}`).join(' | ')}`)
          useYard.getState().toast(res.collided.length || res.movedSince.length || res.noHistory || notInYardN || res.notFound || detailN ? 'info' : 'ok', parts.join(' · '), job.detail ? 120_000 : 30_000)
        }
      } catch (e) {
        // ไม่ตั้งธง — เปิดครั้งหน้าลองใหม่ · บอกแอดมินด้วย (เดิมเงียบ: สำรองข้อมูล / ซิงก์ / เขียนคลาวด์ไม่สำเร็จ
        // ดูเหมือนงานไม่เคยเริ่ม และไม่มีอะไรบอกว่าต้องเปิดใหม่)
        console.error('[restore]', job.label, e)
        useYard.getState().toast('err', `คืนตำแหน่งรถ${job.label} ยังไม่สำเร็จ: ${(e as Error)?.message || e} — เปิดยาร์ดนี้อีกครั้งเพื่อลองใหม่`, 60_000)
      }
    }
    t = setTimeout(run, 12_000)
    return () => { cancelled = true; clearTimeout(t) }
  }, [loggedInUserId, opsOnly, trackingLoaded, unitsCloudDone, currentSite, sites])

  // ── สวิตช์โหมดตารางรถ (แยกข้อมูลรายยาร์ด ขั้นที่ 2): cutover แล้วเครื่องที่เปิดค้างอยู่ต้องรีเฟรช ────────
  // เทียบกับ app_config 'units_mode' ทุก 30 วิ และตอนกลับมาเห็นหน้าแอป — เปลี่ยนแล้ว (checkUnitsMode จำโหมดใหม่ +
  // ล้างแคชรถให้) ขึ้นป้ายให้รีเฟรช: เขียนต่อด้วยโหมดเก่าไม่ได้ (units ถูกปิดแก้) และจะไม่ไปถึงเครื่องอื่น
  const unitsModeChanged = useYard((s) => s.unitsModeChanged)
  useEffect(() => {
    if (!loggedInUserId) return
    const check = async () => {
      if (useYard.getState().unitsModeChanged) return
      if ((await checkUnitsMode()) === 'changed') useYard.setState({ unitsModeChanged: true })
    }
    const iv = setInterval(() => { void check() }, 30_000)
    const onVis = () => { if (document.visibilityState === 'visible') void check() }
    document.addEventListener('visibilitychange', onVis)
    return () => { clearInterval(iv); document.removeEventListener('visibilitychange', onVis) }
  }, [loggedInUserId])

  // ── realtime catch-up: a tab that slept or lost network missed events ──
  // Realtime keeps the yard plan live, but a phone in a pocket or a laptop
  // lid-closed misses everything while suspended. On waking after ≥60s (or
  // when the network returns) pull the gap: incremental tracking sync + this
  // yard's units, so re-locations done meanwhile appear without a refresh.
  useEffect(() => {
    if (!loggedInUserId) return
    const catchUp = () => {
      useTracking.getState().syncCloud().catch(() => {})
      // push any defect (or move) that failed to save earlier BEFORE the full
      // re-pull — otherwise loadFromSupabase's cloud merge can race the flush
      // and briefly show the car without its still-unsynced defect, or slide
      // it back onto its old slot before the retry lands
      useYard.getState().flushPendingDamages().catch(() => {})
      useYard.getState().flushPendingPlacements().catch(() => {})
      useYard.getState().loadFromSupabase().catch(() => {})
    }
    // a defect or move can be left pending from a session that got killed
    // before its retry landed — the boot loadFromSupabase() (below/elsewhere)
    // already covers the full re-pull, this only needs to push the queued write
    useYard.getState().flushPendingDamages().catch(() => {})
    useYard.getState().flushPendingPlacements().catch(() => {})
    let hiddenAt = 0
    const onVis = () => {
      if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); return }
      if (hiddenAt && Date.now() - hiddenAt > 60_000) catchUp()
      hiddenAt = 0
    }
    document.addEventListener('visibilitychange', onVis)
    window.addEventListener('online', catchUp)
    return () => { document.removeEventListener('visibilitychange', onVis); window.removeEventListener('online', catchUp) }
  }, [loggedInUserId])

  // dev-only store handles for automated tests (same pattern as Units' __tracking)
  useEffect(() => {
    if (import.meta.env.DEV) {
      (window as any).__yard = useYard; (window as any).__ops = useOps; (window as any).__tracking = useTracking; (window as any).__visits = useVisits
      ;(window as any).__repairStationDates = repairMissingStationDates
      // lets a test drive the cloud writers directly (e.g. photo-preserving upserts)
      import('./lib/db').then((m) => { (window as any).__db = m }).catch(() => {})
      // lets a test play the part of "another device" announcing a move
      import('./lib/syncBus').then((m) => { (window as any).__sync = m }).catch(() => {})
    }
  }, [])

  // once tracking rows are available, purge any leftover sample units/trips —
  // but only AFTER a cloud sync completed (lastSync > 0). On a fresh device the
  // first non-empty set is the site-scoped partial load; purging against it
  // deleted every unit whose VIN wasn't in that subset.
  // อ่านจาก store ตอนเงื่อนไขครบเท่านั้น (subscribe + เช็กราคาถูก) — เดิมเรียก useTrackingRows() ที่ราก:
  // สร้าง overlay 57k แถวและวาดทั้งแอปใหม่ทุกครั้งที่ rows/units เปลี่ยน ทั้งที่ใช้แค่ครั้งเดียวตอนล้างข้อมูล
  useEffect(() => {
    const tryPurge = () => {
      if (purgedRef.current) return
      const st = useTracking.getState()
      if (st.lastSync <= 0) return
      const vins = Object.values(st.rows).map((r) => r.vin)
      if (!vins.length) return
      if (getCarsMode() === 'yard_cars' && !useYard.getState().currentSite) return // ยังไม่ได้เลือกยาร์ด — รอ
      purgedRef.current = true
      // data fix: tombstone-delete leaked placeholder codes so they never
      // resurface from another device's cache, and keep them OUT of the
      // keep-set below so any stray unit of theirs is purged the same pass
      const junk = vins.filter((v) => isJunkVin(v))
      if (junk.length) useTracking.getState().deleteRows(junk)
      const keep = new Set(vins.filter((v) => !isJunkVin(v)))
      // โหมด yard_cars: เครื่องถือแถวรถเฉพาะยาร์ดที่เลือก — "ไม่มีแถว" ไม่ได้แปลว่ารถไม่มีจริง
      // ตัดได้เฉพาะรถบนผังของยาร์ดนี้ที่ไม่มีระเบียนของยาร์ดนี้ · รถบนผังยาร์ดอื่น (ถ้าเครื่องถืออยู่) ไม่แตะ
      if (getCarsMode() === 'yard_cars') {
        const here = useYard.getState().currentSite!
        for (const u of Object.values(useYard.getState().units)) if (u.site !== here) keep.add(u.vin)
      }
      purgeNonTracking(keep)
    }
    tryPurge()
    return useTracking.subscribe(tryPurge)
  }, [purgeNonTracking])

  // the same placeholder codes also sit inside work queues (the import that
  // created them added them to a Pre Gate-in queue) — strip them wherever found
  const opsQueues = useOps((s) => s.queues)
  useEffect(() => {
    for (const q of opsQueues)
      for (const it of q.items)
        if (isJunkVin(it.vin)) useOps.getState().removeVin(q.id, it.vin)
  }, [opsQueues])

  // assign sites to real units (no-op if already set)
  useEffect(() => {
    if (hasUnits) ensureUnitSites()
  }, [hasUnits, ensureUnitSites])

  // one-time correction for units ensureUnitSites' old round-robin bug
  // wrongly dumped onto a site named in pendingSiteCleanup — no-op once done.
  // Re-tries on `sites` too: a name not yet in this device's site list (still
  // syncing from cloud) needs another pass once that site actually arrives.
  useEffect(() => {
    if (hasUnits) runPendingSiteCleanup()
  }, [hasUnits, sites, runPendingSiteCleanup])

  const pages: Record<View, JSX.Element> = {
    dashboard: <Dashboard />,
    import: <ImportPage />,
    trailers: <Report />, // legacy view id — devices with a saved 'trailers' view land here
    report: <Report />,
    report2ps: <Report2ps />,
    gatein: <GateIn />,
    driver: <Driver />,
    yard: <YardPlan />,
    units: <Units />,
    rules: <Rules />,
    yardops: <YardOps />,
    tracking: <Tracking />,
    operation: <Operation />,
    pm: <PmPlan />,
    ev: <EvCharging />,
    pdi: <PdiBoard />,
    damages:   <Damages />,
    grouping:  <Grouping />,
    settings: <Settings />,
  }

  // ── ONE loading screen from app start until the first page shows its real numbers ──
  // It used to be three: the boot loader, a faint page loader while the page's code arrived, then the
  // yard loader — "หน้า loading โหลด 2 รอบ". The same BootScreen now stays mounted (key "boot", first
  // child of every branch below) through every phase, so the 2PS intro plays once with the bar and the
  // bar only moves forward:
  //   ระบบ (roster) → ข้อมูล (local data) → ยาร์ด (this yard's rows + cars, real %) → หน้าแรกขึ้นจริง
  const siteLoad = useSiteLoad()
  const [firstPageReady, setFirstPageReady] = useState(false)
  const pageOnReady = page.onReady
  const onPageReady = useCallback(() => { pageOnReady(); setFirstPageReady(true) }, [pageOnReady])
  const loggedIn = !!loggedInUserId && !!me && me.active
  const boot: { pct: number | null; cap: number; label: string; showPct?: boolean; testId?: string } | null =
    !usersReady ? { pct: null, cap: 20, label: 'กำลังเตรียมระบบ' }
    : !loggedIn ? null
    : booting || !trackingLoaded ? { pct: null, cap: 32, label: 'กำลังโหลดข้อมูล' }
    : !opsOnly && siteLoad.stillWaiting
      ? (siteLoad.unknownTotal
        ? { pct: null, cap: 70, label: siteLoad.loadingLabel, testId: 'site-load-gate' }
        : { pct: 32 + siteLoad.pct * 0.63, cap: 0, label: 'Loading', showPct: true, testId: 'site-load-gate' })
    : !firstPageReady ? { pct: 96, cap: 0, label: 'กำลังเปิดหน้า' }
    : null
  // finish: fill the bar, then fade the screen out (not a hard cut to the page).
  // Decided DURING render, not in an effect: an effect runs after a commit with no screen at all,
  // which unmounted the loading screen for a frame and mounted a fresh one to fade out.
  const [leaving, setLeaving] = useState(false)
  const [bootShown, setBootShown] = useState(!!boot)
  if (bootShown !== !!boot) {
    setBootShown(!!boot)
    setLeaving(!boot && loggedIn)
  }
  useEffect(() => {
    if (!leaving) return
    const t = setTimeout(() => setLeaving(false), 450)
    return () => clearTimeout(t)
  }, [leaving])
  const bootScreen = boot || leaving
    ? <BootScreen key="boot" pct={boot ? boot.pct : 100} cap={boot?.cap} label={boot ? boot.label : 'Loading'}
        showPct={boot ? boot.showPct : true} leaving={!boot} testId={boot?.testId} />
    : null

  // brand loader while the shared login roster loads — must resolve before
  // the login form can trust its "invalid username/password" verdict
  if (!usersReady) return <>{bootScreen}<Toaster /></>

  // fail-CLOSED: a session whose account no longer resolves (deleted from the
  // roster) or is deactivated goes back to login. It used to fall through with
  // a null role — `isOpsOnlyRole(undefined) === false` — straight into the
  // full admin shell.
  if (!loggedInUserId || !me || !me.active) return <><LoginScreen /><Toaster /></>

  // brand loader while the boot animation plays or yard data is still loading
  if (booting || !trackingLoaded)
    return <>{bootScreen}<Toaster /></>

  // field roles (driver / walk-around / PM / mechanic) — and ANY account on a
  // phone — live in Yard Ops only: no sidebar, no admin pages
  if (opsOnly)
    return (
      <>
        {bootScreen}
        <OpsShell>
          {/* the boot screen covers the first load; later there is nothing to wait for here */}
          <Suspense fallback={null}><YardOps /><PageReady onReady={onPageReady} /></Suspense>
        </OpsShell>
        <SiteLoadGate mode="banner" />
        <SelectSiteModal />
        {unitsModeChanged && <UnitsModeNotice />}
        <Toaster />
      </>
    )

  return (
    <>
      {bootScreen}
      <NavProgress busy={page.busy} />
      <Layout pageView={page.shown}>
        {/* key = หน้าที่แสดง: หน้าเดิมจางออก (.page-out) แล้วหน้าใหม่จางเข้า (.page-in)
            fallback ว่าง: เปิดแอปครั้งแรกมีหน้า Loading บังอยู่แล้ว · เปลี่ยนหน้ามีแถบโหลดบนสุด (NavProgress) */}
        <Suspense fallback={null}>
          <div key={page.shown} className={page.leaving ? 'page-in page-out' : 'page-in'}>
            {pages[page.shown]}
            <PageReady onReady={onPageReady} />
          </div>
        </Suspense>
      </Layout>
      {/* หน้า loading ของยาร์ดที่เลือก — รอแถวชีต + รถในผังของยาร์ดครบก่อนเปิดตัวเลข */}
      <SiteLoadGate mode="overlay" />
      <SelectSiteModal />
      {unitsModeChanged && <UnitsModeNotice />}
      <Toaster />
    </>
  )
}

/** ป้ายเต็มจอเมื่อโหมดตารางรถบนคลาวด์เปลี่ยน (cutover) — นับถอยหลังแล้วรีเฟรชเอง · กดรีเฟรชเลยได้ */
function UnitsModeNotice() {
  const [left, setLeft] = useState(15)
  useEffect(() => {
    if (left <= 0) { if (!reloadForUnitsMode()) window.location.reload(); return }
    const t = setTimeout(() => setLeft((n) => n - 1), 1000)
    return () => clearTimeout(t)
  }, [left])
  return (
    <div data-testid="units-mode-notice" className="fixed inset-0 z-[300] flex items-center justify-center p-6" style={{ background: 'rgba(0,0,0,0.6)', backdropFilter: 'blur(3px)' }}>
      <div className="panel p-6 w-full max-w-sm text-center space-y-3">
        <div className="text-[17px] font-bold">ระบบปรับโครงสร้างข้อมูลรถแล้ว</div>
        <div className="text-[14px]" style={{ color: 'var(--muted)' }}>
          ต้องรีเฟรชแอปก่อนทำงานต่อ — จะรีเฟรชเองใน {Math.max(left, 0)} วินาที (หยุดสแกน/บันทึกจนกว่าจะรีเฟรชเสร็จ)
        </div>
        <button className="btn btn-primary w-full" onClick={() => { if (!reloadForUnitsMode()) window.location.reload() }}>รีเฟรชเลย</button>
      </div>
    </div>
  )
}
