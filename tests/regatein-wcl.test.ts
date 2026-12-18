import { describe, it, expect } from 'vitest'
import { backFromGateOut } from '../src/lib/reGateIn'

const out = { vin: 'V1', cells: { 'Car Status': 'Gate-out' } }
const inYard = { vin: 'V2', cells: { 'Car Status': 'In Yard' } }

describe('backFromGateOut', () => {
  it('Gate-out edited to In Yard comes back into the yard', () => {
    expect(backFromGateOut('Car Status', 'In Yard', [out, inYard])).toEqual(['V1'])
  })
  it('another in-yard status counts too', () => {
    expect(backFromGateOut('Car Status', 'PDI', [out])).toEqual(['V1'])
  })
  it('edits to not-in-yard statuses or other columns do nothing', () => {
    expect(backFromGateOut('Car Status', 'Pre Gate-in', [out])).toEqual([])
    expect(backFromGateOut('Car Status', 'Gate-out', [out])).toEqual([])
    expect(backFromGateOut('Car Status', '', [out])).toEqual([])
    expect(backFromGateOut('Color', 'In Yard', [out])).toEqual([])
  })
  it('a car already in the yard is not re-gated', () => {
    expect(backFromGateOut('Car Status', 'In Yard', [inYard])).toEqual([])
  })
})

import { afterEach, beforeEach, vi } from 'vitest'
import { World, car } from './helpers/world'

/** 18 ธ.ค. NYB2 LGXCE4CC2T2217492: Gate-out 28 พ.ย. แล้วแก้กลับเป็น In Yard ด้วยมือ 15 ธ.ค. → ไม่มีช่องเลย */
describe('reGateInToWcl — Gate-out แก้กลับเป็น In Yard ลงบล็อก WCL', () => {
  let world: World
  beforeEach(() => { vi.useFakeTimers(); world = new World() })
  afterEach(() => { vi.useRealTimers() })

  it('ระเบียน DEPARTED อยู่แค่ในคลาวด์ → ดึงมาแล้วลง WCL ช่องว่าง', async () => {
    world.seedCloud(car('R1', 'B', 4, 16, { status: 'DEPARTED', block: undefined, row: undefined, slot: undefined, color: 'Green' }))
    const d = await world.createDevice('admin')
    const WCL = { id: 'WCL', name: 'WCL', rows: 50, cols: 1, zone: 'Y' }
    d.yard.setState({ currentSite: 'S1', currentUser: 'admin', units: { X: car('X', 'WCL', 1, 1) }, blocksBySite: { S1: [WCL] } as never })
    const { reGateInToWcl } = await import('../src/lib/reGateIn')
    const p = reGateInToWcl(['R1'])
    await world.advance(1000)
    expect(await p).toBe(1)
    const c = world.cloud.get('R1')!
    expect([c.status, c.block, c.site]).toEqual(['PARKED', 'WCL', 'S1'])
    expect(c.row === 1 && c.slot === 1).toBe(false) // ไม่ซ้อนรถที่อยู่ WCL แล้ว
    expect(c.color).toBe('Green') // ระเบียนเดิม ไม่ใช่ระเบียนใหม่
  })
})
