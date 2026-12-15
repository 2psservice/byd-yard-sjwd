import { describe, it, expect } from 'vitest'
import { shouldCheckCloudCount, CLOUD_COUNT_INTERVAL_MS } from '../src/store/useTracking'

describe('syncCloud self-heal count throttle', () => {
  it('counts on the first sync of the session', () => {
    expect(shouldCheckCloudCount(Date.now(), 0)).toBe(true)
  })
  it('skips the minute-syncs in between', () => {
    const t = 1_000_000_000
    expect(shouldCheckCloudCount(t + 60_000, t)).toBe(false)
    expect(shouldCheckCloudCount(t + CLOUD_COUNT_INTERVAL_MS - 1, t)).toBe(false)
  })
  it('counts again once the interval has passed', () => {
    const t = 1_000_000_000
    expect(shouldCheckCloudCount(t + CLOUD_COUNT_INTERVAL_MS, t)).toBe(true)
  })
})
