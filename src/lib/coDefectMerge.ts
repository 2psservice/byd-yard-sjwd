/**
 * Co-Inspection import × a wound recorded in the app (07/12).
 *
 * When the SAME wound is both recorded at a station (walk-around / PDI / PM / mechanic — it carries
 * the photos) and listed in the Co-Inspection file, the import keeps the app's record and skips the
 * file's copy. It used to skip the file's copy WHOLE, so the file's Status Repair never reached the
 * car: a wound the file had as "Accept" since November stayed "Waiting Repair" in the system for good,
 * and its Cat (Repair) / Incharge / From-Stock stayed blank.
 *
 * `adoptFromFile` says what the app's record takes from the file's rows of the same wound:
 *  - blanks (Cat NG, Cat (Repair), Incharge, From/Stock) are filled from the file;
 *  - an OPEN wound is closed with the file's status + repair date when the file's LATEST row of that
 *    wound (the one found last — PDI first, then PM …) is closed, and its repair is not older than the
 *    wound itself (or than a person re-opening it in the app) — a wound found again after the file's
 *    repair stays open.
 * A wound a person already closed in the app is never re-opened or re-labelled from here.
 */
import { canonRepairStatus } from './repairStatus'
import type { Damage } from '../types'
import type { DefectRow } from './excelTracking'

export const CO_IMPORT_BY = 'Co-Inspection Import'

const dayStart = (ts: number) => new Date(ts).setHours(0, 0, 0, 0)
/** status as the screens show it: blank + a repair date reads as repaired */
const statusOf = (d: Pick<Damage, 'statusRepair' | 'repairDate'>) =>
  canonRepairStatus(d.statusRepair ?? (d.repairDate ? 'Repaired' : 'Waiting Repair'))
const isOpen = (d: Pick<Damage, 'statusRepair' | 'repairDate'>) => statusOf(d) === 'Waiting Repair'
export const isOpenStatus = isOpen

/** The file's current row of one wound: the one found last; on the same day, the one lower in the file. */
export function latestFileRow<T extends Pick<Damage, 'at'>>(rows: T[]): T {
  return rows.reduce((a, b) => (b.at >= a.at ? b : a))
}

export function adoptFromFile(inApp: Damage, twins: Damage[], now: number): Partial<Damage> | null {
  if (!twins.length) return null
  const patch: Partial<Damage> = {}

  const catNG = twins.find((t) => t.categoryNG)?.categoryNG
  if (!inApp.categoryNG && catNG) patch.categoryNG = catNG
  const catRepair = twins.find((t) => t.categoryRepair)?.categoryRepair
  if (!inApp.categoryRepair && catRepair) patch.categoryRepair = catRepair
  const incharge = twins.find((t) => t.incharge)?.incharge
  if (!inApp.incharge && incharge) patch.incharge = incharge
  const note = twins.find((t) => t.note)?.note
  if (!inApp.note && note) patch.note = note

  const latest = latestFileRow(twins)
  if (isOpen(inApp) && !isOpen(latest)) {
    // a person re-opening the wound in the app is newer than any repair the file recorded before it
    const hist = inApp.repairHistory ?? []
    const last = hist[hist.length - 1]
    const reopenedAt = last && last.by !== CO_IMPORT_BY && canonRepairStatus(last.status) === 'Waiting Repair' ? last.at : 0
    const since = dayStart(Math.max(inApp.at, reopenedAt))
    if ((latest.repairDate ?? latest.at) >= since) {
      const status = latest.statusRepair ?? 'Repaired'
      patch.statusRepair = status
      if (latest.repairDate) patch.repairDate = latest.repairDate
      patch.repairedBy = CO_IMPORT_BY
      patch.repairHistory = [...hist, { status, from: inApp.statusRepair, at: now, by: CO_IMPORT_BY }]
    }
  }
  return Object.keys(patch).length ? patch : null
}

/**
 * A file row carried over onto the system's earlier record of the same wound (07/12).
 * Keeps what only the app has (photos, remark, Thai labels, the status trail).
 * The admin's rule: when the system has the wound repaired (Repaired / Accept / ACC …) and the file still
 * says Waiting Repair, the system's repaired status stays — the file is often updated later than the yard.
 * Any other status change in the file is taken, and written into the status trail.
 */
export function carryOver(file: Damage, base: Damage, now: number): { dmg: Damage; keptRepaired: boolean } {
  let dmg: Damage = {
    ...file,
    photo: file.photo ?? base.photo,
    photos: file.photos?.length ? file.photos : base.photos,
    remark: file.remark ?? base.remark,
    note: file.note ?? base.note,
    areaTh: file.areaTh ?? base.areaTh,
    itemTh: file.itemTh ?? base.itemTh,
  }
  const hist = base.repairHistory ?? []
  if (!isOpen(base) && isOpen(file)) {
    return { dmg: { ...dmg, statusRepair: base.statusRepair, repairDate: base.repairDate, repairedBy: base.repairedBy, repairHistory: hist }, keptRepaired: true }
  }
  if (file.statusRepair && base.statusRepair && file.statusRepair !== base.statusRepair) {
    dmg = { ...dmg, repairHistory: [...hist, { status: file.statusRepair, from: base.statusRepair, at: now, by: CO_IMPORT_BY }] }
  } else if (!file.statusRepair && base.statusRepair) {
    dmg = { ...dmg, statusRepair: base.statusRepair, repairDate: base.repairDate, repairedBy: base.repairedBy, repairHistory: hist }
  } else {
    dmg = { ...dmg, repairHistory: hist }
  }
  return { dmg, keptRepaired: false }
}

/** A person has worked on this record in the app: a status change, a photo or a remark.
 *  Such a record is kept even when its row is no longer in the Co file (admin, 08/12). */
export function touchedByPerson(d: Pick<Damage, 'photo' | 'photos' | 'remark' | 'repairHistory'>): boolean {
  return !!(d.photos?.length || d.photo) || !!d.remark?.trim() || (d.repairHistory ?? []).some((h) => h.by !== CO_IMPORT_BY)
}

/**
 * The file lists one wound on several rows (found at PDI, again at PM …) and only the latest is closed:
 * the older rows are closed the same way (admin, 08/12) — they are the same wound, and an old row left
 * at Waiting Repair kept the car NG. Changes `rows` in place; returns the ids it closed.
 */
export function closeByLatestRow(rows: Damage[], now: number): Set<string> {
  const groups = new Map<string, Damage[]>()
  for (const r of rows) {
    const k = `${r.source}|${r.area.toLowerCase().replace(/\s+/g, '')}|${(r.item || r.type).toLowerCase().replace(/\s+/g, '')}`
    const g = groups.get(k); if (g) g.push(r); else groups.set(k, [r])
  }
  const closed = new Set<string>()
  for (const g of groups.values()) {
    if (g.length < 2) continue
    const latest = latestFileRow(g)
    if (isOpen(latest)) continue
    const status = latest.statusRepair ?? 'Repaired'
    for (const r of g) {
      if (r === latest || !isOpen(r)) continue
      r.statusRepair = status
      r.repairDate = latest.repairDate
      r.repairedBy = CO_IMPORT_BY
      r.repairHistory = [{ status, from: 'Waiting Repair', at: now, by: CO_IMPORT_BY }]
      closed.add(r.id)
    }
  }
  return closed
}

/** The import's rule for "the same wound as one recorded in the app": position (EN / TH) × defect (type / EN /
 *  TH), spaces and case ignored. A file row sharing any of these keys with an in-app record is that record's
 *  copy — the import skips it (and removes an earlier-imported copy). */
const twinTxt = (s?: string) => (s ?? '').toLowerCase().replace(/\s+/g, '')
export function twinKeys(d: Pick<Damage, 'area' | 'areaTh' | 'type' | 'item' | 'itemTh'>): string[] {
  const out: string[] = []
  for (const a of [d.area, d.areaTh]) for (const t of [d.type, d.item, d.itemTh]) {
    const na = twinTxt(a), nt = twinTxt(t)
    if (na && nt && na !== '—' && nt !== '—') out.push(`${na}|${nt}`)
  }
  return out
}
export const FILE_DEFECT_SOURCES = new Set(['yardDefect', 'factoryDefect', 'whaleDefect'])

/** one wound of one car as the file names it: same sheet, position, defect and day found */
export const fileWoundKey = (d: Pick<Damage, 'source' | 'area' | 'item' | 'type' | 'at'>): string =>
  `${d.source}|${d.area.toLowerCase().replace(/\s+/g, '')}|${(d.item || d.type).toLowerCase().replace(/\s+/g, '')}|${dayStart(d.at)}`

// ── Defect import helpers (Defect-Yard / Defect-Factory → Damage) ───────────
function defHash(s: string): string {
  let h = 5381
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0
  return (h >>> 0).toString(36)
}
const DEF_MONTHS: Record<string, number> = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 }
export function parseDefDate(s?: string): number | undefined {
  if (!s) return undefined
  const t = s.trim(); if (!t) return undefined
  let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/)            // 2026-06-29
  if (m) return new Date(+m[1], +m[2] - 1, +m[3]).getTime()
  m = t.match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2,4})$/)    // 29/06/2026 (d/m/y)
  if (m) { const y = +m[3] < 100 ? 2000 + +m[3] : +m[3]; return new Date(y, +m[2] - 1, +m[1]).getTime() }
  m = t.match(/^(\d{1,2})[-\s]([A-Za-z]{3})[A-Za-z]*[-\s](\d{2,4})$/) // 29-Jun-26
  if (m) { const mo = DEF_MONTHS[m[2].toLowerCase()]; if (mo != null) { const y = +m[3] < 100 ? 2000 + +m[3] : +m[3]; return new Date(y, mo, +m[1]).getTime() } }
  return undefined
}
/** Map a defect-sheet row to a Damage. Deterministic id → re-import replaces, no
 *  dupes. The id hashes EVERY field so two rows that differ in any column (e.g.
 *  category / incharge / status) stay distinct — only byte-identical rows share a
 *  base id, and importDefects then suffixes those so none are lost. */
export function defectToDamage(def: DefectRow): Damage {
  const id = `df_${def.source}_${defHash([
    def.vin, def.position ?? '', def.defect ?? '', def.date ?? '',
    def.categoryNG ?? '', def.categoryRepair ?? '', def.incharge ?? '',
    def.statusRepair ?? '', def.repairDate ?? '', def.from ?? '',
    def.stockOfStatus ?? '', def.model ?? '', def.remark ?? '',
  ].join('|'))}`
  return {
    id,
    area: def.position || '—',
    // Defect/NG text; when the source cell is blank fall back to category → position
    // → '—' so the row is never the ugly literal "defect"
    type: def.defect || def.categoryNG || def.position || '—',
    item: def.defect || undefined,
    severity: /heavy/i.test(def.categoryNG ?? '') ? 'major' : 'minor',
    at: parseDefDate(def.date) ?? Date.now(),
    by: def.source === 'yard' ? 'Defect-Yard' : def.source === 'factory' ? 'Defect-Factory' : 'Defect-Whale',
    source: def.source === 'yard' ? 'yardDefect' : def.source === 'factory' ? 'factoryDefect' : 'whaleDefect',
    note: [def.from, def.stockOfStatus, def.remark].filter(Boolean).join(' · ') || undefined,
    categoryNG: (def.categoryNG as Damage['categoryNG']) || undefined,
    categoryRepair: (def.categoryRepair as Damage['categoryRepair']) || undefined,
    incharge: (def.incharge as Damage['incharge']) || undefined,
    statusRepair: (def.statusRepair as Damage['statusRepair']) || undefined,
    repairDate: parseDefDate(def.repairDate),
  }
}
