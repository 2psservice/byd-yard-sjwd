/** The Driver list of a Self drive run (16/12): each car's state, and the run's pace for the สรุป popup. */

/** still to drive · who is driving it · left (no arrival recorded) · who drove it there */
export type SdListState = { state: 'wait' } | { state: 'driving' | 'left' | 'parked'; by?: string; at?: number; /** when it left (Gate-out) */ outAt?: number }

/**
 * 16/12 (admin): สรุป of a Self drive run — Product per hour (cars that left ÷ hours since the first one left),
 * the average drive (left → parked, of the cars that have arrived) and when the run completes (the cars still
 * to drive at that pace, from now).
 */
/** parked → next start longer than this is a break / another shift, not the way back */
export const RETURN_MAX_MS = 3 * 3600_000

export function sdRunStats(states: SdListState[], now: number) {
  const left = states.filter(s => s.state !== 'wait') as Exclude<SdListState, { state: 'wait' }>[]
  const outOf = (s: Exclude<SdListState, { state: 'wait' }>) => s.outAt ?? (s.state === 'parked' ? undefined : s.at)
  const outs = left.map(outOf).filter((t): t is number => !!t && t <= now)
  const firstOut = outs.length ? Math.min(...outs) : undefined
  const remaining = states.filter(s => s.state === 'wait').length
  // the pace of the work: up to now while cars are still to go, up to the last car out once every car has left
  const end = remaining === 0 && outs.length ? Math.max(...outs) : now
  const hours = firstOut ? (end - firstOut) / 3600_000 : 0
  // under 10 minutes of work is too little to call a pace
  const perHour = hours >= 1 / 6 ? outs.length / hours : null
  const drives = left.filter(s => s.state === 'parked').map(s => (s.at && outOf(s) ? s.at - outOf(s)! : 0)).filter(ms => ms > 0)
  const avgDriveMin = drives.length ? Math.round(drives.reduce((a, b) => a + b, 0) / drives.length / 60_000) : null
  const doneAt = perHour && perHour > 0 ? now + (remaining / perHour) * 3600_000 : null
  // 16/12 (admin): "หลังจากจอดแล้ว มาเริ่มขับใหม่ ใช้เวลากี่นาที" — per driver, from parking one car to starting the
  // next (the way back to the origin yard and taking the next car). A gap over 3 h is a break or another shift.
  const byDriver = new Map<string, { out?: number; parked?: number }[]>()
  for (const s of left) {
    const who = (s.by ?? '').trim().toLowerCase().replace(/\s+/g, ' ')
    if (!who || (s.state !== 'parked' && s.state !== 'driving')) continue
    const list = byDriver.get(who) ?? []
    list.push({ out: outOf(s), parked: s.state === 'parked' ? s.at : undefined })
    byDriver.set(who, list)
  }
  const returns: number[] = []
  let withReturns = 0
  for (const list of byDriver.values()) {
    const before = returns.length
    const drives = list.filter(d => d.out).sort((a, b) => a.out! - b.out!)
    for (let k = 1; k < drives.length; k++) {
      const prev = drives[k - 1]
      const gap = prev.parked ? drives[k].out! - prev.parked : 0
      if (gap > 0 && gap <= RETURN_MAX_MS) returns.push(gap)
    }
    if (returns.length > before) withReturns++
  }
  // the median, not the mean: a drive in between whose arrival was never recorded ("ออกแล้ว", no driver on it)
  // pairs a parking with the start after next — one such long gap must not pull the figure up
  const sorted = [...returns].sort((a, b) => a - b)
  const mid = sorted.length >> 1
  const median = sorted.length ? (sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2) : 0
  const avgReturnMin = returns.length ? Math.round(median / 60_000) : null
  return {
    leftCount: left.length, firstOut, perHour, avgDriveMin, remaining, doneAt,
    parked: states.filter(s => s.state === 'parked').length, driving: states.filter(s => s.state === 'driving').length,
    avgReturnMin, returnCount: returns.length, drivers: withReturns,
  }
}

