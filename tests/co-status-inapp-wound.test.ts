import { afterEach, describe, expect, it, vi } from 'vitest'
import { adoptFromFile, CO_IMPORT_BY } from '../src/lib/coDefectMerge'
import type { Damage } from '../src/types'

/**
 * แผลที่บันทึกในแอป (PM / PDI / Walk) + แผลเดียวกันในไฟล์ Co (07/12)
 *  - เดิมระบบข้ามแถวของไฟล์ทั้งแถว → สถานะ Accept / Repaired จากไฟล์ไม่เคยถึงแผลในแอป รถค้าง "Waiting Repair"
 *  - ตอนนี้แผลในแอปยังเป็นแถวหลัก (มีรูป) แต่รับสถานะ วันที่ซ่อม และช่องที่ว่าง จากไฟล์
 */

const D = (y: number, m: number, d: number, h = 0) => new Date(y, m - 1, d, h).getTime()
const NOW = D(2026, 12, 7, 10)
const inApp = (over: Partial<Damage> = {}): Damage => ({
  id: 'd_app_1', area: 'Hood', type: 'Discolored', item: 'Discolored', itemTh: 'ปัญหาสีด่างการการซ่อมสี',
  severity: 'minor', at: D(2026, 9, 8, 14), by: 'pm-staff', source: 'pdi', categoryNG: 'NG', photos: ['https://x/p1.jpg'], ...over,
})
const fileRow = (over: Partial<Damage> = {}): Damage => ({
  id: 'df_yard_x', area: 'Hood', type: 'Discolored', item: 'Discolored', severity: 'minor',
  at: D(2026, 9, 8), by: 'Defect-Yard', source: 'yardDefect', note: 'NYB2',
  categoryNG: 'NG', categoryRepair: 'Re Polishing' as Damage['categoryRepair'], incharge: 'SJWD' as Damage['incharge'],
  statusRepair: 'Accept', repairDate: D(2026, 11, 9), ...over,
})

describe('adoptFromFile — แผลในแอปรับอะไรจากไฟล์ Co', () => {
  it('แผลในแอปยังรอซ่อม · ไฟล์ Accept ทุกแถว → ปิดตามไฟล์ พร้อมวันที่ซ่อมและประวัติ', () => {
    const p = adoptFromFile(inApp(), [fileRow(), fileRow({ id: 'df_yard_y', at: D(2026, 10, 17) })], NOW)!
    expect(p.statusRepair).toBe('Accept')
    expect(p.repairDate).toBe(D(2026, 11, 9))
    expect(p.repairedBy).toBe(CO_IMPORT_BY)
    expect(p.repairHistory).toEqual([{ status: 'Accept', from: undefined, at: NOW, by: CO_IMPORT_BY }])
  })

  it('เติมช่องที่ว่าง (Cat Repair · Incharge · From/Stock) · ไม่ทับช่องที่มีค่าแล้ว', () => {
    const p = adoptFromFile(inApp({ incharge: 'BYD' as Damage['incharge'] }), [fileRow()], NOW)!
    expect(p.categoryRepair).toBe('Re Polishing')
    expect(p.note).toBe('NYB2')
    expect('incharge' in p).toBe(false)
    expect('categoryNG' in p).toBe(false)
  })

  it('แถวแรกในไฟล์ยังรอซ่อม แต่แถวล่าสุด (เจอทีหลัง) ปิดแล้ว → ใช้แถวล่าสุด ปิดได้', () => {
    const p = adoptFromFile(inApp(), [fileRow({ statusRepair: 'Waiting Repair', repairDate: undefined }), fileRow({ id: 'df2', at: D(2026, 10, 17) })], NOW)!
    expect(p.statusRepair).toBe('Accept')
  })

  it('แถวล่าสุดในไฟล์ยังรอซ่อม → แผลในแอปยังเปิด', () => {
    const p = adoptFromFile(inApp(), [fileRow(), fileRow({ id: 'df2', at: D(2026, 10, 17), statusRepair: 'Waiting Repair', repairDate: undefined })], NOW)
    expect(p && 'statusRepair' in p).toBe(false)
  })

  it('แผลที่เจอใหม่หลังวันที่ซ่อมในไฟล์ → ไม่ถูกปิดด้วยการซ่อมครั้งเก่า', () => {
    const p = adoptFromFile(inApp({ at: D(2026, 12, 5, 9) }), [fileRow()], NOW)
    expect(p && 'statusRepair' in p).toBe(false)
  })

  it('ซ่อมวันเดียวกับที่เจอ (ไฟล์เก็บแค่วัน) → ปิดได้', () => {
    const p = adoptFromFile(inApp({ at: D(2026, 11, 9, 15) }), [fileRow({ at: D(2026, 11, 9) })], NOW)!
    expect(p.statusRepair).toBe('Accept')
  })

  it('คนปิดในแอปไปแล้ว → ไม่เปลี่ยนสถานะ · ไม่เปิดกลับแม้ไฟล์ยังรอซ่อม', () => {
    const closed = inApp({ statusRepair: 'ACC REVER', repairDate: D(2026, 11, 1), categoryRepair: 'Part' as Damage['categoryRepair'], incharge: 'SJWD' as Damage['incharge'], note: 'x' })
    expect(adoptFromFile(closed, [fileRow()], NOW)).toBeNull()
    expect(adoptFromFile(closed, [fileRow({ statusRepair: 'Waiting Repair', repairDate: undefined })], NOW)).toBeNull()
  })

  it('คนเปิดแผลกลับในแอปหลังวันที่ซ่อมในไฟล์ → ไม่ถูกปิดซ้ำทุกครั้งที่นำเข้า', () => {
    const reopened = inApp({
      statusRepair: 'Waiting Repair',
      repairHistory: [
        { status: 'Accept', at: D(2026, 11, 10), by: CO_IMPORT_BY },
        { status: 'Waiting Repair', from: 'Accept', at: D(2026, 12, 1, 9), by: 'admin' },
      ],
    })
    const p = adoptFromFile(reopened, [fileRow()], NOW)
    expect(p && 'statusRepair' in p).toBe(false)
    // ไฟล์ลงวันที่ซ่อมใหม่หลังจากนั้น → ปิดได้
    const p2 = adoptFromFile(reopened, [fileRow({ repairDate: D(2026, 12, 3) })], NOW)!
    expect(p2.statusRepair).toBe('Accept')
    expect(p2.repairHistory).toHaveLength(3)
  })

  it('ไฟล์ไม่มีสถานะแต่มีวันที่ซ่อม → นับเป็น Repaired', () => {
    const p = adoptFromFile(inApp(), [fileRow({ statusRepair: undefined })], NOW)!
    expect(p.statusRepair).toBe('Repaired')
  })
})

describe('importDefects — รถที่มีแผลในแอป + แผลจากไฟล์รอบก่อน', () => {
  afterEach(() => { vi.resetModules(); vi.doUnmock('../src/lib/db'); vi.useRealTimers() })

  const VIN = 'LC0CE4CB9T4000001'
  const setup = async () => {
    vi.resetModules(); localStorage.clear()
    const cloud = { upserts: [] as { vin: string; d: Damage }[], patches: [] as { id: string; patch: Partial<Damage> }[], deleted: [] as string[] }
    vi.doMock('../src/lib/db', async (orig) => ({
      ...(await orig<object>()), isConfigured: () => true,
      fetchUnitsByVins: async () => [],
      deleteDamages: async (ids: string[]) => { cloud.deleted.push(...ids) },
      upsertUnitsKeepPlacement: async () => {},
      upsertDamages: async (ds: { vin: string; d: Damage }[]) => { cloud.upserts.push(...ds) },
      patchDamage: async (id: string, patch: Partial<Damage>) => { cloud.patches.push({ id, patch }) },
    }))
    const { useYard } = await import('../src/store/useYard')
    const site = 'site-nyb2'
    useYard.setState({ units: {}, currentSite: site, sites: [{ id: site, name: 'NYB2', code: 'NYB2', createdAt: 0 }] as any })
    const tracking = { [VIN]: { vin: VIN, site, cells: { Vin: VIN, 'Car Status': 'In Yard' } } } as any
    const row = (over: object) => ({ vin: VIN, source: 'yard', model: 'ATTO 2', stockOfStatus: 'NYB2', incharge: 'SJWD', ...over })
    const before = [
      row({ categoryNG: 'HEAVY NG', categoryRepair: 'Part', date: '8 Sep 26', position: 'แผ่น PGF', defect: 'ชำรุด', statusRepair: 'Waiting Repair' }),
    ] as any
    const latest = [
      row({ categoryNG: 'NG', categoryRepair: 'Re Polishing', date: '8 Sep 26', position: 'Hood', defect: 'Discolored', statusRepair: 'Accept', repairDate: '9 Nov 26' }),
      row({ categoryNG: 'HEAVY NG', categoryRepair: 'Part', date: '8 Sep 26', position: 'แผ่น PGF', defect: 'ชำรุด', statusRepair: 'Accept', repairDate: '30 Nov 26' }),
      row({ categoryNG: 'NG', categoryRepair: 'Re Polishing', date: '17 Oct 26', position: 'Hood', defect: 'Discolored', statusRepair: 'Accept', repairDate: '9 Nov 26' }),
    ] as any
    return { useYard, cloud, tracking, before, latest }
  }

  it('นำเข้าไฟล์ล่าสุด → ทั้ง 2 แผลปิดตามไฟล์ · แผลในแอปไม่ซ้ำ · รูปยังอยู่ · คลาวด์ได้เฉพาะช่องที่เปลี่ยน', async () => {
    const { useYard, cloud, tracking, before, latest } = await setup()
    // รอบก่อน: ไฟล์มีแค่แผ่น PGF (รอซ่อม) แล้ว PM บันทึก Hood / Discolored ในแอปพร้อมรูป
    await useYard.getState().importDefects(before, tracking)
    const u0 = useYard.getState().units[VIN]
    const pgfId = u0.damages[0].id
    useYard.setState({ units: { [VIN]: { ...u0, damages: [inApp(), ...u0.damages] } } })
    expect(useYard.getState().units[VIN].damages.filter((d) => !d.statusRepair || d.statusRepair === 'Waiting Repair')).toHaveLength(2)
    cloud.upserts.length = 0; cloud.patches.length = 0; cloud.deleted.length = 0

    const res = await useYard.getState().importDefects(latest, tracking)
    const dm = useYard.getState().units[VIN].damages
    expect(dm).toHaveLength(2) // Hood (แอป) + แผ่น PGF (ไฟล์) — แถว Hood ของไฟล์ 2 แถวไม่ถูกเพิ่มซ้ำ
    const hood = dm.find((d) => d.area === 'Hood')!
    expect(hood.id).toBe('d_app_1')
    expect(hood.statusRepair).toBe('Accept')
    expect(hood.repairDate).toBe(D(2026, 11, 9))
    expect(hood.photos).toEqual(['https://x/p1.jpg'])
    expect(hood.categoryRepair).toBe('Re Polishing')
    expect(hood.incharge).toBe('SJWD')
    const pgf = dm.find((d) => d.area === 'แผ่น PGF')!
    expect(pgf.statusRepair).toBe('Accept')
    expect(pgf.repairDate).toBe(D(2026, 11, 30))
    expect(res.closedInApp).toBe(1)

    // คลาวด์: แผลในแอปถูก patch เฉพาะช่องจากไฟล์ (ไม่ส่งทั้งแถว/รูป) · แถว PGF เดิมถูกอัปเดตในที่เดิม
    // (id เดิม — สถานะในไฟล์เปลี่ยน แต่เป็นแผลเดียวกัน · ไม่ลบแล้วเพิ่มใหม่ รูปในคลาวด์จะได้ไม่หาย)
    expect(cloud.patches).toHaveLength(1)
    expect(cloud.patches[0].id).toBe('d_app_1')
    expect(Object.keys(cloud.patches[0].patch).sort()).toEqual(['categoryRepair', 'incharge', 'note', 'repairDate', 'repairHistory', 'repairedBy', 'statusRepair'])
    expect(cloud.upserts.map((x) => [x.d.area, x.d.id])).toEqual([['แผ่น PGF', pgfId]])
    expect(pgf.id).toBe(pgfId)
    expect(pgf.repairHistory).toMatchObject([{ status: 'Accept', from: 'Waiting Repair' }])
    expect(cloud.deleted).toEqual([])
  })

  it('นำเข้าไฟล์เดิมซ้ำ → ไม่มีอะไรเปลี่ยนอีก (ไม่เพิ่มประวัติซ้ำ)', async () => {
    const { useYard, cloud, tracking, latest } = await setup()
    await useYard.getState().importDefects(latest, tracking)
    const u0 = useYard.getState().units[VIN]
    useYard.setState({ units: { [VIN]: { ...u0, damages: [inApp(), ...u0.damages.filter((d) => d.area !== 'Hood')] } } })
    await useYard.getState().importDefects(latest, tracking)
    cloud.patches.length = 0
    const res = await useYard.getState().importDefects(latest, tracking)
    expect(res.closedInApp).toBe(0)
    expect(cloud.patches).toHaveLength(0)
    expect(useYard.getState().units[VIN].damages.find((d) => d.area === 'Hood')!.repairHistory).toHaveLength(1)
  })
})
