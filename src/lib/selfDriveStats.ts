/** The Driver list of a Self drive run (16/12): each car's state, and the run's pace for the สรุป popup. */

/** still to drive · who is driving it · left (no arrival recorded) · who drove it there */
export type SdListState = { state: 'wait' } | { state: 'driving' | 'left' | 'parked'; by?: string; at?: number; /** when it left (Gate-out) */ outAt?: number }

/**
 * 16/12 (admin): สรุป of a Self drive run — Product per hour (cars that left ÷ hours since the first one left),
 * the average drive (left → parked, of the cars that have arrived) and when the run completes (the cars still
 * to drive at that pace, from now).
 */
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
  return { leftCount: left.length, firstOut, perHour, avgDriveMin, remaining, doneAt, parked: states.filter(s => s.state === 'parked').length, driving: states.filter(s => s.state === 'driving').length }
}

