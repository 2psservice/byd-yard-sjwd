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
 *  - an OPEN wound is closed with the file's status + repair date when every file row of that wound
 *    is closed, and the file's repair is not older than the wound itself (or than a person re-opening
 *    it in the app) — a wound found again after the file's repair stays open.
 * A wound a person already closed in the app is never re-opened or re-labelled from here.
 */
import { canonRepairStatus } from './repairStatus'
import type { Damage } from '../types'

export const CO_IMPORT_BY = 'Co-Inspection Import'

const dayStart = (ts: number) => new Date(ts).setHours(0, 0, 0, 0)
/** status as the screens show it: blank + a repair date reads as repaired */
const statusOf = (d: Pick<Damage, 'statusRepair' | 'repairDate'>) =>
  canonRepairStatus(d.statusRepair ?? (d.repairDate ? 'Repaired' : 'Waiting Repair'))
const isOpen = (d: Pick<Damage, 'statusRepair' | 'repairDate'>) => statusOf(d) === 'Waiting Repair'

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

  if (isOpen(inApp) && twins.every((t) => !isOpen(t))) {
    // a person re-opening the wound in the app is newer than any repair the file recorded before it
    const hist = inApp.repairHistory ?? []
    const last = hist[hist.length - 1]
    const reopenedAt = last && last.by !== CO_IMPORT_BY && canonRepairStatus(last.status) === 'Waiting Repair' ? last.at : 0
    const since = dayStart(Math.max(inApp.at, reopenedAt))
    const covering = twins.filter((t) => (t.repairDate ?? t.at) >= since)
    if (covering.length) {
      const pick = covering.reduce((a, b) => ((b.repairDate ?? 0) >= (a.repairDate ?? 0) ? b : a))
      const status = pick.statusRepair ?? 'Repaired'
      patch.statusRepair = status
      if (pick.repairDate) patch.repairDate = pick.repairDate
      patch.repairedBy = CO_IMPORT_BY
      patch.repairHistory = [...hist, { status, from: inApp.statusRepair, at: now, by: CO_IMPORT_BY }]
    }
  }
  return Object.keys(patch).length ? patch : null
}
