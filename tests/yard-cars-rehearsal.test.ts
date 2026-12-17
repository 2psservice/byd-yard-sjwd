import { beforeAll, describe, expect, it, vi } from 'vitest'

/**
 * ซ้อม cutover ขั้น 3 กับ PostgREST จริง (ไม่ใช่ mock) — ข้ามเมื่อไม่ได้ตั้ง YC_REHEARSAL_URL
 * ฐานข้อมูลซ้อม: supabase-yard-cars.sql + ข้อมูลจำลอง → migrate-yard-cars --write → cutover → flip (docs/cutover-step3.md §ซ้อม)
 *   YC_REHEARSAL_URL=http://127.0.0.1:54399 YC_REHEARSAL_ANON=<jwt anon ของฐานซ้อม> npx vitest run tests/yard-cars-rehearsal.test.ts
 * ตรวจสิ่งที่ test อื่นตรวจไม่ได้: รูปการเรียก rpc yard_cars_put · keyset .or(...) ข้ามหน้า 1000 · close_from ครบวง
 */
const URL = process.env.YC_REHEARSAL_URL
const ANON = process.env.YC_REHEARSAL_ANON ?? ''
const NYB = 'site-7-nyb', R1 = 'site-4-rayong-yard', R2 = 'site-6-rayong2'
const vin = (p: string, n: number) => p + String(n).padStart(14, '0')

describe.skipIf(!URL)('yard_cars กับ PostgREST จริง (ฐานซ้อม)', () => {
  let Y: typeof import('../src/lib/yardCarsDb')
  beforeAll(async () => {
    vi.doMock('../src/lib/supabase', async () => {
      const { createClient } = await import('@supabase/supabase-js')
      return { isConfigured: () => true, supabase: createClient(URL!, ANON, { auth: { persistSession: false } }) }
    })
    Y = await import('../src/lib/yardCarsDb')
  })

  it('โหลดทั้งยาร์ด: keyset ข้ามหน้า 1000 ได้ครบ และ onBatch ได้เท่ากัน', async () => {
    let streamed = 0
    const rows = await Y.fetchSiteCars(NYB, (b) => { streamed += b.length })
    expect(rows.length).toBe(1575) // 1525 อยู่ในยาร์ด (รวม Total loss 2) + 50 shuttle Pre Gate-in · ระเบียนปิดเก่า (600 Gate-out + 2 Pre Gate-out) ไม่โหลด
    expect(new Set(rows.map((r) => r.vin)).size).toBe(rows.length)
    expect(streamed).toBe(rows.length)
    expect(await Y.countSiteCars(NYB)).toBe(1575)
  })

  it('ค้นตาม VIN ข้ามยาร์ด: ระเบียนปัจจุบัน (รอบ 2 ที่ NYB2) ไม่ใช่รอบปิดที่ R1', async () => {
    const [r] = await Y.fetchCarsByVins([vin('NYB', 1)])
    expect(r).toMatchObject({ site: NYB, seq: 2 })
    const q = await Y.fetchCarsByVinQuery(vin('NYB', 1).slice(-8))
    expect(q.map((x) => x.vin)).toContain(vin('NYB', 1))
  })

  it('rpc yard_cars_put: Gate-in ที่ R2 ของรถ Pre Gate-in → เข้าลาน', async () => {
    const [cur] = await Y.fetchCarsByVins([vin('RY2', 1)])
    const skips = await Y.putYardCars([Y.trackRowToPut({ ...cur, cells: { ...cur.cells, 'Car Status': 'In Yard' }, updatedAt: Date.now() })])
    expect(skips).toEqual([])
    const [after] = await Y.fetchCarsByVins([vin('RY2', 1)])
    expect(after.cells['Car Status']).toBe('In Yard')
  })

  it('Gate-in ที่ NYB2 ขณะรถยังอยู่ R1 → arrived_elsewhere · ย้ายด้วย close_from → R1 ปิด NYB2 เปิด', async () => {
    const v = vin('RY1', 1)
    const [atR1] = await Y.fetchCarsByVins([v])
    expect(atR1.site).toBe(R1)
    const moved = { vin: v, site: NYB, cells: { ...atR1.cells, 'Car Status': 'In Yard' }, history: [], updatedAt: Date.now() }
    expect(await Y.putYardCars([Y.trackRowToPut(moved)])).toEqual([{ vin: v, site: NYB, reason: 'arrived_elsewhere' }])

    Y.noteMoveFrom(v, R1, NYB)
    expect(await Y.putYardCars([Y.trackRowToPut(moved)])).toEqual([])
    const [now] = await Y.fetchCarsByVins([v])
    expect(now).toMatchObject({ site: NYB, seq: 2 })
    const closed = await Y.fetchSiteClosedCars(R1, Date.now() - 3600_000)
    expect(closed.map((r) => r.vin)).toContain(v)
  })

  it('ประตูถามก่อนยิง: รถยังอยู่ R1 → arrivedElsewhere = R1 · แอดมินบังคับ → R1 ปิดพร้อมประวัติ NYB2 เปิด', async () => {
    const v = vin('RY1', 2)
    expect(await Y.arrivedElsewhere(v, NYB)).toBe(R1)
    expect(await Y.arrivedElsewhere(v, R1)).toBeNull()
    Y.noteForce(v, NYB, 'admin1')
    const [atR1] = await Y.fetchCarsByVins([v])
    expect(await Y.putYardCars([Y.trackRowToPut({ vin: v, site: NYB, cells: { ...atR1.cells, 'Car Status': 'In Yard' }, history: [], updatedAt: Date.now() })])).toEqual([])
    expect(await Y.arrivedElsewhere(v, NYB)).toBeNull()
    const closed = (await Y.fetchSiteClosedCars(R1, Date.now() - 3600_000, true)).find((r) => r.vin === v)!
    expect(closed.history?.at(-1)).toMatchObject({ by: 'admin1 · บังคับรับเข้า', to: 'Gate-out' })
  })

  it('ประวัติยาร์ด: ระเบียนปิดจากแถวรอบเดิม (20 วันก่อน) อ่านได้ — เวลาปิดเดิมไม่ถูกเลื่อนเป็นตอน cutover', async () => {
    const closed = await Y.fetchSiteClosedCars(R1, Date.now() - 30 * 86400_000)
    expect(closed.length).toBeGreaterThanOrEqual(400)
    expect(await Y.fetchSiteClosedCars(R1, Date.now() - 2 * 86400_000)).toHaveLength(2) // คันที่เพิ่งย้าย + คันที่แอดมินบังคับ
  })

  it('ซิงก์ส่วนต่าง: เฉพาะที่แก้หลังเวลาที่ให้', async () => {
    const since = await Y.fetchSiteCarsSince(R2, Date.now() - 3600_000) // ข้อมูลจำลองของ R2 อายุ 1 วัน
    expect(since.map((r) => r.vin)).toEqual([vin('RY2', 1)])
  })
})
