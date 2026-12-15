/**
 * Self drive — a car driven on the road by a person from one yard (or the factory) to another (09/12).
 *
 * The move itself is the ordinary yard transfer (Gate-out with the destination yard → Pre Gate-in there →
 * Gate-in). What a self drive adds is a record of the drive: who drove, from where, when it left and
 * arrived, and the dashboard (photo, mileage, battery) at both ends — so the km driven and any wound found
 * at the destination's gate can be put down to the drive or not.
 *
 * Kept in cells of the car's sheet row. None of them is trip-scoped (lib/tripHistory), so they ride along
 * when the origin yard's round is closed, and the destination fills in the arrival.
 */
import { deriveCarStatus } from './carStatus'

export const SD = {
  flag: 'Self Drive', from: 'Self Drive From', to: 'Self Drive To', driver: 'Self Drive Driver',
  outAt: 'Self Drive Out At', outKm: 'Self Drive Out Km', outSoc: 'Self Drive Out SOC', outPhoto: 'Self Drive Out Photo',
  inAt: 'Self Drive In At', inKm: 'Self Drive In Km', inSoc: 'Self Drive In SOC', inPhoto: 'Self Drive In Photo',
  // tyre pressures at each end, "FL / FR / RL / RR" (the car's own Tire Pressure cells only keep the latest)
  outTire: 'Self Drive Out Tire', inTire: 'Self Drive In Tire',
  // every finished self drive of the car (JSON list, oldest first) — the cells above only hold the latest
  log: 'Self Drive Log',
  // round-scoped: "this waiting round was opened by the self drive that left at <Out At>"
  open: 'Self Drive Open',
} as const

export interface SelfDrive {
  from: string; to: string; driver: string
  outAt?: number; outKm?: number; outSoc?: number; outPhoto?: string; outTire?: string
  inAt?: number; inKm?: number; inSoc?: number; inPhoto?: string; inTire?: string
  /** km on the road (arrival odometer − departure odometer), when both are known */
  driven?: number
  /** battery points used on the road */
  socUsed?: number
}

const n = (v?: string) => { const x = Number(String(v ?? '').replace(/[^\d.]/g, '')); return String(v ?? '').trim() && Number.isFinite(x) ? x : undefined }
const t = (v?: string) => { const x = parseInt(String(v ?? ''), 10); return Number.isFinite(x) && x > 0 ? x : undefined }

export function selfDriveOf(cells?: Record<string, string> | null): SelfDrive | null {
  if (!cells || (cells[SD.flag] ?? '').trim() !== 'Y') return null
  const d: SelfDrive = {
    from: (cells[SD.from] ?? '').trim(), to: (cells[SD.to] ?? '').trim(), driver: (cells[SD.driver] ?? '').trim(),
    outAt: t(cells[SD.outAt]), outKm: n(cells[SD.outKm]), outSoc: n(cells[SD.outSoc]), outPhoto: cells[SD.outPhoto] || undefined, outTire: cells[SD.outTire] || undefined,
    inAt: t(cells[SD.inAt]), inKm: n(cells[SD.inKm]), inSoc: n(cells[SD.inSoc]), inPhoto: cells[SD.inPhoto] || undefined, inTire: cells[SD.inTire] || undefined,
  }
  if (d.outKm != null && d.inKm != null) d.driven = Math.round((d.inKm - d.outKm) * 10) / 10
  if (d.outSoc != null && d.inSoc != null) d.socUsed = Math.round((d.outSoc - d.inSoc) * 10) / 10
  return d
}

const sameName = (a?: string, b?: string) => (a ?? '').trim().toLowerCase().replace(/\s+/g, ' ') === (b ?? '').trim().toLowerCase().replace(/\s+/g, ' ')

/**
 * Left on a self drive and not received yet.
 *
 * The Self drive cells are not cleared when a round closes (they are the record of the drive), so a blank
 * "In At" alone would stay true forever after a drive that was cancelled by the admin, received on an old
 * build, or settled by a file import — and an ordinary Gate-in of that car, weeks later, would be asked
 * for a Self drive arrival. The car is on the road only while ALL of these hold:
 *   - it waits at a gate (Pre Gate-in)
 *   - that waiting round is the one this drive opened: the round-scoped mark "Self Drive Open" carries the
 *     drive's own departure time (lib/tripHistory closes it away with the round)
 *   - the row still belongs to the yard the car is driven to (moving it back cancels the drive)
 */
export const awaitingArrival = (cells?: Record<string, string> | null): boolean => {
  const d = selfDriveOf(cells)
  if (!d || !d.outAt || d.inAt) return false
  if (deriveCarStatus(cells!) !== 'Pre Gate-in') return false
  if ((cells![SD.open] ?? '').trim() !== String(d.outAt)) return false
  return sameName(cells!['Location yard'], d.to)
}

/**
 * 15/12: the driver pressed "ถึงแล้ว" — the drive is over and the car waits at THIS round's gate (Pre Gate-in)
 * for an ordinary Gate-in. The gate must not record a drive of its own over it ("came by itself").
 */
export const drivenInAwaitingGate = (cells?: Record<string, string> | null): boolean => {
  const d = selfDriveOf(cells)
  if (!d?.outAt || !d.inAt || d.inAt < d.outAt) return false
  if (deriveCarStatus(cells!) !== 'Pre Gate-in') return false
  if ((cells![SD.open] ?? '').trim() !== String(d.outAt)) return false
  return sameName(cells!['Location yard'], d.to)
}

/** the mark put on the destination's waiting round when a self drive leaves (see awaitingArrival) */
export const openDriveMark = (at: number): Record<string, string> => ({ [SD.open]: String(at) })

export interface DashEnd {
  km: string; soc: string; photo: string; at: number
  /** tyre pressures read at that moment, keyed like the sheet ("Tire Pressure FL" …) — they become the car's readings */
  tire?: Record<string, string>
}
const WHEELS = ['FL', 'FR', 'RL', 'RR'] as const
/** "36 / 36 / 35 / 30" — the same combined form the sheet's Tire Pressure cell takes (lib/tireReadings) */
export const tireLine = (tire?: Record<string, string>) =>
  WHEELS.some((w) => (tire?.[`Tire Pressure ${w}`] ?? '').trim()) ? WHEELS.map((w) => (tire?.[`Tire Pressure ${w}`] ?? '').trim() || '-').join(' / ') : ''
const withTires = (c: Record<string, string>, tire: Record<string, string> | undefined, key: string) => {
  for (const [k, v] of Object.entries(tire ?? {})) if (k.startsWith('Tire Pressure ') && v.trim()) c[k] = v.trim()
  const line = tireLine(tire)
  if (line) c[key] = line
  return c
}

/** cells to write when the car leaves on a self drive (also its current Mileage / % SOC — a real reading) */
export function departCells(o: { from: string; to: string; driver: string } & DashEnd): Record<string, string> {
  const c: Record<string, string> = {
    [SD.flag]: 'Y', [SD.from]: o.from, [SD.to]: o.to, [SD.driver]: o.driver.trim(),
    [SD.outAt]: String(o.at), [SD.outKm]: o.km.trim(), [SD.outSoc]: o.soc.trim(),
    // a new drive starts clean — the arrival of an earlier self drive is not this one's
    [SD.inAt]: '', [SD.inKm]: '', [SD.inSoc]: '', [SD.inPhoto]: '', [SD.inTire]: '', [SD.outTire]: '',
    // …nor its dashboard photo: a drive started with no photo (15/12) must not show the last one's
    [SD.outPhoto]: '',
  }
  if (o.photo && !o.photo.startsWith('data:')) c[SD.outPhoto] = o.photo
  if (o.km.trim()) c['Mileage'] = o.km.trim()
  if (o.soc.trim()) c['% SOC'] = o.soc.trim()
  return withTires(c, o.tire, SD.outTire)
}

/** cells to write when the car arrives. `start` = a self drive the destination records alone (factory). */
export function arriveCells(o: DashEnd & { start?: { from: string; driver: string; to: string } }): Record<string, string> {
  const c: Record<string, string> = { [SD.inAt]: String(o.at), [SD.inKm]: o.km.trim(), [SD.inSoc]: o.soc.trim() }
  if (o.start) Object.assign(c, { [SD.flag]: 'Y', [SD.from]: o.start.from, [SD.to]: o.start.to, [SD.driver]: o.start.driver.trim(), [SD.outAt]: '', [SD.outKm]: '', [SD.outSoc]: '', [SD.outPhoto]: '', [SD.outTire]: '' })
  if (o.photo && !o.photo.startsWith('data:')) c[SD.inPhoto] = o.photo
  if (o.km.trim()) c['Mileage'] = o.km.trim()
  if (o.soc.trim()) c['% SOC'] = o.soc.trim()
  return withTires(c, o.tire, SD.inTire)
}

/** a typed odometer / battery reading is usable */
export const kmOk = (v: string) => /^\d{1,6}(\.\d)?$/.test(v.trim())
export const socOk = (v: string) => v.trim() === '' || (/^\d{1,3}$/.test(v.trim()) && +v <= 100)

// ── every self drive of the car (09/12): the cells above are overwritten by the next drive, so each drive
// is also kept in a list once it has arrived. A photo still on the phone (data:) is not copied in — it is
// far too big for the list; the latest drive's photo is read from its own cell.
const MAX_LOG = 30
const keyOf = (d: SelfDrive) => `${d.outAt ?? ''}|${d.inAt ?? ''}`

export function selfDriveLog(cells?: Record<string, string> | null): SelfDrive[] {
  try {
    const v = JSON.parse(cells?.[SD.log] || '[]')
    return Array.isArray(v) ? (v as SelfDrive[]).filter((d) => d && typeof d === 'object') : []
  } catch { return [] }
}

/** the log cell with the car's current (just arrived) drive added — or replacing its own earlier entry */
export function logCurrentDrive(cells: Record<string, string>): Record<string, string> {
  const d = selfDriveOf(cells)
  if (!d?.inAt) return {}
  const clean: SelfDrive = { ...d }
  if (clean.outPhoto?.startsWith('data:')) delete clean.outPhoto
  if (clean.inPhoto?.startsWith('data:')) delete clean.inPhoto
  const list = selfDriveLog(cells).filter((x) => keyOf(x) !== keyOf(clean) && !(x.inAt === clean.inAt))
  list.push(clean)
  list.sort((a, b) => (a.inAt ?? a.outAt ?? 0) - (b.inAt ?? b.outAt ?? 0))
  return { [SD.log]: JSON.stringify(list.slice(-MAX_LOG)) }
}

/** every self drive to show, newest first: the log, plus the current one (on the road, or with its photo
 *  still on this phone), the current one taking the place of its own log entry */
export function allSelfDrives(cells?: Record<string, string> | null): SelfDrive[] {
  const cur = selfDriveOf(cells)
  const list = selfDriveLog(cells).filter((x) => !cur || (keyOf(x) !== keyOf(cur) && !(cur.inAt && x.inAt === cur.inAt)))
  if (cur) list.push(cur)
  return list.sort((a, b) => (b.outAt ?? b.inAt ?? 0) - (a.outAt ?? a.inAt ?? 0))
}
