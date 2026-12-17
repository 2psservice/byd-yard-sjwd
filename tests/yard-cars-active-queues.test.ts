import { afterEach, describe, expect, it, vi } from 'vitest'

/**
 * โหมด yard_cars: เครื่องถือเฉพาะรถของยาร์ดนี้ ระเบียนปิดแค่ 48 ชม. — รถที่ออกไปนานแล้วไม่มีแถวในเครื่อง
 * รายการที่คิวจด gatedOut ไว้ต้องไม่กลับมาเป็นงานค้างของสถานี · ล็อตรับรถ / คิวส่งรถ / Self drive คงรายการไว้
 */
const S1 = { id: 'S1', name: 'NYB2 Phase 2', code: 'NYB2', createdAt: 0 }

async function load(mode: 'tracking' | 'yard_cars') {
  vi.resetModules(); localStorage.clear()
  vi.doMock('../src/lib/supabase', () => ({ isConfigured: () => false, supabase: { channel: () => ({ on() { return this }, subscribe() { return this } }), removeChannel() {} } }))
  vi.doMock('../src/lib/db', async (orig) => ({ ...(await orig<object>()), getCarsMode: () => mode }))
  const { useYard } = await import('../src/store/useYard')
  useYard.setState({ sites: [S1], currentSite: 'S1' } as any)
  return import('../src/store/useOps')
}

const item = (vin: string, extra: object = {}) => ({ vin, addedAt: 1, done: true, ...extra })
const queues = [
  { id: 'pdi', name: 'PDI', createdAt: 1, site: 'S1', type: 'PDI', items: [item('GONE', { gatedOut: true }), item('HERE'), item('UNKNOWN', { done: false })] },
  { id: 'lot', name: 'lot', createdAt: 1, site: 'S1', type: 'GATEIN', items: [item('GONE', { gatedOut: true })] },
  { id: 'run', name: 'run', createdAt: 1, site: 'S1', kind: 'sequence', items: [item('GONE', { gatedOut: true })] },
] as any[]
const rows = { HERE: { vin: 'HERE', site: 'S1', cells: { 'Car Status': 'In Yard' } } } as any

describe('activeQueuesOf กับรถที่ไม่มีแถวในเครื่อง', () => {
  afterEach(() => { vi.resetModules(); vi.doUnmock('../src/lib/db'); vi.doUnmock('../src/lib/supabase') })

  it('yard_cars: คิวสถานีตัดรายการ gatedOut ที่ไม่มีแถว · ไม่รู้สถานะ (ไม่มีธง) คงไว้ · คิวส่งรถคงไว้', async () => {
    const ops = await load('yard_cars')
    const out = ops.activeQueuesOf(queues, rows)
    expect(out[0].items.map((i: any) => i.vin)).toEqual(['HERE', 'UNKNOWN'])
    expect(out[1].items).toHaveLength(1) // ล็อตรับรถ: gatedOut = มาถึงแล้ว ความคืบหน้าไม่หด
    expect(out[2].items).toHaveLength(1)
  })

  it('โหมดเดิม: ไม่เปลี่ยนพฤติกรรม', async () => {
    const ops = await load('tracking')
    expect(ops.activeQueuesOf(queues, rows)[0].items).toHaveLength(3)
  })
})
