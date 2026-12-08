import { afterEach, describe, expect, it, vi } from 'vitest'
import { carryOver, closeByLatestRow, CO_IMPORT_BY, touchedByPerson } from '../src/lib/coDefectMerge'
import type { Damage } from '../src/types'

/**
 * ระบบซ่อมแล้ว แต่ไฟล์ Co ยังรอซ่อม → ยึดตามระบบ (07/12)
 * และแถวในไฟล์ที่เปลี่ยน (เช่นสถานะ) ต้องอัปเดตแผลเดิม ไม่ลบแล้วสร้างใหม่ (รูป/ประวัติไม่หาย)
 */

const D = (y: number, m: number, d: number) => new Date(y, m - 1, d).getTime()
const NOW = D(2026, 12, 7)
const dm = (o: Partial<Damage>): Damage => ({ id: 'x', area: 'Roof', type: 'Dent', item: 'Dent', severity: 'minor', at: D(2026, 9, 8), by: 'Defect-Yard', source: 'yardDefect', ...o })

describe('carryOver', () => {
  it('ระบบ Repaired · ไฟล์ Waiting Repair → คง Repaired วันที่ซ่อม และประวัติเดิม', () => {
    const base = dm({ statusRepair: 'Repaired', repairDate: D(2026, 11, 1), repairedBy: 'admin', repairHistory: [{ status: 'Repaired', from: 'Waiting Repair', at: D(2026, 11, 1), by: 'admin' }], photos: ['p1'] })
    const r = carryOver(dm({ statusRepair: 'Waiting Repair' }), base, NOW)
    expect(r.keptRepaired).toBe(true)
    expect(r.dmg.statusRepair).toBe('Repaired')
    expect(r.dmg.repairDate).toBe(D(2026, 11, 1))
    expect(r.dmg.repairHistory).toHaveLength(1)
    expect(r.dmg.photos).toEqual(['p1'])
  })
  it('ACC ในระบบก็นับเป็นซ่อมแล้ว · ไฟล์ช่องสถานะว่างก็นับเป็นรอซ่อม', () => {
    expect(carryOver(dm({ statusRepair: 'Waiting Repair' }), dm({ statusRepair: 'ACC SJWD', repairDate: D(2026, 11, 1) }), NOW).dmg.statusRepair).toBe('ACC SJWD')
    expect(carryOver(dm({}), dm({ statusRepair: 'Accept', repairDate: D(2026, 11, 1) }), NOW).keptRepaired).toBe(true)
  })
  it('ระบบรอซ่อม · ไฟล์ปิดแล้ว → ตามไฟล์ และลงประวัติ', () => {
    const r = carryOver(dm({ statusRepair: 'Accept', repairDate: D(2026, 11, 9) }), dm({ statusRepair: 'Waiting Repair' }), NOW)
    expect(r.keptRepaired).toBe(false)
    expect(r.dmg.statusRepair).toBe('Accept')
    expect(r.dmg.repairHistory).toEqual([{ status: 'Accept', from: 'Waiting Repair', at: NOW, by: CO_IMPORT_BY }])
  })
})

describe('closeByLatestRow · touchedByPerson (08/12)', () => {
  it('แผลเดียวกันหลายแถว แถวล่าสุดปิดแล้ว → ปิดแถวเก่าตาม', () => {
    const rows = [dm({ id: 'a', statusRepair: 'Waiting Repair' }), dm({ id: 'b', at: D(2026, 10, 17), statusRepair: 'Accept', repairDate: D(2026, 11, 9) }), dm({ id: 'c', area: 'Hood', statusRepair: 'Waiting Repair' })]
    expect([...closeByLatestRow(rows, NOW)]).toEqual(['a'])
    expect(rows[0].statusRepair).toBe('Accept')
    expect(rows[0].repairDate).toBe(D(2026, 11, 9))
    expect(rows[2].statusRepair).toBe('Waiting Repair') // ตำแหน่งอื่น ไม่เกี่ยว
  })
  it('แถวล่าสุดยังรอซ่อม (เจอซ้ำหลังซ่อม) → ไม่ปิดอะไร', () => {
    const rows = [dm({ id: 'a', statusRepair: 'Repaired', repairDate: D(2026, 10, 1) }), dm({ id: 'b', at: D(2026, 11, 20), statusRepair: 'Waiting Repair' })]
    expect(closeByLatestRow(rows, NOW).size).toBe(0)
  })
  it('คนแตะ = เปลี่ยนสถานะในแอป · แนบรูป · ใส่หมายเหตุ · ระบบนำเข้าอย่างเดียวไม่นับ', () => {
    expect(touchedByPerson(dm({}))).toBe(false)
    expect(touchedByPerson(dm({ repairHistory: [{ status: 'Accept', at: NOW, by: CO_IMPORT_BY }] }))).toBe(false)
    expect(touchedByPerson(dm({ repairHistory: [{ status: 'Repaired', at: NOW, by: 'admin' }] }))).toBe(true)
    expect(touchedByPerson(dm({ photos: ['p'] }))).toBe(true)
    expect(touchedByPerson(dm({ remark: 'ช่างนัดซ่อม 10/12' }))).toBe(true)
  })
})

describe('importDefects — แผลจากไฟล์ Co', () => {
  afterEach(() => { vi.resetModules(); vi.doUnmock('../src/lib/db') })
  const VIN = 'LC0CE4CB9T4000088'
  const setup = async () => {
    vi.resetModules(); localStorage.clear()
    const cloud = { deleted: [] as string[], upserted: [] as Damage[] }
    vi.doMock('../src/lib/db', async (orig) => ({
      ...(await orig<object>()), isConfigured: () => true, fetchUnitsByVins: async () => [],
      deleteDamages: async (ids: string[]) => { cloud.deleted.push(...ids) }, upsertUnitsKeepPlacement: async () => {},
      upsertDamages: async (ds: { d: Damage }[]) => { cloud.upserted.push(...ds.map((x) => x.d)) }, patchDamage: async () => {},
    }))
    const { useYard } = await import('../src/store/useYard')
    useYard.setState({ units: {}, currentSite: 's', sites: [{ id: 's', name: 'NYB2', code: 'NYB2', createdAt: 0 }] as any, currentUser: 'admin' })
    const tr = { [VIN]: { vin: VIN, site: 's', cells: { Vin: VIN, 'Car Status': 'In Yard' } } } as any
    const row = (o: object) => ({ vin: VIN, source: 'yard', position: 'Roof', defect: 'Dent', date: '8 Sep 26', statusRepair: 'Waiting Repair', ...o }) as any
    const roof = () => useYard.getState().units[VIN].damages.find((d) => d.area === 'Roof')!
    const reset = () => { cloud.deleted.length = 0; cloud.upserted.length = 0 }
    return { useYard, tr, row, roof, cloud, reset }
  }

  it('คนกด Repaired ในระบบ แล้วนำเข้าไฟล์ที่ยังเป็น Waiting Repair → ยังเป็น Repaired', async () => {
    const { useYard, tr, row, roof } = await setup()
    await useYard.getState().importDefects([row({})], tr)
    useYard.getState().updateRepairStatus(VIN, roof().id, 'Repaired')
    const res = await useYard.getState().importDefects([row({})], tr)
    expect(roof().statusRepair).toBe('Repaired')
    expect(roof().repairDate).toBeTruthy()
    expect(roof().repairHistory!.map((h) => h.by)).toEqual(['admin'])
    expect(res.keptRepaired).toBe(1)
  })

  it('ไฟล์เคย Accept แล้วกลับเป็น Waiting Repair → ระบบยังเป็น Accept · แผลเดิม ไม่ลบไม่สร้างใหม่', async () => {
    const { useYard, tr, row, roof, cloud, reset } = await setup()
    await useYard.getState().importDefects([row({ statusRepair: 'Accept', repairDate: '9 Nov 26' })], tr)
    const id = roof().id
    reset()
    await useYard.getState().importDefects([row({})], tr)
    expect(roof().id).toBe(id)
    expect(roof().statusRepair).toBe('Accept')
    expect(cloud.deleted).toEqual([])
  })

  it('ไฟล์เปลี่ยนสถานะเป็น Accept → อัปเดตแผลเดิม · รูปและประวัติอยู่ครบ · นำเข้าซ้ำไม่เปลี่ยนอะไร', async () => {
    const { useYard, tr, row, roof, cloud, reset } = await setup()
    await useYard.getState().importDefects([row({})], tr)
    const id = roof().id
    const u = useYard.getState().units[VIN]
    useYard.setState({ units: { [VIN]: { ...u, damages: u.damages.map((d) => ({ ...d, photos: ['https://x/p.jpg'], photo: 'https://x/p.jpg' })) } } })
    reset()
    await useYard.getState().importDefects([row({ statusRepair: 'Accept', repairDate: '9 Nov 26' })], tr)
    expect(roof().id).toBe(id)
    expect(roof().statusRepair).toBe('Accept')
    expect(roof().photos).toEqual(['https://x/p.jpg'])
    expect(roof().repairHistory!.map((h) => `${h.from}>${h.status}`)).toEqual(['Waiting Repair>Accept'])
    expect(cloud.deleted).toEqual([])
    expect(cloud.upserted.map((d) => d.id)).toEqual([id])
    reset()
    await useYard.getState().importDefects([row({ statusRepair: 'Accept', repairDate: '9 Nov 26' })], tr)
    expect(roof().id).toBe(id)
    expect(roof().repairHistory).toHaveLength(1)
    expect(cloud.deleted).toEqual([])
  })

  it('ไฟล์ลง Roof 2 แถว (เก่ารอซ่อม · ล่าสุด Repaired) → ระบบปิดทั้งคู่ · นำเข้าซ้ำไม่ลงประวัติซ้ำ', async () => {
    const { useYard, tr, row } = await setup()
    const rows = [row({}), row({ date: '20 Oct 26', statusRepair: 'Repaired', repairDate: '21 Oct 26' })]
    const r1 = await useYard.getState().importDefects(rows, tr)
    const roofs = () => useYard.getState().units[VIN].damages.filter((d) => d.area === 'Roof')
    expect(roofs().map((d) => d.statusRepair)).toEqual(['Repaired', 'Repaired'])
    expect(r1.closedByLatest).toBe(1)
    const r2 = await useYard.getState().importDefects(rows, tr)
    expect(r2.closedByLatest).toBe(0)
    expect(r2.keptRepaired).toBe(0)
    expect(roofs().map((d) => (d.repairHistory ?? []).length)).toEqual([1, 0])
  })

  it('แถวถูกลบออกจากไฟล์ แต่มีคนแก้สถานะ / แนบรูปไว้ → เก็บไว้ · ไม่มีใครแตะ → ลบ', async () => {
    const { useYard, tr, row, cloud, reset } = await setup()
    await useYard.getState().importDefects([row({}), row({ position: 'Hood', defect: 'Scratched' }), row({ position: 'Door', defect: 'Dent' })], tr)
    const find = (a: string) => useYard.getState().units[VIN].damages.find((d) => d.area === a)
    useYard.getState().updateRepairStatus(VIN, find('Hood')!.id, 'Repaired')
    const u = useYard.getState().units[VIN]
    useYard.setState({ units: { [VIN]: { ...u, damages: u.damages.map((d) => (d.area === 'Door' ? { ...d, photos: ['https://x/p.jpg'] } : d)) } } })
    reset()
    const tr2 = { ...tr }
    const extra = { vin: VIN, source: 'yard', position: 'Bumper', defect: 'Crack', date: '8 Sep 26', statusRepair: 'Waiting Repair' } as any
    const res = await useYard.getState().importDefects([row({}), extra], tr2)
    expect(find('Hood')?.statusRepair).toBe('Repaired')
    expect(find('Door')?.photos).toEqual(['https://x/p.jpg'])
    expect(res.keptTouched).toBe(2)
    expect(cloud.deleted).toEqual([])
  })

  it('แถวที่ถูกลบออกจากไฟล์ยังถูกลบจากระบบเหมือนเดิม · แผลใหม่ที่เจอวันอื่นเป็นแผลใหม่', async () => {
    const { useYard, tr, row, cloud, reset } = await setup()
    await useYard.getState().importDefects([row({}), row({ position: 'Hood', defect: 'Scratched' })], tr)
    reset()
    await useYard.getState().importDefects([row({}), row({ date: '20 Nov 26' })], tr)
    const dm = useYard.getState().units[VIN].damages
    expect(dm.map((d) => d.area).sort()).toEqual(['Roof', 'Roof'])
    expect(cloud.deleted).toHaveLength(1)
  })
})
