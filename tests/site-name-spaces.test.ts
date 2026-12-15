import { describe, it, expect } from 'vitest'
import { siteIdForLocation, locationMatchesSite, rowInSite, coInspectionAccepts } from '../src/lib/siteScope'
import type { Site } from '../src/types'

const sites = [
  { id: 'site-4-rayong-yard', name: 'RAYONG #1 (55Rai)' },
  { id: 'site-1-rayong-2-72-rai-', name: 'RAYONG #2(72Rai)' },
  { id: 'site-2-rayong-yard', name: 'Rayong yard' },
] as unknown as Site[]

describe('Location yard matches a site name regardless of spacing', () => {
  it('"RAYONG #1 (55 Rai)" belongs to RAYONG #1 (55Rai)', () => {
    const cells = { 'Location yard': 'RAYONG #1 (55 Rai)' }
    expect(siteIdForLocation(cells, sites)).toBe('site-4-rayong-yard')
    expect(locationMatchesSite(cells, sites[0])).toBe(true)
    expect(rowInSite({ vin: 'V1', cells } as any, 'site-4-rayong-yard', sites)).toBe(true)
    expect(coInspectionAccepts(cells, sites, 'site-4-rayong-yard')).toBe(true)
  })
  it('extra or missing spaces and case still match the same yard only', () => {
    expect(siteIdForLocation({ 'Location yard': ' rayong #2 (72 rai) ' }, sites)).toBe('site-1-rayong-2-72-rai-')
    expect(siteIdForLocation({ 'Location yard': 'Rayongyard' }, sites)).toBe('site-2-rayong-yard')
    expect(rowInSite({ vin: 'V2', cells: { 'Location yard': 'RAYONG #1 (55 Rai)' } } as any, 'site-1-rayong-2-72-rai-', sites)).toBe(false)
  })
  it('blank or unknown yards still match nothing', () => {
    expect(siteIdForLocation({ 'Location yard': '' }, sites)).toBeUndefined()
    expect(siteIdForLocation({ 'Location yard': 'BYD Factory' }, sites)).toBeUndefined()
  })
})
