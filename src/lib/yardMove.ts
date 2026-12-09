/**
 * Self drive by queue (09/12): the driver's own taps move the car between two yards of the app.
 *
 *   เริ่มขับ   → selfDriveGateOut: the Gate-out at the origin (release the slot, Gate-out stamp, close the
 *               round, Pre Gate-in at the destination) together with the departure record (driver,
 *               dashboard photo, mileage, battery) — ONE row write, the same one the gate makes.
 *   ยืนยันถึง → selfDriveArrive: the Gate-in at the destination (In Yard, Gate In date/time, inspector =
 *               the driver, car cover, "Gate In Via = Self drive") and the position: the next free spot of
 *               the destination's WCL staging block, exactly what every gate-in gets.
 *
 * Nothing here runs by itself — each function is one person's button. The destination's gate can still
 * receive the car the normal way (WalkView), and if it already did, the driver's arrival never writes
 * over it (human data wins).
 */
import { useTracking } from '../store/useTracking'
import { useYard, WCL_STAGING_BLOCK } from '../store/useYard'
import { useOps, isPreGateInQueue } from '../store/useOps'
import * as db from './db'
import { laneFromCloudStrict } from './laneCloud'
import { hasLeftGate, deriveCarStatus } from './carStatus'
import { siteIdForLocation } from './siteScope'
import { arriveCells, awaitingArrival, departCells, selfDriveOf, SD } from './selfDrive'
import { CAR_COVER_KEY } from './carCover'
import { blockTag, blockKeyOfTag } from './format'
import type { Block, Unit } from '../types'

/** who received the car this round — a driver's Self drive arrival vs the gate's own scan */
export const GATE_IN_VIA_KEY = 'Gate In Via'

export interface DriveForm { photo: string; km: string; soc: string }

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
  const cells = departCells({ from: origin.name, to: dest.name, driver: p.driver, km: p.form.km, soc: p.form.soc, photo: p.form.photo, at })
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

/** The destination's blocks and the cars its WCL holds, from the cloud — this phone belongs to the origin
 *  and does not hold the destination's yard. Unreadable = no spot (the car waits for one, never a guess). */
async function destinationWcl(destId: string): Promise<{ blocks: Block[]; taken: Unit[] } | null> {
  const ys = useYard.getState()
  let blocks = ys.blocksBySite[destId] ?? []
  if (!blocks.length) blocks = await db.fetchBlocks(destId).catch(() => [])
  const wcl = blocks.find((b) => blockTag(b) === WCL_STAGING_BLOCK)
  if (!wcl) return null
  const local = Object.values(ys.units).filter((u) => u.site === destId)
  try {
    const lanes = await Promise.all(Array.from({ length: wcl.cols }, (_, i) =>
      laneFromCloudStrict(local, destId, blockKeyOfTag(blockTag(wcl)), i + 1)))
    const byVin = new Map<string, Unit>()
    for (const u of [...local, ...lanes.flat()]) byVin.set(u.vin, u)
    return { blocks, taken: [...byVin.values()] }
  } catch { return null }
}

export interface ArriveResult {
  ok: boolean
  why?: string
  /** the gate received the car first — only the blank arrival cells were filled */
  gateFirst?: boolean
  /** where the car was put: "WCL 1.3" — undefined = waiting for a spot at the destination */
  spot?: { block: string; slot: number; row: number }
}

/** ยืนยันถึง = Gate-in at the destination + its WCL spot. */
export async function selfDriveArrive(p: { vin: string; destId: string; driver: string; form: DriveForm; cover: string; at?: number }): Promise<ArriveResult> {
  const tr = useTracking.getState()
  const row = tr.rows[p.vin]
  if (!row) return { ok: false, why: 'ไม่พบข้อมูลรถคันนี้' }
  const at = p.at ?? Date.now()
  const sd = selfDriveOf(row.cells)
  const inCells = arriveCells({ km: p.form.km, soc: p.form.soc, photo: p.form.photo, at })
  // human wins: the destination's gate already scanned this car in after it left — keep the gate's record
  // (inspector, time, spot) and only add what the drive itself knows
  const gateAt = Number(row.cells['Gate In Time'] || 0)
  if (sd?.outAt && gateAt > sd.outAt && row.site === p.destId) {
    const blanks = Object.fromEntries(Object.entries(inCells).filter(([k]) => !(row.cells[k] ?? '').trim()))
    if (Object.keys(blanks).length) tr.updateCells(p.vin, blanks)
    return { ok: true, gateFirst: true }
  }
  // the start push may still be on its way on a weak signal — the row must be the destination's first
  if (row.site !== p.destId) tr.transferToYard(p.vin, p.destId, { queue: false })
  // written as the destination yard: this phone is an origin phone, and the origin may not put a car it
  // has let go back In Yard (withHistoryEntry) — here the car really is in at the destination
  useTracking.getState().updateCells(p.vin, {
    'Car Status': 'In Yard',
    'Gate In (Rayong yard)': dayText(new Date(at)),
    'Gate In Inspector': p.driver,
    'Gate In Time': String(at),
    ...(p.cover ? { [CAR_COVER_KEY]: p.cover } : {}),
    [GATE_IN_VIA_KEY]: 'Self drive',
    ...inCells,
  }, undefined, p.destId)
  if (p.form.photo.startsWith('data:')) tr.setCellNoHistory(p.vin, SD.inPhoto, p.form.photo)
  // the position: next free spot of the destination's WCL (the driver's ยืนยันถึง is the person's action)
  const wcl = await destinationWcl(p.destId)
  useYard.getState().gateIn(p.vin, { siteId: p.destId, blocks: wcl?.blocks ?? [], taken: wcl?.taken ?? [] })
  // the destination's arrival lot: this car has come in
  const ops = useOps.getState()
  for (const q of ops.queues) {
    if (!isPreGateInQueue(q) || q.site !== p.destId) continue
    const it = q.items.find((i) => i.vin === p.vin)
    if (it && !it.done) ops.toggleDone(q.id, p.vin, p.driver)
  }
  const u = useYard.getState().units[p.vin]
  return { ok: true, spot: u?.status === 'PARKED' && u.block && u.slot && u.row ? { block: u.block, slot: u.slot, row: u.row } : undefined }
}
