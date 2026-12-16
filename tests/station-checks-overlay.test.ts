import { describe, it, expect } from 'vitest'
import { overlayShared, sharedEventAt, type SharedEntries } from '../src/lib/stationChecks'
import type { TrackRow } from '../src/lib/excelTracking'

const T = (iso: string) => Date.parse(iso)
const row = (cells: Record<string, string>, history: TrackRow['history'] = []): TrackRow =>
  ({ vin: 'V1', cells, history, updatedAt: T('2026-12-01T00:00:00Z') })

describe('overlayShared — newest value wins (sheet vs station_checks)', () => {
  it('sheet blank, no event → table value shows (the lost-values case)', () => {
    const t: SharedEntries = { PDI: { value: '02-Apr-26', at: T('2026-04-02T03:00:00Z') } }
    expect(overlayShared(row({ PDI: '' }), t).cells.PDI).toBe('02-Apr-26')
  })
  it('both have values → the later of sheet event and table at wins', () => {
    const r = row({ Mileage: '120' }, [{ at: T('2026-12-05T00:00:00Z'), by: 'a', field: 'Mileage', from: '100', to: '120' }])
    expect(overlayShared(r, { Mileage: { value: '110', at: T('2026-12-04T00:00:00Z') } }).cells.Mileage).toBe('120')
    expect(overlayShared(r, { Mileage: { value: '130', at: T('2026-12-06T00:00:00Z') } }).cells.Mileage).toBe('130')
  })
  it('tie → sheet (a tie is the same write mirrored into the table)', () => {
    const at = T('2026-12-05T00:00:00Z')
    const r = row({ Mileage: '120' }, [{ at, by: 'a', field: 'Mileage', from: '', to: '120' }])
    expect(overlayShared(r, { Mileage: { value: '999', at } }).cells.Mileage).toBe('120')
  })
  it('table blank that is newer → shows blank; older table blank → sheet kept', () => {
    const r = row({ 'Final Status': 'OK' }, [{ at: T('2026-12-05T00:00:00Z'), by: 'a', field: 'Final Status', from: '', to: 'OK' }])
    expect(overlayShared(r, { 'Final Status': { value: '', at: T('2026-12-06T00:00:00Z') } }).cells['Final Status']).toBe('')
    expect(overlayShared(r, { 'Final Status': { value: '', at: T('2026-12-04T00:00:00Z') } }).cells['Final Status']).toBe('OK')
  })
  it('sheet value with no event → the row time stands in (imports / SQL fixes set updated_at)', () => {
    // row.updatedAt = 1 Dec: an older table value loses, a newer one wins
    expect(overlayShared(row({ '% SOC': '40' }), { '% SOC': { value: '55', at: T('2026-10-01T00:00:00Z') } }).cells['% SOC']).toBe('40')
    expect(overlayShared(row({ '% SOC': '40' }), { '% SOC': { value: '55', at: T('2026-12-02T00:00:00Z') } }).cells['% SOC']).toBe('55')
  })
  it('a SQL fix (no history line, newer row time) beats an older table value', () => {
    const r = { ...row({ 'Final Status': 'OK' }, [{ at: T('2026-11-01T00:00:00Z'), by: 'a', field: 'Final Status', from: '', to: 'NG' }]), updatedAt: T('2026-12-10T00:00:00Z') }
    expect(overlayShared(r, { 'Final Status': { value: 'NG', at: T('2026-11-01T00:00:00Z') } }).cells['Final Status']).toBe('OK')
  })
  it('a from=to scan marker that recorded another value does not make a blank sheet "newer"', () => {
    const r = row({ PM1: '' }, [{ at: T('2026-12-15T00:00:00Z'), by: 'a', field: 'PM1', from: '10/11/2026', to: '10/11/2026', src: 'scan' }])
    expect(overlayShared(r, { PM1: { value: '10/11/2026', at: T('2026-11-10T00:00:00Z') } }).cells.PM1).toBe('10/11/2026')
  })
  it('table value with no time never overrides a sheet value', () => {
    expect(overlayShared(row({ '% SOC': '40' }), { '% SOC': { value: '55', at: 0 } }).cells['% SOC']).toBe('40')
    expect(overlayShared(row({ '% SOC': '' }), { '% SOC': { value: '55', at: 0 } }).cells['% SOC']).toBe('55')
  })
  it('history is matched by column label too ("RE PDI #1" for key "RE PDI  Date #1")', () => {
    const r = row({ 'RE PDI  Date #1': '05/12/2026' }, [{ at: T('2026-12-05T00:00:00Z'), by: 'a', field: 'RE PDI #1', from: '', to: '05/12/2026' }])
    expect(sharedEventAt(r, 'RE PDI  Date #1')).toBe(T('2026-12-05T00:00:00Z'))
    expect(overlayShared(r, { 'RE PDI  Date #1': { value: '01/12/2026', at: T('2026-12-01T00:00:00Z') } }).cells['RE PDI  Date #1']).toBe('05/12/2026')
  })
  it('nothing to change → same object (memo-friendly); keys outside the shared list are ignored', () => {
    const r = row({ PDI: 'x' })
    expect(overlayShared(r, undefined)).toBe(r)
    expect(overlayShared(r, { PDI: { value: 'x', at: 1 } })).toBe(r)
    expect(overlayShared(r, { 'Car Status': { value: 'Gate-out', at: T('2027-01-01T00:00:00Z') } })).toBe(r)
  })
  it('never mutates the stored row', () => {
    const r = row({ PDI: '' })
    overlayShared(r, { PDI: { value: 'x', at: 5 } })
    expect(r.cells.PDI).toBe('')
  })
})
