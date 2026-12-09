/**
 * Self drive by queue (09/12): the driver's own taps move the car between two yards of the app.
 *
 *   เริ่มขับ   → selfDriveGateOut: the Gate-out at the origin (release the slot, Gate-out stamp, close the
 *               round, Pre Gate-in at the destination) together with the departure record (driver,
 *               dashboard photo, mileage, battery) — ONE row write, the same one the gate makes.
 *   ยืนยันถึง → selfDriveArrive: the Gate-in at the destination (In Yard, Gate In date/time, inspector =
 *               the driver, "Gate In Via = Self drive"). No model / colour / cover ticks (admin 09/12). The car
 *               waits for its spot (GATE_IN), and the driver then types where it was parked, the same
 *               location form as every free drive (DriverView), at the destination's lanes.
 *
 * Nothing here runs by itself — each function is one person's button. The destination's gate can still
 * receive the car the normal way (WalkView), and if it already did, the driver's arrival never writes
 * over it (human data wins).
 */
import { useTracking } from '../store/useTracking'
import { useYard } from '../store/useYard'
import { useOps, isPreGateInQueue } from '../store/useOps'
import * as db from './db'
import { hasLeftGate, deriveCarStatus } from './carStatus'
import { siteIdForLocation } from './siteScope'
import { arriveCells, awaitingArrival, departCells, logCurrentDrive, selfDriveOf, SD } from './selfDrive'
import { matchModel, paintHex } from './sampleData'
import type { Unit } from '../types'

/** who received the car this round — a driver's Self drive arrival vs the gate's own scan */
export const GATE_IN_VIA_KEY = 'Gate In Via'

export interface DriveForm { photo: string; km: string; soc: string; tire?: Record<string, string> }

const two = (n: number) => String(n).padStart(2, '0')
const stampText = (d: Date) => `${two(d.getDate())}/${two(d.getMonth() + 1)}/${d.getFullYear()} ${two(d.getHours())}:${two(d.getMinutes())}`
const dayText = (d: Date) => `${two(d.getDate())}/${two(d.getMonth() + 1)}/${d.getFullYear()}`

/**
 * Before เริ่มขับ writes anything: is the car really still here, in the yard, and not already on the road?
 * Read from the CLOUD — another phone may have started this car a minute ago. No signal = no start
 * (the start is what the destination waits on; it must not sit on this phone).
 */
export async function selfDriveStartCheck(vin: string, originId: string): Promise<{ ok: true } | { ok: false; why: string }> {
  let fresh
  try { fresh = (await db.fetchTrackingRowsByVins([vin])).find((r) => r.vin === vin && !r.deletedAt) }
  catch { return { ok: false, why: 'อ่านข้อมูลรถจากระบบไม่ได้ (สัญญาณไม่ดี) — ลองกดอีกครั้ง' } }
  const row = fresh ?? useTracking.getState().rows[vin]
  if (!row) return { ok: false, why: 'ไม่พบข้อมูลรถคันนี้' }
  const sites = useYard.getState().sites
  const here = row.site ?? siteIdForLocation(row.cells, sites)
  if (awaitingArrival(row.cells)) return { ok: false, why: `มีคนเริ่มขับคันนี้ไปแล้ว (${selfDriveOf(row.cells)?.driver || '—'})` }
  if (here !== originId) return { ok: false, why: 'รถคันนี้ไม่ได้อยู่ยาร์ดนี้แล้ว' }
  if (hasLeftGate(row.cells)) return { ok: false, why: 'รถคันนี้ Gate-out ไปแล้ว' }
  if (deriveCarStatus(row.cells) === 'Pre Gate-in') return { ok: false, why: 'รถคันนี้ยังไม่ Gate-in ที่ยาร์ดนี้' }
  return { ok: true }
}

/** เริ่มขับ = Gate-out here + the departure record, in one row write. false = nothing was moved. */
export function selfDriveGateOut(p: {
  vin: string; originId: string; destId: string; driver: string; form: DriveForm
  lastLocation?: string; seqQueueId?: string; at?: number
}): boolean {
  const { sites } = useYard.getState()
  const origin = sites.find((s) => s.id === p.originId), dest = sites.find((s) => s.id === p.destId)
  const row = useTracking.getState().rows[p.vin]
  if (!origin || !dest || !row || p.originId === p.destId) return false
  const at = p.at ?? Date.now()
  const now = new Date(at)
  // the slot is released BEFORE the row moves — moveUnitsToSite (inside transferToYard) opens the
  // destination's record, and a later markDeparted would write DEPARTED over it
  useYard.getState().markDeparted(p.vin)
  if (p.seqQueueId) useOps.getState().confirmSeqGateOut(p.seqQueueId, p.vin, p.driver)
  const cells = departCells({ from: origin.name, to: dest.name, driver: p.driver, km: p.form.km, soc: p.form.soc, photo: p.form.photo, tire: p.form.tire, at })
  const moved = useTracking.getState().transferToYard(p.vin, p.destId, {
    at, queue: false,
    gateOut: { stampText: stampText(now), at, lastLocation: p.lastLocation || undefined },
    cells,
  })
  if (!moved) return false
  if (p.form.photo.startsWith('data:')) useTracking.getState().setCellNoHistory(p.vin, SD.outPhoto, p.form.photo)
  // the destination's arrival lot, the same one the gate's yard transfer fills
  useOps.getState().createGateInQueue(`(${dest.name} · shuttle · จาก ${origin.name})`, [p.vin], p.driver, p.destId)
  return true
}

/** the drive that just arrived joins the car's list of self drives (the next drive overwrites the cells) */
export function keepInLog(vin: string): void {
  const r = useTracking.getState().rows[vin]
  const log = r ? logCurrentDrive(r.cells)[SD.log] : undefined
  if (log && log !== r!.cells[SD.log]) useTracking.getState().setCellNoHistory(vin, SD.log, log)
}

export interface ArriveResult {
  ok: boolean
  why?: string
  /** someone else received the car first (the destination's gate) — only blank arrival cells were filled */
  gateFirst?: boolean
  /** the car already has a parking spot at the destination — nothing to type */
  placed?: boolean
}

const SAME_DRIVE_MS = 2 * 60_000

/**
 * The destination's own record of this car, put in this phone's store (it is an origin phone: in
 * yard_units mode it only holds the origin's closed record, or nothing after a reload).
 * Returns the unit, or undefined when there is nothing to build it from.
 */
export async function loadDestinationUnit(vin: string, destId: string): Promise<Unit | undefined> {
  let cloud: Unit | undefined
  try { cloud = (await db.fetchUnitsByVins([vin], destId)).find((u) => u.vin === vin && (!u.site || u.site === destId)) } catch { /* no signal — use what is here */ }
  const ys = useYard.getState()
  const local = ys.units[vin]
  if (cloud) {
    useYard.setState((st) => ({ units: { ...st.units, [vin]: { ...cloud!, site: cloud!.site ?? destId } } }))
    return useYard.getState().units[vin]
  }
  if (local) return local // gateIn opens the destination's record from it (opts.siteId)
  const row = useTracking.getState().rows[vin]
  if (!row) return undefined
  const m = matchModel(row.cells['Model name'] || row.cells['Model'] || '')
  const color = row.cells['Color'] || '—'
  const fresh: Unit = { vin, model: m.id, modelName: m.name, color, colorHex: paintHex(color), category: 'EXPORT', status: 'EXPECTED', trailer: 0, damages: [], importedAt: Date.now(), site: destId }
  useYard.setState((st) => ({ units: { ...st.units, [vin]: fresh } }))
  return fresh
}

/** in yard_units mode this phone must not keep another yard's car in its store after the drive is over —
 *  it never hears that yard's later moves, and the stale copy would block a spot there next time */
export function forgetOtherYardUnits(destId: string, exceptVin?: string): void {
  if (db.getUnitsMode() !== 'yard_units') return
  const { currentSite, units } = useYard.getState()
  if (!currentSite || currentSite === destId) return
  const drop = Object.values(units).filter((u) => u.site === destId && u.vin !== exceptVin)
  if (!drop.length) return
  useYard.setState((st) => { const next = { ...st.units }; for (const u of drop) delete next[u.vin]; return { units: next } })
}

/**
 * ยืนยันถึง = Gate-in at the destination; the car then waits for the driver to type its spot.
 * Decided on the CLOUD's copy of the row, like the start: the destination's gate may have received the car
 * a minute ago and this phone (on the road, off Wi-Fi) not heard of it. No answer = nothing written.
 * `outAt` = the departure this phone started; an arrival is only written for that same drive.
 */
export async function selfDriveArrive(p: { vin: string; destId: string; driver: string; form: DriveForm; outAt?: number; at?: number }): Promise<ArriveResult> {
  const tr = useTracking.getState()
  try {
    const fresh = (await db.fetchTrackingRowsByVins([p.vin])).find((r) => r.vin === p.vin && !r.deletedAt)
    if (fresh) tr.adoptCloudRows([fresh]) // kept only when newer than this phone's copy
  } catch { return { ok: false, why: 'อ่านข้อมูลรถจากระบบไม่ได้ (สัญญาณไม่ดี) — ลองอีกครั้ง หรือให้ยามที่ปลายทางยิงรับ' } }
  const row = useTracking.getState().rows[p.vin]
  if (!row) return { ok: false, why: 'ไม่พบข้อมูลรถคันนี้' }
  const at = p.at ?? Date.now()
  const sd = selfDriveOf(row.cells)
  if (!sd?.outAt) return { ok: false, why: 'ไม่พบการเริ่มขับของรถคันนี้' }
  if (p.outAt && Math.abs(sd.outAt - p.outAt) > SAME_DRIVE_MS) return { ok: false, why: 'รถคันนี้ถูกเริ่มขับรอบใหม่ไปแล้ว — ปิดหน้านี้ได้' }
  const inCells = arriveCells({ km: p.form.km, soc: p.form.soc, photo: p.form.photo, tire: p.form.tire, at })

  if (!awaitingArrival(row.cells)) {
    // this drive is no longer waiting at the gate
    if (sd.inAt) {
      // its arrival is already recorded: by this driver (the app was reopened on this sheet) or by the gate
      const mine = (row.cells[GATE_IN_VIA_KEY] ?? '') === 'Self drive'
      if (!mine) return { ok: true, gateFirst: true }
      const u = await loadDestinationUnit(p.vin, p.destId)
      return { ok: true, placed: !!u?.block && u.site === p.destId }
    }
    if (row.site !== p.destId) return { ok: false, why: 'การขับนี้ถูกยกเลิกแล้ว (รถถูกย้ายกลับ) — ปิดหน้านี้ได้' }
    // received at the destination without the drive's arrival (an older app version, an admin edit, a file):
    // human data wins — keep that record, only add what the drive itself knows
    const blanks = Object.fromEntries(Object.entries(inCells).filter(([k]) => !(row.cells[k] ?? '').trim()))
    if (Object.keys(blanks).length) useTracking.getState().updateCells(p.vin, blanks, undefined, p.destId)
    if (p.form.photo.startsWith('data:')) useTracking.getState().setCellNoHistory(p.vin, SD.inPhoto, p.form.photo)
    keepInLog(p.vin)
    return { ok: true, gateFirst: true }
  }

  // written as the destination yard: this phone is an origin phone, and the origin may not put a car it
  // has let go back In Yard (withHistoryEntry) — here the car really is in at the destination
  if (row.site !== p.destId) useTracking.getState().transferToYard(p.vin, p.destId, { queue: false })
  useTracking.getState().updateCells(p.vin, {
    'Car Status': 'In Yard',
    'Gate In (Rayong yard)': dayText(new Date(at)),
    'Gate In Inspector': p.driver,
    'Gate In Time': String(at),
    [GATE_IN_VIA_KEY]: 'Self drive',
    ...inCells,
  }, undefined, p.destId)
  if (p.form.photo.startsWith('data:')) useTracking.getState().setCellNoHistory(p.vin, SD.inPhoto, p.form.photo)
  keepInLog(p.vin)
  // the destination's record of the car: received, no spot yet (the driver types it next). A record the
  // destination has already received or placed is left exactly as it is.
  const u = await loadDestinationUnit(p.vin, p.destId)
  const waiting = !u || u.site !== p.destId || u.status === 'EXPECTED' || u.status === 'DEPARTED'
  if (u && waiting) useYard.getState().gateIn(p.vin, { siteId: p.destId, blocks: [], taken: [] })
  // the destination's arrival lot: this car has come in
  const ops = useOps.getState()
  for (const q of ops.queues) {
    if (!isPreGateInQueue(q) || q.site !== p.destId) continue
    const it = q.items.find((i) => i.vin === p.vin)
    if (it && !it.done) ops.toggleDone(q.id, p.vin, p.driver)
  }
  const now = useYard.getState().units[p.vin]
  return { ok: true, placed: !waiting && !!now?.block }
}
