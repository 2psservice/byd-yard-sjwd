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

  it('every driver averaged on their own, then the drivers averaged: A (20, 25 → 22.5) and C (40) → 31 · a 4 h gap is left out', () => {
    const s = sdRunStats([
      { state: 'parked', by: 'A', outAt: now - 180 * M, at: now - 165 * M },
      { state: 'parked', by: 'A', outAt: now - 145 * M, at: now - 130 * M }, // back after 20
      { state: 'driving', by: 'A', at: now - 105 * M },                     // back after 25
      { state: 'parked', by: 'C', outAt: now - 120 * M, at: now - 100 * M },
      { state: 'driving', by: 'c ', at: now - 60 * M },                     // back after 40 (same driver, other spelling)
      { state: 'parked', by: 'B', outAt: now - 300 * M, at: now - 290 * M },
      { state: 'driving', by: 'B', at: now - 50 * M },                      // 240 min later: a break
      { state: 'left', at: now - 10 * M },                                  // no driver: not counted
    ], now)
    expect(s.avgReturnMin).toBe(31) // (22.5 + 40) / 2 = 31.25
    expect(s.returnCount).toBe(3)
    expect(s.drivers).toBe(2)
    // cycle: A 180→145→105 = 35, 40 → 37.5 · C 120→60 = 60 · B's 250 min gap is a break → (37.5 + 60) / 2 = 48.75
    expect(s.perDriver).toEqual([{ name: 'C', rounds: 1, avgMin: 40, cycleMin: 60 }, { name: 'A', rounds: 2, avgMin: 23, cycleMin: 38 }])
    expect(s.avgCycleMin).toBe(49)
    expect(s.cycleDrivers).toBe(2)
  })

  it('a drive in between with no driver on it (arrival never recorded) does not count as one slow round', () => {
    const s = sdRunStats([
      { state: 'parked', by: 'A', outAt: now - 200 * M, at: now - 190 * M },
      { state: 'parked', by: 'A', outAt: now - 170 * M, at: now - 160 * M }, // back 20 · cycle 30
      { state: 'parked', by: 'A', outAt: now - 140 * M, at: now - 130 * M }, // back 20 · cycle 30
      { state: 'left', at: now - 110 * M },                                  // A's, not recorded
      { state: 'parked', by: 'A', outAt: now - 40 * M, at: now - 30 * M },   // 90 / 100: two rounds — left out
      { state: 'driving', by: 'A', at: now - 10 * M },                       // back 20 · cycle 30
    ], now)
    expect(s.avgReturnMin).toBe(20)
    expect(s.avgCycleMin).toBe(30)
  })
})
