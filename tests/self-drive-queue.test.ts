import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadDriveSession, saveDriveSession, DRIVE_RESUME_MAX_MS } from '../src/lib/driveSession'

/**
 * Self drive by queue (09/12): the admin makes a "Self drive → Rayong 2" queue at Rayong 1, the driver's
 * เริ่มขับ is the Gate-out at Rayong 1 and ยืนยันถึง is the Gate-in at Rayong 2 with a spot in its WCL.
 * The driver's phone is a Rayong 1 phone the whole way.
 */
const R1 = { id: 'R1', name: 'Rayong 1', code: 'RY1', createdAt: 0 }
const R2 = { id: 'R2', name: 'RAYONG #2(72Rai)', code: 'RY2', createdAt: 0 }
const V = 'TESTSD00000000001'
const WCL2 = { id: 'wcl-r2', name: 'WCL', cols: 2, rows: 2, site: 'R2', x: 0, y: 0, w: 10, h: 10, color: '#000', kind: 'park' }

async function setup(cloud: { taken?: unknown[] } = {}) {
  vi.resetModules(); localStorage.clear()
  vi.doMock('../src/lib/supabase', () => ({
    isConfigured: () => true,
    supabase: { channel: () => ({ on() { return this }, subscribe() { return this }, send: async () => 'ok' }), removeChannel() {} },
  }))
  vi.doMock('../src/lib/db', async (orig) => ({
    ...(await orig<object>()), isConfigured: () => true,
    upsertVisits: async () => {}, insertVisitsIfAbsent: async (vs: { id: string }[]) => new Set(vs.map((v) => v.id)), upsertTrackingRows: async () => {}, bulkUpsert: async () => {}, deleteTrackingRows: async () => {},
    fetchTrackingRows: async () => [], countTrackingRows: async () => 0, upsertUnit: async () => {}, upsertOpsQueue: async () => {},
    fetchTrackingRowsByVins: async () => [], fetchBlocks: async (site: string) => (site === 'R2' ? [WCL2] : []),
    fetchUnitsInLane: async (_site: string, slot: number) => ((cloud.taken ?? []) as { slot: number }[]).filter((u) => u.slot === slot),
    fetchUnitsByVins: async () => [],
  }))
  const { useTracking } = await import('../src/store/useTracking')
  const { useYard } = await import('../src/store/useYard')
  const ops = await import('../src/store/useOps')
  const move = await import('../src/lib/yardMove')
  useYard.setState({ sites: [R1, R2], currentSite: 'R1', currentUser: 'driver A' })
  useTracking.setState({ loaded: true, rows: { [V]: { vin: V, site: 'R1', history: [], updatedAt: 1_000, cells: { Vin: V, 'Car Status': 'In Yard', 'Location yard': R1.name, 'Gate In (Rayong yard)': '01/12/2026', Mileage: '9' } } } })
  useYard.setState({ units: { [V]: { vin: V, model: 'atto2', modelName: 'BYD ATTO 2', color: 'BLACK', category: 'EXPORT', status: 'PARKED', trailer: 0, damages: [], block: 'A', row: 1, slot: 3, site: 'R1', lot: 'L7' } as never } })
  return { useTracking, useYard, ops, move }
}
const form = (km: string, soc: string) => ({ photo: 'https://p/dash.jpg', km, soc })

describe('Self drive queue', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-09T03:00:00Z')) })
  afterEach(() => { vi.useRealTimers(); vi.resetModules() })

  it('the queue keeps its destination yard and never reads as a delivery run or a station', async () => {
    const { ops } = await setup()
    const id = ops.useOps.getState().createTypedQueue('SELFDRIVE', 'Self drive → RAYONG #2(72Rai)', 'admin', 'R1', 'selfdrive:R2')
    ops.useOps.getState().addVins(id, [V])
    const q = ops.useOps.getState().queues.find((x) => x.id === id)!
    expect(ops.queueTypeOf(q)).toBe('SELFDRIVE')
    expect(ops.selfDriveDest(q)).toBe('R2')
    expect(ops.isSequenceQueue(q)).toBe(false)
    expect(ops.isPreGateInQueue(q)).toBe(false)
    expect(ops.stampStationDate(V, 'SELFDRIVE')).toBe(false) // no "Final check date"
  })

  it('เริ่มขับ = Gate-out at Rayong 1 in one write · ยืนยันถึง = Gate-in at Rayong 2 + the first WCL spot', async () => {
    const { useTracking, useYard, ops, move } = await setup({ taken: [{ vin: 'OTHER', site: 'R2', status: 'PARKED', block: 'WCL', slot: 1, row: 1, model: 'x', modelName: 'x', color: 'x', category: 'EXPORT', trailer: 0, damages: [] }] })
    const id = ops.useOps.getState().createTypedQueue('SELFDRIVE', 'Self drive → RAYONG #2(72Rai)', 'admin', 'R1', 'selfdrive:R2')
    ops.useOps.getState().addVins(id, [V])
    const item = () => ops.useOps.getState().queues.find((x) => x.id === id)!.items[0]

    expect(await move.selfDriveStartCheck(V, 'R1')).toEqual({ ok: true })
    expect(move.selfDriveGateOut({ vin: V, originId: 'R1', destId: 'R2', driver: 'driver A', form: form('12', '80'), lastLocation: 'A03.1' })).toBe(true)
    let r = useTracking.getState().rows[V]
    expect(r.site).toBe('R2')
    expect(r.cells['Car Status']).toBe('Pre Gate-in')
    expect(r.cells['Self Drive Out Km']).toBe('12')
    expect(r.cells['Self Drive From']).toBe('Rayong 1')
    expect(ops.selfDriveItemState(item(), r.cells)).toBe('onRoad')
    // the same car cannot be started twice
    const again = await move.selfDriveStartCheck(V, 'R1')
    expect(again.ok).toBe(false)
    // the destination's arrival lot holds it
    expect(ops.useOps.getState().queues.some((q) => ops.isPreGateInQueue(q) && q.site === 'R2' && q.items.some((i) => i.vin === V))).toBe(true)

    vi.setSystemTime(new Date('2026-12-09T03:40:00Z'))
    const res = await move.selfDriveArrive({ vin: V, destId: 'R2', driver: 'driver A', form: form('31', '74'), cover: 'ไม่คลุม' })
    expect(res.ok).toBe(true)
    expect(res.spot).toEqual({ block: 'WCL', slot: 1, row: 2 }) // WCL 1.1 is taken at Rayong 2
    r = useTracking.getState().rows[V]
    expect(r.cells['Car Status']).toBe('In Yard')
    expect(r.cells['Gate In Inspector']).toBe('driver A')
    expect(r.cells['Gate In Via']).toBe('Self drive')
    expect(r.cells['Car Cover']).toBe('ไม่คลุม')
    expect(r.cells.Mileage).toBe('31')
    const u = useYard.getState().units[V]
    expect(u).toMatchObject({ site: 'R2', status: 'PARKED', block: 'WCL', slot: 1, row: 2, gateInBy: 'driver A' })
    expect(u.lot).toBeUndefined() // Rayong 1's lot does not follow the car
    expect(ops.selfDriveItemState(item(), r.cells)).toBe('arrived')
    expect(ops.queueProgress(ops.useOps.getState().queues.find((x) => x.id === id)!).done).toBe(1)
    expect(ops.useOps.getState().queues.find((q) => ops.isPreGateInQueue(q) && q.site === 'R2')!.items[0].done).toBe(true)
  })

  it('the gate at Rayong 2 received the car first → the driver only adds the arrival, never overwrites the gate', async () => {
    const { useTracking, move } = await setup()
    move.selfDriveGateOut({ vin: V, originId: 'R1', destId: 'R2', driver: 'driver A', form: form('12', '80') })
    vi.setSystemTime(new Date('2026-12-09T03:30:00Z'))
    useTracking.getState().updateCells(V, { 'Car Status': 'In Yard', 'Gate In Inspector': 'guard B', 'Gate In Time': String(Date.now()) })
    vi.setSystemTime(new Date('2026-12-09T03:35:00Z'))
    const res = await move.selfDriveArrive({ vin: V, destId: 'R2', driver: 'driver A', form: form('31', ''), cover: 'คลุม' })
    expect(res).toMatchObject({ ok: true, gateFirst: true })
    const r = useTracking.getState().rows[V]
    expect(r.cells['Gate In Inspector']).toBe('guard B')
    expect(r.cells['Gate In Via']).toBeUndefined()
    expect(r.cells['Self Drive In Km']).toBe('31')
  })

  it('no WCL readable at the destination → Gate-in still happens, the car waits for a spot (no guess)', async () => {
    const { useYard, move } = await setup()
    useYard.setState({ sites: [R1, { ...R2, id: 'R3' }] })
    useYard.setState({ sites: [R1, R2] })
    move.selfDriveGateOut({ vin: V, originId: 'R1', destId: 'R2', driver: 'driver A', form: form('12', '80') })
    const db = await import('../src/lib/db')
    vi.spyOn(db, 'fetchBlocks').mockResolvedValue([])
    const res = await move.selfDriveArrive({ vin: V, destId: 'R2', driver: 'driver A', form: form('30', '75'), cover: 'คลุม' })
    expect(res.ok).toBe(true)
    expect(res.spot).toBeUndefined()
    expect(useYard.getState().units[V]).toMatchObject({ site: 'R2', status: 'GATE_IN' })
  })
})

describe('drive session', () => {
  it('a Self drive on the road resumes for longer than a drive inside the yard', () => {
    const mem = new Map<string, string>()
    const st = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) }
    const at = 1_000_000
    saveDriveSession({ vin: V, user: 'driver A', site: 'R1', at, sd: { queueId: 'q', destId: 'R2', destName: 'RAYONG #2(72Rai)', fromLabel: 'Rayong 1', at } }, st)
    expect(loadDriveSession(at + DRIVE_RESUME_MAX_MS + 60_000, 'driver A', 'R1', st)?.sd?.destId).toBe('R2')
    saveDriveSession({ vin: V, user: 'driver A', site: 'R1', at, free: { from: 'A01', at, wasGateIn: false } }, st)
    expect(loadDriveSession(at + DRIVE_RESUME_MAX_MS + 60_000, 'driver A', 'R1', st)).toBeNull()
  })
})
