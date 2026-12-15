import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadDriveSession, saveDriveSession, DRIVE_RESUME_MAX_MS } from '../src/lib/driveSession'

/**
 * Self drive from a plan file (15/12): "Plan Shuttle Rayong to Rayong2 RAYONG 2_self drive(140)- Date 15 December 2026"
 * is uploaded on the Grouping page at Rayong 1, and its create button makes a Self drive queue → RAYONG #2(72Rai):
 * the driver takes each car straight from its spot (no Wash, no lane). VINs are made up.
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

import * as XLSX from 'xlsx'
import { parseGroupingWorkbook } from '../src/lib/groupingImport'
import { isSelfDrivePlanTitle, destPurpose } from '../src/lib/groupRuns'

const TITLE = 'Plan Shuttle  Rayong to Rayong2 RAYONG 2_self drive(3)- Date 15 December  2026'
const V2 = 'TESTSD00000000002', V3 = 'TESTSD00000000003'
const planFile = () => {
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
    [TITLE],
    ['No', 'Vin', 'Model', 'Color', 'Delivery Location', 'Groupping  Number', 'Grouping (Unit)', 'LOCATION', 'LANE LOAD', 'Remark'],
    [1, V, 'DOLPHIN', 'GREY', 'RAYONG #2 (72Rai)', 'M-SJWD261215-001', 2, 'A0102', 'R1', ''],
    [2, V2, 'DOLPHIN', 'BLACK', 'RAYONG #2 (72Rai)', '', '', 'A0103', 'R1', ''],
    [3, V3, 'DOLPHIN', 'WHITE', 'RAYONG #2 (72Rai)', 'M-SJWD261215-002', 1, 'A0104', 'R2', 'แบตต่ำ'],
    ['', '', '', '', '', 'Total', 3, 'Cars.'],
  ]), 'RAYONG')
  const buf: ArrayBuffer = XLSX.write(wb, { type: 'array', bookType: 'xlsx' })
  return { name: 'Plan Shuttle Rayong to Rayong2.xlsx', arrayBuffer: async () => buf } as unknown as File
}

describe('Self drive plan from the Grouping page', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-15T02:00:00Z')) })
  afterEach(() => { vi.useRealTimers(); vi.resetModules() })

  it('the plan file is read at the first Rayong yard, says Self drive, and names RAYONG #2 as the destination', async () => {
    const res = await parseGroupingWorkbook(planFile(), 'RAYONG #1 (55Rai)')
    expect(res.sheetName).toBe('RAYONG')
    expect(res.rows.map((r) => [r.vin, r.grouping])).toEqual([[V, 'M-SJWD261215-001'], [V2, 'M-SJWD261215-001'], [V3, 'M-SJWD261215-002']])
    expect(isSelfDrivePlanTitle(res.title)).toBe(true)
    expect(isSelfDrivePlanTitle('RAYONG #2(72Rai) - Grouping to Dealer ( 17 Units / 5 Groups) Date 14 December 2026')).toBe(false)
    expect(destPurpose(res.rows[0].deliveryLocation, [R1, R2])).toBe('R2')
  })

  it('creates a Self drive queue the driver is offered — not a Wash → lane delivery run', async () => {
    const { ops, useTracking } = await setup()
    const id = ops.useOps.getState().createSelfDriveRun(TITLE, 'admin', 'R2', [
      { vin: V, group: 'M-SJWD261215-001', model: 'DOLPHIN', color: 'GREY' },
      { vin: V2, group: 'M-SJWD261215-001' }, { vin: V3, group: 'M-SJWD261215-002', remark: 'แบตต่ำ' }], { day: '2026-12-15' })
    const q = ops.useOps.getState().queues.find((x) => x.id === id)!
    expect(ops.queueTypeOf(q)).toBe('SELFDRIVE')
    expect(q.type).toBe('SPECIAL')
    expect(q.kind).toBe('selfdrive:R2')
    expect(q.site).toBe('R1')
    expect(ops.isSequenceQueue(q)).toBe(false)
    expect(ops.isSelfDrivePlanRun(q)).toBe(true)
    expect(ops.isGroupingRun(q)).toBe(true)
    expect(q.items.every((i) => i.toSite === 'R2' && i.dest == null && i.laneLoad == null && !i.done)).toBe(true)
    expect(q.items.find((i) => i.vin === V3)?.remark).toBe('แบตต่ำ')
    // the driver who scans the car gets the Self drive start (the same offer a hand-made queue gives)
    const offer = ops.selfDriveOffer(V, ops.useOps.getState().queues, useTracking.getState().rows[V])
    expect(offer?.queue.id).toBe(id)
  })

  it('uploading the same plan again joins its queue: cars keep their progress, new cars are added, dropped ones leave', async () => {
    const { ops } = await setup()
    const V4 = 'TESTSD00000000004', V5 = 'TESTSD00000000005'
    const a = ops.useOps.getState().createSelfDriveRun(TITLE, 'admin', 'R2', [{ vin: V, group: 'M-1' }, { vin: V2, group: 'M-1' }, { vin: V4, group: 'M-1' }, { vin: V5, group: 'M-9' }], { day: '2026-12-15' })
    ops.useOps.setState((s) => ({ queues: s.queues.map((q) => (q.id === a ? { ...q, items: q.items.map((i) => (i.vin === V ? { ...i, done: true, gatedOut: true } : i.vin === V4 ? { ...i, drivingBy: 'driver A', drivingAt: Date.now() } : i)) } : q)) }))
    // the revised file: M-1 without V2 and V4, a new group M-2 — M-9 is not in it
    const b = ops.useOps.getState().createSelfDriveRun(TITLE.replace('(3)', '(4)'), 'admin', 'R2', [{ vin: V, group: 'M-1' }, { vin: V3, group: 'M-2' }], { day: '2026-12-15' })
    expect(b).toBe(a)
    const q = ops.useOps.getState().queues.filter((x) => ops.isSelfDrivePlanRun(x))
    expect(q).toHaveLength(1)
    // V2 (waiting, dropped from its group) leaves · V4 is being driven and stays · V5's group is not in the file and stays
    expect(q[0].items.map((i) => [i.vin, !!i.gatedOut])).toEqual([[V, true], [V4, false], [V5, false], [V3, false]])
    // another destination or another day is another queue
    const c = ops.useOps.getState().createSelfDriveRun(TITLE.replace('15 December', '16 December'), 'admin', 'R2', [{ vin: V2, group: 'M-3' }], { day: '2026-12-16' })
    expect(c).not.toBe(a)
  })
})
