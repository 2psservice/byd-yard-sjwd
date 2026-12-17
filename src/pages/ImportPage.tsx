import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import {
  UploadCloud, FileSpreadsheet, Download, Sparkles, Trash2, CheckCircle2, Table2,
  Loader2, Database, MapPin, Car, CalendarDays, Hourglass, ClipboardCheck, AlertTriangle, Package, Truck,
} from 'lucide-react'
import { useYard } from '../store/useYard'
import { useTracking } from '../store/useTracking'
import { useOps } from '../store/useOps'
import { downloadTemplate, downloadVinListTemplate } from '../lib/excel'
import { parseTrackingWorkbook, parseImportWorkbook, isScanLocationEntry, type ParseResult } from '../lib/excelTracking'
import { parseLane, parseLaneWorkbook, type LaneParseResult, type LaneRow } from '../lib/laneImport'
import { coInspectionAccepts, rowInSite, siteForRow, siteWorksWith } from '../lib/siteScope'
import { roundHistory } from '../lib/tripHistory'
import { deriveCarStatus, hasLeftGate } from '../lib/carStatus'
import { pos, blockKeyOfTag, blockTag, resolveBlockByName } from '../lib/format'
import { yardLocFull } from '../lib/groupingImport'
import { parseAccessoryWorkbook, resolveAccessoryItem, STOCK_TAB_LABEL, type AccessoryParseResult } from '../lib/accessoryImport'
import { parseShuttleWorkbook, type ShuttleParseResult } from '../lib/shuttleImport'
import { fetchTrackingRowsByVins, fetchUnitsByVins, isConfigured, getCarsMode } from '../lib/db'
import { MasterDefectAdmin } from '../components/MasterDefectAdmin'
import { coFileFrom, useCoFile } from '../store/useCoFile'
import type { Block, Unit } from '../types'
import { PageHead, cx } from '../components/ui'

/** group key for a row's date — Pre Gate-in files date by "Gate In Date",
 *  transfer files by "moving date" (empty → "(ไม่ระบุ)") */
const dateKey = (cells: Record<string, string>) => (cells['Gate In Date'] || cells['moving date'] || '').trim() || '(ไม่ระบุ)'

/** The sheet's free-text "Remark" saying where the cars came from ("Move From
 *  Main yard", "Move From เมืองทอง"). One upload carrying two different remarks
 *  is two different jobs at the gate, so each becomes its OWN Gate-in queue,
 *  named by its remark; rows with a blank remark keep the plain queue name. */
const remarkText = (cells: Record<string, string>) => {
  const v = (cells['Remark'] || cells['remark'] || cells['หมายเหตุ'] || '').replace(/\s+/g, ' ').trim()
  return v === '-' ? '' : v
}
/** Grouping key for remarkText. The sheets spell the same remark several ways
 *  ("Move From RY" / "Move From  RY" / "Move From Main yard" / "Move From  Main
 *  Yard"), and those are one job — not four queues. */
const remarkKey = (cells: Record<string, string>) => remarkText(cells).toLowerCase()

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 }
/** Parse a moving-date label to a sortable YYYYMMDD number (unknown → -Infinity → bottom). */
function dateSortVal(s: string): number {
  if (!s || s === '(ไม่ระบุ)') return -Infinity
  const yr = (y: number) => (y < 100 ? 2000 + y : y)
  let m = s.match(/^(\d{1,2})[-\s/]([A-Za-z]{3,})[-\s/](\d{2,4})$/) // 10-Dec-25
  if (m) { const mon = MONTHS[m[2].slice(0, 3).toLowerCase()]; if (mon) return yr(+m[3]) * 10000 + mon * 100 + +m[1] }
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/) // 12/10/25 (M/D/Y)
  if (m) return yr(+m[3]) * 10000 + +m[1] * 100 + +m[2]
  m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/) // 2025-12-10
  if (m) return +m[1] * 10000 + +m[2] * 100 + +m[3]
  return -Infinity
}

/**
 * Slot plan: the lane digits are the block's COLUMN (ช่องด้านบน, e.g. N-O15 →
 * block OO column 15); cars stack down that column's rows 1..8 in file order,
 * skipping cells already occupied by cars NOT in this file (a re-placed car
 * frees its old cell).
 *
 * Where the file wants every car parked, given who is standing where already.
 *
 * Pulled out of the render so the CONFIRM step can run it a second time against
 * freshly-pulled cloud positions: the preview may have been computed minutes
 * ago from this browser's copy, and a plan that thinks a square is free when
 * somebody has since parked there lands two cars on one spot.
 */
function buildLocPlan(
  locParsed: { rows: LaneRow[]; noLane: number } | null,
  yardUnits: Record<string, Unit>,
  blocksBySite: Record<string, Block[]>,
  currentSite: string | null,
  laneDepth: number,
) {
  if (!locParsed) return null
  // the file is the source of truth, newest row wins: a VIN repeated in the
  // file (movement history) keeps only its LAST row's lane
  const lastIdx = new Map<string, number>()
  locParsed.rows.forEach((r, i) => lastIdx.set(r.vin, i))
  const dup = locParsed.rows.length - lastIdx.size
  const rows = locParsed.rows.filter((r, i) => lastIdx.get(r.vin) === i)
  const placing = new Set(rows.map((r) => r.vin))
  const occ = new Map<string, Set<number>>() // "block|column" → used rows
  for (const u of Object.values(yardUnits)) {
    if (!u.block || !u.row || !u.slot || u.status === 'DEPARTED' || placing.has(u.vin)) continue
    // only THIS yard's cars occupy this yard's lanes — every yard has blocks
    // named A/O/WCL, so a car parked at NYB2 A|15 was blocking 20Rai's A|15
    if (u.site && currentSite && u.site !== currentSite) continue
    const k = `${blockKeyOfTag(u.block)}|${u.slot}`
    if (!occ.has(k)) occ.set(k, new Set())
    occ.get(k)!.add(u.row)
  }
  // this yard's blocks — the file's lane token resolves to the block it NAMES
  // (name-first, so an internal id can never hijack another block's letter)
  const yardBlocks = blocksBySite[currentSite ?? '_global'] ?? []
  const placements: { vin: string; block: string; row: number; slot: number; modelName?: string; color?: string; gateInAt?: number }[] = []
  const badLane: LaneRow[] = []
  const rowFull: LaneRow[] = []
  for (const r of rows) {
    const lane = parseLane(r.lane)
    if (!lane) { badLane.push(r); continue }
    const hit = resolveBlockByName(lane.block, yardBlocks)
    // the car is tagged with the block's canonical NAME; an undrawn token
    // keeps its collapsed form so it still surfaces in the warnings below
    const block = hit ? blockTag(hit) : blockKeyOfTag(lane.block)
    const k = `${block}|${lane.row}`
    if (!occ.has(k)) occ.set(k, new Set())
    const used = occ.get(k)!
    // how deep this column may stack: the block's own row count, or the global
    // lane depth when the file names a block this yard has not drawn yet
    const depth = hit?.rows ?? laneDepth
    let posn = 0
    for (let i = 1; i <= depth; i++) if (!used.has(i)) { posn = i; break }
    if (!posn) { rowFull.push(r); continue }
    used.add(posn)
    placements.push({ vin: r.vin, block, row: posn, slot: lane.row, modelName: r.modelName, color: r.colorName, gateInAt: r.gateInAt })
  }
  const byBlock = new Map<string, number>()
  for (const p of placements) byBlock.set(p.block, (byBlock.get(p.block) ?? 0) + 1)
  const matched = placements.filter((p) => yardUnits[p.vin]).length
  // blocks referenced by the file but not yet drawn in this yard's plan
  const drawnTags = new Set(yardBlocks.map((b) => blockTag(b)))
  const missingBlocks = [...byBlock.keys()].filter((b) => !drawnTags.has(b)).sort()
  return { placements, badLane, rowFull, dup, matched, byBlock: [...byBlock.entries()].sort(), missingBlocks }
}

export function ImportPage() {
  const [tab, setTab] = useState<'import' | 'master'>('import')
  const { loadSample, clearAll, toast, importDefects, updateLocations, addDamage, importUnits } = useYard()
  const blocksBySite = useYard((s) => s.blocksBySite)
  const sites = useYard((s) => s.sites)
  const currentSite = useYard((s) => s.currentSite)
  const laneDepth = useYard((s) => s.laneDepth)
  const curSiteName = sites.find((s) => s.id === currentSite)?.name ?? '—'
  const yardUnits = useYard((s) => s.units)
  const { commitImport, commitCoInspection, commitPreGateInCandidates, deleteRows, lastImport, loadFromIdb, startNewTrip } = useTracking()
  const existing = useTracking((s) => s.rows)
  const rowCount = Object.keys(existing).length
  // distinct vehicles across BOTH stores (gated-in cars live in tracking + yard units)
  const vehicleCount = useMemo(
    () => new Set([...Object.keys(existing), ...Object.keys(yardUnits)]).size,
    [existing, yardUnits],
  )
  const { createGateInQueue, clearQueues } = useOps()

  // wipe THIS YARD's data only (the old version deleted every yard's rows,
  // units and queues in the whole cloud from one site's button)
  const clearEverything = () => {
    const siteVins = Object.values(existing)
      .filter((r) => rowInSite(r, currentSite, sites))
      .map((r) => r.vin)
    deleteRows(siteVins) // tombstone soft-delete → propagates, no resurrection
    clearAll()           // this yard's units + trailers (+ local trips)
    clearQueues()        // this yard's work queues
    toast('info', `ล้างข้อมูลของยาร์ด ${curSiteName} แล้ว (${siteVins.length.toLocaleString()} คัน)`)
  }

  // load existing rows from IndexedDB so duplicate VINs are detected & skipped
  useEffect(() => { loadFromIdb() }, [loadFromIdb])

  const [parsed, setParsed] = useState<ParseResult | null>(null)
  const [fileName, setFileName] = useState('')
  const [busy, setBusy] = useState(false)
  const [drag, setDrag] = useState(false)
  const [selectedDate, setSelectedDate] = useState('')
  // รถของวันที่เลือกที่เครื่องนี้ไม่รู้จัก ต้องถามคลาวด์ก่อนนับว่า "ใหม่" — เครื่องโหลดแถวเฉพาะยาร์ดตัวเอง
  // (27 ต.ค.: รถ 466 คันที่อยู่ 3D LCB / 3D THUNGKRAT ถูกนับเป็นรถใหม่ที่เครื่อง NYB2 แล้วถูกเขียนทับ)
  const [cloudCheck, setCloudCheck] = useState<{ date: string; state: 'checking' | 'ok' | 'fail' } | null>(null)
  const [cloudRetry, setCloudRetry] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)

  // ── Co Inspection (merge) import ──
  const [coParsed, setCoParsed] = useState<ParseResult | null>(null)
  const [coFileName, setCoFileName] = useState('')
  const [coBusy, setCoBusy] = useState(false)
  const [coSaving, setCoSaving] = useState(false)
  // live % + phase label while the merge writes to cloud — a 10k-defect file
  // takes long enough that a bare spinner reads as "stuck" and gets reloaded
  const [coProg, setCoProg] = useState<{ pct: number; label: string } | null>(null)
  const [coDrag, setCoDrag] = useState(false)
  const coInputRef = useRef<HTMLInputElement>(null)

  // ── Update Location (VinNo + LaneNo → block/row/slot) ──
  const [locParsed, setLocParsed] = useState<LaneParseResult | null>(null)
  const [locFileName, setLocFileName] = useState('')
  const [locBusy, setLocBusy] = useState(false)
  const [locDrag, setLocDrag] = useState(false)
  const locInputRef = useRef<HTMLInputElement>(null)

  const handleLocFile = async (file: File) => {
    setLocBusy(true)
    try {
      const res = await parseLaneWorkbook(file)
      setLocParsed(res); setLocFileName(file.name)
    } catch (e: any) {
      toast('err', e?.message || 'อ่านไฟล์ไม่สำเร็จ — ต้องมีคอลัมน์ VinNo + LaneNo')
    } finally { setLocBusy(false) }
  }

  const locPlan = useMemo(() => buildLocPlan(locParsed, yardUnits, blocksBySite, currentSite, laneDepth),
    [locParsed, yardUnits, blocksBySite, currentSite, laneDepth])

  const confirmLoc = async () => {
    if (!locPlan || !locPlan.placements.length) return
    // Re-read who is standing where before writing. The preview above was built
    // from this browser's copy of the yard, which may be minutes old and misses
    // every car the field has parked since — and this button rewrites thousands
    // of positions at once, so a stale idea of which squares are free is the
    // most expensive one in the app to get wrong. One light read of the site's
    // placements (VIN + spot only) and the plan is rebuilt on top of it.
    setBusy(true)
    try { await useYard.getState().refreshPlacements() } catch { /* offline — plan on what we have */ }
    setBusy(false)
    const plan = buildLocPlan(locParsed, useYard.getState().units, blocksBySite, currentSite, laneDepth) ?? locPlan
    // ── หน้างานชนะ: a car whose latest Location entry came from a FIELD SCAN
    // (driver parking / re-location) keeps the scanned lane — the file was
    // exported earlier and is the less certain source. (Same rule the
    // Relocation screen's position-heal enforces — filtering here just avoids
    // the visible move-then-move-back churn.)
    const trRows = useTracking.getState().rows
    const scanHeld = (vin: string): boolean => {
      const r = trRows[vin]
      if (!r?.history) return false
      // only a scan made in THIS yard's round holds the car (a scan at the previous yard is not ours)
      const last = [...roundHistory(r)].reverse().find((e) => e.field === 'Location')
      return !!last && isScanLocationEntry(last)
    }
    const apply = plan.placements.filter((p) => !scanHeld(p.vin))
    const held = plan.placements.length - apply.length
    // every placement that MOVES a car leaves a Location history line — a
    // silent position rewrite made screens contradict each other (the unit
    // said one spot, ประวัติการย้าย another, and nobody could tell why)
    const by = `${useYard.getState().currentUser} · นำเข้าไฟล์`
    const appendHistory = useTracking.getState().appendHistory
    const now = Date.now()
    const freshUnits = useYard.getState().units
    for (const p of apply) {
      const from = yardLocFull(freshUnits[p.vin])
      const to = yardLocFull({ block: p.block, slot: p.slot, row: p.row })
      if (from !== to) appendHistory(p.vin, { at: now, by, field: 'Location', from, to })
    }
    const n = updateLocations(apply)
    toast('ok', `Update Location · จัดตำแหน่ง ${n.toLocaleString()} คัน` +
      (held ? ` · ยึดตำแหน่งสแกนหน้างาน ${held.toLocaleString()}` : '') +
      (plan.rowFull.length ? ` · ช่องเต็ม ข้าม ${plan.rowFull.length}` : '') +
      (plan.badLane.length ? ` · Lane อ่านไม่ได้ ${plan.badLane.length}` : ''))
    setLocParsed(null); setLocFileName('')
  }

  // ── Update Accessory (Installed / Uninstalled / CBU-Installed → Control
  // Stock Sheet NG) ──
  const [accParsed, setAccParsed] = useState<AccessoryParseResult | null>(null)
  const [accFileName, setAccFileName] = useState('')
  const [accBusy, setAccBusy] = useState(false)
  const [accSaving, setAccSaving] = useState(false)
  const [accDrag, setAccDrag] = useState(false)
  const accInputRef = useRef<HTMLInputElement>(null)

  const handleAccFile = async (file: File) => {
    setAccBusy(true)
    try {
      const res = await parseAccessoryWorkbook(file)
      // this device's units cache loads per-site, page by page — a phone
      // opened minutes ago, or a batch another device just gated in, can be
      // missing here even though the cloud already has it. A per-VIN read
      // (same fallback UpdateDamageView's saveDefects uses) settles that
      // BEFORE the preview below claims a car "ยังไม่มีในยาร์ดนี้" — otherwise
      // every VIN in a freshly-arrived transfer batch read as not-found, and
      // nothing this file said was NG ever got recorded.
      if (isConfigured()) {
        const missing = res.rows.map((r) => r.vin).filter((v) => !useYard.getState().units[v])
        if (missing.length) {
          try {
            const fresh = await fetchUnitsByVins(missing)
            if (fresh.length) useYard.setState((s) => {
              const units = { ...s.units }
              for (const u of fresh) if (!units[u.vin]) units[u.vin] = u
              return { units }
            })
          } catch (e) { console.error('[db] accessory fetch units', e) }
        }
      }
      setAccParsed(res); setAccFileName(file.name)
    } catch (e: any) {
      toast('err', e?.message || 'อ่านไฟล์ไม่สำเร็จ — ตรวจรูปแบบ Excel')
    } finally { setAccBusy(false) }
  }

  // one NG per (vin, item) still open from an earlier import is never
  // duplicated — a re-upload of the same/updated file only adds what is
  // genuinely new. A car with no Unit row yet but whose tracking row shows it
  // HAS gated in gets one registered at confirm time (same fallback
  // saveDefects uses) — only a car that has never gated in at all (still
  // Pre Gate-in, or not in the system) is truly skipped: there is nothing to
  // attach a stock-sheet NG to yet.
  const accPlan = useMemo(() => {
    if (!accParsed) return null
    let matched = 0, willRegister = 0, notGatedIn = 0, toAddTotal = 0, alreadyTotal = 0, otherYard = 0
    const rows = accParsed.rows.map((r) => {
      // แยกยาร์ด แยกงาน: ไฟล์ที่นำเข้าที่ยาร์ดนี้ บันทึกได้เฉพาะรถของยาร์ดนี้ —
      // รถที่ระบบรู้จักแต่อยู่ยาร์ดอื่น ข้ามทั้งคัน (ไม่ใช่ "ยังไม่ Gate-in")
      const u0 = yardUnits[r.vin]
      const tr0 = existing[r.vin]
      const u = u0 && (!u0.site || u0.site === currentSite) ? u0 : undefined
      const tr = tr0 && siteWorksWith(tr0, currentSite, sites) ? tr0 : undefined
      if (!u && !tr && (u0 || tr0)) { otherYard++; return { vin: r.vin, status: 'otherYard' as const, toAdd: [] as { label: string; groupTitle: string }[] } }
      if (!u) {
        const gated = tr && deriveCarStatus(tr.cells) !== 'Pre Gate-in'
        if (!gated) { notGatedIn++; return { vin: r.vin, status: 'notGatedIn' as const, toAdd: [] as { label: string; groupTitle: string }[] } }
        willRegister++
        return { vin: r.vin, status: 'willRegister' as const, toAdd: r.ngNames.map(resolveAccessoryItem).filter((x): x is { label: string; groupTitle: string } => !!x) }
      }
      matched++
      const toAdd: { label: string; groupTitle: string }[] = []
      for (const name of r.ngNames) {
        const item = resolveAccessoryItem(name)
        if (!item) continue
        const dup = u.damages.some((d) => d.source === 'accessoryImport' && d.areaTh === item.label && d.statusRepair === 'Waiting Repair')
        if (dup) alreadyTotal++
        else toAdd.push(item)
      }
      toAddTotal += toAdd.length
      return { vin: r.vin, status: 'found' as const, toAdd }
    })
    toAddTotal += rows.filter((r) => r.status === 'willRegister').reduce((n, r) => n + r.toAdd.length, 0)
    return { rows, matched, willRegister, notGatedIn, toAddTotal, alreadyTotal, otherYard }
  }, [accParsed, yardUnits, existing, currentSite, sites])

  const confirmAcc = () => {
    if (!accPlan || !accPlan.toAddTotal || accSaving) return
    setAccSaving(true)
    let added = 0
    for (const row of accPlan.rows) {
      if (!row.toAdd.length) continue
      if (row.status === 'willRegister') {
        const tr = existing[row.vin]
        importUnits([{ vin: row.vin, model: tr?.cells['Model name'] ?? tr?.cells['Model'] ?? '', color: tr?.cells['Color'] ?? '' }])
      }
      for (const item of row.toAdd) {
        addDamage(row.vin, {
          area: item.label, areaTh: item.label, type: '', severity: 'major',
          item: `${STOCK_TAB_LABEL} · ${item.groupTitle}`,
          categoryNG: 'NG', statusRepair: 'Waiting Repair',
          source: 'accessoryImport', station: 'Update Accessory',
        })
        added++
      }
    }
    toast('ok', `Update Accessory · บันทึก NG ${added.toLocaleString()} รายการ` +
      (accPlan.notGatedIn ? ` · ข้ามรถที่ยังไม่ Gate-in ${accPlan.notGatedIn.toLocaleString()}` : '') +
      (accPlan.otherYard ? ` · ข้ามรถของยาร์ดอื่น ${accPlan.otherYard.toLocaleString()}` : '') +
      (accPlan.alreadyTotal ? ` · มีอยู่แล้ว ${accPlan.alreadyTotal.toLocaleString()}` : ''))
    setAccParsed(null); setAccFileName(''); setAccSaving(false)
  }

  // ── Shuttle to multiple yards (destination not known per-VIN — decided
  // for real only when the car drives through a specific yard's Gate-in) ──
  const [shuttleParsed, setShuttleParsed] = useState<ShuttleParseResult | null>(null)
  const [shuttleFileName, setShuttleFileName] = useState('')
  const [shuttleBusy, setShuttleBusy] = useState(false)
  const [shuttleSaving, setShuttleSaving] = useState(false)
  const [shuttleDrag, setShuttleDrag] = useState(false)
  const [shuttleSites, setShuttleSites] = useState<string[]>([])
  const shuttleInputRef = useRef<HTMLInputElement>(null)

  const handleShuttleFile = async (file: File) => {
    setShuttleBusy(true)
    try {
      const res = await parseShuttleWorkbook(file)
      setShuttleParsed(res); setShuttleFileName(file.name)
    } catch (e: any) {
      toast('err', e?.message || 'อ่านไฟล์ไม่สำเร็จ — ตรวจรูปแบบ Excel')
    } finally { setShuttleBusy(false) }
  }

  const shuttleNewRows = useMemo(
    () => (shuttleParsed ? shuttleParsed.rows.filter((r) => !existing[r.vin]) : []),
    [shuttleParsed, existing],
  )
  const shuttleDupCount = shuttleParsed ? shuttleParsed.rows.length - shuttleNewRows.length : 0

  const toggleShuttleSite = (id: string) =>
    setShuttleSites((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))

  const confirmShuttle = () => {
    if (!shuttleParsed || shuttleSites.length < 2 || !shuttleNewRows.length || shuttleSaving) return
    setShuttleSaving(true)
    const { added } = commitPreGateInCandidates(shuttleNewRows, shuttleSites)
    const names = shuttleSites.map((id) => sites.find((s) => s.id === id)?.name ?? id)
    // the lot is the WHOLE batch the file announces. A VIN the system already
    // knew (it arrived early, or came in an earlier upload) is skipped as a row
    // so its data is never overwritten — but it still belongs to this
    // shipment's lot, or the lot is born short and can never read N/N (same
    // rule as queueRows above; progress reads each car's own status)
    const batch = shuttleParsed.rows.map((r) => r.vin)
    for (const id of shuttleSites) {
      const site = sites.find((s) => s.id === id)
      createGateInQueue(`(${site?.name ?? id} · shuttle · ${batch.length})`, batch, undefined, id)
    }
    toast('ok', `Shuttle · นำเข้าใหม่ ${added.toLocaleString()} คัน · รอ Gate-in ตัดสินที่ ${names.join(' / ')}` +
      (shuttleDupCount ? ` · ข้ามซ้ำ (มีในระบบแล้ว) ${shuttleDupCount.toLocaleString()}` : ''))
    setShuttleParsed(null); setShuttleFileName(''); setShuttleSites([]); setShuttleSaving(false)
  }

  const handleFile = async (file: File) => {
    setBusy(true)
    try {
      // sites go in so a sheet NAMED after one of our yards is read as that
      // yard's list — a per-yard file imports every yard in one upload
      const res = await parseImportWorkbook(file, sites)
      setParsed(res); setFileName(file.name); setSelectedDate('')
    } catch (e: any) {
      toast('err', e?.message || 'อ่านไฟล์ไม่สำเร็จ — ตรวจรูปแบบ Excel')
    } finally { setBusy(false) }
  }

  const handleCoFile = async (file: File) => {
    setCoBusy(true)
    try {
      const res = await parseTrackingWorkbook(file)
      setCoParsed(res); setCoFileName(file.name)
    } catch (e: any) {
      toast('err', e?.message || 'อ่านไฟล์ไม่สำเร็จ — ตรวจรูปแบบ Excel')
    } finally { setCoBusy(false) }
  }

  // yard scoping: only rows for the active site (or unplaced) count; other yards are skipped
  const coAccepted = useMemo(
    () => (coParsed ? coParsed.rows.filter((r) => coInspectionAccepts(r.cells, sites, currentSite)) : []),
    [coParsed, sites, currentSite],
  )
  const coOtherYard = coParsed ? coParsed.rows.length - coAccepted.length : 0
  const coMatched = useMemo(() => coAccepted.filter((r) => existing[r.vin]).length, [coAccepted, existing])
  const coNew = coAccepted.length - coMatched
  // Defect rows the merge will write: cars this yard holds, or new cars this file adds here — the same
  // rule confirmCo applies. A file with only a Defect-Yard sheet has no car rows at all, and must still be
  // confirmable for its defects (it used to be read as a car sheet and promote every car to In Yard).
  const coDefectsHere = useMemo(() => {
    if (!coParsed?.defects.length) return { defects: 0, cars: 0, otherCars: 0 }
    const okVins = new Set(coAccepted.map((r) => r.vin))
    const here = new Set<string>(), other = new Set<string>()
    let n = 0
    for (const d of coParsed.defects) {
      const r = existing[d.vin]
      if (r ? rowInSite(r, currentSite, sites) : okVins.has(d.vin)) { n++; here.add(d.vin) } else other.add(d.vin)
    }
    return { defects: n, cars: here.size, otherCars: other.size }
  }, [coParsed, coAccepted, existing, currentSite, sites])
  // cars already in the system whose file row now says gate-out → will flip to Gate-out
  const coGateOut = useMemo(
    () => (coParsed ? (coParsed.gateOutRows ?? []).filter((r) => existing[r.vin]).length : 0),
    [coParsed, existing],
  )

  const confirmCo = async () => {
    if (!coParsed || coSaving) return
    setCoSaving(true)
    setCoProg({ pct: 0, label: 'กำลังรวมข้อมูลลงตารางหลัก…' })
    try {
      // โหมด yard_cars: เครื่องถือเฉพาะรถของยาร์ดนี้ (รถที่ออกเกิน 48 ชม./อยู่ยาร์ดอื่นไม่อยู่ในเครื่อง)
      // ไฟล์มีประวัติทั้งยาร์ด — ถ้าไม่ถามคลาวด์ก่อน คันที่เครื่องไม่มีจะถูกนับเป็น "ใหม่": สร้างระเบียน In Yard ซ้ำ
      // ให้รถที่ออกไปแล้ว/อยู่ยาร์ดอื่น หรือเขียนช่องจากไฟล์ทับระเบียนที่ปิดแล้วทั้งก้อน → ดึงระเบียนปัจจุบันมาก่อน
      if (getCarsMode() === 'yard_cars' && isConfigured()) {
        const local = useTracking.getState().rows
        const fileVins = [...new Set([...coParsed.rows, ...(coParsed.gateOutRows ?? [])].map((r) => r.vin))]
        const missing = fileVins.filter((v) => !local[v])
        if (missing.length) {
          setCoProg({ pct: 0, label: `กำลังเช็ครถ ${missing.length.toLocaleString()} คันกับระบบกลาง…` })
          let cloudRows: Awaited<ReturnType<typeof fetchTrackingRowsByVins>>
          try { cloudRows = await fetchTrackingRowsByVins(missing) } catch {
            toast('err', 'เช็คกับระบบกลางไม่สำเร็จ — ยังไม่ได้นำเข้า ลองใหม่เมื่อสัญญาณดี')
            return
          }
          useTracking.getState().adoptCloudRows(cloudRows)
          setCoProg({ pct: 0, label: 'กำลังรวมข้อมูลลงตารางหลัก…' })
        }
      }
      const { updated, added, skipped, gateOut, moved, otherYard, heldInYard } = commitCoInspection(coParsed)
      // rows AFTER the merge — this file may have just gated cars out, and those
      // count as gone for the defect pass below
      const rowsNow = useTracking.getState().rows
      // defects: only for VINs that belong to this yard (accepted from the file, or already here)
      const okVins = new Set(coAccepted.map((r) => r.vin))
      // …and skip cars that have already LEFT. A Co-Inspection workbook carries
      // the yard's whole defect history, so most of its rows belong to cars
      // delivered long ago — re-uploading them every import changed nothing and
      // was the bulk of the wait (measured: ~72% of the rows pushed). Their
      // existing defects are untouched: importDefects only rewrites VINs it is
      // actually given. A VIN with no row here is left in — we cannot tell.
      let goneSkipped = 0
      const otherYardVins = new Set<string>()
      const defectsForSite = coParsed.defects.filter((d) => {
        const r = rowsNow[d.vin]
        // a car this yard holds — or one this very file just added here (a new row goes straight to
        // the cloud, not into rowsNow). A car whose row belongs to another yard, or that this yard has
        // no row for, is not ours: its defects used to be written here anyway and registered a blank
        // car record in this yard for it.
        if (r ? !rowInSite(r, currentSite, sites) : !okVins.has(d.vin)) { otherYardVins.add(d.vin); return false }
        if (r && hasLeftGate(r.cells)) { goneSkipped++; return false }
        return true
      })
      // AWAIT the cloud write — importDefects can push 10k+ damage rows; blocking here
      // (with the overlay below) stops the user reloading before it finishes
      const def = await importDefects(defectsForSite, existing, (pct, label) => setCoProg({ pct, label }))
      toast(
        'ok',
        `Co Inspection · เติม ${updated.toLocaleString()} คัน${added ? ` · ใหม่ ${added.toLocaleString()}` : ''}` +
          (gateOut ? ` · Gate-out ${gateOut.toLocaleString()}` : '') +
          (def.damages ? ` · Defect ${def.damages.toLocaleString()}` : '') +
          (def.closedInApp ? ` · ปิดแผลที่บันทึกในแอปตามไฟล์ ${def.closedInApp.toLocaleString()} รายการ` : '') +
          (def.keptRepaired ? ` · คงสถานะซ่อมแล้วตามระบบ ${def.keptRepaired.toLocaleString()} รายการ (ไฟล์ยังรอซ่อม)` : '') +
          (def.closedByLatest ? ` · ปิดแถวเก่าตามแถวล่าสุดของแผลเดียวกัน ${def.closedByLatest.toLocaleString()} รายการ` : '') +
          (def.keptTouched ? ` · เก็บแผลที่ไม่มีในไฟล์แล้วแต่มีคนแก้ในระบบ ${def.keptTouched.toLocaleString()} รายการ` : '') +
          (coParsed.defects.length ? ' · ดูแผลที่ยังไม่ตรงกับไฟล์ได้ที่ Damages → เทียบไฟล์ Co' : '') +
          (goneSkipped ? ` · ข้ามรถที่ออกไปแล้ว ${goneSkipped.toLocaleString()} รายการ` : '') +
          (otherYardVins.size ? ` · ข้าม Defect ของรถที่ไม่ได้อยู่ยาร์ดนี้ ${otherYardVins.size.toLocaleString()} คัน` : '') +
          (def.unreachable ? ` · ดึงข้อมูลรถจากคลาวด์ไม่ได้ ${def.unreachable.toLocaleString()} คัน (ยังไม่ได้ลง Defect — นำเข้าไฟล์นี้ซ้ำอีกครั้ง)` : '') +
          (moved ? ` · ย้ายไปยาร์ดที่ถูกต้อง ${moved.toLocaleString()}` : '') +
          (skipped ? ` · ข้ามยาร์ดอื่น ${skipped.toLocaleString()}` : '') +
          (otherYard ? ` (รถของยาร์ดอื่น ${otherYard.toLocaleString()} คัน ไม่แตะ)` : '') +
          (heldInYard ? ` · คงสถานะในลานไว้ ${heldInYard.toLocaleString()} คัน (แอดมินยืนยันทีหลังว่ารถยังอยู่)` : ''),
      )
      // Damages → เทียบไฟล์ Co compares the yard with this file — no second upload there
      if (coParsed.defects.length) useCoFile.getState().set(coFileFrom(coParsed, coFileName, 'import'))
      setCoParsed(null); setCoFileName('')
    } catch (e: any) {
      toast('err', e?.message || 'บันทึกไม่สำเร็จ')
    } finally { setCoSaving(false); setCoProg(null) }
  }

  // yard scoping: Pre Gate-in imports only the ACTIVE site's sheet — a Vin List
  // Inventory file has one sheet per yard (Rayong · SOI 5 · NYB2 · 20/38 Rai), and
  // each row is tagged with its yard's "Location yard". We keep only the rows that
  // map to the current site so the date counts / import reflect just this yard.
  const siteRows = useMemo(() => {
    if (!parsed) return []
    if (!currentSite) return parsed.rows
    return parsed.rows.filter((r) => siteForRow(r.cells, sites, currentSite) === currentSite)
  }, [parsed, sites, currentSite])
  const otherYardCount = parsed ? parsed.rows.length - siteRows.length : 0

  // distinct moving dates found in the file (with counts) — drives the picker
  const movingDates = useMemo(() => {
    const m = new Map<string, number>()
    for (const r of siteRows) { const d = dateKey(r.cells); m.set(d, (m.get(d) ?? 0) + 1) }
    return [...m.entries()].sort((a, b) => dateSortVal(b[0]) - dateSortVal(a[0])) // latest date first
  }, [siteRows])

  // rows matching the picked date, split into NEW vs already-in-system (skipped)
  const selRows = useMemo(
    // ต้องเลือกวันที่ Gate In ก่อนเสมอ — เดิมค่าเริ่มต้น "ทั้งหมด" นำเข้าทุกวันที่ในไฟล์ (27 ต.ค. 09:42: 122 คิว / 4,520 คัน ย้อนหลังหลายเดือน)
    () => (selectedDate ? siteRows.filter((r) => dateKey(r.cells) === selectedDate) : []),
    [siteRows, selectedDate],
  )
  const selVinsKey = useMemo(() => selRows.map((r) => r.vin).join(','), [selRows])
  useEffect(() => {
    if (!selectedDate) { setCloudCheck(null); return }
    const local = useTracking.getState().rows
    const missing = selVinsKey ? selVinsKey.split(',').filter((v) => !local[v]) : []
    if (!isConfigured() || !missing.length) { setCloudCheck({ date: selectedDate, state: 'ok' }); return }
    let live = true
    setCloudCheck({ date: selectedDate, state: 'checking' })
    fetchTrackingRowsByVins(missing)
      .then((rows) => {
        // แถวที่คลาวด์มี (ยาร์ดไหนก็ตาม) เข้ามาอยู่ในเครื่อง → ด้านล่างนับเป็น ซ้ำ / กลับเข้ามาใหม่ ตามจริง
        useTracking.getState().adoptCloudRows(rows)
        if (live) setCloudCheck({ date: selectedDate, state: 'ok' })
      })
      .catch(() => { if (live) setCloudCheck({ date: selectedDate, state: 'fail' }) })
    return () => { live = false }
  }, [selectedDate, selVinsKey, cloudRetry])
  const cloudReady = !!selectedDate && cloudCheck?.date === selectedDate && cloudCheck.state === 'ok'
  // NEW vins only — a VIN already in the system (e.g. already gated-in / In Yard)
  // is skipped: never re-imported and never re-queued, so no duplicate work
  const newRows = useMemo(() => selRows.filter((r) => !existing[r.vin]), [selRows, existing])
  // …except a car that already LEFT: a VIN the sheet reads as Gate-out that the
  // file lists again for the picked date is coming BACK (the parser only lets a
  // row through here when its own gate-out stamp is blank — a fresh trip, not
  // the old history row). Treating it as a duplicate silently left it Gate-out
  // and the gate could never take it in. It is put back to Pre Gate-in through
  // updateCell, so its history stays and the old arrival lot lets it go (see
  // reannouncedArrival in useTracking).
  const returningRows = useMemo(
    () => selRows.filter((r) => { const ex = existing[r.vin]; return !!ex && deriveCarStatus(ex.cells) === 'Gate-out' }),
    [selRows, existing],
  )
  // รถที่ยังอยู่ยาร์ดอื่นและยังไม่ออก (In Yard / Pre Gate-out ที่ Rayong ฯลฯ) = รถที่กำลังย้ายมายาร์ดนี้ ไม่ใช่ข้อมูลซ้ำ
  // นับรวมเข้าล็อตของยาร์ดนี้ แต่ไม่แตะแถวเลย ยาร์ดเดิมยังเห็นรถของตัวเองครบจนกว่ารถจะออกจริง
  // ยาร์ดเปลี่ยนตอนประตูยาร์ดนี้ยิงรับ (doTrackingGateIn → transferToYard) — เดิมนับรวมเป็น "ซ้ำในระบบ — ข้าม"
  // (28 ต.ค.: ไฟล์ NYB2 210 คัน ขึ้นซ้ำ 103 ทั้งที่รถยังไม่เคยเข้า NYB2)
  const incomingRows = useMemo(
    () => (currentSite ? selRows.filter((r) => {
      const ex = existing[r.vin]
      return !!ex && deriveCarStatus(ex.cells) !== 'Gate-out' && !siteWorksWith(ex, currentSite, sites)
    }) : []),
    [selRows, existing, currentSite, sites],
  )
  const dupCount = selRows.length - newRows.length - returningRows.length - incomingRows.length
  // กลับเข้ามาใหม่ของรถที่แถวปัจจุบันเป็นของยาร์ดอื่น — เปิดรอบใหม่ย้ายรถมายาร์ดนี้ ต้องให้เห็นก่อนกดยืนยัน
  // (28 ต.ค. 09:31: 264 คันจากแถว NYB2 ที่ถูกเขียนทับ กลายเป็น Pre Gate-in รอบ 2 ที่ 3D LCB)
  const returningFromOtherYard = useMemo(
    () => returningRows.filter((r) => { const ex = existing[r.vin]; return !!ex?.site && !!currentSite && ex.site !== currentSite }).length,
    [returningRows, existing, currentSite],
  )
  const importCount = newRows.length + returningRows.length + incomingRows.length
  // ยาร์ดเดิมของรถที่กำลังย้ายมา พร้อมจำนวน — โชว์ก่อนกดยืนยัน
  const incomingFrom = useMemo(() => {
    const m = new Map<string, number>()
    for (const r of incomingRows) {
      const ex = existing[r.vin]
      const name = sites.find((s) => s.id === ex?.site)?.name || (ex?.cells['Location yard'] ?? '').trim() || '—'
      m.set(name, (m.get(name) ?? 0) + 1)
    }
    return [...m.entries()].sort((a, b) => b[1] - a[1]).map(([n, c]) => `${n} ${c.toLocaleString()}`).join(' · ')
  }, [incomingRows, existing, sites])

  // Rows that will actually END UP in a Gate-in queue — the lot IS the batch the
  // file announces, arrived cars included. A car that had already gated in by
  // the time the file was imported used to be left out, so the lot was born one
  // short: the office counted the shipment (237/670) while the card counted only
  // the lot's members (236/669), and the two could never agree. An arrived
  // member makes no work for the gate — progress and "still waiting" read the
  // car's OWN status (queueProgress / gateInArrived), never the membership — it
  // only makes the lot's total honest. Left out: a car the FILE itself says has
  // already left (never expected at the gate), and an undated row (no lot to go
  // in). The preview below and confirm() must agree on this set.
  const queueRows = useMemo(
    () => selRows.filter((r) => r.cells['Car Status'] !== 'Gate-out' && dateKey(r.cells) !== '(ไม่ระบุ)'),
    [selRows],
  )

  // how those rows split into Gate-in queues by their "Remark" — shown BEFORE
  // confirming, so the office sees it will get two lots (not one) when the file
  // mixes "Move From Main yard" with "Move From เมืองทอง"
  const remarkSplit = useMemo(() => {
    const m = new Map<string, { label: string; n: number }>()
    for (const r of queueRows) {
      const k = remarkKey(r.cells)
      const e = m.get(k) ?? { label: remarkText(r.cells) || '(ไม่มีชื่อ)', n: 0 }
      e.n++; m.set(k, e)
    }
    return [...m.values()].sort((a, b) => b.n - a.n)
  }, [queueRows])

  const confirm = () => {
    if (!parsed || !importCount || !cloudReady) return
    // keep the parser's Gate-out detection: a row with a real Gate Out Date is a
    // car that already LEFT — blanket-forcing Pre Gate-in re-imported historical
    // rows as expected arrivals and queued long-departed cars for gate-in.
    for (const r of newRows) if (r.cells['Car Status'] !== 'Gate-out') r.cells['Car Status'] = 'Pre Gate-in'
    if (newRows.length) commitImport({ ...parsed, rows: newRows, inYard: newRows.length })
    // a returning car CLOSES its old round and starts the next one on an empty
    // sheet — the previous visit's gate-out, lot, PDI/PM and results are filed
    // away under the row, never mixed into this one (see tripHistory.ts)
    for (const r of returningRows) {
      startNewTrip(r.vin, {
        // the yard it is coming back to — the file's Location yard, else the
        // yard this import runs under (a different yard moves the car there)
        yard: (r.cells['Location yard'] || '').trim() || curSiteName,
        gateInDate: (r.cells['Gate In Date'] || '').trim(),
        movingDate: (r.cells['moving date'] || '').trim(),
        lot: (r.cells['Lot transfer'] || '').trim(),
      })
    }
    toast('ok', `นำเข้าใหม่ ${newRows.length.toLocaleString()} คัน` +
      (returningRows.length ? ` · กลับเข้ามาใหม่ (เคย Gate-out) ${returningRows.length.toLocaleString()}` : '') +
      (incomingRows.length ? ` · รอรับจากยาร์ดอื่น ${incomingRows.length.toLocaleString()} (${incomingFrom})` : '') +
      ` · ข้ามซ้ำ (มีในยาร์ดนี้แล้ว) ${dupCount.toLocaleString()} · Pre Gate-in`)

    // build a Gate-in work queue per (yard + Gate-in date) from NEW VINs ONLY —
    // a VIN already in the system is skipped (never re-queued) so gated-in cars
    // aren't dragged back into a Pre Gate-in queue and no duplicate work is made.
    // Different yards never share a queue; each is tagged to its own yard's site
    // so that yard's YardOps sees it. Name MUST start with "(" (isPreGateInQueue).
    // build from every row for the picked date that STILL needs gate-in: brand-new
    // rows, plus existing rows whose current status is still Pre Gate-in (so a
    // re-import repopulates a queue whose VINs were lost) — but never a car that
    // has already gated in (queueRows, the same set the preview counts; it reads
    // `existing`, the snapshot from BEFORE the updateCell calls above, so a
    // returning car still reads Gate-out there and is queued regardless).
    const groups = new Map<string, { site?: string; yard: string; date: string; remark: string; vins: string[] }>()
    for (const r of queueRows) {
      const dk = dateKey(r.cells)
      const yard = (r.cells['Location yard'] || '').trim() || '—'
      const key = `${yard}||${dk}||${remarkKey(r.cells)}`
      const g = groups.get(key) ?? { site: siteForRow(r.cells, sites, currentSite), yard, date: dk, remark: remarkText(r.cells), vins: [] }
      g.vins.push(r.vin)
      groups.set(key, g)
    }
    for (const g of groups.values()) {
      const sv = dateSortVal(g.date)
      const datePart = sv > 0 ? `${Math.floor((sv % 10000) / 100)}-${sv % 100}` : g.date
      // the remark IS the lot's name at the gate ("… · Move From Main yard · 120");
      // rows with no remark keep the plain "(yard · date · N)" name
      const qName = `(${[g.yard, datePart, g.remark, String(g.vins.length)].filter(Boolean).join(' · ')})`
      createGateInQueue(qName, g.vins, undefined, g.site)
    }

    setParsed(null); setFileName(''); setSelectedDate('')
  }

  const breakdown = useMemo(() => {
    const m: Record<string, number> = {}, l: Record<string, number> = {}
    for (const r of siteRows) {
      const mod = r.cells['Model'] || '—'; m[mod] = (m[mod] ?? 0) + 1
      const loc = r.cells['Location yard'] || '—'; l[loc] = (l[loc] ?? 0) + 1
    }
    const top = (o: Record<string, number>) => Object.entries(o).sort((a, b) => b[1] - a[1])
    return { models: top(m), locs: top(l) }
  }, [siteRows])

  return (
    <div className="w-full">
      <PageHead
        title={tab === 'import' ? 'นำเข้าข้อมูล' : 'Master Defect List'}
        sub={tab === 'import'
          ? 'อัปโหลดไฟล์ Excel (Vin list / Yard-to-Yard transfer) ที่มีคอลัมน์ Vin — ดาวน์โหลดเทมเพลตด้านขวาเพื่อดูคอลัมน์ที่รองรับ'
          : 'รายการ Part และ Defect สองภาษา ที่ทุกหน้าจอใช้เลือกตอนบันทึก Defect — แอดมินเพิ่ม/แก้ไขได้เอง'} />

      {/* two jobs, one page: bringing data IN, and the master lists that data
          is recorded against */}
      <div className="flex flex-wrap gap-1.5 mb-3">
        {([['import', 'นำเข้าข้อมูล'], ['master', 'Master Defect List']] as const).map(([id, label], i) => (
          <button key={id} onClick={() => setTab(id)}
            className={cx('btn px-3 py-1.5 text-[12.5px]', tab === id && 'btn-primary')}>
            {i + 1}. {label}
          </button>
        ))}
      </div>

      {tab === 'master' && <MasterDefectAdmin />}

      <div className={tab === 'import' ? 'grid lg:grid-cols-5 gap-4' : 'hidden'}>
        <div className="lg:col-span-3">
          {/* Pre Gate-in import (per-yard Vin List Inventory) */}
          <div className="panel overflow-hidden fade-up">
            <div className="flex items-center gap-2 px-4 py-3 border-b hairline">
              <Hourglass size={16} style={{ color: 'var(--brand)' }} />
              <span className="font-semibold text-[14px]">Pre Gate-in</span>
              <span className="text-[12px] ml-auto hidden sm:inline" style={{ color: 'var(--muted)' }}>นำเข้า Vin List แยกตามยาร์ด → สร้างคิว Gate-in อัตโนมัติ</span>
              <button className="btn btn-ghost py-1 text-[12px] shrink-0" onClick={downloadVinListTemplate}
                title="ดาวน์โหลดไฟล์ตัวอย่าง Vin List Inventory — ชื่อชีตต้องตรงกับยาร์ด + มีคอลัมน์ Vin No. และ Gate In Date">
                <Download size={13} /> เทมเพลต
              </button>
            </div>
            <div className="p-4">
              <UploadRow
                color="var(--brand)" soft="var(--brand-soft)"
                icon={<UploadCloud size={20} style={{ color: 'var(--brand)' }} />}
                title="ลากไฟล์ Vin List Inventory มาวาง หรือคลิกเพื่อเลือก"
                sub={<>อ่านชีตแยกตามยาร์ด (Rayong · SOI 5 · NYB2 · 20 Rai · 38 Rai) — เลือกวันที่จาก <b>Gate In Date</b> · นำเข้าเป็น Pre Gate-in</>}
                busy={busy} drag={drag} inputRef={inputRef} onFile={handleFile} setDrag={setDrag}
              />
            </div>
          </div>

          {/* preview / summary */}
          {parsed && (
            <div className="panel-solid mt-4 fade-up overflow-hidden">
              <div className="flex items-center gap-2 px-4 py-3 border-b hairline">
                <FileSpreadsheet size={16} style={{ color: 'var(--brand)' }} />
                <span className="font-semibold text-[14px] clip">{fileName}</span>
                <span className="badge ml-auto" style={{ color: 'var(--brand)', background: 'rgba(37,99,235,0.1)' }}>{parsed.headers.length} คอลัมน์</span>
              </div>
              <div className="grid grid-cols-4 gap-px" style={{ background: 'var(--line)' }}>
                <SumCell label="นำเข้าใหม่" value={newRows.length + returningRows.length} accent="var(--st-yard)" big />
                <SumCell label="ย้ายมาจากยาร์ดอื่น" value={incomingRows.length} accent="var(--brand)" />
                <SumCell label="มีในยาร์ดนี้แล้ว — ข้าม" value={dupCount} accent="var(--st-pending)" />
                <SumCell label="ทั้งหมด (ยาร์ดนี้)" value={siteRows.length} accent="var(--text)" />
              </div>
              <div className="px-4 py-2 border-t hairline text-[11.5px]" style={{ color: 'var(--muted)' }}>
                📍 แสดงเฉพาะยาร์ด <b style={{ color: 'var(--brand)' }}>{curSiteName}</b> (ตาม site ที่เลือก · sheet ต้องตรงกัน)
                {otherYardCount > 0 && <> · ข้ามยาร์ดอื่นในไฟล์ <b style={{ color: 'var(--st-pending)' }}>{otherYardCount.toLocaleString()}</b> คัน</>}
              </div>
              {siteRows.length === 0 && parsed.rows.length > 0 && (
                <div className="px-4 py-3 text-[12.5px] text-center" style={{ color: '#d97706' }}>
                  ⚠️ ไฟล์นี้ไม่มีข้อมูลยาร์ด {curSiteName} — สลับ site ให้ตรงกับ sheet ที่จะนำเข้า
                </div>
              )}
              {/* moving date filter + status note */}
              <div className="px-4 py-3 border-t hairline flex flex-wrap items-center gap-x-4 gap-y-2">
                <div className="flex items-center gap-2">
                  <CalendarDays size={15} style={{ color: 'var(--brand)' }} />
                  <span className="text-[13px] font-medium">เลือกวันที่ Gate In</span>
                  <select className="select" style={{ width: 'auto', minWidth: 220 }} value={selectedDate} onChange={(e) => setSelectedDate(e.target.value)}>
                    <option value="">— เลือกวันที่ Gate In —</option>
                    {movingDates.map(([d, n]) => <option key={d} value={d}>{d} ({n.toLocaleString()} คัน)</option>)}
                  </select>
                </div>
                <span className="badge" style={{ color: '#a16207', background: 'rgba(234,179,8,0.16)' }}>
                  <Hourglass size={11} /> นำเข้าเป็น Pre Gate-in
                </span>
              </div>
              {remarkSplit.length > 1 && (
                <div className="px-4 py-2.5 border-t hairline text-[12px] flex flex-wrap items-center gap-x-2 gap-y-1.5">
                  <span style={{ color: 'var(--muted)' }}>แยกเป็น {remarkSplit.length} คิวงาน ตาม Remark:</span>
                  {remarkSplit.map((s) => (
                    <span key={s.label} className="badge" style={{ color: 'var(--brand)', background: 'rgba(37,99,235,0.1)' }}>
                      {s.label} · {s.n.toLocaleString()}
                    </span>
                  ))}
                </div>
              )}
              <div className="flex items-center justify-between gap-2 px-4 py-3 border-t hairline">
                <span className="text-[12.5px]" style={{ color: 'var(--muted)' }}>
                  {!selectedDate ? 'เลือกวันที่ Gate In ก่อน จึงจะนำเข้าได้'
                    : cloudCheck?.state === 'checking' ? 'กำลังตรวจกับระบบว่ารถคันไหนมีอยู่แล้ว…'
                    : cloudCheck?.state === 'fail' ? <span style={{ color: '#dc2626' }}>สัญญาณไม่ดี — ตรวจกับระบบไม่ได้ ยังนำเข้าไม่ได้ <button className="btn" style={{ padding: '2px 8px' }} onClick={() => setCloudRetry((n) => n + 1)}>ลองใหม่</button></span>
                    : <>เฉพาะวันที่ <b style={{ color: 'var(--text)' }}>{selectedDate}</b> · </>}{cloudReady && <><b style={{ color: 'var(--st-yard)' }}>{newRows.length.toLocaleString()}</b> ใหม่{returningRows.length ? <> · <b style={{ color: 'var(--brand)' }}>{returningRows.length.toLocaleString()}</b> กลับเข้ามาใหม่ (เคย Gate-out){returningFromOtherYard ? <> — <b style={{ color: '#d97706' }}>{returningFromOtherYard.toLocaleString()}</b> คันแถวปัจจุบันอยู่ยาร์ดอื่น จะย้ายมายาร์ดนี้</> : ''}</> : ''}{incomingRows.length ? <> · <b style={{ color: 'var(--brand)' }}>{incomingRows.length.toLocaleString()}</b> ย้ายมาจากยาร์ดอื่น ({incomingFrom}) ยาร์ดเดิมยังเห็นรถจนกว่าประตูยาร์ดนี้ยิงรับ</> : ''}{dupCount ? <> · <b style={{ color: 'var(--st-pending)' }}>{dupCount.toLocaleString()}</b> มีในยาร์ดนี้แล้ว (ข้าม)</> : ''}</>}
                </span>
                <div className="flex items-center gap-2">
                  <button className="btn" onClick={() => { setParsed(null); setFileName('') }}>ยกเลิก</button>
                  <button className="btn btn-primary" onClick={confirm} disabled={!cloudReady || importCount === 0}><CheckCircle2 size={15} /> ยืนยัน · สร้างคิว Pre Gate-in ({importCount.toLocaleString()})</button>
                </div>
              </div>
            </div>
          )}

          {/* ── Co Inspection import (merge inspection columns into existing VINs) ── */}
          <div className="panel mt-4 overflow-hidden fade-up">
            <div className="flex items-center gap-2 px-4 py-3 border-b hairline">
              <ClipboardCheck size={16} style={{ color: '#0891b2' }} />
              <span className="font-semibold text-[14px]">นำเข้า Co Inspection</span>
              <span className="text-[12px] ml-auto" style={{ color: 'var(--muted)' }}>เติมข้อมูลตรวจสอบเข้า VIN ที่มีอยู่</span>
              <span className="text-[10px] font-mono shrink-0" title="เวอร์ชันแอป (build)" style={{ color: 'var(--faint)' }}>build {__BUILD__}</span>
            </div>
            <div className="p-4">
              {!coParsed ? (
                <UploadRow
                  color="#0891b2" soft="rgba(8,145,178,0.1)"
                  icon={<ClipboardCheck size={20} style={{ color: '#0891b2' }} />}
                  title="ลากไฟล์ Co Inspection มาวาง หรือคลิก"
                  sub={<>Sheet <b>Tracking Status</b> — merge เข้า VIN เดิม (PDI · RE PDI · OK date · Final check · PM…)</>}
                  busy={coBusy} drag={coDrag} inputRef={coInputRef} onFile={handleCoFile} setDrag={setCoDrag}
                />
              ) : (
                <div className="fade-up">
                  <div className="flex items-center gap-2 mb-3">
                    <FileSpreadsheet size={15} style={{ color: '#0891b2' }} />
                    <span className="font-semibold text-[13.5px] clip">{coFileName}</span>
                    <span className="badge ml-auto" style={{ color: '#0891b2', background: 'rgba(8,145,178,0.1)' }}>{coParsed.headers.length} คอลัมน์</span>
                  </div>
                  <div className="mb-2 flex items-center gap-1.5 text-[12px] flex-wrap">
                    <MapPin size={13} style={{ color: '#0891b2' }} />
                    <span style={{ color: 'var(--muted)' }}>กรองเฉพาะยาร์ด:</span>
                    <span className="font-bold px-2 py-0.5 rounded-md" style={{ color: '#0891b2', background: 'rgba(8,145,178,0.1)' }}>{curSiteName}</span>
                    <span style={{ color: 'var(--faint)' }}>· รวมในไฟล์ {coParsed.total.toLocaleString()} คัน</span>
                  </div>
                  <div className="grid grid-cols-3 gap-px rounded-xl overflow-hidden" style={{ background: 'var(--line)' }}>
                    <SumCell label="เติม VIN เดิม (ยาร์ดนี้)" value={coMatched} accent="#0891b2" big />
                    <SumCell label="เพิ่มใหม่ (ยาร์ดนี้)" value={coNew} accent="var(--st-yard)" />
                    <SumCell label="ข้าม (ยาร์ดอื่น)" value={coOtherYard} accent="var(--st-pending)" />
                  </div>
                  {coGateOut > 0 && (
                    <div className="text-[11.5px] px-3 py-2 rounded-lg mt-2 flex items-center gap-1.5" style={{ background: 'rgba(100,116,139,0.1)', color: '#475569' }}>
                      <CheckCircle2 size={12} className="shrink-0" />
                      <span><b>{coGateOut.toLocaleString()}</b> คันในระบบมี Gate Out ในไฟล์แล้ว — จะถูกปรับสถานะเป็น <b>Gate-out</b> (ออกจากลาน)</span>
                    </div>
                  )}
                  {coParsed.defectSheets.length > 0 && (
                    <div className="mt-2.5 space-y-1.5">
                      {coParsed.defectSheets.map((s) => {
                        const missing = s.rows - s.withText
                        // ok = every row has defect text · partial = a few blank cells (fine, shown as หมวด/ตำแหน่ง) · fail = column not found
                        const state = missing === 0 ? 'ok' : s.withText > 0 ? 'partial' : 'fail'
                        const pal = state === 'ok' ? { bg: 'rgba(22,163,74,0.06)', fg: '#166534' }
                          : state === 'partial' ? { bg: 'rgba(217,119,6,0.09)', fg: '#92400e' }
                          : { bg: 'rgba(220,38,38,0.07)', fg: '#b91c1c' }
                        const sample = coParsed.defects.filter((d) => d.source === s.source && d.defect).slice(0, 3)
                        return (
                          <div key={s.sheet} className="text-[11.5px] px-3 py-2 rounded-lg" style={{ background: pal.bg, color: pal.fg }}>
                            <div className="flex items-center gap-1.5 flex-wrap">
                              {state === 'ok' ? <CheckCircle2 size={12} className="shrink-0" /> : <AlertTriangle size={12} className="shrink-0" />}
                              <b>{s.sheet}</b>: {s.rows.toLocaleString()} แถว · อ่านข้อความ Defect ได้ <b>{s.withText.toLocaleString()}</b>
                              {state === 'partial' && <span>· อีก {missing.toLocaleString()} แถวช่อง Defect ว่าง (แสดงหมวด/ตำแหน่งแทน)</span>}
                              {state === 'fail' && <span>— อ่านคอลัมน์ Defect ไม่เจอ</span>}
                            </div>
                            {sample.length > 0 && (
                              <div className="mt-0.5" style={{ opacity: 0.85 }}>
                                ตัวอย่าง: {sample.map((d) => `${d.position ?? '?'} → ${d.defect}`).join(' · ')}
                              </div>
                            )}
                            {state === 'fail' && s.headers.length > 0 && (
                              <div className="mt-0.5 font-mono" style={{ fontSize: 10, opacity: 0.75 }}>
                                หัวคอลัมน์ที่พบ: {s.headers.filter(Boolean).join(' | ')}
                              </div>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  )}
                  {coSaving && coProg && (
                    <div className="mt-3">
                      <div className="flex items-center justify-between text-[12px] mb-1.5" style={{ color: '#0891b2' }}>
                        <b className="flex items-center gap-1.5"><Loader2 size={13} className="animate-spin" /> {coProg.label}</b>
                        <b className="tabular">{Math.round(coProg.pct)}%</b>
                      </div>
                      <div className="h-2 rounded-full overflow-hidden" style={{ background: 'var(--chip)' }}>
                        <div className="h-full rounded-full" style={{ width: `${Math.max(2, Math.round(coProg.pct))}%`, background: '#0891b2', transition: 'width .25s ease' }} />
                      </div>
                      <div className="text-[11px] mt-1" style={{ color: 'var(--muted)' }}>อย่าปิด / รีเฟรชหน้านี้จนกว่าจะครบ 100%</div>
                    </div>
                  )}
                  <div className="flex items-center justify-between gap-2 mt-3 flex-wrap">
                    <span className="text-[12px]" style={{ color: coSaving ? '#0891b2' : 'var(--muted)' }}>
                      {coSaving
                        ? <b className="flex items-center gap-1.5"><Loader2 size={13} className="animate-spin" /> กำลังบันทึกขึ้น cloud… อย่าปิด/รีเฟรชหน้านี้</b>
                        : coParsed.rows.length === 0 && coParsed.defects.length
                          // only defect sheets: the cars' own data is not touched at all
                          ? <span data-co-defect-only><b style={{ color: '#0891b2' }}>{coDefectsHere.defects.toLocaleString()}</b> Defect ของรถ <b>{coDefectsHere.cars.toLocaleString()}</b> คันในยาร์ดนี้ · ไฟล์มีแค่ชีต Defect ไม่แตะสถานะ/ข้อมูลรถ{coDefectsHere.otherCars ? ` · ข้ามรถที่ไม่ได้อยู่ยาร์ดนี้ ${coDefectsHere.otherCars.toLocaleString()} คัน` : ''}</span>
                          : <><b style={{ color: '#0891b2' }}>{coMatched.toLocaleString()}</b> คันจะถูกเติมข้อมูลตรวจสอบ{coDefectsHere.defects ? ` + Defect ${coDefectsHere.defects.toLocaleString()} รายการ` : ''}{coDefectsHere.otherCars ? ` · ข้าม Defect รถยาร์ดอื่น ${coDefectsHere.otherCars.toLocaleString()} คัน` : ''}</>}
                    </span>
                    <div className="flex items-center gap-2">
                      <button className="btn" onClick={() => { setCoParsed(null); setCoFileName('') }} disabled={coSaving}>ยกเลิก</button>
                      <button className="btn" style={{ background: coSaving ? '#6b8fd4' : '#0891b2', color: '#fff' }} onClick={confirmCo} disabled={coSaving || coMatched + coNew + coGateOut + coDefectsHere.defects === 0}>
                        {coSaving ? <><Loader2 size={15} className="animate-spin" /> กำลังบันทึก…</>
                          : coParsed.rows.length === 0 ? <><CheckCircle2 size={15} /> ยืนยัน ลง Defect ({coDefectsHere.cars.toLocaleString()} คัน)</>
                          : <><CheckCircle2 size={15} /> ยืนยัน Merge ({(coMatched + coNew + coGateOut).toLocaleString()})</>}
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* ── Update Location import (VinNo + LaneNo → auto slot) ── */}
          <div className="panel mt-4 overflow-hidden fade-up">
            <div className="flex items-center gap-2 px-4 py-3 border-b hairline">
              <MapPin size={16} style={{ color: '#d97706' }} />
              <span className="font-semibold text-[14px]">Update Location</span>
              <span className="text-[12px] ml-auto" style={{ color: 'var(--muted)' }}>จับคู่ VinNo + LaneNo → จัดช่องจอดอัตโนมัติ</span>
            </div>
            <div className="p-4">
              {!locParsed ? (
                <UploadRow
                  color="#d97706" soft="rgba(217,119,6,0.1)"
                  icon={<MapPin size={20} style={{ color: '#d97706' }} />}
                  title="ลากไฟล์ Update Location มาวาง หรือคลิก"
                  sub={<>ต้องมีคอลัมน์ <b>VinNo</b> + <b>LaneNo</b> — เช่น N-O15 → บล็อก <b>OO</b> ช่องที่ <b>15</b> · เรียงลงแถว 1–8 อัตโนมัติ</>}
                  busy={locBusy} drag={locDrag} inputRef={locInputRef} onFile={handleLocFile} setDrag={setLocDrag}
                />
              ) : locPlan && (
                <div className="fade-up">
                  <div className="flex items-center gap-2 mb-3">
                    <FileSpreadsheet size={15} style={{ color: '#d97706' }} />
                    <span className="font-semibold text-[13.5px] clip">{locFileName}</span>
                    <span className="badge ml-auto" style={{ color: '#d97706', background: 'rgba(217,119,6,0.1)' }}>{locParsed.total.toLocaleString()} VIN ในไฟล์</span>
                  </div>
                  <div className="grid grid-cols-4 gap-px rounded-xl overflow-hidden" style={{ background: 'var(--line)' }}>
                    <SumCell label="จัดตำแหน่งได้" value={locPlan.placements.length} accent="#d97706" big />
                    <SumCell label="VIN เดิมในระบบ" value={locPlan.matched} accent="var(--st-yard)" />
                    <SumCell label="สร้างใหม่" value={locPlan.placements.length - locPlan.matched} accent="var(--brand)" />
                    <SumCell label="ข้าม" value={locPlan.badLane.length + locPlan.rowFull.length + locPlan.dup + locParsed.noLane} accent="var(--st-pending)" />
                  </div>
                  {/* skip breakdown — say exactly WHY rows were skipped so a bad
                      file (wrong column / new lane format) is obvious at a glance */}
                  {(locParsed.noLane > 0 || locPlan.badLane.length > 0 || locPlan.rowFull.length > 0 || locPlan.dup > 0) && (
                    <div className="text-[11.5px] px-3 py-2 rounded-lg mt-2" style={{ background: 'var(--chip)', color: 'var(--muted)' }}>
                      สาเหตุที่ข้าม:
                      {locParsed.noLane > 0 && <> LaneNo ว่าง <b style={{ color: 'var(--text)' }}>{locParsed.noLane.toLocaleString()}</b> ·</>}
                      {locPlan.badLane.length > 0 && <> Lane อ่านไม่ได้ <b style={{ color: 'var(--st-damage)' }}>{locPlan.badLane.length.toLocaleString()}</b> (ตย.: {locPlan.badLane.slice(0, 3).map((r) => `"${r.lane}"`).join(', ')}) ·</>}
                      {locPlan.rowFull.length > 0 && <> ช่องเต็ม <b style={{ color: 'var(--text)' }}>{locPlan.rowFull.length.toLocaleString()}</b> ·</>}
                      {locPlan.dup > 0 && <> VIN ซ้ำในไฟล์ <b style={{ color: 'var(--text)' }}>{locPlan.dup.toLocaleString()}</b> (ใช้แถวล่าสุดของแต่ละคัน)</>}
                    </div>
                  )}
                  {/* per-block breakdown */}
                  {locPlan.byBlock.length > 0 && (
                    <div className="mt-2.5 flex flex-wrap gap-1.5">
                      {locPlan.byBlock.map(([b, n]) => (
                        <span key={b} className="badge" style={{ color: '#92400e', background: 'rgba(217,119,6,0.1)' }}>บล็อก {b} · {n.toLocaleString()} คัน</span>
                      ))}
                    </div>
                  )}
                  {/* sample of assigned positions */}
                  {locPlan.placements.length > 0 && (
                    <div className="text-[11.5px] mt-2" style={{ color: 'var(--muted)' }}>
                      ตัวอย่าง: {locPlan.placements.slice(0, 3).map((p) => `…${p.vin.slice(-6)} → ${pos(p)}`).join(' · ')}
                    </div>
                  )}
                  {locPlan.missingBlocks.length > 0 && (
                    <div className="text-[11.5px] px-3 py-2 rounded-lg mt-2 flex items-center gap-1.5" style={{ background: 'rgba(217,119,6,0.09)', color: '#92400e' }}>
                      <AlertTriangle size={12} className="shrink-0" />
                      <span>บล็อกที่ยังไม่มีในผังลานนี้: <b>{locPlan.missingBlocks.join(' · ')}</b> — สร้างบล็อกชื่อนี้ในหน้า Yard Plan เพื่อให้เห็นช่องจอด</span>
                    </div>
                  )}
                  <div className="flex items-center justify-between gap-2 mt-3 flex-wrap">
                    <span className="text-[12px]" style={{ color: 'var(--muted)' }}>
                      <b style={{ color: '#d97706' }}>{locPlan.placements.length.toLocaleString()}</b> คันจะถูกจอดเป็น Parked ตาม Lane
                      {locPlan.rowFull.length > 0 && <> · <b style={{ color: 'var(--st-pending)' }}>{locPlan.rowFull.length}</b> คันช่องเต็ม (เกิน 8)</>}
                    </span>
                    <div className="flex items-center gap-2">
                      <button className="btn" onClick={() => { setLocParsed(null); setLocFileName('') }}>ยกเลิก</button>
                      <button className="btn" style={{ background: '#d97706', color: '#fff' }} onClick={confirmLoc} disabled={!locPlan.placements.length}>
                        <CheckCircle2 size={15} /> ยืนยัน Update Location ({locPlan.placements.length.toLocaleString()})
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* ── Update Accessory (Installed / Uninstalled / CBU-Installed → Control Stock Sheet NG) ── */}
          <div className="panel mt-4 overflow-hidden fade-up">
            <div className="flex items-center gap-2 px-4 py-3 border-b hairline">
              <Package size={16} style={{ color: '#7c3aed' }} />
              <span className="font-semibold text-[14px]">Update Accessory</span>
              <span className="text-[12px] ml-auto" style={{ color: 'var(--muted)' }}>Installed / Uninstalled / CBU-Installed → Control Stock Sheet</span>
            </div>
            <div className="p-4">
              {!accParsed ? (
                <UploadRow
                  color="#7c3aed" soft="rgba(124,58,237,0.1)"
                  icon={<Package size={20} style={{ color: '#7c3aed' }} />}
                  title="ลากไฟล์ Vin list (Installed/Uninstalled/CBU-Installed Accessories) มาวาง หรือคลิก"
                  sub={<>ต้องมีคอลัมน์ <b>VIN</b> + <b>Uninstalled Accessories</b> — รายการที่ระบุว่าไม่ติดตั้งจะถูกบันทึกเป็น NG ใน Control Stock Sheet</>}
                  busy={accBusy} drag={accDrag} inputRef={accInputRef} onFile={handleAccFile} setDrag={setAccDrag}
                />
              ) : accPlan && (
                <div className="fade-up">
                  <div className="flex items-center gap-2 mb-3">
                    <FileSpreadsheet size={15} style={{ color: '#7c3aed' }} />
                    <span className="font-semibold text-[13.5px] clip">{accFileName}</span>
                    <span className="badge ml-auto" style={{ color: '#7c3aed', background: 'rgba(124,58,237,0.1)' }}>{accParsed.totalRows.toLocaleString()} VIN ในไฟล์</span>
                  </div>
                  <div className="grid grid-cols-5 gap-px rounded-xl overflow-hidden" style={{ background: 'var(--line)' }}>
                    <SumCell label="จะบันทึก NG" value={accPlan.toAddTotal} accent="#dc2626" big />
                    <SumCell label="รถที่พบในยาร์ด" value={accPlan.matched} accent="var(--st-yard)" />
                    <SumCell label="เพิ่งเข้ายาร์ด (จะลงทะเบียนให้)" value={accPlan.willRegister} accent="var(--brand)" />
                    <SumCell label="มี NG นี้อยู่แล้ว" value={accPlan.alreadyTotal} accent="var(--muted)" />
                    <SumCell label="ยังไม่ Gate-in" value={accPlan.notGatedIn} accent="var(--st-pending)" />
                  </div>
                  {accParsed.unmapped.length > 0 && (
                    <div className="text-[11.5px] px-3 py-2 rounded-lg mt-2 flex items-start gap-1.5" style={{ background: 'rgba(217,119,6,0.09)', color: '#92400e' }}>
                      <AlertTriangle size={12} className="shrink-0 mt-0.5" />
                      <span>ชื่ออุปกรณ์ในไฟล์ที่ยังไม่มีในเช็คลิสต์ Control Stock Sheet — ข้ามไป: <b>{accParsed.unmapped.join(' · ')}</b></span>
                    </div>
                  )}
                  {accParsed.skippedNoVin > 0 && (
                    <div className="text-[11.5px] mt-2" style={{ color: 'var(--muted)' }}>ข้ามแถวที่ไม่มี VIN {accParsed.skippedNoVin.toLocaleString()} แถว</div>
                  )}
                  <div className="flex items-center justify-between gap-2 mt-3 flex-wrap">
                    <span className="text-[12px]" style={{ color: 'var(--muted)' }}>
                      <b style={{ color: '#dc2626' }}>{accPlan.toAddTotal.toLocaleString()}</b> รายการจะถูกบันทึกเป็น Defect (NG) ใน Control Stock Sheet
                    </span>
                    <div className="flex items-center gap-2">
                      <button className="btn" onClick={() => { setAccParsed(null); setAccFileName('') }} disabled={accSaving}>ยกเลิก</button>
                      <button className="btn" style={{ background: accSaving ? '#a78bda' : '#7c3aed', color: '#fff' }} onClick={confirmAcc} disabled={accSaving || !accPlan.toAddTotal}>
                        {accSaving ? <><Loader2 size={15} className="animate-spin" /> กำลังบันทึก…</> : <><CheckCircle2 size={15} /> ยืนยัน Update Accessory ({accPlan.toAddTotal.toLocaleString()})</>}
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* ── Shuttle to multiple yards (destination decided at Gate-in, not on paper) ── */}
          <div className="panel mt-4 overflow-hidden fade-up">
            <div className="flex items-center gap-2 px-4 py-3 border-b hairline">
              <Truck size={16} style={{ color: '#0d9488' }} />
              <span className="font-semibold text-[14px]">Shuttle หลายยาร์ด</span>
              <span className="text-[12px] ml-auto" style={{ color: 'var(--muted)' }}>ยังไม่รู้ปลายทาง — ตัดสินตอน Gate-in จริง</span>
            </div>
            <div className="p-4">
              {!shuttleParsed ? (
                <UploadRow
                  color="#0d9488" soft="rgba(13,148,136,0.1)"
                  icon={<Truck size={20} style={{ color: '#0d9488' }} />}
                  title="ลากไฟล์ Vin list ที่ยังไม่รู้ว่าคันไหนไปยาร์ดไหน มาวาง หรือคลิก"
                  sub={<>แค่คอลัมน์ <b>VIN</b> ก็พอ — เลือกยาร์ดที่เป็นไปได้ทีหลัง รถจะขึ้นเป็น Pre Gate-in ที่ทุกยาร์ดที่เลือก จนกว่าจะขับเข้า Gate-in จริงที่ยาร์ดไหนยาร์ดหนึ่ง</>}
                  busy={shuttleBusy} drag={shuttleDrag} inputRef={shuttleInputRef} onFile={handleShuttleFile} setDrag={setShuttleDrag}
                />
              ) : (
                <div className="fade-up">
                  <div className="flex items-center gap-2 mb-3">
                    <FileSpreadsheet size={15} style={{ color: '#0d9488' }} />
                    <span className="font-semibold text-[13.5px] clip">{shuttleFileName}</span>
                    <span className="badge ml-auto" style={{ color: '#0d9488', background: 'rgba(13,148,136,0.1)' }}>{shuttleParsed.totalRows.toLocaleString()} VIN ในไฟล์</span>
                  </div>
                  <div className="grid grid-cols-2 gap-px rounded-xl overflow-hidden" style={{ background: 'var(--line)' }}>
                    <SumCell label="จะนำเข้าใหม่" value={shuttleNewRows.length} accent="#0d9488" big />
                    <SumCell label="ข้ามซ้ำ (มีในระบบแล้ว)" value={shuttleDupCount} accent="var(--muted)" />
                  </div>
                  {shuttleParsed.skippedNoVin > 0 && (
                    <div className="text-[11.5px] mt-2" style={{ color: 'var(--muted)' }}>ข้ามแถวที่ไม่มี VIN {shuttleParsed.skippedNoVin.toLocaleString()} แถว</div>
                  )}
                  <div className="mt-3">
                    <div className="text-[12px] font-semibold mb-1.5">เลือกยาร์ดที่เป็นไปได้ (อย่างน้อย 2 ยาร์ด)</div>
                    <div className="flex flex-wrap gap-1.5">
                      {sites.map((s) => {
                        const on = shuttleSites.includes(s.id)
                        return (
                          <button key={s.id} onClick={() => toggleShuttleSite(s.id)}
                            className="btn px-2.5 py-1 text-[12.5px]"
                            style={on ? { background: '#0d9488', color: '#fff', borderColor: '#0d9488' } : undefined}>
                            {on && <CheckCircle2 size={12} />} {s.name}
                          </button>
                        )
                      })}
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-2 mt-3 flex-wrap">
                    <span className="text-[12px]" style={{ color: 'var(--muted)' }}>
                      {shuttleSites.length < 2
                        ? 'เลือกยาร์ดอย่างน้อย 2 ยาร์ด'
                        : <>รถ <b style={{ color: '#0d9488' }}>{shuttleNewRows.length.toLocaleString()}</b> คัน จะรอ Gate-in ที่ {shuttleSites.map((id) => sites.find((s) => s.id === id)?.name ?? id).join(' / ')}</>}
                    </span>
                    <div className="flex items-center gap-2">
                      <button className="btn" onClick={() => { setShuttleParsed(null); setShuttleFileName(''); setShuttleSites([]) }} disabled={shuttleSaving}>ยกเลิก</button>
                      <button className="btn" style={{ background: shuttleSaving ? '#5eaba5' : '#0d9488', color: '#fff' }} onClick={confirmShuttle} disabled={shuttleSaving || shuttleSites.length < 2 || !shuttleNewRows.length}>
                        {shuttleSaving ? <><Loader2 size={15} className="animate-spin" /> กำลังบันทึก…</> : <><CheckCircle2 size={15} /> ยืนยัน Shuttle ({shuttleNewRows.length.toLocaleString()})</>}
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* side panel */}
        <div className="lg:col-span-2 space-y-4">
          <div className="panel p-5">
            <h3 className="font-semibold display flex items-center gap-2 mb-3"><Table2 size={16} style={{ color: 'var(--brand)' }} /> สรุปการนำเข้า</h3>
            {parsed ? (
              <>
                <div className="text-[12px] font-semibold mb-2 flex items-center gap-1.5" style={{ color: 'var(--muted)' }}><Car size={13} /> แยกตามรุ่น</div>
                <div className="space-y-1.5 mb-4">
                  {breakdown.models.slice(0, 6).map(([id, n]) => (
                    <div key={id} className="flex items-center justify-between text-[12.5px]"><span>{id}</span><span className="font-semibold tabular">{n.toLocaleString()}</span></div>
                  ))}
                </div>
                <div className="text-[12px] font-semibold mb-2 flex items-center gap-1.5" style={{ color: 'var(--muted)' }}><MapPin size={13} /> แยกตามลาน</div>
                <div className="space-y-1.5">
                  {breakdown.locs.slice(0, 7).map(([id, n]) => (
                    <div key={id} className="flex items-center justify-between text-[12.5px]"><span className="clip">{id}</span><span className="font-semibold tabular">{n.toLocaleString()}</span></div>
                  ))}
                </div>
              </>
            ) : (
              <div className="text-[13px]" style={{ color: 'var(--muted)' }}>
                <div className="flex items-center gap-2 mb-2"><Database size={15} style={{ color: 'var(--brand)' }} /><b style={{ color: 'var(--text)' }}>{rowCount.toLocaleString()}</b> คันในระบบตอนนี้</div>
                {lastImport && <div className="text-[12px]" style={{ color: 'var(--faint)' }}>นำเข้าล่าสุด: {new Date(lastImport.at).toLocaleString('th-TH')} ({lastImport.inYard.toLocaleString()} คัน)</div>}
                <p className="mt-2">อัปโหลดไฟล์เพื่อดูสรุปก่อนยืนยัน — ข้อมูลจะเก็บถาวรในเครื่อง (IndexedDB) และเปิดดู/แก้ไขได้ที่หน้า <b style={{ color: 'var(--brand)' }}>รายการรถ</b></p>
              </div>
            )}
          </div>

          {vehicleCount > 0 && (
            <div className="panel p-5">
              <div className="flex items-center justify-between">
                <div>
                  <div className="font-semibold text-[14px]">ล้างข้อมูลรายการรถ (เฉพาะยาร์ดนี้)</div>
                  <div className="text-[12px] mt-0.5" style={{ color: 'var(--muted)' }}>ลบรถของยาร์ด {curSiteName} ออกจากระบบ — ยาร์ดอื่นไม่ถูกลบ</div>
                </div>
                <button className="btn btn-danger" onClick={() => {
                  if (!window.confirm(`ยืนยันลบข้อมูลรถของยาร์ด "${curSiteName}" ?\n(ข้อมูลยาร์ดอื่นจะไม่ถูกลบ)`)) return
                  if (window.prompt('การลบย้อนกลับไม่ได้ — พิมพ์คำว่า ลบ เพื่อยืนยัน') !== 'ลบ') { toast('err', 'ยกเลิก — ข้อความยืนยันไม่ตรง'); return }
                  clearEverything()
                }}><Trash2 size={15} /></button>
              </div>
            </div>
          )}

          <div className="panel p-4">
            <div className="text-[12px] font-semibold mb-2" style={{ color: 'var(--muted)' }}>เครื่องมือ (เดโม่)</div>
            <div className="flex gap-2">
              <button className="btn flex-1" onClick={downloadTemplate}><Download size={14} /> เทมเพลต</button>
              <button className="btn flex-1" onClick={() => { loadSample(); toast('ok', 'โหลดข้อมูลตัวอย่างหน้าอื่นแล้ว') }}><Sparkles size={14} /> ข้อมูลตัวอย่าง</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

/** Compact single-row uploader — icon + title/sub + a pick button, drag-droppable.
 *  Replaces the old tall dashed dropzones so the Import page stacks in far less space. */
function UploadRow({
  color, soft, icon, title, sub, busy, drag, inputRef, onFile, setDrag,
}: {
  color: string
  soft: string
  icon: ReactNode
  title: string
  sub: ReactNode
  busy: boolean
  drag: boolean
  inputRef: RefObject<HTMLInputElement>
  onFile: (f: File) => void
  setDrag: (b: boolean) => void
}) {
  return (
    <div
      className="flex items-center gap-3 rounded-xl cursor-pointer transition-colors px-3.5 py-2.5"
      style={{ border: '1.5px dashed', borderColor: drag ? color : 'var(--line-strong)', background: drag ? soft : 'transparent' }}
      onClick={() => inputRef.current?.click()}
      onDragOver={(e) => { e.preventDefault(); setDrag(true) }}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => { e.preventDefault(); setDrag(false); const f = e.dataTransfer.files[0]; if (f) onFile(f) }}
    >
      <div className="w-10 h-10 rounded-[10px] flex items-center justify-center shrink-0" style={{ background: soft }}>
        {busy ? <Loader2 size={20} className="animate-spin" style={{ color }} /> : icon}
      </div>
      <div className="min-w-0 flex-1">
        <div className="font-semibold text-[13.5px] clip">{busy ? 'กำลังอ่านไฟล์…' : title}</div>
        <div className="text-[11.5px] mt-0.5 clip" style={{ color: 'var(--muted)' }}>{sub}</div>
      </div>
      <div className="btn shrink-0" style={{ pointerEvents: 'none', color }}><UploadCloud size={14} /> เลือกไฟล์</div>
      <input ref={inputRef} type="file" accept=".xlsx,.xls,.csv" className="hidden"
        onChange={(e) => { const f = e.target.files?.[0]; if (f) onFile(f); e.target.value = '' }} />
    </div>
  )
}

function SumCell({ label, value, accent, big }: { label: string; value: number; accent: string; big?: boolean }) {
  return (
    <div className="p-4 text-center" style={{ background: 'var(--panel)' }}>
      <div className={big ? 'display font-bold tabular' : 'display font-bold tabular'} style={{ color: accent, fontSize: big ? 30 : 22 }}>{value.toLocaleString()}</div>
      <div className="text-[11px] mt-0.5" style={{ color: 'var(--muted)' }}>{label}</div>
    </div>
  )
}
