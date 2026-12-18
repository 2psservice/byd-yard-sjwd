import { getCarsMode } from '../lib/db'
import { fetchSiteCarsByVins } from '../lib/yardCarsDb'
import { useEffect, useMemo, useRef, useState } from 'react'
// ตัวอักษรแบบหน้าเว็บ Apple (หน้า Grouping): เครื่อง Apple ใช้ SF ของระบบ · เครื่องอื่นใช้ Inter + Anuphan
// (ไทยทรงไม่มีหัวกลม โค้งมนแบบ SF Pro TH) โหลดเฉพาะชุดอักษรไทย เมื่อเปิดหน้านี้เท่านั้น
import '@fontsource/anuphan/thai-400.css'
import '@fontsource/anuphan/thai-500.css'
import '@fontsource/anuphan/thai-600.css'
import '@fontsource/anuphan/thai-700.css'
import { Layers, Upload, Printer, MapPin, Loader2, FileSpreadsheet, CheckCircle2, AlertTriangle, ListChecks, X, Save, FileText, Pencil, CalendarDays, ChevronLeft, ChevronRight, Check, History, LogOut, User as UserIcon } from 'lucide-react'
import { useYard, useUnits } from '../store/useYard'
import { useTracking, useTrackingRows } from '../store/useTracking'
import { rowsForSite, rowYardName } from '../lib/siteScope'
import { fetchTrackingRowsByVins, isConfigured } from '../lib/db'
import { useOps, isSequenceQueue, seqRunsFor, runPurpose, SEQUENCE_DEPARTURE_SLACK_MS, isGroupingRun, isSelfDrivePlanRun, selfDriveRunFor, selfDriveDest, selfDriveItemState, selfDriveDestName, type WorkQueue } from '../store/useOps'
import { PageHead, Modal } from '../components/ui'
import { clock } from '../lib/format'
import { hasLeftGate, gateOutScanMs, gateInEvidenceAt, gateOutPredatesArrival } from '../lib/carStatus'
import { parseGroupingWorkbook, siteGroupingConfig, yardLocCode, sheetNameDay, LAST_LOCATION_KEY } from '../lib/groupingImport'
import { printGrouping, printFindCar, exportGroupingXlsx, exportFindCarXlsx, printRowFor, type GroupPrintRow, type GroupPrintMeta } from '../lib/groupingPrint'
import { printIr, printDn, printIrPaper } from '../lib/dnir'
import { markPrinted, printedAt, printedValue, PRINTED_KEYS } from '../lib/printMarks'
import { useStickyBar } from '../lib/stickyBar'
import { laneKey, laneDuplicates, lastEditedLanes, assignLanes } from '../lib/laneLoad'
import { seqPlanDay, titlePlanDay, withPlanDay } from '../lib/seqPlan'
import { groupNo, destPurpose, runGroupPurpose, purposeLabel, isSelfDrivePlanTitle } from '../lib/groupRuns'
import { recordGroupingUpload, loadGroupingUploads, localGroupingUploads, type GroupingUpload } from '../lib/groupingUploads'
import type { TrackRow } from '../lib/excelTracking'

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
function todayLong(): string {
  const d = new Date()
  return `${String(d.getDate()).padStart(2, '0')} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`
}
/** short label for the sheet title: NYB2 / Rayong / else the site name */
/** The yard name on the printed Grouping / find-car sheet title ("<label> - Grouping to Dealer …").
 *  RAYONG #2 (72 Rai) is its own yard — it printed as the first Rayong yard's "Rayong" (07/12);
 *  same test as the importer uses to pick its "RY2" sheet (lib/groupingImport). */
export function siteLabel(siteName: string): string {
  const n = siteName.toLowerCase()
  if (n.includes('nyb')) return 'NYB2'
  if (n.includes('rayong') && /#\s*2|rayong\s*2\b|72/.test(n)) return 'RAYONG #2(72Rai)'
  if (n.includes('rayong')) return 'Rayong'
  return siteName
}

export const dayKeyOf = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
/** Which DAY a delivery run belongs to — the "Date 07 August 2026" in its
 *  name (the plan's own date), falling back to the day it was created. */
const queueDay = (q: WorkQueue): string => seqPlanDay(q.name, q.createdAt)

export function Grouping() {
  const currentSite = useYard((s) => s.currentSite)
  const sites = useYard((s) => s.sites)
  const openSiteModal = useYard((s) => s.openSiteModal)
  const toast = useYard((s) => s.toast)
  const currentUser = useYard((s) => s.currentUser)
  const setView = useYard((s) => s.setView)
  const units = useUnits()
  const allTrackingRows = useTrackingRows()
  // แยกยาร์ด แยกงาน: ไฟล์ grouping ของยาร์ดนี้แปะเลขกลุ่ม/ปลายทางได้เฉพาะรถของ
  // ยาร์ดนี้ — รถที่ย้ายไปยาร์ดอื่นแล้วแต่ยังโผล่ในไฟล์เก่า ต้องไม่ถูกเขียนทับ
  const trackingRows = useMemo(() => rowsForSite(allTrackingRows, currentSite, sites), [allTrackingRows, currentSite, sites])
  const bulkUpdate = useTracking((s) => s.bulkUpdate)
  const createSequence = useOps((s) => s.createSequence)
  const createSelfDriveRun = useOps((s) => s.createSelfDriveRun)
  const setLaneLoads = useOps((s) => s.setLaneLoads)
  const markSeqPrinted = useOps((s) => s.markSeqPrinted)
  const queues = useOps((s) => s.queues)

  const siteName = sites.find((s) => s.id === currentSite)?.name ?? ''
  const unitByVin = useMemo(() => new Map(units.map((u) => [u.vin, u])), [units])
  const trackVins = useMemo(() => new Set(trackingRows.map((r) => r.vin)), [trackingRows])
  const rowByVin = useMemo(() => new Map(trackingRows.map((r) => [r.vin, r])), [trackingRows])
  // the car's sheet row from ANY yard — Model / Color are the car's, not the yard's; read only when this
  // yard has no row for it (moved here without its row, or imported under another yard)
  const anyRowByVin = useMemo(() => new Map(allTrackingRows.map((r) => [r.vin, r])), [allTrackingRows])

  const [rows, setRows] = useState<GroupPrintRow[] | null>(null)
  const [meta, setMeta] = useState<GroupPrintMeta | null>(null)
  const [seqName, setSeqName] = useState('') // queue name = the uploaded sheet title
  // the plan's day from the SHEET's name ("NYB 16.11.26") — a title copied from an older plan ("Date 11 November")
  // must not file the run on another day (16/11: the second NYB2 file read as 11/11 and never joined the 16th's run)
  const [planDay, setPlanDay] = useState('')
  const [stats, setStats] = useState<{ found: number; notFound: number; placed: number; assigned: number; cleared: number; unstamped: { vin: string; yard: string }[] } | null>(null)
  const [shortRead, setShortRead] = useState<
    { got: number; want: number; noGrouping: number; sheet: string; others: { sheet: string; vins: number }[] } | null>(null)
  // the file carried more than one sheet for this yard: which one was read, and the others to pick instead
  const [sheetPick, setSheetPick] = useState<{ read: string; day: string; others: { sheet: string; day: string }[] } | null>(null)
  const [busy, setBusy] = useState(false)
  const [lastFile, setLastFile] = useState<File | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const onFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    void importFile(file)
  }

  /** @param sheet read this sheet instead of the site-matched one — a plan
   *  continued on a second sheet is imported by picking it here. */
  const importFile = async (file: File, sheet?: string) => {
    if (!currentSite) { toast('err', 'กรุณาเลือก Site ก่อน'); openSiteModal(); return }
    setBusy(true)
    setLastFile(file)
    try {
      const res = await parseGroupingWorkbook(file, siteName, sheet)

      // The cars this yard holds, read LIVE (not this render's snapshot), after fetching the file's cars this
      // device has no row for. The number is stamped only on cars found here, and a device still loading its
      // rows (or one that syncs only changes) left part of a plan without a number: 14/11 60 RAI → NYB2,
      // 203 cars in the run while the Unit page showed some with a blank Grouping (LC0CE4CB8T4379304).
      const siteRowsNow = () => rowsForSite(Object.values(useTracking.getState().rows), currentSite, sites)
      let siteMap = new Map(siteRowsNow().map((r) => [r.vin, r]))
      const missing = [...new Set(res.rows.map((r) => r.vin))].filter((v) => !siteMap.has(v))
      if (missing.length && isConfigured()) {
        try {
          // at most 10 s — a dead network must not hold the upload; the badge below names what was left out
          const got = await Promise.race([fetchTrackingRowsByVins(missing), new Promise<never>((_, rej) => setTimeout(() => rej(new Error('timeout')), 10_000))])
          if (got.length) { useTracking.getState().adoptCloudRows(got); siteMap = new Map(siteRowsNow().map((r) => [r.vin, r])) }
        } catch { /* offline: stamp what this device has, and say which cars were left out (unstamped below) */ }
      }
      const trackVins = new Set(siteMap.keys())
      const rowByVin = siteMap
      const anyRows = useTracking.getState().rows
      // cars in the file this yard holds no row for: they join the run but carry no number until it is fixed
      const unstamped = [...new Set(res.rows.map((r) => r.vin))].filter((v) => !trackVins.has(v))
        .map((vin) => ({ vin, yard: anyRows[vin] ? rowYardName(anyRows[vin], sites) || 'ยาร์ดอื่น' : 'ไม่พบข้อมูลรถ' }))

      // group order (first-seen) → Lane load O1, O2, …
      const order: string[] = []
      const unitCount = new Map<string, number>()
      for (const r of res.rows) {
        if (!order.includes(r.grouping)) order.push(r.grouping)
        unitCount.set(r.grouping, (unitCount.get(r.grouping) ?? 0) + 1)
      }
      // what this file does with each of its groups: deliver to a dealer, or move the cars to another of
      // our yards (lib/groupRuns). A dealer plan and a yard-move plan can carry the SAME number in one yard
      // (06/11: NYB2's dealer file and its move to 3D RINCHA shared 14 numbers) and they are different
      // work, so nothing below may take a group of the other kind for this one.
      const filePurpose = new Map<string, string>()
      for (const r of res.rows) {
        const k = groupNo(r.grouping)
        if (k && !filePurpose.has(k) && r.deliveryLocation.trim()) filePurpose.set(k, destPurpose(r.deliveryLocation, sites))
      }
      /** a run item / car of another kind of work than this file gives its number (unknown = same, as before) */
      const otherKind = (group: string, purpose: string | null) => {
        const fp = filePurpose.get(groupNo(group))
        return fp !== undefined && purpose !== null && purpose !== fp
      }
      // a group whose Lane load was edited by hand keeps the lane from its latest edit (any delivery run of
      // this yard, same kind of work); the rest are numbered O1, O2 … by their place in the file, skipping
      // lanes already kept
      const runsHere = useOps.getState().queues.filter((q) => isSequenceQueue(q) && (!currentSite || !q.site || q.site === currentSite))
      const sameKindRuns = runsHere.map((q) => ({
        items: q.items.filter((i) => !otherKind(i.group ?? '', (i.dest ?? '').trim() ? destPurpose(i.dest, sites) : null)),
      }))
      // the run this file will join (same yard, same plan day, same kind of work): the lanes its other
      // groups already use stay theirs, so this file's groups continue after them instead of from O1
      const fileGroupKeys = new Set(order.map(groupNo))
      const importDay = sheetNameDay(res.sheetName)
      const importName = res.title.trim()
      const joinTo = importName ? seqRunsFor(useOps.getState().queues, importDay ? withPlanDay(importName, importDay) : importName, currentSite ?? undefined,
        { purpose: runPurpose(res.rows.map((r) => ({ dest: r.deliveryLocation })), sites) }) : []
      const takenLanes = joinTo.flatMap((q) => q.items.filter((i) => !fileGroupKeys.has(groupNo(i.group))).map((i) => i.laneLoad ?? '')).filter(Boolean)
      const lanes = assignLanes(order, lastEditedLanes(sameKindRuns, order), takenLanes)
      const laneOf = new Map([...lanes].map(([g, m]) => [g, m.lane]))
      const keptLanes = [...lanes.values()].filter((m) => m.by).length

      let found = 0, notFound = 0, placed = 0
      const printRows: GroupPrintRow[] = res.rows.map((r, i) => {
        const u = unitByVin.get(r.vin)
        const inSystem = trackVins.has(r.vin) || !!u
        inSystem ? found++ : notFound++
        // a car that already gate-out'd before this import has no live block/slot
        // (markDeparted cleared it) — fall back to the last-known snapshot so it
        // still shows a location instead of "ไม่พบ"
        const loc = yardLocCode(u) || String(rowByVin.get(r.vin)?.cells[LAST_LOCATION_KEY] ?? '')
        if (loc) placed++
        const known = rowByVin.get(r.vin)?.cells ?? anyRows[r.vin]?.cells ?? anyRowByVin.get(r.vin)?.cells
        return {
          no: i + 1, vin: r.vin, modelName: r.modelName,
          // the file's own Model / Color first; a blank one falls back to what the yard knows of the car
          model: r.model || known?.['Model'] || known?.['Model name'] || u?.modelName || '',
          color: r.color || known?.['Color'] || u?.color || '',
          deliveryLocation: r.deliveryLocation, grouping: r.grouping, groupUnit: unitCount.get(r.grouping) ?? 0,
          yardLocation: loc, laneLoad: laneOf.get(r.grouping) ?? '', laneBy: lanes.get(r.grouping)?.by, laneAt: lanes.get(r.grouping)?.at,
          receiveDate: r.receiveDate || res.headerDate,
          remark: r.remark,
          trailerName: r.trailerName,
        }
      })

      // stamp the grouping number onto every VIN that exists in the yard system
      const byGroup = new Map<string, string[]>()
      for (const r of res.rows) {
        if (!trackVins.has(r.vin)) continue
        const arr = byGroup.get(r.grouping) ?? []
        arr.push(r.vin); byGroup.set(r.grouping, arr)
      }
      let assigned = 0
      for (const [g, vins] of byGroup) { bulkUpdate(vins, 'Grouping  Number', g); assigned += vins.length }

      // this file is the LATEST truth for every group it lists — a car this site
      // currently has tagged into one of those groups, but that the file no
      // longer lists there (dropped from the run / group cancelled / re-grouped
      // onto another DN), must lose the stale tag too. Left alone it would keep
      // showing in a group it already left, with a dealer destination that's no
      // longer real either — and no queue would ever drop it on its own.
      //
      // A car that simply MOVED between two groups of this same file is not
      // that case, and used to be wiped by it: the sweep read `trackingRows`,
      // the snapshot this render closed over, so it still saw the car's OLD
      // group. The car was stamped with its new number a few lines above, then
      // matched the old group here and had that number cleared again. The
      // Grouping table still showed the new group (it is built from the file),
      // while scan-DN — which reads the tracking cell — could not find the car
      // at all: "หน้า grouping มี 3 คัน แต่ scan DN มี 2 คัน".
      // Read the LIVE rows, and never clear a car this very file just placed.
      //
      // Only cars of the SAME kind of work, though: the dealer file and the yard-move file can share a
      // number, and uploading one wiped the other's cars off it (their number and Delivery Location
      // cleared, so the queue sync then dropped them from their own run). A car's kind is its own
      // Delivery Location, else what the run holding it says; a car whose kind cannot be told is
      // cleared as before.
      const placedNow = new Set<string>()
      for (const vins of byGroup.values()) for (const v of vins) placedNow.add(v)
      const liveRowsNow = Object.values(useTracking.getState().rows)
      const kindOfCar = (r: TrackRow, g: string): string | null => {
        const dl = (r.cells['Dealer Location'] ?? '').trim()
        if (dl) return destPurpose(dl, sites)
        const run = runsHere.find((q) => q.items.some((i) => i.vin === r.vin && groupNo(i.group) === groupNo(g)))
        return run ? runGroupPurpose(run.items, g, sites) : null
      }
      const clearVins: string[] = []
      for (const [g, nowIn] of byGroup) {
        const keep = new Set(nowIn)
        for (const r of liveRowsNow) {
          if (r.site !== currentSite) continue
          if ((r.cells['Grouping  Number'] ?? '').trim() !== g) continue
          if (keep.has(r.vin) || placedNow.has(r.vin)) continue
          if (otherKind(g, kindOfCar(r, g))) continue // the other plan's car on the same number
          clearVins.push(r.vin)
        }
      }
      if (clearVins.length) {
        bulkUpdate(clearVins, 'Grouping  Number', '')
        bulkUpdate(clearVins, 'Dealer Location', '')
      }

      // the Excel's Delivery Location is the LATEST dealer for these cars —
      // stamp it onto the tracking rows so Unit List, IR, DN and ใบหารถ all
      // read this file's value from now on ('Dealer Location' is the cell
      // every one of those surfaces prints)
      const byDealer = new Map<string, string[]>()
      for (const r of res.rows) {
        const dl = r.deliveryLocation.trim()
        if (!dl || !trackVins.has(r.vin)) continue
        const arr = byDealer.get(dl) ?? []
        arr.push(r.vin); byDealer.set(dl, arr)
      }
      for (const [dl, vins] of byDealer) bulkUpdate(vins, 'Dealer Location', dl)

      const m: GroupPrintMeta = {
        siteLabel: siteLabel(siteName),
        date: res.headerDate || todayLong(),
        totalUnits: printRows.length,
        groupCount: order.length,
        locPrefix: siteGroupingConfig(siteName).prefix, // find-car prints "N-P38"
      }
      setMeta(m)
      // queue name = the sheet title, else a constructed one
      setSeqName(res.title.trim() || `${m.siteLabel} - Grouping to Dealer ( ${m.totalUnits} Units / ${m.groupCount} Group) Date ${m.date}`)
      setPlanDay(sheetNameDay(res.sheetName))
      setViewQueueId(null) // a fresh import shows the imported sheet, not a run picked earlier
      setRows(printRows)
      setStats({ found, notFound, placed, assigned, cleared: clearVins.length, unstamped })
      // the sheet's own title states how many units it carries — if fewer rows
      // were read, say so loudly instead of quietly building a short queue
      const short = res.titleUnits > 0 && printRows.length < res.titleUnits
      setShortRead(short
        ? { got: printRows.length, want: res.titleUnits, noGrouping: res.skipped.noGrouping,
            sheet: res.sheetName, others: res.sheetVinCounts.filter((x) => x.sheet !== res.sheetName && x.vins > 0) }
        : null)
      setSheetPick(res.siblings.length
        ? { read: res.sheetName, day: titlePlanDay(res.title) || sheetNameDay(res.sheetName), others: res.siblings }
        : null)
      if (short) toast('err', `อ่านได้ ${printRows.length} คัน แต่หัวไฟล์ระบุ ${res.titleUnits} คัน — ดูรายละเอียดด้านล่าง`)
      else toast('ok', `นำเข้า ${printRows.length} คัน · ${order.length} group · ใส่เลข grouping ${assigned} คัน`
        + (keptLanes ? ` · ใช้ Lane load ที่แก้ไว้ ${keptLanes} กลุ่ม` : '')
        + (clearVins.length ? ` · ล้างเลข grouping เดิม ${clearVins.length} คัน (หลุดจากกลุ่มในไฟล์นี้)` : ''))
      // upload history (who / which file / when) — never blocks the import
      void recordGroupingUpload({ at: Date.now(), by: currentUser || '', file: file.name, site: currentSite, sheet: res.sheetName,
        units: printRows.length, groups: order.length, keptLanes, title: res.title.trim() })
    } catch (err) {
      console.error('[grouping] import', err)
      toast('err', (err as Error)?.message ?? 'อ่านไฟล์ไม่สำเร็จ')
    } finally {
      setBusy(false)
    }
  }

  // ALWAYS the latest position: the imported rows snapshot the location at
  // upload time, but the yard keeps re-locating cars afterwards — the on-screen
  // table and every print (ใบ Grouping / ใบหารถ) must read the LIVE placement,
  // falling back to the import-time value for cars this device can't see.
  const liveRows = useMemo(() => rows?.map((r) => {
    const live = yardLocCode(unitByVin.get(r.vin))
    return live && live !== r.yardLocation ? { ...r, yardLocation: live } : r
  }) ?? null, [rows, unitByVin])

  // which delivery run the sheet displays: a queue card clicked below wins,
  // else a fresh import this session, else the newest run
  const [viewQueueId, setViewQueueId] = useState<string | null>(null)

  // ── calendar day filter for the delivery-run list (list stays short) ──
  // days that HAVE runs show red in the picker; default = TODAY, like every other page (17/11: it used to
  // open on the newest plan day, e.g. tomorrow's 18/11 plan, so the button never showed the current date)
  const seqQueuesAll = useMemo(
    () => queues.filter((q) => isGroupingRun(q) && (!currentSite || !q.site || q.site === currentSite)),
    [queues, currentSite])
  const dayCounts = useMemo(() => {
    const m = new Map<string, number>()
    for (const q of seqQueuesAll) { const d = queueDay(q); m.set(d, (m.get(d) ?? 0) + 1) }
    return m
  }, [seqQueuesAll])
  const [selDay, setSelDay] = useState<string | 'all' | null>(null) // null = auto (today)
  // the day-change auto-logout (App.tsx) remounts this page every new day, so "today" never goes stale
  const dayFilter: string | 'all' = selDay ?? dayKeyOf(new Date())
  // picking a day on the calendar opens THAT day's grouping sheet right away (the newest run of the day
  // when it has several — the cards below switch between them). Picking "all days" leaves the sheet as it
  // is; a day with no run clears it.
  const pickDay = (d: string | 'all') => {
    setSelDay(d)
    if (d === 'all') return
    const run = seqQueuesAll
      .filter((q) => q.items.length > 0 && queueDay(q) === d)
      .sort((a, b) => b.createdAt - a.createdAt)[0]
    // a day with no run shows no sheet (23/11) — drop a run clicked on another day too
    setViewQueueId(run ? run.id : null)
  }

  // Rebuild the sheet from a delivery run (clicked, or the newest when nothing
  // was uploaded this session) — the page shows the sheet (and its editable
  // Lane load) after any reload, on any device: the queue in the cloud IS the
  // plan of record.
  const queueSheet = useMemo(() => {
    const list = queues.filter((x) =>
      isGroupingRun(x) && x.items.length > 0 && (!currentSite || !x.site || x.site === currentSite))
    const picked = viewQueueId ? list.find((x) => x.id === viewQueueId) : null
    if (!picked && rows) return null
    // no queue clicked → the sheet follows the day the calendar shows (newest run of that day).
    // A day with no run shows NO sheet (23/11: today empty used to fall back to the newest run of
    // another day, e.g. the 21/11 plan under a 23/11 calendar). "All days" still opens the newest run.
    const dayList = dayFilter === 'all' ? list : list.filter((x) => queueDay(x) === dayFilter)
    const q = picked ?? [...dayList].sort((a, b) => b.createdAt - a.createdAt)[0]
    if (!q) return null
    const count = new Map<string, number>()
    for (const i of q.items) count.set(i.group ?? '', (count.get(i.group ?? '') ?? 0) + 1)
    const sheetRows: GroupPrintRow[] = q.items.map((i, idx) => {
      const r = rowByVin.get(i.vin)
      // Model / Color: this yard's sheet row → the plan file's values kept on the run → the car's yard unit →
      // its sheet row at any yard. Reading the yard's row alone left both blank for a car whose row isn't
      // tagged to this yard, while the plan file itself had printed them (27/10 LGXC74C40SG009826)
      const u = unitByVin.get(i.vin)
      const any = r ?? anyRowByVin.get(i.vin)
      return {
        no: idx + 1, vin: i.vin,
        modelName: String(any?.cells['Model name'] ?? ''),
        model: String(r?.cells['Model'] || r?.cells['Model name'] || i.model || u?.modelName || any?.cells['Model'] || any?.cells['Model name'] || ''),
        color: String(r?.cells['Color'] || i.color || u?.color || any?.cells['Color'] || ''),
        deliveryLocation: i.dest || String(r?.cells['Dealer Location'] ?? '') || (i.toSite ? sites.find((s) => s.id === i.toSite)?.name ?? '' : ''),
        grouping: i.group ?? '', groupUnit: count.get(i.group ?? '') ?? 0,
        // reprinting a run days later can outlive the car's stay in the yard —
        // the live unit is gone by then, so fall back to its last-known slot
        yardLocation: yardLocCode(unitByVin.get(i.vin)) || String(r?.cells[LAST_LOCATION_KEY] ?? ''),
        // the หมายเหตุ rides on the run's own item, so a reprint days later
        // still carries what the planner wrote — the tracking sheet is never
        // touched (its หมายเหตุ column is the PM note, a different thing)
        laneLoad: i.laneLoad ?? '', laneBy: i.laneBy, laneAt: i.laneAt, receiveDate: '', remark: i.remark ?? '', trailerName: i.trailer ?? '',
      }
    })
    const m: GroupPrintMeta = {
      siteLabel: siteLabel(siteName), date: todayLong(), totalUnits: sheetRows.length,
      groupCount: count.size, locPrefix: siteGroupingConfig(siteName).prefix,
    }
    return { id: q.id, name: q.name, day: queueDay(q), rows: sheetRows, meta: m }
  }, [rows, queues, currentSite, rowByVin, anyRowByVin, unitByVin, siteName, viewQueueId, dayFilter, sites])

  // admin's Lane load edits (grouping code → lane), shown live in the sheet and
  // carried into prints/Create even before บันทึก writes them to the queues
  const [laneEdits, setLaneEdits] = useState<Record<string, string>>({})
  // an explicitly clicked queue outranks this session's import snapshot
  const usingQueue = !!queueSheet && (!!viewQueueId || !rows)
  const baseRows = usingQueue ? queueSheet!.rows : liveRows
  const sheetMeta = usingQueue ? queueSheet!.meta : meta
  const fromQueue = usingQueue
  // ── Self drive plan (15/12): a "Plan Shuttle … self drive" file becomes a Self drive queue — the driver takes
  // each car from its spot and drives it to the yard named in Delivery Location (no Wash, no lane) ──
  const viewRun = usingQueue ? queues.find((q) => q.id === queueSheet!.id) : undefined
  const fileSelfDrive = !usingQueue && !!rows && isSelfDrivePlanTitle(seqName)
  const sdSheet = usingQueue ? !!viewRun && isSelfDrivePlanRun(viewRun) : fileSelfDrive
  const sheetRows = useMemo(() => baseRows?.map((r) => {
    // a Self drive plan has no lane: the papers and Excel must not print the auto-numbered O1, O2 …
    if (sdSheet) return r.laneLoad ? { ...r, laneLoad: '' } : r
    const l = laneEdits[r.grouping]
    return l != null && l !== r.laneLoad ? { ...r, laneLoad: l } : r
  }) ?? null, [baseRows, laneEdits, sdSheet])

  const canPrint = !!sheetRows && sheetRows.length > 0 && !!sheetMeta
  const hasLaneEdits = Object.keys(laneEdits).length > 0

  // ── Lane load checks: the import numbers groups O1, O2 … with no repeats, so a lane
  // two groups share, or one that isn't O + number, was typed by hand. Flagged, never
  // blocked — two small groups loading in one lane can be intended.
  const laneCheck = useMemo(() => {
    const laneOf = new Map<string, string>()
    const stamp = new Map<string, { by: string; at: number }>() // newest hand edit per group
    for (const r of sheetRows ?? []) {
      if (!r.grouping) continue
      if (!laneOf.has(r.grouping)) laneOf.set(r.grouping, r.laneLoad.trim())
      const st = stamp.get(r.grouping)
      if (r.laneBy && (!st || (r.laneAt ?? 0) > st.at)) stamp.set(r.grouping, { by: r.laneBy, at: r.laneAt ?? 0 })
    }
    // "O01" and "O1" are the same lane (laneKey)
    const groupsOf = new Map<string, string[]>()
    for (const [g, l] of laneOf) { const k = laneKey(l); if (k) groupsOf.set(k, [...(groupsOf.get(k) ?? []), g]) }
    const sharedWith = (g: string) => (groupsOf.get(laneKey(laneOf.get(g) ?? '')) ?? []).filter((x) => x !== g)
    const odd = (g: string) => { const l = laneOf.get(g) ?? ''; return !!l && !/^O\d+$/.test(l) }
    return { laneOf, stamp, sharedWith, odd, dups: laneDuplicates(laneOf) }
  }, [sheetRows])
  // the alert in the print bar jumps to each duplicated lane box in turn
  const dupJump = useRef(0)
  const jumpToLaneDup = () => {
    const gs = laneCheck.dups.flatMap((d) => d.groups)
    if (!gs.length) return
    const g = gs[dupJump.current++ % gs.length]
    const el = document.querySelector<HTMLInputElement>(`input[data-lane="${CSS.escape(g)}"]`)
    if (!el) return
    el.scrollIntoView({ block: 'center', behavior: 'smooth' })
    el.focus({ preventScroll: true })
    el.select()
  }
  /** typed a lane another group already has → say so right away (the box also stays orange) */
  const onLaneBlur = (g: string) => {
    if (laneEdits[g] == null) return
    const shared = laneCheck.sharedWith(g)
    if (shared.length) toast('err', `Lane load ${laneCheck.laneOf.get(g)} ซ้ำกับกลุ่ม ${shared.join(', ')}`, 6000)
  }
  const laneNote = (g: string): string => {
    const l = laneCheck.laneOf.get(g) ?? ''
    const notes: string[] = []
    const shared = laneCheck.sharedWith(g)
    if (shared.length) notes.push(`${l} ใช้ร่วมกับ ${shared.join(', ')}`)
    if (laneCheck.odd(g)) notes.push(`${l} ไม่ได้ขึ้นต้นด้วย O`)
    return notes.join(' · ')
  }
  // the run บันทึก Lane load writes to: the one on screen, or (fresh import) the run
  // Create Sequence would overwrite, same name. No run yet = the lanes stay on this sheet
  // and travel with Create Sequence.
  // a fresh upload of a plan that already has a run (same yard + plan date) joins that run — see seqRunsFor
  const runName = planDay ? withPlanDay(seqName.trim(), planDay) : seqName.trim()
  const filePurpose = useMemo(() => (rows ? runPurpose(rows.map((r) => ({ dest: r.deliveryLocation })), sites) : null), [rows, sites])
  const joinRuns = useMemo(() => (usingQueue || !runName ? [] : seqRunsFor(queues, runName, currentSite ?? undefined, { purpose: filePurpose })), [usingQueue, runName, queues, currentSite, filePurpose])
  const sentOf = (q: WorkQueue) => q.items.filter((i) => i.done || i.gatedOut).length
  const joinRun = [...joinRuns].sort((a, b) => sentOf(b) - sentOf(a) || a.createdAt - b.createdAt)[0]

  // the Self drive plan's destination yard: every car of the file must name the same one of our yards
  const fileSdDest = useMemo(() => {
    if (!fileSelfDrive || !rows?.length) return ''
    const ids = new Set(rows.map((r) => destPurpose(r.deliveryLocation, sites)))
    return ids.size === 1 ? [...ids][0] : ''
  }, [fileSelfDrive, rows, sites])
  const sdDestId = usingQueue ? (viewRun ? selfDriveDest(viewRun) ?? '' : '') : fileSdDest
  const sdDestName = sites.find((x) => x.id === sdDestId)?.name ?? ''
  const sdJoin = !usingQueue && fileSdDest && runName ? selfDriveRunFor(queues, runName, currentSite ?? undefined, fileSdDest) : undefined
  // the run this sheet reads progress from (gated out / printed) and saves lanes to: the one on screen, or the run
  // the upload joins — a re-uploaded Self drive plan joins its Self drive queue
  const laneRunId = usingQueue ? queueSheet!.id : fileSelfDrive ? sdJoin?.id : joinRun?.id

  // ── pick what DN / IR print: single VINs, whole groupings, or everything ──
  const [selVins, setSelVins] = useState<Set<string>>(new Set())
  const sheetKey = usingQueue ? queueSheet!.id : rows ? 'import' : 'none'
  // switching to another run (or a fresh import) resets picks and lane edits
  useEffect(() => { setSelVins(new Set()); setLaneEdits({}) }, [sheetKey])
  const toggleVin = (v: string) => setSelVins((prev) => {
    const n = new Set(prev)
    n.has(v) ? n.delete(v) : n.add(v)
    return n
  })
  const toggleGroup = (g: string) => {
    const vins = (sheetRows ?? []).filter((r) => r.grouping === g).map((r) => r.vin)
    const all = vins.length > 0 && vins.every((v) => selVins.has(v))
    setSelVins((prev) => {
      const n = new Set(prev)
      vins.forEach((v) => (all ? n.delete(v) : n.add(v)))
      return n
    })
  }
  const allSelected = !!sheetRows && sheetRows.length > 0 && sheetRows.every((r) => selVins.has(r.vin))
  const toggleAll = () => setSelVins(allSelected ? new Set() : new Set((sheetRows ?? []).map((r) => r.vin)))
  // rows DN / IR actually print: the picked cars, or the whole sheet when none picked
  const printSheetRows = useMemo(
    () => (selVins.size ? (sheetRows ?? []).filter((r) => selVins.has(r.vin)) : sheetRows ?? []),
    [sheetRows, selVins])
  const printCount = printSheetRows.length

  // โหมด yard_cars: รถที่ออกจากยาร์ดนี้เกิน 48 ชม. ไม่อยู่ในเครื่อง — อ่านระเบียนล่าสุดของยาร์ดนี้จากคลาวด์ ไม่งั้นใบพิมพ์ซ้ำ
  // ได้แค่ข้อมูลจากแผน (ไม่มีเลขเครื่อง) · โหมดเดิมไม่ถาม
  const [histByVin, setHistByVin] = useState<Map<string, TrackRow>>(new Map())
  const missingPrintKey = useMemo(
    () => printSheetRows.filter((r) => !rowByVin.has(r.vin) && !anyRowByVin.has(r.vin)).map((r) => r.vin).join(','),
    [printSheetRows, rowByVin, anyRowByVin])
  useEffect(() => {
    if (getCarsMode() !== 'yard_cars' || !currentSite || !missingPrintKey) return
    let alive = true
    fetchSiteCarsByVins(currentSite, missingPrintKey.split(','))
      .then((got) => { if (alive && got.length) setHistByVin((m) => { const n = new Map(m); for (const r of got) n.set(r.vin, r); return n }) })
      .catch(() => {})
    return () => { alive = false }
  }, [missingPrintKey, currentSite])
  // DN / IR print every picked car — rows of other yards / the plan fill in for a car with no row here
  const printTrackRows = useMemo(
    () => printSheetRows.map((r) => printRowFor(r, rowByVin.get(r.vin) ?? histByVin.get(r.vin), anyRowByVin.get(r.vin), currentSite, sites)),
    [printSheetRows, rowByVin, histByVin, anyRowByVin, currentSite, sites])
  // "พิมพ์แล้ว" of a car with no row here rides on the run's item instead (a row of another yard is never written)
  const runItemByVin = useMemo(
    () => new Map((queues.find((q) => q.id === laneRunId)?.items ?? []).map((i) => [i.vin, i])),
    [queues, laneRunId])
  const laneRun = queues.find((q) => q.id === laneRunId)
  /** the car has been scanned out at the gate: when, and by whom.
   *  The delivery run's own record of the scan wins outright — its time AND its name, so the two always
   *  belong to the same trip. Without one, the car's sheet row counts only when its gate-out is this
   *  trip's: not older than the car's own gate-in, and on a run not older than the run / the car joining
   *  it (the reconciler's window) — a device still holding the previous round's row must not grey a
   *  car that came back and is waiting to be loaded. */
  const gateOutOf = (vin: string): { at: number; by: string } | null => {
    const row = rowByVin.get(vin), item = runItemByVin.get(vin)
    const scanBy = (): string => {
      const h = row?.history ?? []
      for (let k = h.length - 1; k >= 0; k--) {
        if (/gate\s*-?\s*out/i.test(h[k].field) || (/car status/i.test(h[k].field) && /gate\s*-?\s*out/i.test(h[k].to))) return h[k].by
      }
      return ''
    }
    const outAt = row ? gateOutScanMs(row.cells) : 0
    const since = laneRun ? Math.min(item?.addedAt || Infinity, laneRun.createdAt || Infinity) : Infinity
    const afterRun = !outAt || !Number.isFinite(since) || outAt >= since - SEQUENCE_DEPARTURE_SLACK_MS
    if (item?.gatedOut) {
      // the run's flag can be stamped by the reconciler minutes after the scan (doneAt = when it noticed):
      // show the row's scan time when it is this run's departure — after the run began, not after the flag
      const done = item.doneAt ?? 0
      const rowIsThisTrip = outAt > 0 && afterRun && (!done || outAt <= done + SEQUENCE_DEPARTURE_SLACK_MS)
      return { at: rowIsThisTrip ? outAt : done || outAt, by: item.doneBy || (rowIsThisTrip || !done ? scanBy() : '') }
    }
    if (!row || !hasLeftGate(row.cells)) return null
    if (gateOutPredatesArrival(row.cells, gateInEvidenceAt(row.cells))) return null
    if (!afterRun) return null
    return { at: outAt, by: scanBy() }
  }
  const printedCells = (vin: string): Record<string, string> | undefined => {
    const own = rowByVin.get(vin)?.cells
    if (own) return own
    const p = runItemByVin.get(vin)?.printed
    return p && { [PRINTED_KEYS.dn]: p.dn ?? '', [PRINTED_KEYS.ir]: p.ir ?? '' }
  }
  // what the SHEET says each car's grouping is — the DN prints this rather than
  // re-reading the tracking cell, so the number on the paper always matches the
  // number in the table the operator just looked at
  const groupOfVin = useMemo(() => {
    const m = new Map<string, string>()
    for (const r of printSheetRows) if (r.grouping) m.set(r.vin, r.grouping)
    return (vin: string) => m.get(vin) ?? ''
  }, [printSheetRows])
  // …and the destination the table shows (the plan's Delivery Location) — IR "Delivery To" and DN
  // "Destination" used to read only the car's Dealer Location cell, so a car whose cell was blank
  // printed an empty destination while this table showed the dealer
  const destOfVin = useMemo(() => {
    const m = new Map<string, string>()
    for (const r of printSheetRows) if (r.deliveryLocation) m.set(r.vin, r.deliveryLocation)
    return (vin: string) => m.get(vin) ?? ''
  }, [printSheetRows])
  /** print, then tick the printed cars (column พิมพ์แล้ว) */
  const printDoc = (kind: 'dn' | 'ir' | 'irp') => {
    const rows = printTrackRows
    if (!rows.length) return
    const planOnly = rows.filter((r) => !anyRowByVin.has(r.vin) && !histByVin.has(r.vin)).length
    if (planOnly) toast('info', `${planOnly} คันไม่มีข้อมูลในระบบ · พิมพ์จาก Model / Color / ปลายทางในแผน ไม่มีเลขเครื่อง`, 6000)
    if (kind === 'dn') printDn(rows, groupOfVin, destOfVin)
    else if (kind === 'ir') printIr(rows, siteName, destOfVin)
    else printIrPaper(rows, siteName, destOfVin)
    const mark = kind === 'dn' ? 'dn' : 'ir'
    markPrinted(rows.filter((r) => rowByVin.has(r.vin)), mark, groupOfVin)
    const at = Date.now()
    const others: Record<string, string> = {}
    for (const r of rows) if (!rowByVin.has(r.vin)) others[r.vin] = printedValue(groupOfVin(r.vin), at)
    if (laneRunId && Object.keys(others).length) markSeqPrinted(laneRunId, mark, others)
  }
  const doExport = (fn: () => Promise<void>) =>
    fn().catch((e) => { console.error('[grouping] export', e); toast('err', `Export ไม่สำเร็จ: ${(e as Error)?.message ?? e}`) })

  // rows flattened for the sheet-style table: merged (rowSpan) cells for
  // Grouping (Unit) / Lane load / วันที่ start on each group's first row, and
  // group stripes alternate like the printed sheet
  const renderRows = useMemo(() => {
    if (!sheetRows) return []
    const order: string[] = []
    const byG = new Map<string, GroupPrintRow[]>()
    for (const r of sheetRows) {
      if (!byG.has(r.grouping)) { byG.set(r.grouping, []); order.push(r.grouping) }
      byG.get(r.grouping)!.push(r)
    }
    let n = 0
    return order.flatMap((g, gi) => byG.get(g)!.map((r, ri) => ({
      r, n: ++n, first: ri === 0, span: byG.get(g)!.length, alt: gi % 2 === 1,
    })))
  }, [sheetRows])

  // ── แก้ไขรายชื่อรถในกลุ่ม: กดดินสอ → ขึ้นปุ่ม − แดงหน้าทุกแถว ───────────────
  // Taking a car out of a group is EXACTLY "clear its Grouping Number", the same
  // edit an admin makes by hand on the Unit page — so it goes through the very
  // same path: clear the cell, and the delivery run follows the number (that is
  // already how a run gains and loses cars). The queue item is also dropped here
  // and now rather than waiting for the reconciler's next pass, so the screen
  // and the field station agree immediately.
  const [editingVins, setEditingVins] = useState(false)
  const removeFromGroup = (r: GroupPrintRow) => {
    if (!window.confirm(
      `${r.vin}\n\nเอารถคันนี้ออกจาก Grouping ${r.grouping || '(ไม่มีเลข)'} ?\n\n` +
      `· ลบเลข Grouping ของรถคันนี้ (เหมือนลบที่หน้า Unit)\n` +
      `· คิวงานส่งออกจะเอารถออกให้ทันที\n` +
      `· ใส่เลข Grouping ใหม่เมื่อไหร่ รถก็เข้ากลุ่มใหม่เอง`)) return
    if (rowByVin.has(r.vin)) bulkUpdate([r.vin], 'Grouping  Number', '')
    // drop it from every delivery run holding it — a car belongs to one run, and
    // with its number cleared no run can pull it back in
    const { queues: qs, removeVin } = useOps.getState()
    for (const q of qs) {
      if (q.kind === 'sequence' && q.items.some((i) => i.vin === r.vin)) removeVin(q.id, r.vin)
      // a Self drive plan: only a car that has not left yet — a drive already on the road stays on record
      else if (isSelfDrivePlanRun(q)) {
        // the car's own record says where its drive is (a cancelled drive back in the yard reads 'queued' again):
        // a drive on the road or already arrived stays on record
        const it = q.items.find((i) => i.vin === r.vin)
        const row = useTracking.getState().rows[r.vin]
        if (it && selfDriveItemState(it, row?.cells, row?.site, q.site, selfDriveDestName(q)) === 'queued') removeVin(q.id, r.vin)
      }
    }
    // the import snapshot is this device's own copy — the queue-built sheet
    // updates itself the moment the item above is gone
    setRows((prev) => (prev ? prev.filter((x) => x.vin !== r.vin) : prev))
    setSelVins((prev) => { const n = new Set(prev); n.delete(r.vin); return n })
    toast('ok', `เอา ${r.vin} ออกจาก ${r.grouping || 'กลุ่ม'} แล้ว`)
  }

  const saveLaneLoads = () => {
    if (!hasLaneEdits) return
    const updates: Record<string, string> = {}
    for (const [g, l] of Object.entries(laneEdits)) if (g) updates[g] = l.trim()
    // ask before saving a lane another group already uses, or one that isn't O + number
    const warn = Object.keys(updates).map((g) => (laneNote(g) ? `${g} · ${laneNote(g)}` : '')).filter(Boolean)
    if (warn.length && !window.confirm(`Lane load ที่จะบันทึกมีจุดที่ควรตรวจ\n\n${warn.join('\n')}\n\nยืนยันบันทึกตามนี้?`)) return
    // queue items carry the lane the field reads — updating them (and pushing to
    // cloud) is exactly what makes every device show the new lane automatically
    const changed = laneRunId ? setLaneLoads(laneRunId, updates, currentUser) : 0
    const at = Date.now()
    if (rows) setRows(rows.map((r) => (updates[r.grouping] != null && updates[r.grouping] !== r.laneLoad
      ? { ...r, laneLoad: updates[r.grouping], laneBy: currentUser || undefined, laneAt: at } : r)))
    setLaneEdits({})
    toast('ok', changed ? 'บันทึก Lane load แล้ว · หน้างานเห็น lane ใหม่ทันที' : 'บันทึก Lane load แล้ว')
  }

  const doCreateSelfDrive = () => {
    if (!sheetRows || !sheetRows.length) return
    if (!fileSdDest) {
      toast('err', 'ไฟล์นี้เป็นแผน Self drive แต่ Delivery Location ไม่ตรงกับยาร์ดในระบบ (หรือมีหลายยาร์ดในไฟล์เดียว) — ตรวจไฟล์ก่อนสร้างคิว', 8000)
      return
    }
    if (fileSdDest === currentSite) { toast('err', 'ยาร์ดปลายทางในไฟล์คือยาร์ดนี้เอง — เปลี่ยน Site เป็นยาร์ดต้นทางก่อนอัปโหลด', 8000); return }
    try {
      const before = sdJoin?.items.length ?? 0
      const id = createSelfDriveRun(seqName.trim(), currentUser, fileSdDest,
        sheetRows.map((r) => ({ vin: r.vin, group: r.grouping, remark: r.remark, model: r.model, color: r.color, trailer: r.trailerName })), { day: planDay })
      if (!id) { toast('err', 'สร้างคิว Self drive ไม่สำเร็จ'); return }
      const run = useOps.getState().queues.find((q) => q.id === id)
      const n = run?.items.length ?? sheetRows.length
      toast('ok', sdJoin
        ? `ต่อเข้าคิว Self drive เดิม "${run?.name}" · เพิ่ม ${n - before} คัน · รวม ${n} คัน`
        : `สร้างคิว Self drive → ${sdDestName} · ${n} คัน — คนขับเห็นในหน้า Driver แล้ว`, 7000)
      setView('operation')
    } catch (e) {
      console.error('[grouping] createSelfDriveRun', e)
      toast('err', `สร้างคิว Self drive ไม่สำเร็จ: ${(e as Error)?.message ?? e}`)
    }
  }

  const doCreateSequence = () => {
    if (!sheetRows || !sheetRows.length) return
    if (fileSelfDrive) { doCreateSelfDrive(); return }
    // never a silent return — a click on the green button must always answer
    const name = seqName.trim() || queueSheet?.name || `${siteLabel(siteName)} - Grouping to Dealer ( ${sheetRows.length} Units ) ${todayLong()}`
    if (laneCheck.dups.length && !window.confirm(
      `Lane load ซ้ำ\n\n${laneCheck.dups.map((d) => `${d.lane} · ${d.groups.join(', ')}`).join('\n')}\n\nยืนยันสร้างคิวงานตามนี้?`)) return
    try {
      // the grouping code travels with the item: the run keeps following it, so a
      // car whose number is cleared later drops out and a car stamped with it joins
      // a lane typed but not yet saved is still a hand edit — it carries who / when like a saved one
      const at = Date.now()
      const items = sheetRows.map((r) => {
        const typed = laneEdits[r.grouping] != null
        return { vin: r.vin, laneLoad: r.laneLoad, laneBy: typed ? currentUser || undefined : r.laneBy, laneAt: typed ? at : r.laneAt,
          dest: r.deliveryLocation, group: r.grouping, remark: r.remark, model: r.model, color: r.color, trailer: r.trailerName }
      })
      // dealer cars and yard-move (shuttle) cars are different work: each kind goes to its own run of the day
      const kinds = new Map<string, typeof items>()
      for (const it of items) { const k = destPurpose(it.dest, sites); const l = kinds.get(k); if (l) l.push(it); else kinds.set(k, [it]) }
      const day = fromQueue ? '' : planDay
      const msgs: string[] = []
      for (const [kind, list] of kinds) {
        const kindName = kinds.size > 1 && kind ? `${name} · ${purposeLabel(kind, sites)}` : name
        const runNameNow = day ? withPlanDay(kindName, day) : kindName
        const joined = seqRunsFor(useOps.getState().queues, runNameNow, currentSite ?? undefined, { purpose: kind }).length
        const id = createSequence(kindName, currentUser, list, { day })
        if (!id) { toast('err', 'สร้างลำดับงานไม่สำเร็จ — ชื่อคิวว่าง'); return }
        const run = useOps.getState().queues.find((q) => q.id === id)
        const sent = run ? run.items.filter((i) => i.done || i.gatedOut).length : 0
        msgs.push(joined
          ? `ต่อเข้าคิวงานเดิม "${run?.name ?? runNameNow}" · รวม ${run?.items.length ?? list.length} คัน · ออกไปแล้ว ${sent} คัน${joined > 1 ? ` · รวม ${joined} คิวเป็นคิวเดียว` : ''}`
          : `สร้างลำดับงาน "${run?.name ?? runNameNow}" · ${list.length} คัน`)
      }
      toast('ok', `${msgs.join(' · ')} — ไปที่ Operation / Yard Ops ได้เลย`, 7000)
      setView('operation')
    } catch (e) {
      // an old queue with broken data used to throw HERE, eating the click with
      // no feedback at all — surface it so the operator can report what happened
      console.error('[grouping] createSequence', e)
      toast('err', `สร้างลำดับงานไม่สำเร็จ: ${(e as Error)?.message ?? e}`)
    }
  }

  // ── document header strip (display only): title, site / date / size, sequence + print status ──
  const docTitle = (usingQueue ? queueSheet!.name : seqName.trim()) || (sheetMeta
    ? `${sheetMeta.siteLabel} - Grouping to Dealer ( ${sheetMeta.totalUnits} Units / ${sheetMeta.groupCount} Group) Date ${sheetMeta.date}` : '')
  const docDay = usingQueue ? queueSheet!.day.split('-').reverse().join('/') : sheetMeta?.date ?? ''
  let printedDn = 0, printedIr = 0
  for (const r of sheetRows ?? []) {
    const c = printedCells(r.vin)
    if (printedAt(c, 'dn', r.grouping) != null) printedDn++
    if (printedAt(c, 'ir', r.grouping) != null) printedIr++
  }
  const gatedOutN = (sheetRows ?? []).reduce((n, r) => n + (gateOutOf(r.vin) ? 1 : 0), 0)
  const total = sheetRows?.length ?? 0

  const [historyOpen, setHistoryOpen] = useState(false)

  // the print / Excel bar stays on screen while scrolling a long plan (the yellow header scrolls away)
  const barRef = useRef<HTMLDivElement>(null)
  const tableRef = useRef<HTMLTableElement>(null)
  useStickyBar(barRef, tableRef, !!sheetMeta && total > 0)

  return (
    <div className="w-full apple-type allow-select" data-apple-type>
      <PageHead
        title={<span className="flex items-center gap-2"><Layers size={20} style={{ color: 'var(--brand)' }} /> Grouping to Dealer</span>}
        sub={`แผนส่งมอบรถให้ดีลเลอร์ · นำเข้าไฟล์ Excel แล้วระบบใส่เลข Grouping ให้รถ · พิมพ์เอกสารส่งมอบ${siteName ? ` · ${siteName}` : ''}`}
        right={
          <div className="flex items-center gap-2 flex-wrap">
            <DayPicker days={dayCounts} value={dayFilter} onChange={pickDay} />
            <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" className="hidden" onChange={onFile} />
            <button className="btn btn-primary" disabled={busy} onClick={() => fileRef.current?.click()}>
              {busy ? <Loader2 size={15} className="animate-spin" /> : <Upload size={15} />} อัปโหลด Excel Grouping
            </button>
          </div>
        }
      />

      {/* the file had several sheets for this yard — say which plan was read, offer the others */}
      {sheetPick && (
        <div className="panel p-3.5 mb-3 flex items-start gap-2.5" data-sheet-pick={sheetPick.read}
          style={{ background: 'var(--brand-soft,#eef4ff)', border: '1px solid rgba(37,99,235,0.25)' }}>
          <FileSpreadsheet size={16} className="shrink-0 mt-0.5" style={{ color: 'var(--brand)' }} />
          <div className="text-[12.5px] leading-relaxed">
            <div>
              ไฟล์นี้มี {sheetPick.others.length + 1} sheet ของยาร์ดนี้ · อ่าน sheet <b>{sheetPick.read}</b>
              {sheetPick.day && <> (แผนวันที่ <b>{sheetPick.day.split('-').reverse().join('/')}</b>)</>}
            </div>
            <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
              <span style={{ color: 'var(--muted)' }}>อ่าน sheet อื่นแทน:</span>
              {sheetPick.others.map((o) => (
                <button key={o.sheet} className="btn py-1 text-[12px]" disabled={busy || !lastFile}
                  onClick={() => lastFile && importFile(lastFile, o.sheet)}>
                  {o.sheet}{o.day ? ` · ${o.day.split('-').reverse().join('/')}` : ''}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* the read came up short of what the sheet says it holds */}
      {shortRead && (
        <div className="panel p-3.5 mb-3 flex items-start gap-2.5" style={{ background: '#fff7ed', border: '1px solid rgba(217,119,6,0.35)' }}>
          <AlertTriangle size={16} className="shrink-0 mt-0.5" style={{ color: '#d97706' }} />
          <div className="text-[12.5px] leading-relaxed">
            <b style={{ color: '#b45309' }}>อ่านได้ {shortRead.got} คัน แต่หัวไฟล์ระบุ {shortRead.want} คัน</b>
            <div style={{ color: 'var(--muted)' }}>
              อ่านจาก sheet <b>{shortRead.sheet}</b>
              {shortRead.noGrouping > 0 && <> · ข้าม {shortRead.noGrouping} แถวที่ยังไม่มีเลข grouping ก่อนเลขแรกของไฟล์</>}
            </div>
            {shortRead.others.length > 0 && (
              <div className="mt-1.5">
                <div style={{ color: 'var(--muted)' }}>แผนถูกแบ่งหลาย sheet — กดเพื่ออ่าน sheet อื่นในไฟล์เดิม:</div>
                <div className="flex flex-wrap gap-1.5 mt-1.5">
                  {shortRead.others.map((o) => (
                    <button key={o.sheet} className="btn py-1 text-[12px]" disabled={busy || !lastFile}
                      onClick={() => lastFile && importFile(lastFile, o.sheet)}>
                      {o.sheet} · {o.vins} คัน
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* summary after import */}
      {stats && meta && (
        <div className="flex flex-wrap items-center gap-2 mb-4 text-[12.5px]">
          <span className="badge" style={{ background: 'var(--brand-soft,#eef4ff)', color: 'var(--brand)' }}>{meta.totalUnits} คัน · {meta.groupCount} group</span>
          <span className="badge" style={{ background: 'rgba(22,163,74,0.1)', color: '#16a34a' }}><CheckCircle2 size={12} /> ใส่เลข grouping {stats.assigned} คัน</span>
          <span className="badge" style={{ background: 'rgba(37,99,235,0.08)', color: 'var(--brand)' }}><MapPin size={12} /> มีตำแหน่งในลาน {stats.placed} คัน</span>
          {stats.notFound > 0 && <span className="badge" style={{ background: 'rgba(217,119,6,0.1)', color: '#d97706' }}><AlertTriangle size={12} /> ไม่พบในระบบ {stats.notFound} คัน</span>}
          {stats.unstamped.length > 0 && (
            <span className="badge" data-grouping-unstamped={stats.unstamped.length} style={{ background: 'rgba(220,38,38,0.08)', color: '#dc2626' }}
              title={'ใส่เลข Grouping ไม่ได้ — ข้อมูลรถไม่ได้อยู่ยาร์ดนี้:\n' + stats.unstamped.map((u) => `${u.vin} · ${u.yard}`).join('\n')}>
              <AlertTriangle size={12} /> ใส่เลขไม่ได้ {stats.unstamped.length} คัน (ไม่ใช่รถของยาร์ดนี้ · ชี้ดูรายชื่อ)
            </span>
          )}
          {stats.cleared > 0 && (
            <span className="badge" style={{ background: 'rgba(220,38,38,0.08)', color: '#dc2626' }}
              title="คันที่เคยอยู่ในกลุ่มเหล่านี้ แต่ไฟล์ล่าสุดไม่มีชื่อแล้ว — ล้างเลข grouping + dealer location ให้อัตโนมัติ">
              <X size={12} /> ล้าง grouping เดิม {stats.cleared} คัน (หลุดจากกลุ่ม)
            </span>
          )}
        </div>
      )}

      {!sheetRows || !sheetRows.length || !sheetMeta ? (
        <div className="panel p-12 text-center" style={{ color: 'var(--faint)' }}>
          <FileSpreadsheet size={40} className="mx-auto mb-3" style={{ color: 'var(--line-strong)' }} />
          <div className="text-[15px] font-semibold" style={{ color: 'var(--muted)' }}>ยังไม่ได้นำเข้าไฟล์ Grouping</div>
          <div className="text-[13px] mt-1.5 leading-relaxed">
            กดปุ่ม <b style={{ color: 'var(--brand)' }}>อัปโหลด Excel Grouping</b> — ระบบจะอ่าน sheet ตาม Site ปัจจุบัน
            {siteName ? <> (<b>{siteName}</b>)</> : ''} แล้วใส่เลข Grouping ให้รถ พร้อมเติมตำแหน่งในลาน + Lane load อัตโนมัติ
          </div>
        </div>
      ) : (
        /* the plan as a document: header (what / where / status), one toolbar for every print and
           export, then the sheet. Printed papers keep the yellow Excel look — only the screen changes. */
        <section className="overflow-clip gdoc-theater" data-grouping-doc>
          <div className="px-5 pt-4 pb-3.5 flex items-start gap-4 flex-wrap gpane">
            <div className="min-w-0 flex-1">
              <div className="gdoc-eyebrow">{sdSheet
                ? <span data-sd-plan={sdDestId || 'unknown'}>แผน Self drive · ขับไปเอง → {sdDestName || <b style={{ color: '#ff6b6b' }}>ไม่พบยาร์ดปลายทางในระบบ</b>}</span>
                : 'ใบ Grouping to Dealer'}</div>
              <h2 className="text-[16px] font-bold leading-snug mt-1" style={{ color: 'var(--text)', textWrap: 'balance' }}>{docTitle}</h2>
              <div className="gdoc-meta mt-2.5">
                <span><i>Site</i><b>{siteName || '—'}</b></span>
                <span><i>วันที่</i><b className="tabular">{docDay || '—'}</b></span>
                <span><i>จำนวน</i><b className="tabular">{total} คัน · {sheetMeta.groupCount} กลุ่ม</b></span>
                <span data-printed-dn={printedDn}><i>พิมพ์ DN</i><b className="tabular" style={printedDn === total ? { color: '#30d158' } : undefined}>{printedDn}/{total}</b></span>
                <span data-printed-ir={printedIr}><i>พิมพ์ IR</i><b className="tabular" style={printedIr === total ? { color: '#30d158' } : undefined}>{printedIr}/{total}</b></span>
                <span data-gated-out={gatedOutN}><i>Gate out แล้ว</i><b className="tabular" style={gatedOutN && gatedOutN === total ? { color: '#30d158' } : undefined}>{gatedOutN}/{total}</b>
                  <em className="gout-meter" aria-hidden="true"><em style={{ width: `${total ? Math.round((gatedOutN / total) * 100) : 0}%` }} /></em></span>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button className="btn" onClick={() => setEditingVins((v) => !v)}
                title="แก้ไขรายชื่อรถในกลุ่ม — กดแล้วจะมีปุ่ม − แดงหน้าทุกแถว สำหรับเอารถออกจาก Grouping"
                style={editingVins ? { background: '#dc2626', color: '#fff', borderColor: 'transparent' } : undefined}>
                {editingVins ? <><X size={15} /> เสร็จสิ้น</> : <><Pencil size={15} /> แก้ไขรายชื่อรถ</>}
              </button>
              {fromQueue ? (
                <span className="gdoc-state ok" data-seq-state="created"
                  title="คิวงานของแผนนี้ถูกสร้างไว้แล้ว — จัดการได้ที่รายการคิวด้านล่าง">
                  <CheckCircle2 size={15} /> {sdSheet ? 'สร้างคิว Self drive แล้ว' : 'สร้างคิวงานแล้ว'}
                </span>
              ) : fileSelfDrive ? (
                <button className="btn" onClick={doCreateSelfDrive} data-seq-state={sdJoin ? 'sd-join' : 'sd-new'} data-sd-create
                  title={sdJoin ? `ต่อเข้าคิว Self drive เดิม "${sdJoin.name}" ไม่สร้างคิวใหม่` : 'สร้างคิว Self drive — คนขับสแกนรถแล้วเริ่มขับได้เลย ไม่ต้องเข้าล้าง / เข้าเลน'}
                  style={{ background: '#7c3aed', color: '#fff', borderColor: 'transparent' }}>
                  <ListChecks size={15} /> {sdJoin ? 'Update Self drive' : 'Create Self drive'}
                </button>
              ) : (
                <button className="btn" onClick={doCreateSequence} data-seq-state={joinRun ? 'join' : 'new'}
                  title={joinRun ? `ต่อเข้าคิวงานเดิม "${joinRun.name}" (ออกไปแล้ว ${sentOf(joinRun)} คัน) ไม่สร้างคิวใหม่${joinRuns.length > 1 ? ` · รวม ${joinRuns.length} คิวของแผนนี้เป็นคิวเดียว` : ''}` : undefined}
                  style={{ background: '#16a34a', color: '#fff', borderColor: 'transparent' }}>
                  <ListChecks size={15} /> {joinRun ? 'Update Sequence' : 'Create Sequence'}
                </button>
              )}
            </div>
          </div>

          {/* every print and export of this plan, grouped by what it makes. DN / IR print the ticked
              cars (a row, a grouping, or everything) — nothing ticked prints the whole sheet. */}
          <div className="gdoc-bar" ref={barRef} data-grouping-bar>
            <div className="gdoc-grp">
              <span className="gdoc-lbl">พิมพ์</span>
              <div className="seg">
                <button onClick={() => printGrouping(sheetRows, sheetMeta)} title="พิมพ์ใบ Grouping to Dealer ทั้งใบ">
                  <Printer size={14} /> ใบ Grouping
                </button>
                <button onClick={() => printFindCar(sheetRows, sheetMeta)} title="พิมพ์ใบหารถ เรียงตามตำแหน่งในลาน">
                  <MapPin size={14} /> ใบหารถ
                </button>
                <button className="seg-go" data-print="dn" onClick={() => printDoc('dn')} disabled={!printTrackRows.length}
                  title="พิมพ์ใบส่งมอบรถ (Delivery Note) — 1 ใบ ต่อ 1 Grouping · พิมพ์เฉพาะคันที่ติ๊ก (ไม่ติ๊ก = ทั้งใบ)">
                  <FileText size={14} /> DN <span className="seg-n">{printCount}</span>
                </button>
                <button onClick={() => printDoc('ir')} disabled={!printTrackRows.length}
                  title="พิมพ์ใบตรวจรถ (Inspector Report) เต็มฟอร์ม — 1 หน้า ต่อ 1 คัน ลงกระดาษเปล่า · พิมพ์เฉพาะคันที่ติ๊ก (ไม่ติ๊ก = ทั้งใบ)">
                  <FileText size={14} /> IR <span className="seg-n">{printCount}</span>
                </button>
                <button className="seg-go" data-print="irp" onClick={() => printDoc('irp')} disabled={!printTrackRows.length}
                  title="พิมพ์เฉพาะข้อมูลลงบนกระดาษฟอร์ม IR ที่พิมพ์ไว้ล่วงหน้า (ตรงตำแหน่ง AMS 100%) · พิมพ์เฉพาะคันที่ติ๊ก (ไม่ติ๊ก = ทั้งใบ)">
                  <FileText size={14} /> กระดาษ IR <span className="seg-n">{printCount}</span>
                </button>
              </div>
            </div>
            <div className="gdoc-grp">
              <span className="gdoc-lbl">Excel</span>
              <div className="seg">
                <button onClick={() => doExport(() => exportGroupingXlsx(sheetRows, sheetMeta))} title="ดาวน์โหลดใบ Grouping เป็นไฟล์ Excel (.xlsx)">
                  <FileSpreadsheet size={14} style={{ color: '#16a34a' }} /> ใบ Grouping
                </button>
                <button onClick={() => doExport(() => exportFindCarXlsx(sheetRows, sheetMeta))} title="ดาวน์โหลดใบหารถเป็นไฟล์ Excel (.xlsx) เรียงตามตำแหน่งในลาน">
                  <FileSpreadsheet size={14} style={{ color: '#16a34a' }} /> ใบหารถ
                </button>
              </div>
            </div>
            <div className="gdoc-grp">
              <span className="gdoc-lbl">ประวัติ</span>
              <div className="seg">
                <button onClick={() => setHistoryOpen(true)} data-upload-history title="ใครอัปโหลดไฟล์ Excel Grouping ชื่ออะไร เมื่อไหร่">
                  <History size={14} /> ประวัติอัปโหลด
                </button>
              </div>
            </div>
            <div className="ml-auto flex items-center gap-2">
              {laneCheck.dups.length > 0 && (
                <button className="gdoc-warn" onClick={jumpToLaneDup} data-lane-dup-alert={laneCheck.dups.length}
                  title={`Lane load ซ้ำ — กดเพื่อไปที่ช่องที่ซ้ำ\n${laneCheck.dups.map((d) => `${d.lane} · ${d.groups.join(', ')}`).join('\n')}`}>
                  <AlertTriangle size={14} /> Lane load ซ้ำ {laneCheck.dups.slice(0, 3).map((d) => d.lane).join(', ')}
                  {laneCheck.dups.length > 3 ? ` +${laneCheck.dups.length - 3}` : ''}
                </button>
              )}
              {selVins.size > 0 && (
                <span className="badge" style={{ background: 'var(--brand-soft)', color: 'var(--brand)', padding: '4px 6px 4px 10px' }}>
                  เลือก {selVins.size} คัน
                  <button className="gdoc-x" title="ล้างที่เลือก" onClick={() => setSelVins(new Set())}><X size={12} /></button>
                </span>
              )}
              {hasLaneEdits && (
                <button className="btn btn-primary" onClick={saveLaneLoads}><Save size={15} /> บันทึก Lane load</button>
              )}
            </div>
          </div>

          {/* gstage: the sheet as a white 28px card on the light band (prints unchanged) */}
          <div className="overflow-x-auto gstage">
            <table className="gtable" ref={tableRef}>
              <thead>
                <tr>
                  <th className="c" style={{ width: 36 }} title="ติ๊กทั้งหมด / ล้างทั้งหมด — คันที่ติ๊กคือคันที่ปุ่ม DN / IR จะพิมพ์">
                    <input type="checkbox" checked={allSelected} onChange={toggleAll} aria-label="เลือกทั้งหมด" />
                  </th>
                  {editingVins && <th className="c" title="กด − เพื่อเอารถออกจาก Grouping">เอาออก</th>}
                  <th className="c">No</th>
                  <th>VIN</th>
                  <th>Model</th>
                  <th>Color</th>
                  <th>Delivery Location</th>
                  <th>Grouping No.</th>
                  <th className="c">Grouping (Unit)</th>
                  <th className="c">Location</th>
                  <th className="c">Lane load</th>
                  <th className="c">วันที่ในการเข้ารับ</th>
                  <th>หมายเหตุ</th>
                  <th className="c" style={{ width: 84 }}>Trailer<br />Name</th>
                  <th className="c">พิมพ์แล้ว</th>
                  <th>Gate out</th>
                </tr>
              </thead>
              <tbody>
                {renderRows.map(({ r, n, first, span, alt }) => {
                  const on = selVins.has(r.vin)
                  // a car already scanned out at the gate: the whole row grey, with when and by whom
                  const out = gateOutOf(r.vin)
                  const cls = [alt ? 'alt' : '', first && n > 1 ? 'gstart' : '', on ? 'sel' : '', out ? 'gout' : ''].filter(Boolean).join(' ') || undefined
                  // the group's shared cells turn grey only once every car of the group is out
                  const spanCls = first && (sheetRows ?? []).filter((x) => x.grouping === r.grouping).every((x) => gateOutOf(x.vin))
                    ? 'c span gout-all' : 'c span'
                  return (
                    <tr key={r.vin} className={cls} data-gate-out={out ? '1' : undefined}>
                      <td className="c">
                        <input type="checkbox" checked={on} onChange={() => toggleVin(r.vin)} aria-label={`เลือก ${r.vin}`} />
                      </td>
                      {editingVins && (
                        <td className="c">
                          <button onClick={() => removeFromGroup(r)} title={`เอา ${r.vin} ออกจาก Grouping ${r.grouping}`} className="gdoc-rm">−</button>
                        </td>
                      )}
                      <td className="c tabular" style={{ color: 'var(--muted)' }}>{n}</td>
                      <td className="vin whitespace-nowrap font-semibold">{r.vin}</td>
                      <td className="whitespace-nowrap">{r.model}</td>
                      <td className="whitespace-nowrap">{r.color}</td>
                      <td className="clip" style={{ maxWidth: 260 }} title={r.deliveryLocation}>{r.deliveryLocation}</td>
                      <td className="tabular whitespace-nowrap">{r.grouping}</td>
                      {first && (
                        <td rowSpan={span} className={spanCls}>
                          <label className="inline-flex flex-col items-center gap-1" style={{ cursor: 'pointer' }}
                            title="ติ๊กทั้ง Grouping นี้เพื่อพิมพ์ DN / IR เฉพาะกลุ่ม">
                            <b className="tabular text-[13px]">{span}</b>
                            <input type="checkbox" data-group-check={r.grouping}
                              checked={(sheetRows ?? []).filter((x) => x.grouping === r.grouping).every((x) => selVins.has(x.vin))}
                              onChange={() => toggleGroup(r.grouping)} aria-label={`เลือกทั้งกลุ่ม ${r.grouping}`} />
                          </label>
                        </td>
                      )}
                      <td className="c whitespace-nowrap">
                        {r.yardLocation ? <span className="gloc">{r.yardLocation}</span> : <span className="gmiss">ไม่พบ</span>}
                      </td>
                      {first && sdSheet && (
                        <td rowSpan={span} className={`${spanCls} c`} data-sd-lane>
                          <span className="text-[11.5px] font-bold whitespace-nowrap" style={{ color: '#7c3aed' }}>ขับไปเอง</span>
                        </td>
                      )}
                      {first && !sdSheet && (() => {
                        const note = laneNote(r.grouping)
                        const shared = laneCheck.sharedWith(r.grouping)
                        const st = laneCheck.stamp.get(r.grouping)
                        // lanes typed before who / when was kept carry no name — say nothing rather than guess
                        const tip = [note, st ? `แก้ Lane load โดย ${st.by} · ${clock(st.at)}` : ''].filter(Boolean).join('\n') || undefined
                        return (
                          <td rowSpan={span} className={spanCls}>
                            <input
                              value={r.laneLoad}
                              onChange={(e) => setLaneEdits((p) => ({ ...p, [r.grouping]: e.target.value.toUpperCase() }))}
                              onBlur={() => onLaneBlur(r.grouping)}
                              title={tip} aria-label={`Lane load ${r.grouping}`}
                              data-lane={r.grouping} data-lane-warn={note ? '1' : undefined} data-lane-by={st?.by}
                              data-lane-dup={shared.length ? '1' : undefined}
                              className={`glane tabular${note ? ' warn' : ''}`}
                            />
                            {shared.length > 0 && (
                              <div className="glane-note" title={`Lane load ${laneCheck.laneOf.get(r.grouping)} ใช้ซ้ำกับกลุ่ม ${shared.join(', ')}`}>
                                ซ้ำกับกลุ่ม{shared.map((g) => <div key={g} className="tabular">{g}</div>)}
                              </div>
                            )}
                          </td>
                        )
                      })()}
                      {first && (
                        <td rowSpan={span} className={`${spanCls} tabular whitespace-nowrap`}>{r.receiveDate || sheetMeta.date}</td>
                      )}
                      <td className="whitespace-nowrap" style={{ minWidth: 70 }}>{r.remark}</td>
                      {/* 18/12: the truck that takes the group — one per group, like the file's merged cell */}
                      {first && (
                        <td rowSpan={span} className={`${spanCls} c text-[11px] leading-tight`} style={{ width: 84, maxWidth: 84 }} data-trailer>{(sheetRows ?? []).find((x) => x.grouping === r.grouping && x.trailerName)?.trailerName ?? ''}</td>
                      )}
                      {(() => {
                        // ✓ once this car's DN / IR has been printed for THIS grouping
                        const cells = printedCells(r.vin)
                        const dn = printedAt(cells, 'dn', r.grouping), ir = printedAt(cells, 'ir', r.grouping)
                        const done = [dn != null ? 'DN' : '', ir != null ? 'IR' : ''].filter(Boolean)
                        const tip = [dn != null ? `DN ${dn}` : '', ir != null ? `IR ${ir}` : ''].filter(Boolean).join(' · ')
                        return (
                          <td className="c whitespace-nowrap" data-printed={done.join(',')}
                            title={tip ? `พิมพ์แล้ว: ${tip}` : 'ยังไม่ได้พิมพ์ DN / IR'}>
                            <span className="inline-flex gap-1">
                              {done.map((d) => <span key={d} className="gdone"><Check size={11} strokeWidth={3.2} /> {d}</span>)}
                            </span>
                          </td>
                        )
                      })()}
                      <td className="whitespace-nowrap" data-gate-out-at={out ? out.at : undefined}>
                        {out && (
                          <div className="gout-cell">
                            <span className="gout-chip">
                              <span className="gout-ico"><LogOut size={11} strokeWidth={2.6} /></span>
                              <span className="gout-time tabular">{out.at ? clock(out.at) : 'ออกแล้ว'}</span>
                            </span>
                            {out.by && <span className="gout-by"><UserIcon size={10.5} strokeWidth={2.4} />{out.by}</span>}
                          </div>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={editingVins ? 8 : 7}>รวม</td>
                  <td className="c tabular">{sheetMeta.totalUnits} คัน</td>
                  <td colSpan={7} style={{ fontWeight: 600 }}>{sheetMeta.groupCount} กลุ่ม</td>
                </tr>
              </tfoot>
            </table>
          </div>
          {fromQueue && (
            <div className="px-5 py-2.5 text-[11.5px] border-t hairline" style={{ color: 'var(--muted)' }}>
              แก้ Lane load ในตารางแล้วกด <b style={{ color: 'var(--brand)' }}>บันทึก Lane load</b> หน้างานจะเห็น lane ใหม่ทันที
            </div>
          )}
        </section>
      )}

      {/* delivery runs already created — persists across visits (the imported
          table above is session-only, but the QUEUES live in the store/cloud),
          with add / remove VIN and cancel-run controls. Clicking a run loads
          ITS grouping into the sheet above (prints/exports follow). */}
      {historyOpen && currentSite && <UploadHistory site={currentSite} siteName={siteName} day={dayFilter} onClose={() => setHistoryOpen(false)} />}

      <SeqQueueManager viewingId={usingQueue ? queueSheet!.id : null} dayFilter={dayFilter}
        onView={(id) => { setViewQueueId(id); window.scrollTo({ top: 0, behavior: 'smooth' }) }} />
    </div>
  )
}

/** "02/11/2026 14:35" */
const fmtUploadAt = (ms: number): string => {
  const d = new Date(ms), p2 = (n: number) => String(n).padStart(2, '0')
  return `${p2(d.getDate())}/${p2(d.getMonth() + 1)}/${d.getFullYear()} ${p2(d.getHours())}:${p2(d.getMinutes())}`
}

/** The plan day an upload belongs to — the file's own "Date 4 November 2026", else the day it was
 *  uploaded. The SAME rule puts a delivery run on the calendar (queueDay), so the history of a day
 *  and the runs of that day are always the same files. */
const uploadDay = (u: GroupingUpload): string => seqPlanDay(u.title, u.at)

/** ประวัติอัปโหลดไฟล์ Excel Grouping ของยาร์ดนี้: วันที่เวลา · ผู้อัปโหลด · ชื่อไฟล์ · ชีต · จำนวน
 *  เฉพาะวันที่เลือกในปฏิทินด้านบน ("แสดงทุกวัน" = ทุกวัน) */
function UploadHistory({ site, siteName, day, onClose }: { site: string; siteName: string; day: string | 'all'; onClose: () => void }) {
  // this device's uploads show at once; the yard's full list from the cloud fills in when it arrives
  const [all, setAll] = useState<GroupingUpload[]>(() => localGroupingUploads(site))
  const [loading, setLoading] = useState(true)
  useEffect(() => {
    let live = true
    loadGroupingUploads(site).then((l) => { if (live) setAll(l) }).catch(() => {}).finally(() => { if (live) setLoading(false) })
    return () => { live = false }
  }, [site])
  const list = useMemo(() => (day === 'all' ? all : all.filter((u) => uploadDay(u) === day)), [all, day])
  const otherDays = all.length - list.length
  const dayLabel = day === 'all' ? 'ทุกวัน' : day.split('-').reverse().join('/')
  return (
    <Modal open onClose={onClose} wide title={<span className="flex items-center gap-2"><History size={18} /> ประวัติอัปโหลด Excel Grouping{siteName ? ` · ${siteName}` : ''} · {dayLabel}</span>}>
      <div data-upload-history-list data-upload-history-day={day}>
        {loading && (
          <div className="pb-2 text-[12px]" style={{ color: 'var(--muted)' }}><Loader2 size={13} className="inline animate-spin mr-1.5" /> กำลังโหลดประวัติจากระบบ…</div>
        )}
        {list.length === 0 ? (
          !loading && <div className="py-8 text-center text-[13px]" style={{ color: 'var(--faint)' }}>
            {day === 'all' ? 'ยังไม่มีประวัติอัปโหลดของยาร์ดนี้' : `ยังไม่มีประวัติอัปโหลดของวันที่ ${dayLabel}`}
          </div>
        ) : (
          <div className="overflow-auto" style={{ maxHeight: '60vh' }}>
            <table className="w-full text-[12.5px]">
              <thead>
                <tr style={{ color: 'var(--muted)' }} className="text-left">
                  <th className="py-2 pr-3 font-semibold whitespace-nowrap">วันที่ เวลา</th>
                  <th className="py-2 pr-3 font-semibold">ผู้อัปโหลด</th>
                  <th className="py-2 pr-3 font-semibold">ชื่อไฟล์</th>
                  <th className="py-2 pr-3 font-semibold">ชีต</th>
                  <th className="py-2 pr-3 font-semibold text-right whitespace-nowrap">คัน · กลุ่ม</th>
                  <th className="py-2 font-semibold whitespace-nowrap">Lane load ที่แก้ไว้</th>
                </tr>
              </thead>
              <tbody>
                {list.map((u) => (
                  <tr key={`${u.at}|${u.file}`} className="border-t hairline" data-upload-row>
                    <td className="py-2 pr-3 tabular whitespace-nowrap">{fmtUploadAt(u.at)}</td>
                    <td className="py-2 pr-3 font-semibold">{u.by || '—'}</td>
                    <td className="py-2 pr-3" style={{ wordBreak: 'break-word' }} title={u.title || undefined}>{u.file}</td>
                    <td className="py-2 pr-3 whitespace-nowrap" style={{ color: 'var(--muted)' }}>{u.sheet}</td>
                    <td className="py-2 pr-3 text-right tabular whitespace-nowrap">{u.units} · {u.groups}</td>
                    <td className="py-2 tabular whitespace-nowrap" style={{ color: u.keptLanes ? 'var(--brand)' : 'var(--faint)' }}>{u.keptLanes ? `ใช้ของเดิม ${u.keptLanes} กลุ่ม` : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {day !== 'all' && otherDays > 0 && (
          <div className="pt-2 text-[11.5px]" style={{ color: 'var(--faint)' }} data-upload-history-others={otherDays}>
            อีก {otherDays} รายการเป็นของวันอื่น · เลือกวันในปฏิทินด้านบน หรือ "แสดงทุกวัน" เพื่อดู
          </div>
        )}
      </div>
    </Modal>
  )
}

/** Calendar button (top-right): days that have delivery runs show RED; picking
 *  one shows only that day's runs below, so the list never grows unbounded. */
export function DayPicker({ days, value, onChange, allText, hint }: {
  days: Map<string, number>
  value: string | 'all'
  onChange: (v: string | 'all') => void
  /** What 'all' means here. The Report page uses a SECOND picker as the start
   *  of a date range, where "no value" means "just the one day", not "every
   *  day" — so the button and its clear option have to say that instead. */
  allText?: string
  hint?: string
}) {
  const [open, setOpen] = useState(false)
  const base = value !== 'all' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00`) : new Date()
  const [ym, setYm] = useState({ y: base.getFullYear(), m: base.getMonth() })
  const first = new Date(ym.y, ym.m, 1)
  const nDays = new Date(ym.y, ym.m + 1, 0).getDate()
  const startDow = first.getDay() // 0 = Sunday
  const todayKey = dayKeyOf(new Date())
  const label = value === 'all' ? (allText ?? 'ทุกวัน') : value.split('-').reverse().join('/')
  const cells: (number | null)[] = [...Array(startDow).fill(null), ...Array.from({ length: nDays }, (_, i) => i + 1)]
  return (
    <div className="relative">
      <button className="btn" onClick={() => setOpen((v) => !v)}
        title={hint ?? 'เลือกวันที่ — วันที่มีคิวงานส่งมอบเป็นสีแดง รายการคิวด้านล่างแสดงเฉพาะวันที่เลือก'}>
        <CalendarDays size={15} /> {label}
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-[70]" onClick={() => setOpen(false)} />
          <div className="absolute right-0 mt-1.5 z-[71] panel-solid p-3 fade-up" style={{ width: 252, boxShadow: '0 12px 32px rgba(0,0,0,0.18)' }}>
            <div className="flex items-center justify-between mb-2">
              <button className="btn p-1" onClick={() => setYm(({ y, m }) => (m === 0 ? { y: y - 1, m: 11 } : { y, m: m - 1 }))}><ChevronLeft size={14} /></button>
              <div className="text-[12.5px] font-bold">{MONTHS[ym.m]} {ym.y}</div>
              <button className="btn p-1" onClick={() => setYm(({ y, m }) => (m === 11 ? { y: y + 1, m: 0 } : { y, m: m + 1 }))}><ChevronRight size={14} /></button>
            </div>
            <div className="grid grid-cols-7 gap-1 text-center text-[10.5px] font-bold mb-1" style={{ color: 'var(--muted)' }}>
              {['อา', 'จ', 'อ', 'พ', 'พฤ', 'ศ', 'ส'].map((d) => <div key={d}>{d}</div>)}
            </div>
            <div className="grid grid-cols-7 gap-1">
              {cells.map((d, i) => {
                if (d === null) return <div key={`b${i}`} />
                const key = `${ym.y}-${String(ym.m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`
                const has = days.has(key)
                const sel = value === key
                return (
                  <button key={key} onClick={() => { onChange(key); setOpen(false) }}
                    title={has ? `${days.get(key)} คิวงาน` : undefined}
                    className="tabular rounded-lg text-[12px] transition"
                    style={{
                      height: 30,
                      background: has ? '#dc2626' : 'transparent',
                      color: has ? '#fff' : 'var(--text)',
                      fontWeight: has || sel ? 700 : 400,
                      outline: sel ? '2px solid var(--brand)' : key === todayKey ? '1.5px dashed var(--line-strong)' : 'none',
                      outlineOffset: 1,
                    }}>
                    {d}
                  </button>
                )
              })}
            </div>
            <button className="btn w-full mt-2 py-1.5 text-[12px]"
              style={value === 'all' ? { background: 'var(--brand)', color: '#fff', borderColor: 'transparent' } : undefined}
              onClick={() => { onChange('all'); setOpen(false) }}>
              {allText ?? `แสดงทุกวัน (${[...days.values()].reduce((a, b) => a + b, 0)} คิว)`}
            </button>
          </div>
        </>
      )}
    </div>
  )
}

/** Manage the site's Grouping-to-Dealer runs: expand to the car list, remove a
 *  car (also clears its Grouping cell so the run reconciler agrees), add VINs,
 *  or cancel the whole run. Clicking a run also shows it in the sheet above
 *  (onView), so DN / IR / Excel work off any past plan. */
function SeqQueueManager({ viewingId, dayFilter, onView }: {
  viewingId: string | null
  dayFilter: string | 'all'
  onView: (id: string) => void
}) {
  const currentSite = useYard((s) => s.currentSite)
  const toast = useYard((s) => s.toast)
  const units = useUnits()
  const trackingRows = useTrackingRows()
  const updateCell = useTracking((s) => s.updateCell)
  const queues = useOps((s) => s.queues)
  const { addVins, removeVin, removeQueue } = useOps()
  const [openId, setOpenId] = useState<string | null>(null)
  // edit mode per card (pencil): cancel-run and add/remove-VIN controls only
  // show here — no more accidental ยกเลิกคิว taps from the list
  const [editId, setEditId] = useState<string | null>(null)
  const [addText, setAddText] = useState('')

  const allSeq = useMemo(
    () => queues.filter((q) => isGroupingRun(q) && (!currentSite || !q.site || q.site === currentSite)),
    [queues, currentSite],
  )
  // the calendar picks the day; the list shows only that day's runs
  const seqQueues = useMemo(
    () => (dayFilter === 'all' ? allSeq : allSeq.filter((q) => queueDay(q) === dayFilter)),
    [allSeq, dayFilter],
  )
  const rowByVin = useMemo(() => new Map(trackingRows.map((r) => [r.vin, r])), [trackingRows])
  const unitByVin = useMemo(() => new Map(units.map((u) => [u.vin, u])), [units])
  if (!allSeq.length) return null

  const doRemove = (qid: string, vin: string) => {
    if (!window.confirm(`เอา ${vin.slice(-8)} ออกจากคิวงานนี้?`)) return
    removeVin(qid, vin)
    // clearing the cell records the removal in the row's history, so the run
    // reconciler (which re-adds cars carrying the run's codes) agrees with it
    if (rowByVin.has(vin)) updateCell(vin, 'Grouping  Number', '')
    toast('ok', `เอา ${vin.slice(-8)} ออกจากคิวแล้ว`)
  }
  const doAdd = (qid: string) => {
    const vins = addText.toUpperCase().match(/[A-Z0-9]{11,20}/g) ?? []
    if (!vins.length) { toast('err', 'พิมพ์/วางเลขวินก่อน (เต็มตัวอย่างน้อย 11 หลัก)'); return }
    const { added, dup } = addVins(qid, vins)
    setAddText('')
    toast(added ? 'ok' : 'err', `เพิ่ม ${added} คัน${dup ? ` · ซ้ำ ${dup}` : ''}`)
  }

  return (
    <div className="mt-5 space-y-2.5">
      <div className="text-[11px] font-bold uppercase tracking-wider flex items-center gap-2" style={{ color: 'var(--muted)' }}>
        คิวงานส่งมอบ (Grouping to Dealer)
        {dayFilter !== 'all' && (
          <span className="badge" style={{ background: 'rgba(220,38,38,0.1)', color: '#dc2626', textTransform: 'none' }}>
            <CalendarDays size={11} /> {dayFilter.split('-').reverse().join('/')}
          </span>
        )}
      </div>
      {!seqQueues.length && (
        <div className="panel p-5 text-center text-[12.5px]" style={{ color: 'var(--faint)' }}>
          ไม่มีคิวงานส่งมอบในวันที่เลือก — กดปุ่มปฏิทินด้านบนเพื่อเลือกวันอื่น (วันสีแดง = มีคิวงาน)
        </div>
      )}
      {seqQueues.map((q) => {
        const total = q.items.length
        const done = q.items.filter((i) => i.done || i.gatedOut).length
        const isOpen = openId === q.id
        const viewing = viewingId === q.id
        return (
          <div key={q.id} className="panel overflow-hidden"
            style={viewing ? { border: '1.5px solid var(--brand)', boxShadow: '0 0 0 3px var(--brand-soft,#eef4ff)' } : undefined}>
            <div className="w-full px-4 py-3 flex items-center gap-3">
              {/* click = show THIS run's grouping in the sheet above + expand */}
              <button className="flex items-center gap-3 flex-1 min-w-0 text-left"
                onClick={() => { onView(q.id); setOpenId(isOpen ? null : q.id) }}>
                <div className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0" style={{ background: 'var(--brand-soft,#eef4ff)', color: 'var(--brand)' }}>
                  <ListChecks size={17} />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="font-bold text-[13px] clip">
                    {isSelfDrivePlanRun(q) && <span className="badge mr-1.5" data-sd-run style={{ background: 'rgba(124,58,237,0.12)', color: '#7c3aed', textTransform: 'none' }}>Self drive</span>}
                    {q.name}
                  </div>
                  <div className="text-[11.5px] mt-0.5" style={{ color: 'var(--muted)' }}>
                    <b style={{ color: 'var(--text)' }}>{done}/{total}</b> คัน · เหลือ <b style={{ color: '#d97706' }}>{total - done}</b>
                    {viewing && <b className="ml-1.5" style={{ color: 'var(--brand)' }}>· กำลังแสดงในใบด้านบน</b>}
                  </div>
                  <div className="mt-1.5 h-1 rounded-full overflow-hidden" style={{ background: 'var(--chip)', maxWidth: 280 }} aria-hidden>
                    <div className="h-full rounded-full" style={{ width: `${total ? (done / total) * 100 : 0}%`, background: done === total ? 'var(--st-yard)' : 'var(--brand)' }} />
                  </div>
                </div>
              </button>
              {/* pencil = enter edit mode; cancel-run only lives INSIDE it, so a
                  stray tap on the list can never kill a whole run */}
              {editId === q.id && (
                <button className="btn py-1.5 text-[12px]" style={{ color: '#dc2626', background: 'rgba(220,38,38,0.08)' }}
                  onClick={() => { if (window.confirm(`ยกเลิกคิวงาน "${q.name}" ทั้งใบ?`)) { removeQueue(q.id); setEditId(null); toast('ok', 'ยกเลิกคิวงานแล้ว') } }}>
                  ยกเลิกคิว
                </button>
              )}
              <button className="btn p-2" title={editId === q.id ? 'ปิดโหมดแก้ไข' : 'แก้ไขคิว (เพิ่ม/ลบเลขวิน · ยกเลิกคิว)'}
                style={editId === q.id ? { background: 'var(--brand)', color: '#fff', borderColor: 'transparent' } : { color: 'var(--muted)' }}
                onClick={() => { const on = editId === q.id; setEditId(on ? null : q.id); if (!on) setOpenId(q.id) }}>
                <Pencil size={14} />
              </button>
            </div>
            {isOpen && (
              <div className="border-t hairline">
                {/* add VINs — edit mode only */}
                {editId === q.id && (
                  <div className="px-4 py-2.5 flex items-center gap-2 border-b hairline" style={{ background: 'var(--chip)' }}>
                    <input className="input flex-1 text-[12.5px] vin" placeholder="วาง/พิมพ์เลขวินที่จะเพิ่ม (หลายคันคั่นด้วยเว้นวรรค)…"
                      value={addText} onChange={(e) => setAddText(e.target.value)}
                      onKeyDown={(e) => e.key === 'Enter' && doAdd(q.id)} />
                    <button className="btn btn-primary py-1.5 text-[12.5px]" onClick={() => doAdd(q.id)}>+ เพิ่ม</button>
                  </div>
                )}
                <div className="divide-y" style={{ borderColor: 'var(--line)' }}>
                  {q.items.map((i) => {
                    const r = rowByVin.get(i.vin)
                    const gone = i.done || i.gatedOut
                    return (
                      <div key={i.vin} className="px-4 py-2 flex items-center gap-3" style={gone ? { opacity: 0.55 } : undefined}>
                        <div className="min-w-0 flex-1">
                          <div className="vin text-[12.5px] font-bold clip">{i.vin}</div>
                          <div className="text-[11px] mt-0.5 flex flex-wrap gap-x-2" style={{ color: 'var(--muted)' }}>
                            <span>{r?.cells['Model'] || r?.cells['Model name'] || '—'}</span>
                            <span>· {r?.cells['Color'] || '—'}</span>
                            {i.group && <span>· {i.group}</span>}
                          </div>
                        </div>
                        <div className="tabular text-[12px] font-bold shrink-0">
                          {yardLocCode(unitByVin.get(i.vin)) || r?.cells[LAST_LOCATION_KEY] || '—'}
                        </div>
                        {gone
                          ? <span className="badge shrink-0" style={{ background: 'rgba(22,163,74,0.12)', color: '#16a34a', fontSize: 10.5 }}>ออกแล้ว</span>
                          : editId === q.id ? (
                            <button className="btn p-1.5 shrink-0" title="เอาออกจากคิว"
                              style={{ color: '#dc2626', background: 'rgba(220,38,38,0.08)' }}
                              onClick={() => doRemove(q.id, i.vin)}>
                              <X size={13} />
                            </button>
                          ) : null}
                      </div>
                    )
                  })}
                </div>
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
