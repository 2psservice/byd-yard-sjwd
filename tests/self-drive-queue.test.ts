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

async function setup(cloud: {
  taken?: unknown[] | (() => unknown[]); rows?: () => unknown[]; units?: () => unknown[]; upserts?: unknown[]
  cas?: (guard: { vin: string; from: { block?: string | null; row?: number | null; slot?: number | null } }, next: Record<string, unknown>) => unknown
} = {}) {
  // the stores persist to localStorage and queue ids are counter + clock: with the clock frozen, a queue left
  // behind by an earlier test can carry the very id a new one gets
  localStorage.clear()
  vi.resetModules(); localStorage.clear()
  vi.doMock('../src/lib/supabase', () => ({
    isConfigured: () => true,
    supabase: { channel: () => ({ on() { return this }, subscribe() { return this }, send: async () => 'ok' }), removeChannel() {} },
  }))
  vi.doMock('../src/lib/db', async (orig) => ({
    ...(await orig<object>()), isConfigured: () => true,
    upsertVisits: async () => {}, insertVisitsIfAbsent: async (vs: { id: string }[]) => new Set(vs.map((v) => v.id)), upsertTrackingRows: async () => {}, bulkUpsert: async () => {}, deleteTrackingRows: async () => {},
    fetchTrackingRows: async () => [], countTrackingRows: async () => 0, upsertUnit: async (u: unknown) => { cloud.upserts?.push(u) },
    // the conditional write (lib/db): lands unless the test says the record has changed meanwhile
    updatePlacementIfUnchanged: async (guard: never, next: never) => (cloud.cas ? cloud.cas(guard, next) : (cloud.upserts?.push(next), { applied: true })), upsertOpsQueue: async () => {},
    fetchTrackingRowsByVins: async () => (cloud.rows ? cloud.rows() : []), fetchBlocks: async () => [],
    fetchUnitsInLane: async (_site: string, slot: number) => ((typeof cloud.taken === 'function' ? cloud.taken() : cloud.taken ?? []) as { slot: number }[]).filter((u) => u.slot === slot),
    fetchUnitsByVins: async () => (cloud.units ? cloud.units() : []),
  }))
  const { useTracking } = await import('../src/store/useTracking')
  const { useYard } = await import('../src/store/useYard')
  const ops = await import('../src/store/useOps')
  const move = await import('../src/lib/yardMove')
  // an earlier test's stores are still alive and may save their queues (late timers) between the clear above
  // and this store reading its saved state — start from no queues whatever was read
  ops.useOps.setState({ queues: [] })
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

  it('15/12 "ถึงแล้ว" = the job ends: arrival time only · the car stays Pre Gate-in at Rayong 2 for its gate', async () => {
    const { useTracking, useYard, ops, move } = await setup()
    const id = ops.useOps.getState().createTypedQueue('SELFDRIVE', 'Self drive → RAYONG #2(72Rai)', 'admin', 'R1', 'selfdrive:R2')
    ops.useOps.getState().addVins(id, [V])
    move.selfDriveGateOut({ vin: V, originId: 'R1', destId: 'R2', driver: 'driver A', form: form('12', '80') })
    const outAt = Date.now()
    vi.setSystemTime(new Date('2026-12-09T03:40:00Z'))
    const res = await move.selfDriveArrived({ vin: V, destId: 'R2', driver: 'driver A', outAt })
    expect(res).toEqual({ ok: true })
    let r = useTracking.getState().rows[V]
    expect(r.site).toBe('R2')
    expect(r.cells['Car Status']).toBe('Pre Gate-in') // not received: the gate at Rayong 2 does that
    expect(r.cells['Gate In Via'] ?? '').toBe('')
    expect(r.cells['Gate In Time'] ?? '').toBe('')
    expect(r.cells['Self Drive In At']).toBe(String(new Date('2026-12-09T03:40:00Z').getTime()))
    // the start readings stay the car's
    expect(r.cells.Mileage).toBe('12')
    expect(r.cells['% SOC']).toBe('80')
    expect(r.cells['Tire Pressure RR']).toBe('30')
    expect(useYard.getState().units[V]).toMatchObject({ site: 'R2', status: 'EXPECTED' })
    // the drive is over (queue + drive log) · the destination's arrival lot still waits for the Gate-in
    expect(ops.selfDriveItemState(ops.useOps.getState().queues.find((x) => x.id === id)!.items[0], r.cells)).toBe('arrived')
    expect(r.cells['Self Drive Log']).toContain(String(outAt))
    expect(ops.useOps.getState().queues.find((q) => ops.isPreGateInQueue(q) && q.site === 'R2')!.items[0].done).toBeFalsy()
    // no longer "on the road": the gate at Rayong 2 receives it as an ordinary Pre Gate-in car
    const sdLib = await import('../src/lib/selfDrive')
    expect(sdLib.awaitingArrival(r.cells)).toBe(false)
    // …and the gate there does not offer "came by itself" over this drive
    expect(sdLib.drivenInAwaitingGate(r.cells)).toBe(true)

    // pressed again (the app reopened on the road page): nothing is rewritten
    vi.setSystemTime(new Date('2026-12-09T03:50:00Z'))
    expect(await move.selfDriveArrived({ vin: V, destId: 'R2', driver: 'driver A', outAt })).toEqual({ ok: true })
    r = useTracking.getState().rows[V]
    expect(r.cells['Self Drive In At']).toBe(String(new Date('2026-12-09T03:40:00Z').getTime()))
    // once the gate has received it, it is an ordinary In Yard car again
    useTracking.getState().updateCells(V, { 'Car Status': 'In Yard', 'Gate In Time': String(Date.now()) }, undefined, 'R2')
    expect(sdLib.drivenInAwaitingGate(useTracking.getState().rows[V].cells)).toBe(false)
  })

  it('15/12 เริ่มขับ with no photo or readings: Gate-out works · the car keeps the readings it had', async () => {
    const { useTracking, move } = await setup()
    expect(move.selfDriveGateOut({ vin: V, originId: 'R1', destId: 'R2', driver: 'driver A', form: { photo: '', km: '', soc: '', tire: {} } })).toBe(true)
    const r = useTracking.getState().rows[V]
    expect(r.site).toBe('R2')
    expect(r.cells['Car Status']).toBe('Pre Gate-in')
    expect(r.cells['Self Drive Driver']).toBe('driver A')
    expect(r.cells['Self Drive Out Km'] ?? '').toBe('')
    expect(r.cells.Mileage).toBe('9') // not blanked
  })

  it('a second drive started with no photo does not carry the first drive\'s dashboard photo', async () => {
    const { useTracking, move } = await setup()
    useTracking.getState().updateCells(V, { 'Self Drive Out Photo': 'https://p/drive1.jpg', 'Self Drive In Photo': 'https://p/drive1-in.jpg' })
    move.selfDriveGateOut({ vin: V, originId: 'R1', destId: 'R2', driver: 'driver A', form: { photo: '', km: '', soc: '', tire: {} } })
    const cells = useTracking.getState().rows[V].cells
    expect(cells['Self Drive Out Photo'] ?? '').toBe('')
    expect(cells['Self Drive In Photo'] ?? '').toBe('')
  })

  it('15/12 "ถึงแล้ว" after the admin moved the car back (drive cancelled) → nothing written, the driver is told', async () => {
    const { useTracking, move } = await setup()
    move.selfDriveGateOut({ vin: V, originId: 'R1', destId: 'R2', driver: 'driver A', form: form('12', '80') })
    const outAt = Date.now()
    useTracking.getState().transferToYard(V, 'R1', { queue: false })
    const res = await move.selfDriveArrived({ vin: V, destId: 'R2', driver: 'driver A', outAt })
    expect(res.ok).toBe(false)
    expect(useTracking.getState().rows[V].cells['Self Drive In At'] ?? '').toBe('')
  })

  it('16/12 the queue records who drove the car when it arrives · the Driver list shows "จอดแล้ว · <driver>"', async () => {
    const { ops, move } = await setup()
    const id = ops.useOps.getState().createTypedQueue('SELFDRIVE', 'Self drive → RAYONG #2(72Rai)', 'admin', 'R1', 'selfdrive:R2')
    ops.useOps.getState().addVins(id, [V])
    move.selfDriveGateOut({ vin: V, originId: 'R1', destId: 'R2', driver: 'driver A', form: { photo: '', km: '', soc: '', tire: {} } })
    const outAt = Date.now()
    ops.useOps.getState().setDriving(id, V, 'driver A')
    const item = () => ops.useOps.getState().queues.find((x) => x.id === id)!.items[0]
    expect(item().drivingBy).toBe('driver A')
    vi.setSystemTime(new Date('2026-12-09T03:40:00Z'))
    ops.useOps.getState().selfDriveDelivered(V, 'R2', outAt, 'driver A')
    expect(item()).toMatchObject({ deliveredBy: 'driver A', deliveredAt: new Date('2026-12-09T03:40:00Z').getTime() })
    expect(item().drivingBy).toBeUndefined()
    // the destination's gate receiving it afterwards does not rewrite it
    vi.setSystemTime(new Date('2026-12-09T04:00:00Z'))
    ops.useOps.getState().selfDriveDelivered(V, 'R2', outAt, 'gate B')
    expect(item()).toMatchObject({ deliveredBy: 'driver A', deliveredAt: new Date('2026-12-09T03:40:00Z').getTime() })
  })

  it('16/12 an arrival stamps only THIS drive: not a queue to another yard, not an older trip of the same car', async () => {
    const { ops } = await setup()
    const st = ops.useOps.getState()
    const old = st.createTypedQueue('SELFDRIVE', 'old trip → R2', 'admin', 'R1', 'selfdrive:R2')
    st.addVins(old, [V])
    const other = st.createTypedQueue('SELFDRIVE', 'to R1', 'admin', 'R2', 'selfdrive:R1')
    st.addVins(other, [V])
    const tick = (id: string, at: number) => ops.useOps.setState((s) => ({ queues: s.queues.map((q) => q.id === id ? { ...q, items: q.items.map((i) => ({ ...i, done: true, gatedOut: true, doneAt: at })) } : q) }))
    tick(old, Date.now() - 7 * 86400_000) // last week's drive, no arrival recorded
    tick(other, Date.now())
    const today = st.createTypedQueue('SELFDRIVE', 'today → R2', 'admin', 'R1', 'selfdrive:R2')
    st.addVins(today, [V]); tick(today, Date.now())
    ops.useOps.getState().selfDriveDelivered(V, 'R2', Date.now(), 'driver A')
    const item = (id: string) => ops.useOps.getState().queues.find((x) => x.id === id)!.items[0]
    expect(item(today).deliveredBy).toBe('driver A')
    expect(item(old).deliveredAt).toBeUndefined()
    expect(item(other).deliveredAt).toBeUndefined()
  })

  it('16/12 a car still waiting in the queue is not marked as arrived', async () => {
    const { ops } = await setup()
    const id = ops.useOps.getState().createTypedQueue('SELFDRIVE', 'Self drive → RAYONG #2(72Rai)', 'admin', 'R1', 'selfdrive:R2')
    ops.useOps.getState().addVins(id, [V])
    ops.useOps.getState().selfDriveDelivered(V, 'R2', Date.now(), 'someone')
    expect(ops.useOps.getState().queues.find((x) => x.id === id)!.items[0].deliveredAt).toBeUndefined()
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
    const ok = await move.placeAtDestination({ vin: V, destId: 'R2', driver: 'driver A', lane: { block: 'A', slot: 5 }, pick, settleMs: 0 })
    expect(ok).toMatchObject({ ok: true, spot: { block: 'A', slot: 5, row: 2 } }) // the cloud's lane already holds one car
    expect(upserts.at(-1)).toMatchObject({ vin: V, site: 'R2', status: 'PARKED', block: 'A', slot: 5, row: 2, driver: 'driver A' })
    // the destination's own driver parked it first
    cloudUnit = dest({ status: 'PARKED', block: 'B', slot: 2, row: 1 })
    upserts.length = 0
    const kept = await move.placeAtDestination({ vin: V, destId: 'R2', driver: 'driver A', lane: { block: 'A', slot: 5 }, pick, settleMs: 0 })
    expect(kept).toMatchObject({ ok: true, kept: true, spot: { block: 'B', slot: 2, row: 1 } })
    expect(upserts).toEqual([])
    // not received yet / no answer
    cloudUnit = dest({ status: 'EXPECTED' })
    expect((await move.placeAtDestination({ vin: V, destId: 'R2', driver: 'driver A', lane: { block: 'A', slot: 5 }, pick, settleMs: 0 })).ok).toBe(false)
    fail = true
    expect((await move.placeAtDestination({ vin: V, destId: 'R2', driver: 'driver A', lane: { block: 'A', slot: 5 }, pick, settleMs: 0 })).ok).toBe(false)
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

describe('Self drive: two people, one moment', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-09T03:00:00Z')) })
  afterEach(() => { vi.useRealTimers(); vi.resetModules() })
  const dest = (over: Record<string, unknown>) => ({ vin: V, model: 'atto2', modelName: 'BYD ATTO 2', color: 'BLACK', category: 'EXPORT', trailer: 0, damages: [], site: 'R2', status: 'EXPECTED', importedAt: 1, ...over })
  const T0 = new Date('2026-12-09T03:00:00Z').getTime()

  it('the destination record says the gate received the car during this drive, its row not here yet → the driver writes nothing', async () => {
    const upserts: unknown[] = []
    const { useTracking, ops, move } = await setup({ upserts, units: () => [dest({ status: 'PARKED', block: 'WCL', slot: 1, row: 1, gateInBy: 'guard B', gateInAt: T0 + 30 * 60_000 })] })
    move.selfDriveGateOut({ vin: V, originId: 'R1', destId: 'R2', driver: 'driver A', form: form('12', '80') })
    upserts.length = 0
    vi.setSystemTime(new Date('2026-12-09T03:31:00Z'))
    const res = await move.selfDriveArrive({ vin: V, destId: 'R2', driver: 'driver A', form: form('31', '74') })
    expect(res).toMatchObject({ ok: true, gateFirst: true, spot: { block: 'WCL', slot: 1, row: 1 } })
    expect(upserts).toEqual([])
    const r = useTracking.getState().rows[V]
    expect(r.cells['Car Status']).toBe('Pre Gate-in') // the gate's own row brings the arrival
    expect(r.cells['Gate In Via']).toBeUndefined()
    expect(r.cells['Gate In Inspector']).toBeUndefined()
    expect(r.cells['Self Drive In Km']).toBeFalsy()
    // the arrival lot is the gate's to tick
    expect(ops.useOps.getState().queues.find((q) => ops.isPreGateInQueue(q) && q.site === 'R2')!.items[0].done).toBeFalsy()
  })

  it('the gate\'s row reaches this phone while the destination record is being read → what the gate wrote stays', async () => {
    const holder: { tr?: { getState: () => { updateCells: (...a: unknown[]) => void } } } = {}
    const { useTracking, move } = await setup({
      units: () => {
        // lands mid-read (realtime): the guard's Gate-in with his own reading
        if (holder.tr) holder.tr.getState().updateCells(V, { 'Car Status': 'In Yard', 'Gate In Inspector': 'guard B', 'Gate In Time': String(Date.now()), 'Self Drive In Km': '30', 'Self Drive In At': String(Date.now()) }, undefined, 'R2')
        return [dest({ status: 'PARKED', block: 'WCL', slot: 1, row: 1, gateInBy: 'guard B', gateInAt: Date.now() })]
      },
    })
    move.selfDriveGateOut({ vin: V, originId: 'R1', destId: 'R2', driver: 'driver A', form: form('12', '80') })
    vi.setSystemTime(new Date('2026-12-09T03:31:00Z'))
    holder.tr = useTracking as never
    const res = await move.selfDriveArrive({ vin: V, destId: 'R2', driver: 'driver A', form: form('31', '74') })
    expect(res).toMatchObject({ ok: true, gateFirst: true })
    const r = useTracking.getState().rows[V]
    expect(r.cells['Gate In Inspector']).toBe('guard B')
    expect(r.cells['Gate In Via']).toBeUndefined()
    expect(r.cells['Self Drive In Km']).toBe('30')
  })

  it('the driver\'s own earlier write (answer lost) or a record from an earlier stay does not stop the arrival', async () => {
    let cloudUnit: unknown = dest({ status: 'GATE_IN', gateInBy: 'driver A', gateInAt: T0 + 30 * 60_000 })
    const { useTracking, move } = await setup({ units: () => [cloudUnit] })
    move.selfDriveGateOut({ vin: V, originId: 'R1', destId: 'R2', driver: 'driver A', form: form('12', '80') })
    vi.setSystemTime(new Date('2026-12-09T03:31:00Z'))
    const res = await move.selfDriveArrive({ vin: V, destId: 'R2', driver: 'driver A', form: form('31', '74') })
    expect(res).toMatchObject({ ok: true })
    expect(res.gateFirst).toBeFalsy()
    expect(useTracking.getState().rows[V].cells['Gate In Via']).toBe('Self drive')

    // a second car-life: the record at the destination is a stale "received" one from before this drive
    vi.resetModules()
    cloudUnit = dest({ status: 'PARKED', block: 'A', slot: 2, row: 1, gateInBy: 'guard B', gateInAt: T0 - 5 * 86_400_000 })
    const b = await setup({ units: () => [cloudUnit] })
    vi.setSystemTime(new Date('2026-12-09T04:00:00Z'))
    b.move.selfDriveGateOut({ vin: V, originId: 'R1', destId: 'R2', driver: 'driver A', form: form('12', '80') })
    vi.setSystemTime(new Date('2026-12-09T04:31:00Z'))
    const res2 = await b.move.selfDriveArrive({ vin: V, destId: 'R2', driver: 'driver A', form: form('31', '74') })
    expect(res2.gateFirst).toBeFalsy()
    expect(b.useTracking.getState().rows[V].cells['Car Status']).toBe('In Yard')
  })

  it('the gate saves its Gate-in between this phone\'s read and its write → the gate\'s record stands', async () => {
    const upserts: unknown[] = []
    let cloudUnit: unknown = dest({})
    const { useTracking, move } = await setup({
      upserts, units: () => [cloudUnit],
      cas: () => { cloudUnit = dest({ status: 'PARKED', block: 'WCL', slot: 1, row: 2, gateInBy: 'guard B', gateInAt: Date.now() }); return { applied: false, current: { block: 'WCL', slot: 1, row: 2 } } },
    })
    move.selfDriveGateOut({ vin: V, originId: 'R1', destId: 'R2', driver: 'driver A', form: form('12', '80') })
    upserts.length = 0
    vi.setSystemTime(new Date('2026-12-09T03:31:00Z'))
    const res = await move.selfDriveArrive({ vin: V, destId: 'R2', driver: 'driver A', form: form('31', '74') })
    expect(res).toMatchObject({ ok: true, gateFirst: true, spot: { block: 'WCL', slot: 1, row: 2 } })
    expect(upserts).toEqual([])
    expect(useTracking.getState().rows[V].cells['Gate In Via']).toBeUndefined()
  })

  it('a write that did not reach the cloud is a failure, not a Gate-in', async () => {
    const { useTracking, move } = await setup({ units: () => [dest({})], cas: () => ({ applied: true, transportError: true }) })
    move.selfDriveGateOut({ vin: V, originId: 'R1', destId: 'R2', driver: 'driver A', form: form('12', '80') })
    const res = await move.selfDriveArrive({ vin: V, destId: 'R2', driver: 'driver A', form: form('31', '74') })
    expect(res.ok).toBe(false)
    expect(useTracking.getState().rows[V].cells['Car Status']).toBe('Pre Gate-in')
  })

  it('two cars saved into one lane at the same moment end on different spots; first recorded keeps it', async () => {
    const V2 = 'LC0CE4CB9T4000778'
    // one cloud for both phones
    const cloud: Record<string, Record<string, unknown>> = {
      [V]: dest({ status: 'GATE_IN' }), [V2]: dest({ vin: V2, status: 'GATE_IN' }),
      OTHER: dest({ vin: 'OTHER', status: 'PARKED', block: 'A', slot: 5, row: 1, parkedAt: 5 }),
    }
    let asked = ''
    const { move } = await setup({
      units: () => [cloud[asked]],
      taken: () => Object.values(cloud).filter((u) => !!u.block),
      cas: (guard, next) => {
        const cur = cloud[guard.vin]
        const same = (cur.block ?? null) === (guard.from.block ?? null) && (cur.row ?? null) === (guard.from.row ?? null) && (cur.slot ?? null) === (guard.from.slot ?? null)
        if (!same) return { applied: false, current: { block: cur.block, row: cur.row, slot: cur.slot } }
        cloud[guard.vin] = { ...next }
        return { applied: true }
      },
    })
    // both phones read the lane before either write lands: both pick คันที่ 2
    const place = (vin: string) => { asked = vin; return move.placeAtDestination({
      vin, destId: 'R2', driver: 'driver ' + vin.slice(-1), lane: { block: 'A', slot: 5 }, depth: 8, settleMs: 20,
      pick: () => ({ ok: true as const, spot: { block: 'A', slot: 5, row: 2 } }),
    }) }
    const first = place(V)
    await new Promise((r) => setTimeout(r, 0))
    vi.setSystemTime(new Date('2026-12-09T03:00:01Z'))
    const second = place(V2)
    const [a, b] = await Promise.all([first, second])
    expect(a).toMatchObject({ ok: true, spot: { block: 'A', slot: 5, row: 2 } })
    expect(b).toMatchObject({ ok: true, spot: { block: 'A', slot: 5, row: 3 } }) // the later one moved itself
    expect(cloud[V]).toMatchObject({ row: 2 })
    expect(cloud[V2]).toMatchObject({ row: 3, status: 'PARKED' })
    expect(cloud.OTHER).toMatchObject({ row: 1 }) // no other car is ever touched
  })

  it('the driver\'s own save a moment ago (screen closed before it finished) is his spot, not "the destination placed it"', async () => {
    const upserts: unknown[] = []
    const { move } = await setup({ upserts, units: () => [dest({ status: 'PARKED', block: 'A', slot: 5, row: 2, driver: 'driver A', parkedAt: Date.now() })] })
    const res = await move.placeAtDestination({ vin: V, destId: 'R2', driver: 'driver A', lane: { block: 'A', slot: 5 }, settleMs: 0, pick: () => ({ ok: true as const, spot: { block: 'A', slot: 5, row: 3 } }) })
    expect(res).toMatchObject({ ok: true, spot: { block: 'A', slot: 5, row: 2 } })
    expect((res as { kept?: boolean }).kept).toBeFalsy()
    expect(upserts).toEqual([])
    // a different lane typed now is not silently swapped for the saved one: he is told where the car is recorded
    const other = await move.placeAtDestination({ vin: V, destId: 'R2', driver: 'driver A', lane: { block: 'A', slot: 6 }, settleMs: 0, pick: () => ({ ok: true as const, spot: { block: 'A', slot: 6, row: 1 } }) })
    expect(other).toMatchObject({ ok: true, kept: true, spot: { block: 'A', slot: 5, row: 2 } })
    expect(upserts).toEqual([])
  })

  it('same-spot check: the car was moved by someone during the wait → the spot reported is where the cloud has it', async () => {
    let n = 0
    const { move } = await setup({
      units: () => [dest({ status: 'GATE_IN' })],
      taken: () => [dest({ vin: 'OTHER', status: 'PARKED', block: 'A', slot: 5, row: 1, parkedAt: 5 }), dest({ status: 'PARKED', block: 'A', slot: 5, row: 1, parkedAt: Date.now() })],
      cas: () => (++n === 1 ? { applied: true } : { applied: false, current: { block: 'C', slot: 1, row: 1 } }),
    })
    const res = await move.placeAtDestination({ vin: V, destId: 'R2', driver: 'driver A', lane: { block: 'A', slot: 5 }, settleMs: 0, pick: () => ({ ok: true as const, spot: { block: 'A', slot: 5, row: 1 } }) })
    expect(res).toMatchObject({ ok: true, kept: true, spot: { block: 'C', slot: 1, row: 1 } })
  })

  it('the spot the destination gave between the read and the write is kept', async () => {
    const { move } = await setup({ units: () => [dest({ status: 'GATE_IN' })], cas: () => ({ applied: false, current: { block: 'B', slot: 2, row: 4 } }) })
    const res = await move.placeAtDestination({ vin: V, destId: 'R2', driver: 'driver A', lane: { block: 'A', slot: 5 }, settleMs: 0, pick: () => ({ ok: true as const, spot: { block: 'A', slot: 5, row: 1 } }) })
    expect(res).toMatchObject({ ok: true, kept: true, spot: { block: 'B', slot: 2, row: 4 } })
  })
})

describe('Self drive queue: which drive is this queue\'s', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-09T03:00:00Z')) })
  afterEach(() => { vi.useRealTimers(); vi.resetModules() })
  const R3 = { id: 'R3', name: 'Rayong 3', code: 'RY3' }
  const newQueue = (ops: Awaited<ReturnType<typeof setup>>['ops'], site: string, destId: string) => {
    const id = ops.useOps.getState().createTypedQueue('SELFDRIVE', `Self drive → ${destId}`, 'admin', site, `selfdrive:${destId}`)
    ops.useOps.getState().addVins(id, [V])
    return () => ops.useOps.getState().queues.find((x) => x.id === id)!
  }
  const state = (ops: Awaited<ReturnType<typeof setup>>['ops'], useTracking: Awaited<ReturnType<typeof setup>>['useTracking'], q: ReturnType<ReturnType<typeof newQueue>>) => {
    const r = useTracking.getState().rows[V]
    return ops.selfDriveItemState(q.items[0], r.cells, r.site, q.site, ops.selfDriveDestName(q))
  }

  it('received at the destination without the arrival, then sent back days later: the old queue does not offer the car again', async () => {
    const { useTracking, ops, move } = await setup()
    const q = newQueue(ops, 'R1', 'R2')
    move.selfDriveGateOut({ vin: V, originId: 'R1', destId: 'R2', driver: 'driver A', form: form('12', '80') })
    expect(state(ops, useTracking, q())).toBe('onRoad')
    // Rayong 2 takes it in the ordinary way (an old-build gate phone): no Self drive arrival
    vi.setSystemTime(new Date('2026-12-09T03:40:00Z'))
    useTracking.getState().updateCells(V, { 'Car Status': 'In Yard', 'Gate In (Rayong yard)': '09/12/2026', 'Gate In Time': String(Date.now()) }, undefined, 'R2')
    expect(state(ops, useTracking, q())).toBe('arrived')
    // three days later it comes back by an ordinary transfer and Rayong 1's gate receives it
    vi.setSystemTime(new Date('2026-12-12T03:00:00Z'))
    useTracking.getState().transferToYard(V, 'R1', { queue: false, gateOut: { stampText: '12/12/2026 10:00', at: Date.now() } })
    expect(state(ops, useTracking, q())).toBe('arrived')
    useTracking.getState().updateCells(V, { 'Car Status': 'In Yard', 'Gate In (Rayong yard)': '12/12/2026' }, undefined, 'R1')
    expect(state(ops, useTracking, q())).toBe('arrived')
    expect(ops.selfDriveToDrive(q(), { ...q().items[0], done: true }, useTracking.getState().rows[V])).toBe(false)
  })

  it('a cancelled drive (moved back, never received there) is to drive again — and is back in the driver\'s list', async () => {
    const { useTracking, ops, move } = await setup()
    const q = newQueue(ops, 'R1', 'R2')
    expect(ops.selfDriveToDrive(q(), q().items[0], useTracking.getState().rows[V])).toBe(true)
    move.selfDriveGateOut({ vin: V, originId: 'R1', destId: 'R2', driver: 'driver A', form: form('12', '80') })
    const ticked = () => ({ ...q().items[0], done: true, gatedOut: true }) // what the departure reconciler does
    expect(ops.selfDriveToDrive(q(), ticked(), useTracking.getState().rows[V])).toBe(false) // on the road
    // the admin cancels: the car is moved back; Rayong 1's gate has not scanned it yet
    vi.setSystemTime(new Date('2026-12-09T03:20:00Z'))
    useTracking.getState().transferToYard(V, 'R1', { queue: false })
    expect(ops.selfDriveToDrive(q(), ticked(), useTracking.getState().rows[V])).toBe(false)
    useTracking.getState().updateCells(V, { 'Car Status': 'In Yard', 'Gate In (Rayong yard)': '09/12/2026' }, undefined, 'R1')
    expect(state(ops, useTracking, q())).toBe('queued')
    expect(ops.selfDriveToDrive(q(), ticked(), useTracking.getState().rows[V])).toBe(true)
    // and the second drive runs through
    expect(await move.selfDriveStartCheck(V, 'R1')).toEqual({ ok: true })
    vi.setSystemTime(new Date('2026-12-09T03:30:00Z'))
    expect(move.selfDriveGateOut({ vin: V, originId: 'R1', destId: 'R2', driver: 'driver A', form: form('12', '80') })).toBe(true)
    expect(state(ops, useTracking, q())).toBe('onRoad')
  })

  it('the cells no longer hold this queue\'s drive: a car the destination received another way is still not offered again', async () => {
    const { useTracking, useYard, ops, move } = await setup()
    useYard.setState({ sites: [R1, R2, R3] })
    const a = newQueue(ops, 'R1', 'R2')
    const ticked = () => ({ ...a().items[0], done: true, gatedOut: true })
    move.selfDriveGateOut({ vin: V, originId: 'R1', destId: 'R2', driver: 'driver A', form: form('12', '80') })
    // Rayong 2 receives it the ordinary way — nothing enters the car's list of finished drives
    vi.setSystemTime(new Date('2026-12-09T03:40:00Z'))
    useTracking.getState().updateCells(V, { 'Car Status': 'In Yard', 'Gate In (Rayong yard)': '09/12/2026', 'Gate In Time': String(Date.now()) }, undefined, 'R2')
    // …and it is self-driven BACK by a return queue, arrival recorded: the cells now hold the return drive
    vi.setSystemTime(new Date('2026-12-10T03:00:00Z'))
    newQueue(ops, 'R2', 'R1')
    expect(move.selfDriveGateOut({ vin: V, originId: 'R2', destId: 'R1', driver: 'driver B', form: form('31', '74') })).toBe(true)
    expect(state(ops, useTracking, a())).toBe('arrived') // while it is on the road back
    vi.setSystemTime(new Date('2026-12-10T03:40:00Z'))
    expect((await move.selfDriveArrive({ vin: V, destId: 'R1', driver: 'driver B', form: form('50', '70') })).ok).toBe(true)
    expect(useTracking.getState().rows[V].cells['Self Drive To']).toBe(R1.name)
    expect(state(ops, useTracking, a())).toBe('arrived')
    expect(ops.selfDriveToDrive(a(), ticked(), useTracking.getState().rows[V])).toBe(false)
    // a later drive to a third yard changes nothing for the old queue either
    vi.setSystemTime(new Date('2026-12-11T03:00:00Z'))
    newQueue(ops, 'R1', 'R3')
    expect(move.selfDriveGateOut({ vin: V, originId: 'R1', destId: 'R3', driver: 'driver A', form: form('50', '70') })).toBe(true)
    expect(state(ops, useTracking, a())).toBe('arrived')
    vi.setSystemTime(new Date('2026-12-11T03:10:00Z'))
    useTracking.getState().transferToYard(V, 'R1', { queue: false }) // that one is cancelled
    useTracking.getState().updateCells(V, { 'Car Status': 'In Yard', 'Gate In (Rayong yard)': '11/12/2026' }, undefined, 'R1')
    expect(state(ops, useTracking, a())).toBe('arrived')
    expect(ops.selfDriveToDrive(a(), ticked(), useTracking.getState().rows[V])).toBe(false)
  })

  it('a ticked car that left some other way is never brought back by the queue', async () => {
    const { useTracking, ops } = await setup()
    const a = newQueue(ops, 'R1', 'R2')
    const ticked = () => ({ ...a().items[0], done: true, gatedOut: true })
    // an ordinary yard transfer by the gate (no Self drive), received at Rayong 2, later back at Rayong 1
    vi.setSystemTime(new Date('2026-12-09T03:10:00Z'))
    useTracking.getState().transferToYard(V, 'R2', { queue: false, gateOut: { stampText: '09/12/2026 10:10', at: Date.now() } })
    expect(ops.selfDriveToDrive(a(), ticked(), useTracking.getState().rows[V])).toBe(false)
    useTracking.getState().updateCells(V, { 'Car Status': 'In Yard', 'Gate In (Rayong yard)': '09/12/2026' }, undefined, 'R2')
    expect(state(ops, useTracking, a())).toBe('arrived') // it did reach the queue's destination
    vi.setSystemTime(new Date('2026-12-12T03:00:00Z'))
    useTracking.getState().transferToYard(V, 'R1', { queue: false, gateOut: { stampText: '12/12/2026 10:00', at: Date.now() } })
    useTracking.getState().updateCells(V, { 'Car Status': 'In Yard', 'Gate In (Rayong yard)': '12/12/2026' }, undefined, 'R1')
    expect(state(ops, useTracking, a())).toBe('arrived')
    expect(ops.selfDriveToDrive(a(), ticked(), useTracking.getState().rows[V])).toBe(false)
    // even with no trace of having been received anywhere, a ticked car is not offered without a cancelled drive of this queue
    const bare = { cells: { Vin: V, 'Car Status': 'In Yard', 'Location yard': R1.name }, site: 'R1' }
    expect(ops.selfDriveItemState(ticked(), bare.cells, 'R1', 'R1', R2.name)).toBe('queued')
    expect(ops.selfDriveToDrive(a(), ticked(), bare)).toBe(false)
    expect(ops.selfDriveToDrive(a(), a().items[0], bare)).toBe(true) // not ticked = simply not driven yet
  })

  it('a car held by two Self drive queues is offered the plan it was added to last', async () => {
    const { useTracking, useYard, ops, move } = await setup()
    useYard.setState({ sites: [R1, R2, R3] })
    const row = () => useTracking.getState().rows[V]
    // left un-driven in Monday's queue to Rayong 2, planned again on Tuesday to Rayong 3
    const a = newQueue(ops, 'R1', 'R2')
    expect(ops.selfDriveOffer(V, ops.useOps.getState().queues, row())?.queue.id).toBe(a().id)
    vi.setSystemTime(new Date('2026-12-10T03:00:00Z'))
    const b = newQueue(ops, 'R1', 'R3')
    expect(ops.selfDriveOffer(V, ops.useOps.getState().queues, row())?.queue.id).toBe(b().id)

    // a drive to Rayong 2 that was called off, then the car is planned to Rayong 3 without leaving the old queue
    vi.resetModules()
    const s2 = await setup()
    s2.useYard.setState({ sites: [R1, R2, R3] })
    vi.setSystemTime(new Date('2026-12-09T03:00:00Z'))
    const a2 = newQueue(s2.ops, 'R1', 'R2')
    s2.move.selfDriveGateOut({ vin: V, originId: 'R1', destId: 'R2', driver: 'driver A', form: form('12', '80') })
    s2.ops.useOps.setState((st) => ({ queues: st.queues.map((q) => (q.id === a2().id ? { ...q, items: q.items.map((i) => ({ ...i, done: true, gatedOut: true })) } : q)) }))
    vi.setSystemTime(new Date('2026-12-09T03:20:00Z'))
    s2.useTracking.getState().transferToYard(V, 'R1', { queue: false })
    s2.useTracking.getState().updateCells(V, { 'Car Status': 'In Yard', 'Gate In (Rayong yard)': '09/12/2026' }, undefined, 'R1')
    const row2 = () => s2.useTracking.getState().rows[V]
    expect(s2.ops.selfDriveOffer(V, s2.ops.useOps.getState().queues, row2())?.queue.id).toBe(a2().id) // cancelled: to drive again
    vi.setSystemTime(new Date('2026-12-09T04:00:00Z'))
    const b2 = newQueue(s2.ops, 'R1', 'R3')
    const offer = s2.ops.selfDriveOffer(V, s2.ops.useOps.getState().queues, row2())
    expect(offer?.queue.id).toBe(b2().id)
    expect(s2.ops.selfDriveDest(offer!.queue)).toBe('R3')
    // nothing to offer for a car no Self drive queue holds
    expect(s2.ops.selfDriveOffer('LC0CE4CB9T4000999', s2.ops.useOps.getState().queues, null)).toBeNull()
    void move
  })

  it('renaming the destination yard does not turn finished drives back into "to drive"', async () => {
    const { useTracking, useYard, ops, move } = await setup()
    const a = newQueue(ops, 'R1', 'R2')
    move.selfDriveGateOut({ vin: V, originId: 'R1', destId: 'R2', driver: 'driver A', form: form('12', '80') })
    vi.setSystemTime(new Date('2026-12-09T03:40:00Z'))
    await move.selfDriveArrive({ vin: V, destId: 'R2', driver: 'driver A', form: form('31', '74') })
    expect(state(ops, useTracking, a())).toBe('arrived')
    useYard.setState({ sites: [R1, { ...R2, name: 'Rayong 2 (72 Rai)' }] })
    expect(state(ops, useTracking, a())).toBe('arrived')
  })

  it('another queue\'s drive is not this queue\'s: a finished drive stays finished, a return queue is not "arrived" by the outbound drive', async () => {
    const { useTracking, useYard, ops, move } = await setup()
    useYard.setState({ sites: [R1, R2, R3] })
    const a = newQueue(ops, 'R1', 'R2')
    const back = newQueue(ops, 'R2', 'R1') // planned before the outbound drive
    move.selfDriveGateOut({ vin: V, originId: 'R1', destId: 'R2', driver: 'driver A', form: form('12', '80') })
    vi.setSystemTime(new Date('2026-12-09T03:40:00Z'))
    expect((await move.selfDriveArrive({ vin: V, destId: 'R2', driver: 'driver A', form: form('31', '74') })).ok).toBe(true)
    expect(state(ops, useTracking, a())).toBe('arrived')
    expect(state(ops, useTracking, back())).toBe('queued') // still to be driven back
    // the car returns to Rayong 1 and a NEW queue sends it to Rayong 3; that drive is then cancelled
    vi.setSystemTime(new Date('2026-12-10T03:00:00Z'))
    useTracking.getState().transferToYard(V, 'R1', { queue: false, gateOut: { stampText: '10/12/2026 10:00', at: Date.now() } })
    useTracking.getState().updateCells(V, { 'Car Status': 'In Yard', 'Gate In (Rayong yard)': '10/12/2026' }, undefined, 'R1')
    const b = newQueue(ops, 'R1', 'R3')
    vi.setSystemTime(new Date('2026-12-10T04:00:00Z'))
    expect(move.selfDriveGateOut({ vin: V, originId: 'R1', destId: 'R3', driver: 'driver A', form: form('40', '70') })).toBe(true)
    expect(state(ops, useTracking, a())).toBe('arrived') // not "on the road" again
    expect(state(ops, useTracking, b())).toBe('onRoad')
    vi.setSystemTime(new Date('2026-12-10T04:10:00Z'))
    useTracking.getState().transferToYard(V, 'R1', { queue: false })
    useTracking.getState().updateCells(V, { 'Car Status': 'In Yard', 'Gate In (Rayong yard)': '10/12/2026' }, undefined, 'R1')
    expect(state(ops, useTracking, a())).toBe('arrived') // the old queue does not come back
    expect(state(ops, useTracking, b())).toBe('queued')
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

  it('the arrival is held to the same six readings (11/12)', async () => {
    const { selfDriveReady, blankSelfDrive } = await import('../src/components/SelfDrivePanel')
    const tire = { 'Tire Pressure FL': '36', 'Tire Pressure FR': '36', 'Tire Pressure RL': '35', 'Tire Pressure RR': '36' }
    const f = { ...blankSelfDrive(''), photo: 'https://p/in.jpg', km: '31', soc: '74', tire }
    expect(selfDriveReady(f, 'in', true)).toBe(true) // no driver name is asked at the arrival
    expect(selfDriveReady({ ...f, soc: '' }, 'in', true)).toBe(false)
    expect(selfDriveReady({ ...f, tire: { ...tire, 'Tire Pressure RR': '' } }, 'in', true)).toBe(false)
    expect(selfDriveReady({ ...f, km: '' }, 'in', true)).toBe(false)
    expect(selfDriveReady({ ...f, photo: '' }, 'in', true)).toBe(false)
    // the gate's own arrival form (a guard receiving the car) keeps its rule: photo and mileage
    expect(selfDriveReady({ ...f, soc: '', tire: {} }, 'in')).toBe(true)
  })
})