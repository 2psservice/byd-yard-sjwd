import { afterEach, describe, expect, it, vi } from 'vitest'
import { pairFileRows } from '../src/lib/coDefectMerge'
import type { Damage } from '../src/types'

/**
 * A file-origin defect whose Status Repair the Co-Inspection file later changes (Waiting Repair → Accept).
 * The row's id hashes every column, so it comes back under a new id. It used to be matched by id only:
 * the old record (the photos a mechanic attached, its status history) was deleted from the cloud and the
 * new row inserted bare. It must now continue the old record, in place, under the old id.
 */

const VIN = 'TESTVIN0000000001' // made up
const SITE = 'site-test'

const row = (over: Record<string, unknown> = {}) => ({
  vin: VIN, source: 'yard', model: 'TEST MODEL', categoryNG: 'NG', categoryRepair: 'Re Dent', incharge: 'SJWD',
  date: '24/10/2026', position: 'Front Door LH', defect: 'Dent', statusRepair: 'Waiting Repair', repairDate: '', ...over,
})
const accepted = (over: Record<string, unknown> = {}) => row({ statusRepair: 'Accept', repairDate: '02/11/2026', ...over })

const PHOTOS = ['https://example.invalid/p1.jpg', 'https://example.invalid/p2.jpg']
const MECH_EVENT = { status: 'Waiting Repair', from: 'Waiting Repair', at: 1_790_000_000_000, by: 'ช่างทดสอบ' }

describe('importDefects: the file changes a file-origin defect\'s status', () => {
  afterEach(() => { vi.resetModules(); vi.doUnmock('../src/lib/db') })

  const setup = async () => {
    vi.resetModules(); localStorage.clear()
    const cloud = { deleted: [] as string[], upserted: [] as { vin: string; d: Damage }[] }
    vi.doMock('../src/lib/db', async (orig) => ({
      ...(await orig<object>()), isConfigured: () => true,
      fetchUnitsByVins: async () => [],
      deleteDamages: async (ids: string[]) => { cloud.deleted.push(...ids) },
      upsertUnitsKeepPlacement: async () => {},
      upsertDamages: async (ds: { vin: string; d: Damage }[]) => { cloud.upserted.push(...ds) },
      patchDamage: async () => {},
    }))
    const { useYard } = await import('../src/store/useYard')
    useYard.setState({
      currentSite: SITE, sites: [{ id: SITE, name: 'TEST', code: 'TEST', createdAt: 0 }] as any,
      units: { [VIN]: { vin: VIN, model: 'm', modelName: 'TEST MODEL', color: 'WHITE', trailer: 0, status: 'PARKED',
        block: 'G', row: 4, slot: 7, site: SITE, damages: [], importedAt: 1 } as any },
    })
    const imp = async (rows: Record<string, unknown>[]) => {
      cloud.deleted.length = 0; cloud.upserted.length = 0
      await useYard.getState().importDefects(rows as any, {})
      return useYard.getState().units[VIN]
    }
    /** a mechanic attaches photos + a remark and leaves a trail on the file-origin defects */
    const addEvidence = () => {
      const u = useYard.getState().units[VIN]
      useYard.setState({ units: { [VIN]: { ...u, damages: u.damages.map((d, i) => ({
        ...d, photo: PHOTOS[0], photos: PHOTOS, remark: `remark ${i}`, repairHistory: [MECH_EVENT],
      })) } } })
    }
    /** this device's copy lost the photo bodies (cache / queue strip them); the cloud still has them */
    const stripLocalPhotos = () => {
      const u = useYard.getState().units[VIN]
      useYard.setState({ units: { [VIN]: { ...u, damages: u.damages.map(({ photo, photos, ...d }) => (void photo, void photos, d)) } } })
    }
    return { useYard, cloud, imp, addEvidence, stripLocalPhotos }
  }

  it('keeps photos, remark and history, under the OLD id (nothing deleted from the cloud)', async () => {
    const { cloud, imp, addEvidence } = await setup()
    const first = await imp([row()])
    expect(first.damages).toHaveLength(1)
    const oldId = first.damages[0].id
    addEvidence()

    const after = await imp([accepted()])
    expect(after.damages).toHaveLength(1)
    const d = after.damages[0]
    expect(d.id).toBe(oldId)
    expect(d).toMatchObject({ statusRepair: 'Accept', photo: PHOTOS[0], photos: PHOTOS, remark: 'remark 0' })
    expect(d.repairDate).toBe(new Date(2026, 10, 2).getTime())
    expect(d.repairHistory).toHaveLength(2)
    expect(d.repairHistory![0]).toEqual(MECH_EVENT)
    expect(d.repairHistory![1]).toMatchObject({ status: 'Accept', from: 'Waiting Repair', by: 'Co-Inspection Import' })
    expect(cloud.deleted).toEqual([])
    expect(cloud.upserted.map((x) => x.d.id)).toEqual([oldId])
    // the car never moves
    expect(after).toMatchObject({ block: 'G', row: 4, slot: 7, status: 'PARKED' })
  })

  it('a body-stripped local copy: the row is updated in place, so the cloud\'s photos are not deleted', async () => {
    const { cloud, imp, addEvidence, stripLocalPhotos } = await setup()
    const oldId = (await imp([row()])).damages[0].id
    addEvidence(); stripLocalPhotos()
    const d = (await imp([accepted()])).damages[0]
    expect(d.id).toBe(oldId)
    expect(d.statusRepair).toBe('Accept')
    expect(cloud.deleted).toEqual([])
    // no photo in hand → upsertDamages sends no photo columns for this id → the cloud keeps them
    expect(cloud.upserted).toHaveLength(1)
    expect(cloud.upserted[0].d.id).toBe(oldId)
    expect(cloud.upserted[0].d.photos).toBeUndefined()
  })

  it('a repeat import of the same file changes nothing', async () => {
    const { useYard, cloud, imp, addEvidence } = await setup()
    await imp([row(), row({ position: 'Hood', defect: 'Scratch' })])
    addEvidence()
    await imp([accepted(), row({ position: 'Hood', defect: 'Scratch' })])
    const before = structuredClone(useYard.getState().units[VIN].damages)
    const again = await imp([accepted(), row({ position: 'Hood', defect: 'Scratch' })])
    expect(again.damages).toEqual(before)
    expect(cloud.deleted).toEqual([])
    expect(cloud.upserted.map((x) => x.d)).toEqual(before)
  })

  it('byte-identical rows (~k) each keep their own record when both change', async () => {
    const { cloud, imp, addEvidence } = await setup()
    const ids = (await imp([row(), row()])).damages.map((d) => d.id)
    expect(ids).toHaveLength(2)
    expect(ids[1]).toBe(`${ids[0]}~1`)
    addEvidence()

    const after = await imp([accepted(), accepted()])
    expect(after.damages.map((d) => d.id)).toEqual(ids)
    expect(after.damages.map((d) => d.remark)).toEqual(['remark 0', 'remark 1'])
    for (const d of after.damages) expect(d).toMatchObject({ statusRepair: 'Accept', photos: PHOTOS, repairHistory: [MECH_EVENT, { status: 'Accept' }] })
    expect(cloud.deleted).toEqual([])

    // only one of them changes: the unchanged one keeps its id, the other continues the remaining record
    const { imp: imp2, addEvidence: ev2 } = await setup()
    const ids2 = (await imp2([row(), row()])).damages.map((d) => d.id)
    ev2()
    const mixed = await imp2([row(), accepted()])
    expect(mixed.damages.map((d) => d.id).sort()).toEqual([...ids2].sort())
    for (const d of mixed.damages) expect(d.photos).toEqual(PHOTOS)
  })

  it('a row gone from the file is still removed; a new wound is still added', async () => {
    const { cloud, imp, addEvidence } = await setup()
    const oldId = (await imp([row()])).damages[0].id
    addEvidence()
    const after = await imp([accepted({ position: 'Hood', defect: 'Scratch' })])
    expect(after.damages).toHaveLength(1)
    expect(after.damages[0].id).not.toBe(oldId)
    expect(after.damages[0].photos).toBeUndefined()
    expect(cloud.deleted).toEqual([oldId])
  })

  it('a different found date is a different wound', async () => {
    const { cloud, imp, addEvidence } = await setup()
    const oldId = (await imp([row()])).damages[0].id
    addEvidence()
    const after = await imp([accepted({ date: '05/11/2026' })])
    expect(after.damages[0].id).not.toBe(oldId)
    expect(cloud.deleted).toEqual([oldId])
  })

  it('a row with no Date matches on the rest and keeps its found time; repeat import is a no-op', async () => {
    const { useYard, cloud, imp, addEvidence } = await setup()
    const first = (await imp([row({ date: '' })])).damages[0]
    addEvidence()
    const d = (await imp([accepted({ date: '' })])).damages[0]
    expect(d).toMatchObject({ id: first.id, at: first.at, statusRepair: 'Accept', photos: PHOTOS })
    expect(cloud.deleted).toEqual([])
    const before = structuredClone(useYard.getState().units[VIN].damages)
    expect((await imp([accepted({ date: '' })])).damages).toEqual(before)
  })
})

describe('pairFileRows', () => {
  const D = (over: Partial<Damage>): Damage => ({
    id: 'x', area: 'Hood', type: 'Dent', item: 'Dent', severity: 'minor', at: new Date(2026, 9, 24).getTime(),
    by: 'Defect-Yard', source: 'yardDefect', ...over,
  })

  it('exact ids first, then the same wound in order; each old record once', () => {
    const old = [D({ id: 'a' }), D({ id: 'b' }), D({ id: 'c', area: 'Roof' })]
    const rows = [D({ id: 'n1' }), D({ id: 'b' }), D({ id: 'n2' }), D({ id: 'n3' })]
    const { prev, leftover } = pairFileRows(rows, old)
    expect(prev.get('b')!.id).toBe('b')
    expect(prev.get('n1')!.id).toBe('a')
    expect(prev.has('n2')).toBe(false) // a and b are both taken
    expect(prev.has('n3')).toBe(false)
    expect(leftover.map((d) => d.id)).toEqual(['c'])
  })

  it('source, position and defect text must match (case / spacing ignored)', () => {
    const old = [D({ id: 'a', area: 'Front  door LH', item: 'DENT' })]
    expect(pairFileRows([D({ id: 'n', area: 'front door lh', item: 'dent' })], old).prev.get('n')?.id).toBe('a')
    expect(pairFileRows([D({ id: 'n', source: 'factoryDefect' })], [D({ id: 'a' })]).prev.size).toBe(0)
    expect(pairFileRows([D({ id: 'n', item: 'Scratch', type: 'Scratch' })], [D({ id: 'a' })]).prev.size).toBe(0)
  })
})
