import { describe, it, expect } from 'vitest'
import { belowMinBuild, mayForceReload, FORCE_COOLDOWN_MS } from '../src/lib/minBuild'

describe('belowMinBuild', () => {
  const B = 1797518625889
  it('older build than an enforced minimum is forced', () => {
    expect(belowMinBuild(B - 1, { enforce: true, min_build: B })).toBe(true)
  })
  it('the minimum build itself and newer builds are not', () => {
    expect(belowMinBuild(B, { enforce: true, min_build: B })).toBe(false)
    expect(belowMinBuild(B + 5, { enforce: true, min_build: String(B) })).toBe(false)
  })
  it('guard off, missing or junk never forces', () => {
    expect(belowMinBuild(1, { enforce: false, min_build: B })).toBe(false)
    expect(belowMinBuild(1, null)).toBe(false)
    expect(belowMinBuild(1, { enforce: true, min_build: 'x' })).toBe(false)
    expect(belowMinBuild(1, { enforce: true, min_build: null })).toBe(false)
  })
})

describe('mayForceReload', () => {
  it('reloads the first time and again after the cooldown', () => {
    expect(mayForceReload(1000, null)).toBe(true)
    expect(mayForceReload(1000 + FORCE_COOLDOWN_MS, 1000)).toBe(true)
  })
  it('does not reload in a loop right after a forced reload', () => {
    expect(mayForceReload(1000 + 30_000, 1000)).toBe(false)
  })
  it('clock moved back counts as allowed', () => {
    expect(mayForceReload(500, 1000)).toBe(true)
  })
})
