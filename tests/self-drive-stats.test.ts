import { describe, expect, it } from 'vitest'
import { sdRunStats, type SdListState } from '../src/lib/selfDriveStats'

/** 16/12 admin: สรุป — Product ต่อชั่วโมง · เฉลี่ย 1 คันใช้เวลา · Complete จากยอดที่เหลือกับ Product */
const M = 60_000
const now = new Date('2026-12-16T05:00:00Z').getTime() // 12:00 Bangkok

describe('sdRunStats', () => {
  it('100 cars left in 2 hours = 50 U/Hrs · 30 min drive · 100 to go = complete in 2 h', () => {
    const states: SdListState[] = []
    for (let k = 0; k < 100; k++) {
      const out = now - 120 * M + k * 1.2 * M
      states.push(k < 40 ? { state: 'parked', by: 'A', outAt: out, at: out + 30 * M } : { state: 'driving', by: 'B', at: out })
    }
    for (let k = 0; k < 100; k++) states.push({ state: 'wait' })
    const s = sdRunStats(states, now)
    expect(Math.round(s.perHour!)).toBe(50)
    expect(s.avgDriveMin).toBe(30)
    expect(s.remaining).toBe(100)
    expect(s.doneAt).toBe(now + 2 * 3600_000)
    expect(s.parked).toBe(40)
    expect(s.driving).toBe(60)
  })

  it('nothing left yet, or under 10 minutes of work → no pace, no complete time', () => {
    expect(sdRunStats([{ state: 'wait' }, { state: 'wait' }], now)).toMatchObject({ perHour: null, doneAt: null, avgDriveMin: null, remaining: 2 })
    expect(sdRunStats([{ state: 'driving', at: now - 5 * M }, { state: 'wait' }], now).perHour).toBeNull()
  })

  it('a parked car with no time out does not count in the average · a "left" car counts in the pace', () => {
    const s = sdRunStats([
      { state: 'parked', at: now - 10 * M },
      { state: 'parked', outAt: now - 60 * M, at: now - 40 * M },
      { state: 'left', at: now - 30 * M },
      { state: 'wait' },
    ], now)
    expect(s.avgDriveMin).toBe(20)
    expect(s.leftCount).toBe(3)
  })

  it('a finished run keeps its pace: up to the last car out, not up to when the popup is opened', () => {
    const states: SdListState[] = Array.from({ length: 50 }, (_, k) => ({ state: 'parked', by: 'A', outAt: now - 7 * 3600_000 + k * 1.2 * M, at: now - 6 * 3600_000 }))
    const s = sdRunStats(states, now)
    expect(s.remaining).toBe(0)
    expect(Math.round(s.perHour!)).toBe(51) // 50 cars between the first and the last out (58.8 min)
  })

  it('parked → next start, per driver: median of 20 and 25 min = 22.5 → 23 · a 4 h gap (break) is left out', () => {
    const s = sdRunStats([
      { state: 'parked', by: 'A', outAt: now - 180 * M, at: now - 165 * M },
      { state: 'parked', by: 'A', outAt: now - 145 * M, at: now - 130 * M }, // back after 20
      { state: 'driving', by: 'A', at: now - 105 * M },                     // back after 25
      { state: 'parked', by: 'B', outAt: now - 300 * M, at: now - 290 * M },
      { state: 'driving', by: 'B', at: now - 50 * M },                      // 240 min later: a break
      { state: 'left', at: now - 10 * M },                                  // no driver: not counted
    ], now)
    expect(s.avgReturnMin).toBe(23)
    expect(s.returnCount).toBe(2)
    expect(s.drivers).toBe(1) // only A has a way back counted (B's gap was a break)
  })

  it('one long gap (a drive in between never recorded) does not pull the figure up · names match whatever the spacing', () => {
    const s = sdRunStats([
      { state: 'parked', by: 'สม ชาย', outAt: now - 200 * M, at: now - 190 * M },
      { state: 'parked', by: 'สม  ชาย', outAt: now - 170 * M, at: now - 160 * M }, // 20
      { state: 'parked', by: 'สม ชาย', outAt: now - 140 * M, at: now - 130 * M },  // 20
      { state: 'parked', by: 'สม ชาย', outAt: now - 40 * M, at: now - 30 * M },    // 90: one car in between not recorded
      { state: 'driving', by: 'สม ชาย ', at: now - 10 * M },                         // 20
    ], now)
    expect(s.avgReturnMin).toBe(20)
    expect(s.drivers).toBe(1)
  })
})
