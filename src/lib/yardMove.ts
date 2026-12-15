/**
 * Self drive by queue (09/12): the driver's own taps move the car between two yards of the app.
 *
 *   เริ่มขับ   → selfDriveGateOut: the Gate-out at the origin (release the slot, Gate-out stamp, close the
 *               round, Pre Gate-in at the destination) together with the departure record (driver,
 *               dashboard photo, mileage, battery) — ONE row write, the same one the gate makes.
 *   ถึงแล้ว   → selfDriveArrived (15/12): the drive's arrival time only — the job ends there. The car stays
 *               Pre Gate-in at the destination and that yard's gate receives it the normal way (WalkView),
 *               then relocates it. No arrival photo, readings or spot (admin: they made every drive slow).
 *   (selfDriveArrive, the older Gate-in by the driver, is kept for a phone that resumes an older drive.)
 *
 * Nothing here runs by itself — each function is one person's button. The destination's gate can still
 * receive the car the normal way (WalkView), and if it already did, the driver's arrival never writes
 * over it (human data wins).
 *
 * The driver's phone is an ORIGIN phone the whole way. With unit data kept per yard it does not hold the
 * destination's record of the car and does not follow that yard's moves — so the destination's record is
 * read from the cloud and written straight back to it, each time, and waited for (no local copy to go
 * stale, no retry left behind in a store that has dropped the car). No answer = nothing written, the
 * driver presses again or the destination's gate receives the car.
 */
import { useTracking } from '../store/useTracking'
import { useYard } from '../store/useYard'
import { useOps, isPreGateInQueue } from '../store/useOps'
import * as db from './db'
import { hasLeftGate, deriveCarStatus } from './carStatus'
import { siteIdForLocation } from './siteScope'
import { arriveCells, awaitingArrival, departCells, logCurrentDrive, openDriveMark, selfDriveOf, SD } from './selfDrive'
import { matchModel, paintHex } from './sampleData'
import { laterCarMove } from './freePark'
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
  // the Gate-out that follows works on this phone's copy — make it the cloud's when the cloud is newer
  if (fresh) useTracking.getState().adoptCloudRows([fresh])
  const row = useTracking.getState().rows[vin] ?? fresh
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
  // the transfer below refuses a row that is already the destination's — find out BEFORE the slot is released
  if ((row.site ?? siteIdForLocation(row.cells, sites)) === p.destId) return false
  const at = p.at ?? Date.now()
  const now = new Date(at)
  // the slot is released BEFORE the row moves — moveUnitsToSite (inside transferToYard) opens the
  // destination's record, and a later markDeparted would write DEPARTED over it
  // …and only a record that is this yard's to close: one filed under another yard (the destination's
  // announcement, the only record a car started from its sheet row may have) must stay as it is
  const rec = useYard.getState().units[p.vin]
  if (!rec || !rec.site || rec.site === p.originId) useYard.getState().markDeparted(p.vin)
  if (p.seqQueueId) useOps.getState().confirmSeqGateOut(p.seqQueueId, p.vin, p.driver)
  const cells = departCells({ from: origin.name, to: dest.name, driver: p.driver, km: p.form.km, soc: p.form.soc, photo: p.form.photo, tire: p.form.tire, at })
  const moved = useTracking.getState().transferToYard(p.vin, p.destId, {
    at, queue: false,
    gateOut: { stampText: stampText(now), at, lastLocation: p.lastLocation || undefined },
    cells, after: openDriveMark(at),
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

// ── the destination's record of the car (yard unit) — read from and written to the cloud directly ──

type Spot = { block: string; slot: number; row: number }
const spotOf = (u?: Unit): Spot | undefined => (u?.block && u.slot && u.row ? { block: u.block, slot: u.slot, row: u.row } : undefined)
/** still to be received at the destination: announced there (EXPECTED) or only its old closed record */
const notReceived = (u: Unit) => u.status === 'EXPECTED' || u.status === 'DEPARTED'

/** The destination's record. `unit` undefined = the cloud answered and has none. Throws when there is no answer. */
async function readDestUnit(vin: string, destId: string): Promise<Unit | undefined> {
  const list = await db.fetchUnitsByVins([vin], destId)
  return list.find((u) => u.vin === vin && (!u.site || u.site === destId))
}

/** A destination record to start from when the cloud has none: the car itself, nothing the origin recorded
 *  about its stay (slot, lot, plan, driver, gate-in) — the same cut moveUnitsToSite makes. */
function freshDestUnit(vin: string, destId: string): Unit | undefined {
  const local = useYard.getState().units[vin]
  if (local) {
    const { block, row, slot, assignedAt, drivingStartedAt, parkedAt, driver, gateInAt, gateInBy, inspected, planMode, lot, lastPos, ...rest } = local
    void block; void row; void slot; void assignedAt; void drivingStartedAt; void parkedAt; void driver
    void gateInAt; void gateInBy; void inspected; void planMode; void lot; void lastPos
    return { ...rest, site: destId, status: 'EXPECTED', trailer: 0 }
  }
  const r = useTracking.getState().rows[vin]
  if (!r) return undefined
  const m = matchModel(r.cells['Model name'] || r.cells['Model'] || '')
  const color = r.cells['Color'] || '—'
  return { vin, model: m.id, modelName: m.name, color, colorHex: paintHex(color), category: 'EXPORT', status: 'EXPECTED', trailer: 0, damages: [], importedAt: Date.now(), site: destId }
}

/** In the legacy single-table mode this phone's store holds the car's one record (now the destination's) —
 *  keep it in step with what was just written. With per-yard data the store only has the origin's closed
 *  record of the car, which is left alone. */
function mirrorLocally(u: Unit): void {
  if (db.getUnitsMode() === 'yard_units') return
  if (useYard.getState().units[u.vin]) useYard.setState((st) => ({ units: { ...st.units, [u.vin]: u } }))
}

type Received =
  | { ok: true; spot?: Spot; /** who gated the car in on the destination's record, and when (set when that record was kept as found) */ by?: string; at?: number }
  | { ok: false; why: string }

const RECEIVE_FAILED = 'บันทึกรถเข้าลานปลายทางไม่สำเร็จ (สัญญาณไม่ดี) — กดอีกครั้ง'

/**
 * Receive the car at the destination (no spot yet). Waits for the cloud both ways.
 * A record the destination has already received is kept exactly as it is. Otherwise the write only lands
 * while the record still stands where it was read (compare-and-set on its spot): a Gate-in that the
 * destination's own gate saved in between wins, and is reported back like any record found received.
 */
async function receiveUnitAt(vin: string, destId: string, driver: string, at: number): Promise<Received> {
  let cloud: Unit | undefined
  try { cloud = await readDestUnit(vin, destId) }
  catch { return { ok: false, why: 'อ่านข้อมูลรถของยาร์ดปลายทางไม่ได้ (สัญญาณไม่ดี) — กดอีกครั้ง' } }
  const kept = (u: Unit): Received => ({ ok: true, spot: spotOf(u), by: u.gateInBy ?? '', at: u.gateInAt })
  // the destination has already received (or placed) the car — its record stays exactly as it is
  if (cloud && !notReceived(cloud)) return kept(cloud)
  const base = cloud ?? freshDestUnit(vin, destId)
  if (!base) return { ok: false, why: 'ไม่พบข้อมูลรถคันนี้' }
  const next: Unit = {
    ...base, site: destId, status: 'GATE_IN',
    block: undefined, row: undefined, slot: undefined, parkedAt: undefined,
    driver: undefined, assignedAt: undefined, drivingStartedAt: undefined,
    gateInAt: at, gateInBy: driver, inspected: true, importedAt: base.importedAt || at,
  }
  if (!cloud) {
    try { await db.upsertUnit(next) } catch { return { ok: false, why: RECEIVE_FAILED } }
  } else {
    let res: Awaited<ReturnType<typeof db.updatePlacementIfUnchanged>>
    try { res = await db.updatePlacementIfUnchanged({ vin, from: { block: cloud.block, row: cloud.row, slot: cloud.slot } }, next) }
    catch { return { ok: false, why: RECEIVE_FAILED } }
    if (res.applied && res.transportError) return { ok: false, why: RECEIVE_FAILED }
    if (!res.applied) {
      // the destination put the car on a spot while this was on its way — that record stands
      try { const again = await readDestUnit(vin, destId); if (again && !notReceived(again)) return kept(again) } catch { /* answered below */ }
      const c = res.current
      return { ok: true, spot: c.block && c.slot && c.row ? { block: c.block, slot: c.slot, row: c.row } : undefined, by: '', at }
    }
  }
  mirrorLocally(next)
  return { ok: true }
}

export type PlaceResult =
  | { ok: true; spot: Spot; /** the destination had already placed the car — that spot was kept */ kept?: boolean
      /** another car was recorded on the same spot first and the lane has no free spot left — a person must sort it out */ full?: boolean }
  | { ok: false; why: string }

const PLACE_FAILED = 'บันทึกตำแหน่งไม่สำเร็จ (สัญญาณไม่ดี) — กดบันทึกอีกครั้ง'
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/**
 * The spot the driver typed at the destination. `pick` chooses the free place in the lane from the cars the
 * cloud says stand there. The destination's record is read again first: if someone there has placed (or
 * released) the car meanwhile, that stands and nothing is written. The write itself only lands while the
 * record is still as it was read.
 *
 * Two phones saving into one lane at the same moment both see the same free spot, so after the write the
 * lane is read once more (the same rule as every free drive, DriverView.settleSameSpot): the car recorded
 * first keeps the spot, and when that is not this car, THIS car — the one being saved right now, never
 * another — takes the lane's next free spot.
 */
export async function placeAtDestination(p: {
  vin: string; destId: string; driver: string; lane: { block: string; slot: number }
  pick: (laneUnits: Unit[]) => { ok: true; spot: Spot } | { ok: false; why: string }
  /** how many cars the lane holds (the block's rows) */
  depth?: number
  /** wait before the same-spot check, so the other phone's write has landed too */
  settleMs?: number
  /** the longest the same-spot check may wait for the lane to be read */
  settleWaitMs?: number
}): Promise<PlaceResult> {
  let cloud: Unit | undefined
  try { cloud = await readDestUnit(p.vin, p.destId) }
  catch { return { ok: false, why: 'อ่านข้อมูลรถของยาร์ดปลายทางไม่ได้ (สัญญาณไม่ดี) — กดบันทึกอีกครั้ง' } }
  if (!cloud || notReceived(cloud)) return { ok: false, why: 'รถยังไม่ถูกรับเข้าลานปลายทางในระบบ — กลับไปกดยืนยันถึงอีกครั้ง หรือให้ยามยิงรับ' }
  const has = spotOf(cloud)
  // already on a spot: the destination's doing (kept) — or this driver's own save a moment ago, whose
  // answer was lost or whose screen was closed before it finished: then it is simply the spot saved
  // (only when it is the lane he types now — a different lane is not silently swapped for the saved one)
  const own = cloud.driver === p.driver && cloud.status === 'PARKED' && has?.block === p.lane.block && has.slot === p.lane.slot
  if (has) return { ok: true, spot: has, kept: own ? undefined : true }
  if (cloud.status !== 'GATE_IN') return { ok: false, why: 'รถคันนี้ถูกดำเนินการต่อที่ปลายทางแล้ว — ไม่ต้องใส่ตำแหน่ง' }
  let laneUnits: Unit[]
  try { laneUnits = (await db.fetchUnitsInLane(p.destId, p.lane.slot)).filter((u) => u.vin !== p.vin) }
  catch { return { ok: false, why: 'อ่านแถวจากระบบไม่ได้ (สัญญาณไม่ดี) — กดบันทึกอีกครั้ง' } }
  const picked = p.pick(laneUnits)
  if (!picked.ok) return picked
  const at = Date.now()
  const next: Unit = { ...cloud, site: p.destId, ...picked.spot, status: 'PARKED', parkedAt: at, driver: p.driver, assignedAt: at }
  let res: Awaited<ReturnType<typeof db.updatePlacementIfUnchanged>>
  try { res = await db.updatePlacementIfUnchanged({ vin: p.vin, from: { block: cloud.block, row: cloud.row, slot: cloud.slot } }, next) }
  catch { return { ok: false, why: PLACE_FAILED } }
  if (res.applied && res.transportError) return { ok: false, why: PLACE_FAILED }
  if (!res.applied) {
    // someone at the destination placed the car while the driver was typing — their spot stands
    const c = res.current
    if (c.block && c.slot && c.row) return { ok: true, spot: { block: c.block, slot: c.slot, row: c.row }, kept: true }
    return { ok: false, why: 'ข้อมูลรถที่ปลายทางเพิ่งเปลี่ยน — กดบันทึกอีกครั้ง' }
  }
  mirrorLocally(next)

  // same spot taken by another car at the same moment? The spot is saved either way — this check must not
  // hold the driver for long on a weak signal
  await sleep(p.settleMs ?? 1500)
  try {
    const lane = await Promise.race([
      db.fetchUnitsInLane(p.destId, picked.spot.slot),
      sleep(p.settleWaitMs ?? 6000).then(() => { throw new Error('lane read timed out') }),
    ])
    const move = laterCarMove(lane, next, p.depth ?? 8)
    if (move === 'full') return { ok: true, spot: picked.spot, full: true }
    if (typeof move === 'number') {
      const moved: Unit = { ...next, row: move }
      const r = await db.updatePlacementIfUnchanged({ vin: p.vin, from: picked.spot }, moved)
      if (r.applied && !r.transportError) { mirrorLocally(moved); return { ok: true, spot: { ...picked.spot, row: move } } }
      // someone moved the car during the wait — report where the cloud has it now
      if (!r.applied && r.current.block && r.current.slot && r.current.row) return { ok: true, spot: { block: r.current.block, slot: r.current.slot, row: r.current.row }, kept: true }
    }
  } catch { /* the lane could not be read again: the spot just written stands */ }
  return { ok: true, spot: picked.spot }
}

export interface ArriveResult {
  ok: boolean
  why?: string
  /** someone else received the car first (the destination's gate) — only blank arrival cells were filled */
  gateFirst?: boolean
  /** the car already has a parking spot at the destination — nothing to type */
  spot?: Spot
}

const SAME_DRIVE_MS = 2 * 60_000

/**
 * ถึงแล้ว (15/12) = the drive is over: only its arrival time is written. The car stays Pre Gate-in at the
 * destination (the gate there receives it and it is relocated), its readings stay the ones of the start,
 * and the destination's arrival lot keeps it until that Gate-in. Decided on the CLOUD's copy of the row,
 * like the start. `outAt` = the departure this phone started; an arrival is only written for that drive.
 */
export async function selfDriveArrived(p: { vin: string; destId: string; driver: string; outAt?: number; at?: number }): Promise<{ ok: boolean; why?: string }> {
  try {
    const fresh = (await db.fetchTrackingRowsByVins([p.vin])).find((r) => r.vin === p.vin && !r.deletedAt)
    if (fresh) useTracking.getState().adoptCloudRows([fresh]) // kept only when newer than this phone's copy
  } catch { return { ok: false, why: 'อ่านข้อมูลรถจากระบบไม่ได้ (สัญญาณไม่ดี) — ลองอีกครั้ง' } }
  const row = useTracking.getState().rows[p.vin]
  if (!row) return { ok: false, why: 'ไม่พบข้อมูลรถคันนี้' }
  const sd = selfDriveOf(row.cells)
  if (!sd?.outAt) return { ok: false, why: 'ไม่พบการเริ่มขับของรถคันนี้' }
  if (p.outAt && Math.abs(sd.outAt - p.outAt) > SAME_DRIVE_MS) return { ok: false, why: 'รถคันนี้ถูกเริ่มขับรอบใหม่ไปแล้ว — ปิดหน้านี้ได้' }
  // already over: arrived (this driver pressed before), or the destination's gate received it first —
  // nothing to write, the job is done (human data wins)
  if (sd.inAt || (row.site === p.destId && deriveCarStatus(row.cells) !== 'Pre Gate-in')) return { ok: true }
  if (!awaitingArrival(row.cells)) return { ok: false, why: 'การขับนี้ถูกยกเลิกแล้ว (รถถูกย้ายกลับ) — ปิดหน้านี้ได้' }
  const at = p.at ?? Date.now()
  // written as the destination yard (the row is that yard's while the car is on its way)
  useTracking.getState().updateCells(p.vin, { [SD.inAt]: String(at) }, undefined, p.destId)
  keepInLog(p.vin)
  return { ok: true }
}

/**
 * The older ยืนยันถึง = Gate-in at the destination; the car then waits for the driver to type its spot.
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
  const outAt = sd.outAt
  const inCells = arriveCells({ km: p.form.km, soc: p.form.soc, photo: p.form.photo, tire: p.form.tire, at })

  /** this drive is no longer waiting at the gate — what is left for the driver's tap to do */
  const settled = async (r: typeof row): Promise<ArriveResult> => {
    const d = selfDriveOf(r.cells)
    if (!d?.outAt || d.outAt !== outAt) return { ok: false, why: 'รถคันนี้ถูกเริ่มขับรอบใหม่ไปแล้ว — ปิดหน้านี้ได้' }
    if (d.inAt) {
      // its arrival is already recorded — by the gate, or by this driver (the app was reopened on this sheet,
      // or the destination's record could not be written the first time: finish that part now)
      if ((r.cells[GATE_IN_VIA_KEY] ?? '') !== 'Self drive') return { ok: true, gateFirst: true }
      const rec = await receiveUnitAt(p.vin, p.destId, p.driver, d.inAt)
      return rec.ok ? { ok: true, spot: rec.spot } : { ok: false, why: rec.why }
    }
    if (r.site !== p.destId) return { ok: false, why: 'การขับนี้ถูกยกเลิกแล้ว (รถถูกย้ายกลับ) — ปิดหน้านี้ได้' }
    if (deriveCarStatus(r.cells) === 'Pre Gate-in') return { ok: false, why: 'การขับนี้ถูกปิดไปแล้ว — ให้ยามที่ปลายทางยิงรับรถตามปกติ' }
    // received at the destination without the drive's arrival (an older app version, an admin edit, a file):
    // human data wins — keep that record, only add what the drive itself knows
    const blanks = Object.fromEntries(Object.entries(inCells).filter(([k]) => !(r.cells[k] ?? '').trim()))
    if (Object.keys(blanks).length) useTracking.getState().updateCells(p.vin, blanks, undefined, p.destId)
    if (p.form.photo.startsWith('data:')) useTracking.getState().setCellNoHistory(p.vin, SD.inPhoto, p.form.photo)
    keepInLog(p.vin)
    return { ok: true, gateFirst: true }
  }

  if (!awaitingArrival(row.cells)) return settled(row)

  // the destination's record of the car first: without it nothing is written at all
  const rec = await receiveUnitAt(p.vin, p.destId, p.driver, at)
  if (!rec.ok) return { ok: false, why: rec.why }
  // the gate's own Gate-in may have reached this phone while the destination's record was being read —
  // decide again on the row as it is NOW, so nothing the gate wrote is written over
  const now = useTracking.getState().rows[p.vin]
  if (!now) return { ok: false, why: 'ไม่พบข้อมูลรถคันนี้' }
  if (!awaitingArrival(now.cells)) return settled(now)
  // the destination's record says someone else gated the car in during THIS drive: the gate's own row
  // (with its photo and readings) is on its way — the driver's tap adds nothing over it
  if (rec.at != null && rec.at >= outAt && (rec.by ?? '') !== p.driver) return { ok: true, gateFirst: true, spot: rec.spot }
  // written as the destination yard: this phone is an origin phone, and the origin may not put a car it
  // has let go back In Yard (withHistoryEntry) — here the car really is in at the destination
  if (now.site !== p.destId) useTracking.getState().transferToYard(p.vin, p.destId, { queue: false })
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
  // the destination's arrival lot: this car has come in
  const ops = useOps.getState()
  for (const q of ops.queues) {
    if (!isPreGateInQueue(q) || q.site !== p.destId) continue
    const it = q.items.find((i) => i.vin === p.vin)
    if (it && !it.done) ops.toggleDone(q.id, p.vin, p.driver)
  }
  return { ok: true, spot: rec.spot }
}
