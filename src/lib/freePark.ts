/**
 * Driver "free drive" (01/12): after เริ่มขับ → จอด the driver types where the car now stands —
 * Block + column, "A01" / "M05", the same code as Re-location's ยิงตามแถว — and the car takes the
 * next free spot (คันที่) in that column.
 */
import { parseLane } from './laneImport'
import { blockTag, blockKeyOfTag, resolveBlockByName } from './format'
import { blockCode } from './groupingImport'
import type { Block, Unit } from '../types'

export type FreeParkTarget =
  | { ok: true; block: string; slot: number; row: number; label: string }
  | { ok: false; why: string }

export function freeParkTarget(code: string, units: Unit[], blocks: Block[], vin: string): FreeParkTarget | null {
  const raw = code.trim().toUpperCase()
  if (!raw) return null
  const parsed = parseLane(raw)
  if (!parsed) return { ok: false, why: 'ใส่ Block + เลขช่อง เช่น A01, M05' }
  const blk = resolveBlockByName(parsed.block, blocks)
  if (blocks.length && !blk) return { ok: false, why: `ไม่พบ Block ${parsed.block} ในผังยาร์ดนี้` }
  const blockId = blk ? blockTag(blk) : blockKeyOfTag(parsed.block)
  const slot = parsed.row
  if (!(slot >= 1) || (blk && slot > blk.cols)) return { ok: false, why: `Block ${parsed.block} มีช่อง 1–${blk?.cols ?? '?'}` }
  const depth = blk?.rows ?? 8
  // the column's cars (any status that holds a spot), this car excluded — it may be moving within the lane
  const taken = new Set(units
    .filter((u) => u.vin !== vin && holdsSpot(u) && u.slot === slot && blockKeyOfTag(u.block) === blockId)
    .map((u) => u.row))
  let row = 0
  for (let r = 1; r <= depth; r++) if (!taken.has(r)) { row = r; break }
  if (!row) return { ok: false, why: `แถว ${blockCode(blockId)}${slot} เต็มแล้ว (${depth} คัน)` }
  // the lane as the yard writes it ("A05") — คันที่ is shown beside it
  return { ok: true, block: blockId, slot, row, label: `${blockCode(blockId)}${String(slot).padStart(2, '0')}` }
}

/** a car that holds a spot in a lane (parked / on its way / loaded) */
const holdsSpot = (u: Unit) => !!u.block && !!u.row && !!u.slot && (u.status === 'PARKED' || u.status === 'ASSIGNED' || u.status === 'LOADED')
const recordedAt = (u: Unit) => u.parkedAt ?? u.assignedAt ?? u.importedAt ?? 0

/**
 * After this car was saved into a lane: does another car hold the SAME spot? "ใครบันทึกก่อนเป็นคันก่อน" —
 * the car recorded first keeps it (VIN breaks a tie, so every device agrees), and the later one goes to
 * the first free spot of that lane. Returns the spot this car must move to, or null when it may stay.
 */
export function laterCarMove(lane: Unit[], me: Unit, depth: number): number | null | 'full' {
  if (!me.block || !me.row || !me.slot) return null
  const key = blockKeyOfTag(me.block)
  const inLane = lane.filter((u) => holdsSpot(u) && u.slot === me.slot && blockKeyOfTag(u.block) === key)
  const rivals = inLane.filter((u) => u.vin !== me.vin && u.row === me.row)
  const iWin = rivals.every((o) => recordedAt(me) < recordedAt(o) || (recordedAt(me) === recordedAt(o) && me.vin < o.vin))
  if (!rivals.length || iWin) return null
  const taken = new Set(inLane.filter((u) => u.vin !== me.vin).map((u) => u.row))
  for (let r = 1; r <= depth; r++) if (!taken.has(r)) return r
  return 'full'
}
