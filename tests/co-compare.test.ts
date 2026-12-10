import { afterEach, describe, expect, it, vi } from 'vitest'
import { coDay, compareCoFile, diffKind, fileHasStaleOpenRow, fixesFromFile, fixForDiff, isRefound, statusClass, systemOrigin } from '../src/lib/coCompare'
import type { DefectRow } from '../src/lib/excelTracking'
import type { Damage, Unit } from '../src/types'

/**
 * หน้า Damages → เทียบไฟล์ Co (07/12): แผลในระบบกับไฟล์ Co ต่อคัน ต่อแผล
 * 1) มีในระบบ ไม่มีในไฟล์ · 2) มีในไฟล์ ไม่มีในระบบ · 3) Status ไม่ตรง
 */

const D = (y: number, m: number, d: number, h = 0) => new Date(y, m - 1, d, h).getTime()
const V1 = 'LC0CE4CB9T4000011', V2 = 'LGXCE4CB2TG000022', V3 = 'LC0CE4CB3T4000033', OTHER = 'LGXC74C49SG016595'
const unit = (vin: string, damages: Damage[], over: Partial<Unit> = {}): Unit =>
  ({ vin, model: 'atto2', modelName: 'BYD ATTO 2', color: 'WHITE', trailer: 0, status: 'PARKED', damages, site: 'nyb', ...over } as Unit)
const dmg = (over: Partial<Damage>): Damage => ({ id: Math.random().toString(36), area: '—', type: '—', severity: 'minor', at: D(2026, 9, 8), by: 'x', ...over })
const row = (vin: string, over: Partial<DefectRow>): DefectRow => ({ vin, source: 'yard', model: 'ATTO 2', stockOfStatus: 'NYB2', incharge: 'SJWD', ...over })

const units = [
  unit(V1, [
    dmg({ id: 'app', area: 'Hood', areaTh: 'ฝากระโปรงหน้า', type: 'Discolored', item: 'Discolored', itemTh: 'ปัญหาสีด่างการการซ่อมสี', source: 'pdi', station: 'PM', categoryNG: 'NG', at: D(2026, 9, 8, 14) }),
    dmg({ id: 'old', area: 'แผ่น PGF', type: 'ชำรุด', item: 'ชำรุด', source: 'yardDefect', by: 'Defect-Yard', statusRepair: 'Waiting Repair' }),
  ]),
  unit(V2, [
    dmg({ area: 'Front Door LH', type: 'Dent', item: 'Dent', source: 'walkaround', station: 'Gate-in', statusRepair: 'ACC SJWD', repairDate: D(2026, 10, 2) }),
    dmg({ area: 'Rear Bumper', type: 'Scratched', item: 'Scratched', source: 'yardDefect', statusRepair: 'Repaired', repairDate: D(2026, 10, 1) }),
    // ของในรถ (ไม่ใช่แผลตัวถัง) — ไม่นับ
    dmg({ area: 'Stock', type: 'Missing', item: 'Control Stock · Key', source: 'accessoryImport' }),
  ]),
  unit(V3, [dmg({ area: 'Roof', type: 'Dent', item: 'Dent', source: 'yardDefect', statusRepair: 'Waiting Repair' })]),
]
const file: DefectRow[] = [
  row(V1, { categoryNG: 'NG', categoryRepair: 'Re Polishing', date: '8 Sep 26', position: 'Hood', defect: 'Discolored', statusRepair: 'Accept', repairDate: '9 Nov 26' }),
  row(V1, { categoryNG: 'HEAVY NG', categoryRepair: 'Part', date: '8 Sep 26', position: 'แผ่น PGF', defect: 'ชำรุด', statusRepair: 'Accept', repairDate: '30 Nov 26' }),
  row(V1, { categoryNG: 'NG', categoryRepair: 'Re Polishing', date: '17 Oct 26', position: 'Hood', defect: 'Discolored', statusRepair: 'Accept', repairDate: '9 Nov 26' }),
  // V2: ประตูบุบ ACC ตรงกัน (Accept = ACC SJWD) · กันชนหลังไม่มีในไฟล์ · กระจกมีแต่ในไฟล์
  row(V2, { date: '1 Oct 26', position: 'Front Door LH', defect: 'Dent', statusRepair: 'Accept', repairDate: '2 Oct 26' }),
  row(V2, { date: '3 Oct 26', position: 'Windshield', defect: 'Crack', statusRepair: 'Waiting Repair' }),
  // V3: ระบบรอซ่อม · ไฟล์แถวแรกรอซ่อม แถวล่าสุด Repaired
  row(V3, { date: '8 Sep 26', position: 'Roof', defect: 'Dent', statusRepair: 'Waiting Repair' }),
  row(V3, { date: '20 Oct 26', position: 'Roof', defect: 'Dent', statusRepair: 'Repaired', repairDate: '21 Oct 26' }),
  // รถยาร์ดอื่น — ไม่นับ
  row(OTHER, { date: '1 Oct 26', position: 'Hood', defect: 'Dent', statusRepair: 'Waiting Repair' }),
]
const run = (over: Partial<Parameters<typeof compareCoFile>[0]> = {}) =>
  compareCoFile({ units, fileDefects: file, fileGoneVins: new Set(), trackRows: {}, includeGone: false, ...over })

describe('compareCoFile', () => {
  it('รถตัวอย่างแบบที่แจ้ง (Hood ในแอป + แผ่น PGF จากไฟล์): 2 แผล Status ไม่ตรง · แถว Hood 2 แถวในไฟล์นับเป็นแผลเดียว', () => {
    const r = run()
    const v1 = r.statusDiff.filter((d) => d.vin === V1)
    expect(v1.map((d) => d.file.position).sort()).toEqual(['Hood', 'แผ่น PGF'])
    expect(v1.every((d) => diffKind(d) === 'ระบบยังรอซ่อม · ไฟล์ปิดแล้ว')).toBe(true)
    expect(v1.find((d) => d.file.position === 'Hood')!.file.records).toHaveLength(2)
    expect(r.onlyFile.some((w) => w.vin === V1)).toBe(false)
    expect(r.onlySystem.some((w) => w.vin === V1)).toBe(false)
  })

  it('มีในระบบ ไม่มีในไฟล์ · มีในไฟล์ ไม่มีในระบบ · ไม่นับของในรถ', () => {
    const r = run()
    expect(r.onlySystem.map((w) => `${w.vin}|${w.position}`)).toEqual([`${V2}|Rear Bumper`])
    expect(r.onlyFile.map((w) => `${w.vin}|${w.position}`)).toEqual([`${V2}|Windshield`])
  })

  it('Accept ในไฟล์ = ACC SJWD ในระบบ → ตรงกัน · แถวล่าสุดในไฟล์ Repaired แต่ระบบรอซ่อม → ไม่ตรง', () => {
    const r = run()
    expect(r.statusDiff.some((d) => d.vin === V2)).toBe(false)
    const v3 = r.statusDiff.find((d) => d.vin === V3)!
    expect(v3.file.current.statusRepair).toBe('Repaired')
    expect(fileHasStaleOpenRow(v3)).toBe(true)
    expect(fileHasStaleOpenRow(r.statusDiff.find((d) => d.vin === V1)!)).toBe(false)
    expect(r.same).toBe(1)
  })

  it('ไม่นับรถยาร์ดอื่น · รถที่ออกแล้วไม่นับ เว้นแต่เลือกให้รวม', () => {
    expect(run().otherYardCars).toBe(1)
    const r = run({ fileGoneVins: new Set([V2]) })
    expect(r.goneCars).toBe(1)
    expect(r.cars).toBe(2)
    expect(r.onlySystem).toHaveLength(0)
    expect(run({ fileGoneVins: new Set([V2]), includeGone: true }).onlySystem).toHaveLength(1)
    const tr = { [V3]: { vin: V3, cells: { Vin: V3, 'Car Status': 'Gate-out', 'Gate Out time stamp': '01/12/2026' } } } as any
    expect(run({ trackRows: tr }).statusDiff.some((d) => d.vin === V3)).toBe(false)
  })

  it('เรียงแผลที่ระบบยังรอซ่อมขึ้นก่อน', () => {
    const r = run()
    expect(statusClass(r.statusDiff[0].system.current)).toBe('open')
  })

  it('วันที่แบบในไฟล์ Co', () => {
    expect(coDay(D(2026, 11, 9))).toBe('9 Nov 26')
    expect(coDay(undefined)).toBe('')
  })

  it('ที่มาของแผลในระบบ', () => {
    expect(systemOrigin(units[0].damages[0])).toBe('บันทึกในแอป · PM')
    expect(systemOrigin(units[0].damages[1])).toBe('ไฟล์ Co รอบก่อน')
  })
})

describe('แก้ไขระบบให้ตรงไฟล์ (08/12)', () => {
  it('แก้เฉพาะ ระบบรอซ่อม · ไฟล์ปิดแล้ว · ไม่แตะ ระบบซ่อมแล้ว · ไฟล์ยังรอซ่อม', () => {
    const r = run()
    const { fixes } = fixesFromFile(r.statusDiff)
    expect(fixes.map((f) => f.vin).sort()).toEqual([V1, V1, V3].sort())
    expect(fixes.find((f) => f.vin === V3)!.status).toBe('Repaired')
    expect(fixes.find((f) => f.vin === V3)!.repairDate).toBe(D(2026, 10, 21))
    // ระบบซ่อมแล้ว แต่ไฟล์ยังรอซ่อม → ไม่อยู่ในรายการแก้
    const v5 = unit('LGXC74C40SG000055', [dmg({ area: 'Front Bumper', type: 'Dent', item: 'Dent', source: 'yardDefect', statusRepair: 'Repaired', repairDate: D(2026, 11, 20) })])
    const r2 = compareCoFile({ units: [v5], fileDefects: [row('LGXC74C40SG000055', { date: '5 Nov 26', position: 'Front Bumper', defect: 'Dent', statusRepair: 'Waiting Repair' })], fileGoneVins: new Set(), trackRows: {}, includeGone: false })
    expect(r2.statusDiff).toHaveLength(1)
    expect(fixesFromFile(r2.statusDiff).fixes).toHaveLength(0)
    expect(fixForDiff(r2.statusDiff[0])).toBeNull() // ระบบซ่อมแล้ว · ไฟล์ยังรอซ่อม → ไม่มีปุ่ม
  })

  it('ระบบเจอแผลหลังวันที่ซ่อมในไฟล์ (เจอซ้ำ) → ไม่แก้', () => {
    const v = unit('LC0CE4CB9T4000099', [dmg({ area: 'Roof', type: 'Dent', item: 'Dent', source: 'pdi', at: D(2026, 12, 5) })])
    const r = compareCoFile({ units: [v], fileDefects: [row('LC0CE4CB9T4000099', { date: '8 Sep 26', position: 'Roof', defect: 'Dent', statusRepair: 'Repaired', repairDate: '1 Oct 26' })], fileGoneVins: new Set(), trackRows: {}, includeGone: false })
    expect(isRefound(r.statusDiff[0])).toBe(true)
    expect(fixesFromFile(r.statusDiff)).toEqual({ fixes: [], refound: 1 })
    // ปุ่มรายแถว: แก้ได้ (แอดมินดูแถวนั้นแล้ว)
    expect(fixForDiff(r.statusDiff[0])).toEqual({ vin: 'LC0CE4CB9T4000099', ids: [expect.any(String)], status: 'Repaired', repairDate: D(2026, 10, 1) })
  })

  describe('applyFileStatus', () => {
    afterEach(() => { vi.resetModules(); vi.doUnmock('../src/lib/db') })
    it('ปิดแผลตามไฟล์ · วันที่ซ่อมจากไฟล์ · ประวัติบอกว่าใครกดและทำตามไฟล์ · ส่งคลาวด์เฉพาะช่องสถานะ', async () => {
      vi.resetModules(); localStorage.clear()
      const patched: { id: string; patch: Partial<Damage> }[] = []
      vi.doMock('../src/lib/db', async (orig) => ({ ...(await orig<object>()), isConfigured: () => true, patchDamage: async (id: string, patch: Partial<Damage>) => { patched.push({ id, patch }) } }))
      const { useYard } = await import('../src/store/useYard')
      useYard.setState({ units: { [V1]: units[0] }, currentUser: 'admin' } as any)
      const r = compareCoFile({ units: [units[0]], fileDefects: file, fileGoneVins: new Set(), trackRows: {}, includeGone: false })
      const n = await useYard.getState().applyFileStatus(fixesFromFile(r.statusDiff).fixes)
      expect(n).toBe(2)
      const dm = useYard.getState().units[V1].damages
      expect(dm.map((d) => d.statusRepair)).toEqual(['Accept', 'Accept'])
      expect(dm.find((d) => d.id === 'app')!.repairDate).toBe(D(2026, 11, 9))
      expect(dm.find((d) => d.id === 'app')!.repairHistory).toEqual([{ status: 'Accept', from: undefined, at: expect.any(Number), by: 'admin · ตามไฟล์ Co' }])
      expect(patched.map((p) => Object.keys(p.patch).sort())).toEqual([['repairDate', 'repairHistory', 'repairedBy', 'statusRepair'], ['repairDate', 'repairHistory', 'repairedBy', 'statusRepair']])
      // เทียบใหม่ → ไม่มี Status ไม่ตรงของคันนี้แล้ว
      expect(compareCoFile({ units: [useYard.getState().units[V1]], fileDefects: file, fileGoneVins: new Set(), trackRows: {}, includeGone: false }).statusDiff).toHaveLength(0)
    })
  })

  describe('addFileWounds — มีในไฟล์ ไม่มีในระบบ → เพิ่มเข้าระบบ', () => {
    afterEach(() => { vi.resetModules(); vi.doUnmock('../src/lib/db') })
    const setup = async (fail = false) => {
      vi.resetModules(); localStorage.clear()
      const written: { vin: string; d: Damage }[] = []
      vi.doMock('../src/lib/db', async (orig) => ({
        ...(await orig<object>()), isConfigured: () => true,
        upsertDamagesStrict: async (items: { vin: string; d: Damage }[]) => { if (fail) throw new Error('offline'); written.push(...items) },
      }))
      const { useYard } = await import('../src/store/useYard')
      useYard.setState({ units: { [V2]: units[1], [V3]: units[2] }, currentUser: 'admin' } as any)
      return { useYard, written }
    }
    const onlyFile = (us: Unit[], rows = file) => compareCoFile({ units: us, fileDefects: rows, fileGoneVins: new Set(), trackRows: {}, includeGone: false }).onlyFile

    it('ลงเป็นแผลจากไฟล์ (ชีท / สถานะ / Cat ตามไฟล์) · รอให้ขึ้นคลาวด์ก่อน · เทียบใหม่แล้วหายจากแท็บ', async () => {
      const { useYard, written } = await setup()
      const w = onlyFile([units[1]])
      expect(w.map((x) => x.position)).toEqual(['Windshield'])
      const n = await useYard.getState().addFileWounds(w.map((x) => ({ vin: x.vin, records: x.records })))
      expect(n).toBe(1)
      expect(written).toHaveLength(1)
      const added = useYard.getState().units[V2].damages.find((d) => d.area === 'Windshield')!
      expect(added).toMatchObject({ source: 'yardDefect', by: 'Defect-Yard', type: 'Crack', statusRepair: 'Waiting Repair', incharge: 'SJWD' })
      expect(added.id).toBe(w[0].records[0].id) // the import's own id — importing the file later does not double it
      expect(useYard.getState().units[V2].damages).toHaveLength(4) // the car's other defects untouched
      expect(onlyFile([useYard.getState().units[V2]])).toHaveLength(0)
      // pressed again: nothing more
      expect(await useYard.getState().addFileWounds(w.map((x) => ({ vin: x.vin, records: x.records })))).toBe(0)
      expect(written).toHaveLength(1)
    })

    it('แผลเดียวลงหลายแถว แถวล่าสุดปิดแล้ว → แถวเก่าปิดตาม · แถวที่เหมือนกันทุกช่องไม่หายไปไหน', async () => {
      const { useYard } = await setup()
      const V = 'LC0CE4CB1T4000055'
      const car = unit(V, [])
      useYard.setState({ units: { ...useYard.getState().units, [V]: car } } as any)
      const rows = [
        row(V, { date: '8 Sep 26', position: 'Tailgate', defect: 'Dent', statusRepair: 'Waiting Repair' }),
        row(V, { date: '8 Sep 26', position: 'Tailgate', defect: 'Dent', statusRepair: 'Waiting Repair' }), // identical row
        row(V, { date: '20 Oct 26', position: 'Tailgate', defect: 'Dent', statusRepair: 'Repaired', repairDate: '21 Oct 26' }),
      ]
      const w = onlyFile([car], rows)
      expect(w).toHaveLength(1)
      expect(await useYard.getState().addFileWounds([{ vin: V, records: w[0].records }])).toBe(3)
      const dm = useYard.getState().units[V].damages
      expect(new Set(dm.map((d) => d.id)).size).toBe(3)
      expect(dm.map((d) => d.statusRepair)).toEqual(['Repaired', 'Repaired', 'Repaired'])
    })

    it('แถวในไฟล์ที่ Import ถือว่าเป็นแผลเดียวกับที่บันทึกในแอป ไม่ถูกเพิ่ม และไม่ขึ้นเป็น "ไม่มีในระบบ"', async () => {
      const { useYard, written } = await setup()
      const V = 'LC0CE4CB1T4000066'
      // a Gate-in record: the real defect in item, the old 'scratch' in type
      const car = unit(V, [dmg({ id: 'gi', area: 'Front Bumper', type: 'scratch', item: 'Dent', source: 'walkaround', station: 'Gate-in' })])
      useYard.setState({ units: { ...useYard.getState().units, [V]: car } } as any)
      for (const order of [['Scratch', 'Dent'], ['Dent', 'Scratch']]) {
        const rows = order.map((defect) => row(V, { date: '6 Dec 26', position: 'Front Bumper', defect, statusRepair: 'Waiting Repair' }))
        const w = onlyFile([car], rows)
        expect(w).toEqual([]) // both are namings of the wound the car has
        // even if handed over: not added
        const all = compareCoFile({ units: [unit(V, [])], fileDefects: rows, fileGoneVins: new Set(), trackRows: {}, includeGone: false }).onlyFile
        expect(await useYard.getState().addFileWounds(all.map((x) => ({ vin: V, records: x.records })))).toBe(0)
      }
      expect(written).toEqual([])
      expect(useYard.getState().units[V].damages.map((d) => d.id)).toEqual(['gi'])
    })

    it('กดซ้ำหลังเขียนไม่ครบ: แถวเก่าของแผลที่แถวล่าสุดปิดแล้วยังปิดตาม', async () => {
      const { useYard, written } = await setup()
      const V = 'LC0CE4CB1T4000077'
      const rows = [
        row(V, { date: '8 Sep 26', position: 'Tailgate', defect: 'Dent', statusRepair: 'Waiting Repair' }),
        row(V, { date: '20 Oct 26', position: 'Tailgate', defect: 'Dent', statusRepair: 'Repaired', repairDate: '21 Oct 26' }),
      ]
      const w = onlyFile([unit(V, [])], rows)
      const latest = w[0].records.find((r) => r.statusRepair === 'Repaired')!
      // the latest row landed in the first attempt, the older one did not
      useYard.setState({ units: { ...useYard.getState().units, [V]: unit(V, [{ ...latest }]) } } as any)
      expect(await useYard.getState().addFileWounds([{ vin: V, records: w[0].records }])).toBe(1)
      expect(written.map((x) => x.d.statusRepair)).toEqual(['Repaired'])
    })

    it('ขึ้นคลาวด์ไม่ได้ = ไม่เพิ่มอะไรในเครื่องด้วย', async () => {
      const { useYard } = await setup(true)
      const w = onlyFile([units[1]])
      await expect(useYard.getState().addFileWounds(w.map((x) => ({ vin: x.vin, records: x.records })))).rejects.toThrow()
      expect(useYard.getState().units[V2].damages).toHaveLength(3)
    })
  })
})
