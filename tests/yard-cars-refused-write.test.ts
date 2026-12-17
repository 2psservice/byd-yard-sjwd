import { afterEach, describe, expect, it, vi } from 'vitest'

/**
 * โหมด yard_cars: ฐานข้อมูลไม่รับแถว (เช่น Gate-in ที่ลาน B ขณะรถยังอยู่ในลาน A) — ห้ามเงียบ
 *  - คนยิงเห็นข้อความทันที (บอกว่ารถอยู่ลานไหน)
 *  - ฉบับในเครื่องถูกแทนด้วยฉบับคลาวด์ (หน้าจอไม่โชว์ว่าเข้าลานแล้วทั้งที่ระบบไม่มี)
 *  - ไม่เข้าคิวส่งซ้ำ (ส่งซ้ำก็ถูกปฏิเสธเหมือนเดิม)
 */
const A = { id: 'A', name: 'RAYONG #1', code: 'R1', createdAt: 0 }
const B = { id: 'B', name: 'RAYONG #2', code: 'R2', createdAt: 0 }
const V = 'LC0CE4CB9T4000999'

describe('yard_cars: แถวที่ฐานข้อมูลไม่รับ', () => {
  afterEach(() => { vi.useRealTimers(); vi.resetModules(); vi.doUnmock('../src/lib/db'); vi.doUnmock('../src/lib/supabase') })

  it('แจ้งเตือน + ใช้ฉบับคลาวด์แทน + ไม่ส่งซ้ำ', async () => {
    vi.resetModules(); localStorage.clear()
    vi.doMock('../src/lib/supabase', () => ({ isConfigured: () => true, supabase: { channel: () => ({ on() { return this }, subscribe() { return this }, send: async () => 'ok' }), removeChannel() {} } }))
    const cloudCopy = { vin: V, site: 'A', seq: 1, seqSite: 'A', cells: { Vin: V, 'Car Status': 'In Yard' }, updatedAt: 5 }
    let puts = 0
    vi.doMock('../src/lib/db', async (orig) => ({
      ...(await orig<object>()),
      isConfigured: () => true,
      getCarsMode: () => 'yard_cars',
      getCarsSite: () => 'B',
      upsertTrackingRows: async () => { puts++; return [{ vin: V, site: 'B', reason: 'arrived_elsewhere' }] },
      fetchTrackingRowsByVins: async () => [cloudCopy],
      upsertStationChecks: async () => {}, bulkUpsert: async () => {}, upsertVisits: async () => {},
      insertVisitsIfAbsent: async (vs: any[]) => new Set(vs.map((v) => v.id)),
      fetchTrackingRows: async () => [], countTrackingRows: async () => 0,
    }))
    const { useTracking } = await import('../src/store/useTracking')
    const { useYard } = await import('../src/store/useYard')
    const toasts: [string, string][] = []
    useYard.setState({ sites: [A, B], currentSite: 'B', currentUser: 'gateB', toast: (k: string, m: string) => toasts.push([k, m]) } as any)
    useTracking.setState({ loaded: true, rows: { [V]: { vin: V, site: 'B', seq: 2, seqSite: 'B', cells: { Vin: V, 'Car Status': 'Pre Gate-in' }, history: [], updatedAt: 1 } } } as any)

    useTracking.getState().updateCell(V, 'Car Status', 'In Yard')
    await vi.waitFor(() => expect(toasts.some(([k]) => k === 'err')).toBe(true))

    const [, msg] = toasts.find(([k]) => k === 'err')!
    expect(msg).toContain('RAYONG #1')
    await vi.waitFor(() => expect(useTracking.getState().rows[V]?.site).toBe('A'))
    expect(useTracking.getState().rows[V].cells['Car Status']).toBe('In Yard')
    const before = puts
    await useTracking.getState().syncCloud()
    expect(puts).toBe(before) // ไม่ส่งซ้ำวน
  })
})
