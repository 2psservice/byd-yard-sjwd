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
export const SD = {
  flag: 'Self Drive', from: 'Self Drive From', to: 'Self Drive To', driver: 'Self Drive Driver',
  outAt: 'Self Drive Out At', outKm: 'Self Drive Out Km', outSoc: 'Self Drive Out SOC', outPhoto: 'Self Drive Out Photo',
  inAt: 'Self Drive In At', inKm: 'Self Drive In Km', inSoc: 'Self Drive In SOC', inPhoto: 'Self Drive In Photo',
} as const

export interface SelfDrive {
  from: string; to: string; driver: string
  outAt?: number; outKm?: number; outSoc?: number; outPhoto?: string
  inAt?: number; inKm?: number; inSoc?: number; inPhoto?: string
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
    outAt: t(cells[SD.outAt]), outKm: n(cells[SD.outKm]), outSoc: n(cells[SD.outSoc]), outPhoto: cells[SD.outPhoto] || undefined,
    inAt: t(cells[SD.inAt]), inKm: n(cells[SD.inKm]), inSoc: n(cells[SD.inSoc]), inPhoto: cells[SD.inPhoto] || undefined,
  }
  if (d.outKm != null && d.inKm != null) d.driven = Math.round((d.inKm - d.outKm) * 10) / 10
  if (d.outSoc != null && d.inSoc != null) d.socUsed = Math.round((d.outSoc - d.inSoc) * 10) / 10
  return d
}

/** left on a self drive and not received yet */
export const awaitingArrival = (cells?: Record<string, string> | null): boolean => {
  const d = selfDriveOf(cells)
  return !!d && !!d.outAt && !d.inAt
}

export interface DashEnd {
  km: string; soc: string; photo: string; at: number
  /** tyre pressures read at that moment, keyed like the sheet ("Tire Pressure FL" …) — they become the car's readings */
  tire?: Record<string, string>
}
const withTires = (c: Record<string, string>, tire?: Record<string, string>) => {
  for (const [k, v] of Object.entries(tire ?? {})) if (k.startsWith('Tire Pressure ') && v.trim()) c[k] = v.trim()
  return c
}

/** cells to write when the car leaves on a self drive (also its current Mileage / % SOC — a real reading) */
export function departCells(o: { from: string; to: string; driver: string } & DashEnd): Record<string, string> {
  const c: Record<string, string> = {
    [SD.flag]: 'Y', [SD.from]: o.from, [SD.to]: o.to, [SD.driver]: o.driver.trim(),
    [SD.outAt]: String(o.at), [SD.outKm]: o.km.trim(), [SD.outSoc]: o.soc.trim(),
    // a new drive starts clean — the arrival of an earlier self drive is not this one's
    [SD.inAt]: '', [SD.inKm]: '', [SD.inSoc]: '', [SD.inPhoto]: '',
  }
  if (o.photo && !o.photo.startsWith('data:')) c[SD.outPhoto] = o.photo
  if (o.km.trim()) c['Mileage'] = o.km.trim()
  if (o.soc.trim()) c['% SOC'] = o.soc.trim()
  return withTires(c, o.tire)
}

/** cells to write when the car arrives. `start` = a self drive the destination records alone (factory). */
export function arriveCells(o: DashEnd & { start?: { from: string; driver: string; to: string } }): Record<string, string> {
  const c: Record<string, string> = { [SD.inAt]: String(o.at), [SD.inKm]: o.km.trim(), [SD.inSoc]: o.soc.trim() }
  if (o.start) Object.assign(c, { [SD.flag]: 'Y', [SD.from]: o.start.from, [SD.to]: o.start.to, [SD.driver]: o.start.driver.trim(), [SD.outAt]: '', [SD.outKm]: '', [SD.outSoc]: '', [SD.outPhoto]: '' })
  if (o.photo && !o.photo.startsWith('data:')) c[SD.inPhoto] = o.photo
  if (o.km.trim()) c['Mileage'] = o.km.trim()
  if (o.soc.trim()) c['% SOC'] = o.soc.trim()
  return withTires(c, o.tire)
}

/** a typed odometer / battery reading is usable */
export const kmOk = (v: string) => /^\d{1,6}(\.\d)?$/.test(v.trim())
export const socOk = (v: string) => v.trim() === '' || (/^\d{1,3}$/.test(v.trim()) && +v <= 100)
