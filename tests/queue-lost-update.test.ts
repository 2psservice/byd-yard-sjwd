import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 15 ธ.ค. NYB2: แผนส่งรถ 33 คัน → อัปไฟล์รอบ 2 เพิ่ม 4 คัน (Update Sequence) เป็น 37 → สักพักกลับเป็น 33
 * 16:52:40 มือถืออีกเครื่องเปิดแอป · 16:53:22 ตัวกระทบยอดของเครื่องนั้นตรา "ออกแล้ว" ให้ 6 คัน (ยิงออก 16:35–16:38)
 * แล้วส่ง "คิวทั้งก้อน" จากสำเนาในเครื่องที่ยังไม่มี 4 คันใหม่ → ทับของบนคลาวด์ 4 คันหาย
 * กติกา: การส่งคิวขึ้นคลาวด์ส่งเฉพาะที่เครื่องนี้เปลี่ยน — รถที่เครื่องอื่นเพิ่มเข้าคิวต้องไม่หาย
 */
async function setup(cloud: any) {
  vi.resetModules(); localStorage.clear()
  const pushes: any[] = []
  vi.doMock('../src/lib/supabase', () => ({
    isConfigured: () => true,
    supabase: { channel: () => ({ on() { return this }, subscribe() { return this }, send: async () => 'ok' }), removeChannel() {} },
  }))
  vi.doMock('../src/lib/db', async (orig) => ({
    ...(await orig<object>()), isConfigured: () => true,
    upsertTrackingRows: async () => {}, bulkUpsert: async () => {}, fetchTrackingRows: async () => [], countTrackingRows: async () => 0,
    fetchOpsQueues: async (o: { ids?: string[] } = {}) => (o.ids ? [cloud.current].filter((q) => o.ids!.includes(q.id)) : [cloud.current]),
    fetchOpsQueueIds: async () => [cloud.current.id],
    fetchAppConfig: async () => null,
    upsertOpsQueue: async (q: any) => { pushes.push(JSON.parse(JSON.stringify(q))); cloud.current = JSON.parse(JSON.stringify(q)) },
  }))
  const { useTracking } = await import('../src/store/useTracking')
  const { useYard } = await import('../src/store/useYard')
  const ops = await import('../src/store/useOps')
  useYard.setState({ sites: [{ id: 'N', name: 'NYB2 Phase 2', createdAt: 0 }], currentSite: 'N' } as any)
  return { useTracking, ops, pushes }
}
const T = new Date('2026-12-15T16:30:00+07:00').getTime()
const item = (vin: string, g: string, extra: object = {}) => ({ vin, group: g, addedAt: T - 3 * 3600_000, done: false, laneLoad: 'O1', ...extra })
const row = (vin: string, g: string, cells: object = {}) =>
  ({ vin, site: 'N', updatedAt: T, history: [], cells: { Vin: vin, 'Car Status': 'In Yard', 'Grouping  Number': g, 'Location yard': 'NYB2 Phase 2', ...cells } })
const RUN = { id: 'Q', name: 'NYB2 - Grouping to Dealer ( 3 Units ) Date 15 December 2026', kind: 'sequence', site: 'N', createdAt: T - 3 * 3600_000 }

describe('คิวส่งรถ: เครื่องที่ถือสำเนาเก่าไม่ลบรถที่เครื่องอื่นเพิ่ม', () => {
  beforeEach(() => { vi.useFakeTimers({ now: T + 23 * 60_000 }) })
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

  it('สำเนาในเครื่อง 2 คัน (เปิดแอปจากของเก่า) · คลาวด์มีคันที่ 3 ที่เพิ่งเพิ่ม → ตราออกแล้วโดยไม่ลบคันที่ 3', async () => {
    const stale = { ...RUN, items: [item('A', 'G1'), item('B', 'G1')] }
    const cloud = { current: { ...RUN, items: [item('A', 'G1'), item('B', 'G1'), item('NEW', 'G2', { addedAt: T + 22 * 60_000 })] } }
    const { useTracking, ops, pushes } = await setup(cloud)
    ops.useOps.setState({ queues: [stale] } as any)
    ops.markCloudBase([stale]) // what this device last saw in the cloud (its persisted copy)
    const out = String(T + 5 * 60_000)
    useTracking.setState({ loaded: true, rows: {
      A: row('A', 'G1', { 'Car Status': 'Gate-out', 'Gate Out Time': out }), B: row('B', 'G1'), NEW: row('NEW', 'G2'),
    } } as any)
    ops.reconcileGateOuts()
    await vi.advanceTimersByTimeAsync(2000)
    expect(pushes.length).toBeGreaterThan(0)
    const vins = cloud.current.items.map((i: any) => i.vin)
    expect(vins).toEqual(['A', 'B', 'NEW'])
    expect(cloud.current.items[0]).toMatchObject({ vin: 'A', gatedOut: true, done: true })
    // the screen of this device follows too
    expect(ops.useOps.getState().queues[0].items.map((i: any) => i.vin)).toEqual(['A', 'B', 'NEW'])
  })

  it('รถที่เครื่องนี้เอาออกเอง ยังออกจริง · รถที่เครื่องอื่นเอาออก ไม่ถูกเครื่องนี้ใส่กลับ', async () => {
    const seen = { ...RUN, items: [item('A', 'G1'), item('B', 'G1'), item('C', 'G1')] }
    const cloud = { current: { ...RUN, items: [item('A', 'G1'), item('B', 'G1')] } } // C removed elsewhere
    const { ops, pushes } = await setup(cloud)
    ops.useOps.setState({ queues: [seen] } as any)
    ops.markCloudBase([seen])
    ops.useOps.getState().removeVin('Q', 'A') // this device removes A
    await vi.advanceTimersByTimeAsync(2000)
    expect(pushes.length).toBe(1)
    expect(cloud.current.items.map((i: any) => i.vin)).toEqual(['B'])
  })

  it('ช่องที่เครื่องนี้ไม่ได้แก้ ไม่ทับความคืบหน้าที่เครื่องอื่นบันทึก', async () => {
    const seen = { ...RUN, items: [item('A', 'G1'), item('B', 'G1')] }
    const cloud = { current: { ...RUN, items: [item('A', 'G1'), item('B', 'G1', { done: true, gatedOut: true, doneAt: T, doneBy: 'จตุพร' })] } }
    const { ops } = await setup(cloud)
    ops.useOps.setState({ queues: [seen] } as any)
    ops.markCloudBase([seen])
    ops.useOps.getState().setLaneLoads('Q', { G1: 'O7' }, 'admin')
    await vi.advanceTimersByTimeAsync(2000)
    expect(cloud.current.items[1]).toMatchObject({ vin: 'B', done: true, gatedOut: true, doneBy: 'จตุพร', laneLoad: 'O7' })
    expect(cloud.current.items[0]).toMatchObject({ vin: 'A', laneLoad: 'O7' })
  })
})
