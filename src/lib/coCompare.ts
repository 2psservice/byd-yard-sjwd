/**
 * Compare the system's defects with a Co-Inspection file (07/12).
 *
 * Damages → "เทียบไฟล์ Co": the admin picks the Co file, and each car of this yard is compared wound by
 * wound. A wound = one position + one defect on one car. Rows of the same wound (found at PDI, again
 * at PM …) count once, and the file's status is its LATEST row's — the same rule the import uses.
 *
 *   onlySystem   the system has the wound, the file does not
 *   onlyFile     the file has the wound, the system does not
 *   statusDiff   both have it, the status differs (waiting / repaired / accepted)
 *
 * Read-only: nothing here writes to the car or the cloud.
 */
import { canonRepairStatus, isStockOrAccessoryItem } from './repairStatus'
import { defectBilingual, partBilingual } from './damageLabel'
import { defectToDamage, latestFileRow, touchedByPerson } from './coDefectMerge'
import { hasLeftGate } from './carStatus'
import type { DefectRow, TrackRow } from './excelTracking'
import type { Damage, Unit } from '../types'

export type StatusClass = 'open' | 'repaired' | 'acc' | 'other'
/** Waiting Repair / Repaired / any accept (Accept, ACC BYD, ACC SJWD, ACC REVER, OK-Accept) */
export function statusClass(d: Pick<Damage, 'statusRepair' | 'repairDate'>): StatusClass {
  const s = canonRepairStatus(d.statusRepair ?? (d.repairDate ? 'Repaired' : 'Waiting Repair'))
  if (s === 'Waiting Repair') return 'open'
  if (/repaired/i.test(s)) return 'repaired'
  if (/acc/i.test(s)) return 'acc'
  return 'other'
}
export const statusText = (d: Pick<Damage, 'statusRepair' | 'repairDate'>) =>
  canonRepairStatus(d.statusRepair ?? (d.repairDate ? 'Repaired' : 'Waiting Repair'))

export interface Wound {
  vin: string
  model: string
  /** position / defect as people read them — the file's own words for a file wound */
  position: string
  defect: string
  /** the record whose status counts: system = an open one if any, else the latest repaired; file = latest row */
  current: Damage
  /** every record of this wound (system damages, or file rows) */
  records: Damage[]
  keys: Set<string>
}
export interface StatusDiff { vin: string; model: string; system: Wound; file: Wound }

export interface CoCompareResult {
  onlySystem: Wound[]
  onlyFile: Wound[]
  statusDiff: StatusDiff[]
  /** wounds that match in both, status included */
  same: number
  /** cars compared (this yard, and still in the yard unless includeGone) */
  cars: number
  /** file cars that are not in this yard — not compared */
  otherYardCars: number
  /** cars of this yard that already left (Gate out) — not compared unless includeGone */
  goneCars: number
}

const norm = (s?: string) => (s ?? '').toLowerCase().replace(/[\s._\-/()]+/g, '')

// a real Co file has tens of thousands of rows naming the same few hundred parts / defects —
// look each wording up in the master list once
const partCache = new Map<string, string>(), defectCache = new Map<string, string>()
const partEn = (d: Damage) => {
  const k = `${d.area}\u0000${d.areaTh ?? ''}`
  let v = partCache.get(k); if (v === undefined) { v = partBilingual(d).en; partCache.set(k, v) }
  return v
}
const defectEn = (d: Damage) => {
  const k = `${d.item ?? ''}\u0000${d.itemTh ?? ''}\u0000${d.type}\u0000${d.note ?? ''}`
  let v = defectCache.get(k); if (v === undefined) { v = defectBilingual(d).en; defectCache.set(k, v) }
  return v
}

/** every way this wound can be named: the master-list English pair, and the raw texts (EN / TH) */
function woundKeys(d: Damage): Set<string> {
  const keys = new Set<string>()
  const add = (a?: string, t?: string) => { const na = norm(a), nt = norm(t); if (na && nt && na !== '—' && nt !== '—') keys.add(`${na}|${nt}`) }
  add(partEn(d), defectEn(d))
  for (const a of [d.area, d.areaTh]) for (const t of [d.type, d.item, d.itemTh]) add(a, t)
  return keys
}

function groupWounds(vin: string, model: string, list: Damage[], side: 'system' | 'file'): Wound[] {
  const byKey = new Map<string, Damage[]>()
  for (const d of list) {
    const k = `${norm(partEn(d))}|${norm(defectEn(d))}`
    const g = byKey.get(k); if (g) g.push(d); else byKey.set(k, [d])
  }
  return [...byKey.values()].map((records) => {
    let current: Damage
    if (side === 'file') current = latestFileRow(records)
    else {
      const open = records.filter((r) => statusClass(r) === 'open')
      current = open.length ? latestFileRow(open) : records.reduce((a, b) => ((b.repairDate ?? b.at) >= (a.repairDate ?? a.at) ? b : a))
    }
    const keys = new Set<string>()
    for (const r of records) for (const k of woundKeys(r)) keys.add(k)
    const position = side === 'file' ? current.area : partEn(current)
    const defect = side === 'file' ? (current.item || current.type) : defectEn(current)
    return { vin, model, position, defect, current, records, keys }
  })
}

export function compareCoFile(opts: {
  units: Unit[]
  fileDefects: DefectRow[]
  /** VINs the file's Tracking Status sheet says have left */
  fileGoneVins: Set<string>
  /** the system's tracking rows (Gate out lives there) */
  trackRows: Record<string, TrackRow>
  includeGone: boolean
}): CoCompareResult {
  const { units, fileDefects, fileGoneVins, trackRows, includeGone } = opts
  partCache.clear(); defectCache.clear() // the master list can be edited between two compares
  const unitByVin = new Map(units.map((u) => [u.vin, u]))
  const fileByVin = new Map<string, Damage[]>()
  const otherYard = new Set<string>()
  for (const row of fileDefects) {
    if (!unitByVin.has(row.vin)) { otherYard.add(row.vin); continue }
    const d = defectToDamage(row)
    const l = fileByVin.get(row.vin); if (l) l.push(d); else fileByVin.set(row.vin, [d])
  }

  const res: CoCompareResult = { onlySystem: [], onlyFile: [], statusDiff: [], same: 0, cars: 0, otherYardCars: otherYard.size, goneCars: 0 }
  for (const u of units) {
    const tr = trackRows[u.vin]
    const gone = u.status === 'DEPARTED' || fileGoneVins.has(u.vin) || (!!tr && hasLeftGate(tr.cells))
    if (gone) { res.goneCars++; if (!includeGone) continue }
    res.cars++
    const model = tr?.cells['Model'] || u.modelName
    const sys = groupWounds(u.vin, model, u.damages.filter((d) => !isStockOrAccessoryItem(d)), 'system')
    const file = groupWounds(u.vin, model, fileByVin.get(u.vin) ?? [], 'file')
    const fileLeft = new Set(file)
    for (const s of sys) {
      const f = file.find((w) => fileLeft.has(w) && [...s.keys].some((k) => w.keys.has(k)))
      if (!f) { res.onlySystem.push(s); continue }
      fileLeft.delete(f)
      if (statusClass(s.current) === statusClass(f.current)) res.same++
      else res.statusDiff.push({ vin: u.vin, model, system: s, file: f })
    }
    // a file wound left over that still shares a key with one of the car's wounds is another naming of a
    // wound the system has (the import also takes it for that wound's copy) — not a missing one
    for (const f of fileLeft) if (!sys.some((s) => [...s.keys].some((k) => f.keys.has(k)))) res.onlyFile.push(f)
  }
  // the most actionable first: system still waiting while the file has it closed
  const rank = (d: StatusDiff) => (statusClass(d.system.current) === 'open' ? 0 : statusClass(d.file.current) === 'open' ? 1 : 2)
  res.statusDiff.sort((a, b) => rank(a) - rank(b))
  return res
}

/** One wound the admin may set to the file's status with "แก้ไขระบบให้ตรงไฟล์" (08/12). */
export interface FileFix { vin: string; ids: string[]; status: string; repairDate?: number }

const dayStart = (ts: number) => new Date(ts).setHours(0, 0, 0, 0)

/**
 * The status differences the button may fix: the system still waits while the file has the wound closed.
 * Never the other way round — a system that says repaired is ahead of a file not yet updated (admin, 08/12).
 * A system record found after the file's repair date is the wound found again: it stays open (`refound`).
 */
/** One row's own "แก้แผลนี้ตามไฟล์" (08/12): every waiting record of the wound, the re-found ones too —
 *  the admin has looked at that row. null when the row is not waiting-in-system / closed-in-file. */
export function fixForDiff(d: StatusDiff): FileFix | null {
  if (statusClass(d.system.current) !== 'open' || statusClass(d.file.current) === 'open') return null
  const open = d.system.records.filter((r) => statusClass(r) === 'open')
  return open.length ? { vin: d.vin, ids: open.map((r) => r.id), status: d.file.current.statusRepair ?? 'Repaired', repairDate: d.file.current.repairDate } : null
}

export function fixesFromFile(diffs: StatusDiff[]): { fixes: FileFix[]; refound: number } {
  const fixes: FileFix[] = []
  let refound = 0
  for (const d of diffs) {
    if (statusClass(d.system.current) !== 'open' || statusClass(d.file.current) === 'open') continue
    const fileTs = d.file.current.repairDate ?? d.file.current.at
    const open = d.system.records.filter((r) => statusClass(r) === 'open')
    const ok = open.filter((r) => dayStart(r.at) <= fileTs)
    refound += open.length - ok.length
    if (ok.length) fixes.push({ vin: d.vin, ids: ok.map((r) => r.id), status: d.file.current.statusRepair ?? 'Repaired', repairDate: d.file.current.repairDate })
  }
  return { fixes, refound }
}

/** true when the button leaves this difference alone because the system found the wound after the file's repair */
export function isRefound(d: StatusDiff): boolean {
  if (statusClass(d.system.current) !== 'open' || statusClass(d.file.current) === 'open') return false
  const fileTs = d.file.current.repairDate ?? d.file.current.at
  return d.system.records.filter((r) => statusClass(r) === 'open').every((r) => dayStart(r.at) > fileTs)
}

/** how a status difference reads to people */
export function diffKind(d: StatusDiff): string {
  const s = statusClass(d.system.current), f = statusClass(d.file.current)
  if (s === 'open') return 'ระบบยังรอซ่อม · ไฟล์ปิดแล้ว'
  if (f === 'open') return 'ระบบปิดแล้ว · ไฟล์ยังรอซ่อม'
  return 'ปิดทั้งคู่ แต่คนละแบบ'
}

/** The file lists this wound more than once and an older row is still Waiting Repair while the latest is
 *  closed. The import turns each file row into its own defect, so the system keeps that old row open. */
export function fileHasStaleOpenRow(d: StatusDiff): boolean {
  return statusClass(d.file.current) !== 'open' && d.file.records.some((r) => r !== d.file.current && statusClass(r) === 'open')
}

/** a short date as the Co file writes it: 9 Nov 26 */
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
export const coDay = (ts?: number): string => {
  if (!ts) return ''
  const d = new Date(ts)
  return `${d.getDate()} ${MON[d.getMonth()]} ${String(d.getFullYear()).slice(2)}`
}

/** where a system wound came from */
export function systemOrigin(d: Damage): string {
  if (d.source === 'yardDefect' || d.source === 'factoryDefect' || d.source === 'whaleDefect') return touchedByPerson(d) ? 'ไฟล์ Co รอบก่อน · มีคนแก้ในระบบ' : 'ไฟล์ Co รอบก่อน'
  const where = d.station || ({ walkaround: 'Gate-in', pdi: 'PDI/PM', mechanic: 'ช่าง', update: 'แอดมิน', walkcheck: 'Walk check', manual: 'แอดมิน' } as Record<string, string>)[d.source ?? ''] || 'Gate-in'
  return `บันทึกในแอป · ${where}`
}
