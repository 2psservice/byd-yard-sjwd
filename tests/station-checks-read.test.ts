import { afterEach, describe, expect, it, vi } from 'vitest'

/**
 * ขั้น 1b: ค่าช่องร่วมจาก station_checks ซ้อนทับตอนอ่าน — ไม่ลง rows / ไม่ส่งอะไรขึ้นคลาวด์
 * และสถานีตัดสินช่อง PM ถัดไปจากค่าใหม่สุด (รถย้ายยาร์ด: ชีตว่าง แต่ตารางมี PM1–PM2)
 */
const S = { id: 'B', name: 'NYB2 Phase 2', code: 'NYB2', createdAt: 0 }
const V = 'LC0CH6CB8T0000938'

async function setup(fetched: any[]) {
  vi.resetModules(); localStorage.clear()
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-16T03:00:00Z'))
  const calls = { rows: 0, checks: [] as any[] }
  vi.doMock('../src/lib/supabase', () => ({ isConfigured: () => true, supabase: { channel: () => ({ on() { return this }, subscribe() { return this }, send: async () => 'ok' }), removeChannel() {} } }))
  vi.doMock('../src/lib/db', async (orig) => ({
    ...(await orig<object>()), isConfigured: () => true,
    upsertTrackingRows: async () => { calls.rows++ }, bulkUpsert: async () => { calls.rows++ },
    upsertStationChecks: async (items: any[]) => { calls.checks.push(...items) },
    fetchStationChecksByVins: async () => fetched,
    fetchTrackingRows: async () => [], countTrackingRows: async () => 0, deleteTrackingRows: async () => {},
    upsertVisits: async () => {}, insertVisitsIfAbsent: async (vs: any[]) => new Set(vs.map((v) => v.id)),
  }))
  const { useTracking } = await import('../src/store/useTracking')
  const { useYard } = await import('../src/store/useYard')
  const shared = await import('../src/store/useSharedChecks')
  const { stampStationDate } = await import('../src/store/useOps')
  useYard.setState({ sites: [S], currentSite: 'B', currentUser: 'พัชรี' } as any)
  const stored = { vin: V, site: 'B', cells: { Vin: V, 'Car Status': 'In Yard', 'Location yard': S.name, PM1: '', PM2: '' }, history: [], updatedAt: 1 }
  useTracking.setState({ loaded: true, rows: { [V]: stored } } as any)
  return { useTracking, shared, stampStationDate, calls, stored }
}

const PM_FROM_OLD_YARD = [
  { vin: V, key: 'PM1', value: '10/11/2026', at: Date.parse('2026-11-10T04:00:00Z'), src: 'scan' },
  { vin: V, key: 'PM2', value: '25/11/2026', at: Date.parse('2026-11-25T04:00:00Z'), src: 'scan' },
  { vin: V, key: 'Final Status', value: 'OK', at: Date.parse('2026-11-25T05:00:00Z'), src: 'scan' },
]

describe('station_checks read overlay (step 1b)', () => {
  afterEach(() => { vi.useRealTimers(); vi.resetModules(); vi.doUnmock('../src/lib/db'); vi.doUnmock('../src/lib/supabase') })

  it('loading the table changes nothing stored and pushes nothing', async () => {
    const { useTracking, shared, calls, stored } = await setup(PM_FROM_OLD_YARD)
    await shared.ensureSharedFor([V])
    expect(useTracking.getState().rows[V]).toBe(stored)
    expect(calls.rows).toBe(0)
    expect(calls.checks).toEqual([])
    expect(shared.sharedRow(stored).cells).toMatchObject({ PM1: '10/11/2026', PM2: '25/11/2026', 'Final Status': 'OK' })
  })

  it('a PM scan on a car that moved in lands in PM3, not PM1 again', async () => {
    const { useTracking, shared, stampStationDate, calls } = await setup(PM_FROM_OLD_YARD)
    await shared.ensureSharedFor([V])
    expect(stampStationDate(V, 'PM')).toBe(true)
    const cells = useTracking.getState().rows[V].cells
    expect(cells.PM1).toBe('')
    expect(cells.PM3).toBe('16/12/2026')
    await Promise.resolve(); await Promise.resolve()
    // only the new slot goes to the table — the overlay values are not re-sent
    expect(calls.checks.map((c) => c.key)).toEqual(['PM3'])
  })

  it('without the table (not loaded yet) the sheet alone decides, as before', async () => {
    const { useTracking, stampStationDate } = await setup([])
    stampStationDate(V, 'PM')
    expect(useTracking.getState().rows[V].cells.PM1).toBe('16/12/2026')
  })
})
