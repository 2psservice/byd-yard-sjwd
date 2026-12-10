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

async function setup(cloud: { taken?: unknown[]; rows?: () => unknown[]; units?: () => unknown[]; upserts?: unknown[] } = {}) {
  vi.resetModules(); localStorage.clear()
  vi.doMock('../src/lib/supabase', () => ({
    isConfigured: () => true,
    supabase: { channel: () => ({ on() { return this }, subscribe() { return this }, send: async () => 'ok' }), removeChannel() {} },
  }))
  vi.doMock('../src/lib/db', async (orig) => ({
    ...(await orig<object>()), isConfigured: () => true,
    upsertVisits: async () => {}, insertVisitsIfAbsent: async (vs: { id: string }[]) => new Set(vs.map((v) => v.id)), upsertTrackingRows: async () => {}, bulkUpsert: async () => {}, deleteTrackingRows: async () => {},
    fetchTrackingRows: async () => [], countTrackingRows: async () => 0, upsertUnit: async (u: unknown) => { cloud.upserts?.push(u) }, upsertOpsQueue: async () => {},
    fetchTrackingRowsByVins: async () => (cloud.rows ? cloud.rows() : []), fetchBlocks: async () => [],
    fetchUnitsInLane: async (_site: string, slot: number) => ((cloud.taken ?? []) as { slot: number }[]).filter((u) => u.slot === slot),
    fetchUnitsByVins: async () => (cloud.units ? cloud.units() : []),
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
const TIRES = { 'Tire Pressure FL': '36', 'Tire Pressure FR': '36', 'Tire Pressure RL': '35', 'Tire Pressure RR': '30' }
const form = (km: string, soc: string) => ({ photo: 'https://p/dash.jpg', km, soc, tire: TIRES })

describe('Self drive queue', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-09T03:00:00Z')) })
  afterEach(() => { vi.useRealTimers(); vi.resetModules() })

  it('the queue keeps its destination yard and never reads as a delivery run or a station', async () => {
    const { ops } = await setup()
    const id = ops.useOps.getState().createTypedQueue('SELFDRIVE', 'Self drive → RAYONG #2(72Rai)', 'admin', 'R1', 'selfdrive:R2')
    ops.useOps.getState().addVins(id, [V])
    const q = ops.useOps.getState().queues.find((x) => x.id === id)!
    expect(ops.queueTypeOf(q)).toBe('SELFDRIVE')
    // stored under a type every older build knows (an unknown type crashes their Operation board)
    expect(q.type).toBe('SPECIAL')
    expect(q.kind).toBe('selfdrive:R2')
    expect(q.items[0].toSite).toBe('R2')
    // the destination survives a cloud round-trip that drops `kind`
    expect(ops.queueTypeOf({ ...q, kind: undefined })).toBe('SELFDRIVE')
    expect(ops.selfDriveDest({ ...q, kind: undefined })).toBe('R2')
    expect(ops.isSpecialQueue(q)).toBe(false)
    expect(ops.selfDriveDest(q)).toBe('R2')
    expect(ops.isSequenceQueue(q)).toBe(false)
    expect(ops.isPreGateInQueue(q)).toBe(false)
    expect(ops.stampStationDate(V, 'SELFDRIVE')).toBe(false) // no "Final check date"
  })

  it('เริ่มขับ = Gate-out at Rayong 1 in one write · ยืนยันถึง = Gate-in at Rayong 2, waiting for the typed spot', async () => {
    const { useTracking, useYard, ops, move } = await setup()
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
    expect(r.cells['Tire Pressure RR']).toBe('30') // the start's readings are the car's readings
    expect(ops.selfDriveItemState(item(), r.cells)).toBe('onRoad')
    // the same car cannot be started twice
    const again = await move.selfDriveStartCheck(V, 'R1')
    expect(again.ok).toBe(false)
    // the destination's arrival lot holds it
    expect(ops.useOps.getState().queues.some((q) => ops.isPreGateInQueue(q) && q.site === 'R2' && q.items.some((i) => i.vin === V))).toBe(true)

    vi.setSystemTime(new Date('2026-12-09T03:40:00Z'))
    const res = await move.selfDriveArrive({ vin: V, destId: 'R2', driver: 'driver A', form: form('31', '74') })
    expect(res.ok).toBe(true)
    expect(res.gateFirst).toBeFalsy()
    expect(res.spot).toBeUndefined() // received, no spot yet: the driver types it
    r = useTracking.getState().rows[V]
    expect(r.cells['Car Status']).toBe('In Yard')
    expect(r.cells['Gate In Inspector']).toBe('driver A')
    expect(r.cells['Gate In Via']).toBe('Self drive')
    expect(r.cells['Car Cover']).toBeUndefined() // no cover tick on a driver's arrival (admin 09/12)
    expect(r.cells.Mileage).toBe('31')
    const u = useYard.getState().units[V]
    expect(u).toMatchObject({ site: 'R2', status: 'GATE_IN', gateInBy: 'driver A' }) // not WCL: the driver types the spot
    expect(u.block).toBeUndefined()
    expect(u.lot).toBeUndefined() // Rayong 1's lot does not follow the car
    expect(ops.selfDriveItemState(item(), r.cells)).toBe('arrived')
    expect(ops.queueProgress(ops.useOps.getState().queues.find((x) => x.id === id)!).done).toBe(1)
    expect(ops.useOps.getState().queues.find((q) => ops.isPreGateInQueue(q) && q.site === 'R2')!.items[0].done).toBe(true)

    // the app was reopened on the arrival sheet and the driver confirms again: nothing is rewritten, the
    // car still needs its spot (not "the gate received it first")
    const gateInTime = r.cells['Gate In Time']
    vi.setSystemTime(new Date('2026-12-09T03:50:00Z'))
    const twice = await move.selfDriveArrive({ vin: V, destId: 'R2', driver: 'driver A', form: form('35', '70') })
    expect(twice.ok).toBe(true)
    expect(twice.gateFirst).toBeFalsy()
    expect(twice.spot).toBeUndefined()
    expect(useTracking.getState().rows[V].cells['Gate In Time']).toBe(gateInTime)
    expect(useTracking.getState().rows[V].cells['Self Drive In Km']).toBe('31')
  })

  it('the gate at Rayong 2 received the car first → the driver only adds the arrival, never overwrites the gate', async () => {
    const { useTracking, move } = await setup()
    move.selfDriveGateOut({ vin: V, originId: 'R1', destId: 'R2', driver: 'driver A', form: form('12', '80') })
    vi.setSystemTime(new Date('2026-12-09T03:30:00Z'))
    // the guard's own scan at Rayong 2 (written as that yard)
    useTracking.getState().updateCells(V, { 'Car Status': 'In Yard', 'Gate In Inspector': 'guard B', 'Gate In Time': String(Date.now()) }, undefined, 'R2')
    vi.setSystemTime(new Date('2026-12-09T03:35:00Z'))
    const res = await move.selfDriveArrive({ vin: V, destId: 'R2', driver: 'driver A', form: form('31', '') })
    expect(res).toMatchObject({ ok: true, gateFirst: true })
    const r = useTracking.getState().rows[V]
    expect(r.cells['Gate In Inspector']).toBe('guard B')
    expect(r.cells['Gate In Via']).toBeUndefined()
    expect(r.cells['Self Drive In Km']).toBe('31')
  })

  it('the phone has not heard that the gate received the car (off Wi-Fi): the arrival is decided on the cloud copy', async () => {
    let cloudRow: unknown = null
    const { useTracking, useYard, move } = await setup({ rows: () => (cloudRow ? [cloudRow] : []) })
    move.selfDriveGateOut({ vin: V, originId: 'R1', destId: 'R2', driver: 'driver A', form: form('12', '80') })
    const local = useTracking.getState().rows[V]
    // on the cloud the guard at Rayong 2 has scanned it in and typed the mileage; this phone still shows Pre Gate-in
    const at = new Date('2026-12-09T03:30:00Z').getTime()
    cloudRow = { ...local, updatedAt: at + 1, cells: { ...local.cells, 'Car Status': 'In Yard', 'Gate In Inspector': 'guard B', 'Gate In Time': String(at), 'Self Drive In At': String(at), 'Self Drive In Km': '30', Mileage: '30' } }
    vi.setSystemTime(new Date('2026-12-09T03:35:00Z'))
    const unitBefore = useYard.getState().units[V]
    const res = await move.selfDriveArrive({ vin: V, destId: 'R2', driver: 'driver A', form: form('31', '74') })
    expect(res).toMatchObject({ ok: true, gateFirst: true })
    const r = useTracking.getState().rows[V]
    expect(r.cells['Gate In Inspector']).toBe('guard B')
    expect(r.cells['Gate In Time']).toBe(String(at))
    expect(r.cells['Self Drive In Km']).toBe('30')
    expect(r.cells.Mileage).toBe('30')
    expect(useYard.getState().units[V]).toBe(unitBefore) // the destination's record of the car is not touched
  })

  it('no answer from the cloud = no arrival written', async () => {
    const { useTracking, move } = await setup({ rows: () => { throw new Error('offline') } })
    move.selfDriveGateOut({ vin: V, originId: 'R1', destId: 'R2', driver: 'driver A', form: form('12', '80') })
    const res = await move.selfDriveArrive({ vin: V, destId: 'R2', driver: 'driver A', form: form('31', '74') })
    expect(res.ok).toBe(false)
    expect(useTracking.getState().rows[V].cells['Car Status']).toBe('Pre Gate-in')
  })

  it('a drive the admin cancelled does not block a new start, and is not an arrival', async () => {
    const { useTracking, move } = await setup()
    move.selfDriveGateOut({ vin: V, originId: 'R1', destId: 'R2', driver: 'driver A', form: form('12', '80') })
    // the admin moves the car back to Rayong 1, In Yard (the Self drive cells stay on the row)
    const r = useTracking.getState().rows[V]
    useTracking.setState({ rows: { [V]: { ...r, site: 'R1', cells: { ...r.cells, 'Car Status': 'In Yard', 'Location yard': 'Rayong 1', 'Gate Out time stamp': '', 'Gate Out Time': '' } } } })
    expect(await move.selfDriveStartCheck(V, 'R1')).toEqual({ ok: true })
    const res = await move.selfDriveArrive({ vin: V, destId: 'R2', driver: 'driver A', form: form('31', '74') })
    expect(res.ok).toBe(false)
    expect(useTracking.getState().rows[V].cells['Car Status']).toBe('In Yard')
    expect(useTracking.getState().rows[V].site).toBe('R1')
  })
})

describe('the destination\'s record of the car is read from and written to the cloud', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-09T03:00:00Z')) })
  afterEach(() => { vi.useRealTimers(); vi.resetModules() })
  const dest = (over: Record<string, unknown>) => ({ vin: V, model: 'atto2', modelName: 'BYD ATTO 2', color: 'BLACK', category: 'EXPORT', trailer: 0, damages: [], site: 'R2', status: 'EXPECTED', variant: 'PREMIUM', ...over })

  it('arrival: no answer about the destination record = nothing written at all', async () => {
    const upserts: unknown[] = []
    const { useTracking, move } = await setup({ upserts, units: () => { throw new Error('offline') } })
    move.selfDriveGateOut({ vin: V, originId: 'R1', destId: 'R2', driver: 'driver A', form: form('12', '80') })
    const res = await move.selfDriveArrive({ vin: V, destId: 'R2', driver: 'driver A', form: form('31', '74') })
    expect(res.ok).toBe(false)
    expect(upserts).toEqual([])
    expect(useTracking.getState().rows[V].cells['Car Status']).toBe('Pre Gate-in')
  })

  it('arrival: the destination\'s own EXPECTED record becomes GATE_IN (its fields kept); one it already received is left alone', async () => {
    const upserts: Record<string, unknown>[] = []
    let cloudUnit: unknown = dest({})
    const { move } = await setup({ upserts, units: () => [cloudUnit] })
    move.selfDriveGateOut({ vin: V, originId: 'R1', destId: 'R2', driver: 'driver A', form: form('12', '80') })
    upserts.length = 0
    const res = await move.selfDriveArrive({ vin: V, destId: 'R2', driver: 'driver A', form: form('31', '74') })
    expect(res.ok).toBe(true)
    expect(upserts).toHaveLength(1)
    expect(upserts[0]).toMatchObject({ vin: V, site: 'R2', status: 'GATE_IN', gateInBy: 'driver A', variant: 'PREMIUM' })
    expect(upserts[0].block).toBeUndefined()
    // reopened and confirmed again while the destination has parked it meanwhile: its spot comes back, no write
    cloudUnit = dest({ status: 'PARKED', block: 'A', slot: 5, row: 3 })
    upserts.length = 0
    const again = await move.selfDriveArrive({ vin: V, destId: 'R2', driver: 'driver A', form: form('31', '74') })
    expect(again).toMatchObject({ ok: true, spot: { block: 'A', slot: 5, row: 3 } })
    expect(upserts).toEqual([])
  })

  it('spot: written on the cloud record; a spot the destination gave meanwhile is kept; no answer = not saved', async () => {
    const upserts: Record<string, unknown>[] = []
    let cloudUnit: unknown = dest({ status: 'GATE_IN' })
    let fail = false
    const { move } = await setup({
      upserts, units: () => { if (fail) throw new Error('offline'); return [cloudUnit] },
      taken: [{ vin: 'OTHER', site: 'R2', status: 'PARKED', block: 'A', slot: 5, row: 1 }],
    })
    const pick = (lane: { row?: number }[]) => ({ ok: true as const, spot: { block: 'A', slot: 5, row: lane.length + 1 } })
    const ok = await move.placeAtDestination({ vin: V, destId: 'R2', driver: 'driver A', lane: { block: 'A', slot: 5 }, pick })
    expect(ok).toMatchObject({ ok: true, spot: { block: 'A', slot: 5, row: 2 } }) // the cloud's lane already holds one car
    expect(upserts.at(-1)).toMatchObject({ vin: V, site: 'R2', status: 'PARKED', block: 'A', slot: 5, row: 2, driver: 'driver A' })
    // the destination's own driver parked it first
    cloudUnit = dest({ status: 'PARKED', block: 'B', slot: 2, row: 1 })
    upserts.length = 0
    const kept = await move.placeAtDestination({ vin: V, destId: 'R2', driver: 'driver A', lane: { block: 'A', slot: 5 }, pick })
    expect(kept).toMatchObject({ ok: true, kept: true, spot: { block: 'B', slot: 2, row: 1 } })
    expect(upserts).toEqual([])
    // not received yet / no answer
    cloudUnit = dest({ status: 'EXPECTED' })
    expect((await move.placeAtDestination({ vin: V, destId: 'R2', driver: 'driver A', lane: { block: 'A', slot: 5 }, pick })).ok).toBe(false)
    fail = true
    expect((await move.placeAtDestination({ vin: V, destId: 'R2', driver: 'driver A', lane: { block: 'A', slot: 5 }, pick })).ok).toBe(false)
    expect(upserts).toEqual([])
  })

  it('a later round of the car is not this drive: the open mark closes with the round', async () => {
    const { useTracking, move } = await setup()
    const sd = await import('../src/lib/selfDrive')
    move.selfDriveGateOut({ vin: V, originId: 'R1', destId: 'R2', driver: 'driver A', form: form('12', '80') })
    expect(sd.awaitingArrival(useTracking.getState().rows[V].cells)).toBe(true)
    // received at Rayong 2 without the drive's arrival, later announced again by a file (a new round)
    useTracking.getState().updateCells(V, { 'Car Status': 'In Yard' }, undefined, 'R2')
    expect(sd.awaitingArrival(useTracking.getState().rows[V].cells)).toBe(false)
    useTracking.getState().startNewTrip(V, { yard: R2.name })
    const later = useTracking.getState().rows[V].cells
    expect(later['Car Status']).toBe('Pre Gate-in')
    expect(sd.awaitingArrival(later)).toBe(false)
    expect(sd.selfDriveOf(later)?.outKm).toBe(12) // the drive's own record is still there
  })

  it('queue state: a cancelled drive (car back in the queue\'s yard) is to drive again; received elsewhere is done', async () => {
    const { useTracking, ops, move } = await setup()
    const id = ops.useOps.getState().createTypedQueue('SELFDRIVE', 'Self drive → RAYONG #2(72Rai)', 'admin', 'R1', 'selfdrive:R2')
    ops.useOps.getState().addVins(id, [V])
    const item = ops.useOps.getState().queues.find((x) => x.id === id)!.items[0]
    move.selfDriveGateOut({ vin: V, originId: 'R1', destId: 'R2', driver: 'driver A', form: form('12', '80') })
    const onRoad = useTracking.getState().rows[V]
    expect(ops.selfDriveItemState(item, onRoad.cells, onRoad.site, 'R1')).toBe('onRoad')
    const back = { ...onRoad.cells, 'Car Status': 'In Yard', 'Location yard': R1.name }
    expect(ops.selfDriveItemState(item, back, 'R1', 'R1')).toBe('queued')
    const received = { ...onRoad.cells, 'Car Status': 'In Yard' }
    expect(ops.selfDriveItemState(item, received, 'R2', 'R1')).toBe('arrived')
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

describe('start readiness (Driver)', () => {
  it('strict: photo, mileage, battery and all four tyres — and out-of-range readings are flagged', async () => {
    const { selfDriveReady, blankSelfDrive } = await import('../src/components/SelfDrivePanel')
    const { formAlerts } = await import('../src/lib/readingAlerts')
    const f = { ...blankSelfDrive('driver A'), photo: 'https://p/x.jpg', km: '12', soc: '80', tire: { 'Tire Pressure FL': '36', 'Tire Pressure FR': '36', 'Tire Pressure RL': '35' } }
    expect(selfDriveReady(f, 'out')).toBe(true)
    expect(selfDriveReady(f, 'out', true)).toBe(false) // RR missing
    const full = { ...f, tire: { ...f.tire, 'Tire Pressure RR': '30' } }
    expect(selfDriveReady(full, 'out', true)).toBe(true)
    expect(selfDriveReady({ ...full, photo: '' }, 'out', true)).toBe(false)
    expect(formAlerts({ soc: '80', mileage: '48', tire: full.tire }).map((a) => a.label)).toEqual(['เลขไมล์', 'ลมยาง RR'])
  })
})