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
  const byDriver = new Map<string, { name: string; drives: { out?: number; parked?: number }[] }>()
  for (const s of left) {
    const name = (s.by ?? '').trim()
    const key = name.toLowerCase().replace(/\s+/g, ' ')
    if (!key || (s.state !== 'parked' && s.state !== 'driving')) continue
    const d = byDriver.get(key) ?? { name, drives: [] }
    d.drives.push({ out: outOf(s), parked: s.state === 'parked' ? s.at : undefined })
    byDriver.set(key, d)
  }
  // 16/12 (admin): "ให้คิดทุกคน แล้วมาเฉลี่ย" — each driver's own average first, then the average of the drivers
  // 16/12 (admin): cycle time = from starting one car to starting the driver's next (drive + way back), the same way
  const perDriver: { name: string; rounds: number; avgMin: number; cycleMin: number | null }[] = []
  const cycleDrivers: number[] = []
  let returnCount = 0
  const samples = [...byDriver.values()].map(({ name, drives: list }) => {
    const drives = list.filter(d => d.out).sort((a, b) => a.out! - b.out!)
    const gaps: number[] = []
    const cycles: number[] = []
    for (let k = 1; k < drives.length; k++) {
      const prev = drives[k - 1]
      const gap = prev.parked ? drives[k].out! - prev.parked : 0
      if (gap > 0 && gap <= RETURN_MAX_MS) gaps.push(gap)
      const cycle = drives[k].out! - prev.out!
      if (cycle > 0 && cycle <= RETURN_MAX_MS) cycles.push(cycle)
    }
    return { name, gaps, cycles }
  })
  // a drive in between that this list holds no driver for ("ออกแล้ว": its arrival never recorded) joins two rounds
  // into one sample — over twice the run's usual (median) value it is two rounds, not a slow one, and is left out
  const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : 0 }
  const gapLimit = 2 * median(samples.flatMap(x => x.gaps)), cycleLimit = 2 * median(samples.flatMap(x => x.cycles))
  for (const { name, gaps: allGaps, cycles: allCycles } of samples) {
    const gaps = allGaps.filter(g => g <= gapLimit)
    const cycles = allCycles.filter(c => c <= cycleLimit)
    const cycleMin = cycles.length ? cycles.reduce((a, b) => a + b, 0) / cycles.length / 60_000 : null
    if (cycleMin != null) cycleDrivers.push(cycleMin)
    if (!gaps.length) continue
    returnCount += gaps.length
    perDriver.push({ name, rounds: gaps.length, avgMin: gaps.reduce((a, b) => a + b, 0) / gaps.length / 60_000, cycleMin })
  }
  perDriver.sort((a, b) => b.avgMin - a.avgMin) // the slowest way back first
  const avgReturnMin = perDriver.length ? Math.round(perDriver.reduce((a, d) => a + d.avgMin, 0) / perDriver.length) : null
  const avgCycleMin = cycleDrivers.length ? Math.round(cycleDrivers.reduce((a, b) => a + b, 0) / cycleDrivers.length) : null
  return {
    leftCount: left.length, firstOut, perHour, avgDriveMin, remaining, doneAt,
    parked: states.filter(s => s.state === 'parked').length, driving: states.filter(s => s.state === 'driving').length,
    avgReturnMin, returnCount, drivers: perDriver.length, avgCycleMin, cycleDrivers: cycleDrivers.length,
    perDriver: perDriver.map(d => ({ ...d, avgMin: Math.round(d.avgMin), cycleMin: d.cycleMin == null ? null : Math.round(d.cycleMin) })),
  }
}

