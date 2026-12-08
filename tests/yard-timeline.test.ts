import { afterEach, describe, expect, it, vi } from 'vitest'

/**
 * Work tab: Gate In / PDI / PM / Gate Out ของทุกยาร์ดที่รถเคยอยู่ (08/12)
 * ตัวอย่างของแอดมิน: 60 RAI (PDI จากไฟล์ · PM1) → NYB (PM2) → RAYONG #2 (PM3)
 */
const A = { id: 'A', name: '60 RAI', code: '60RAI', createdAt: 0 }
const B = { id: 'B', name: 'NYB2 Phase 2', code: 'NYB2', createdAt: 0 }
const C = { id: 'C', name: 'RAYONG #2(72Rai)', code: 'RY2', createdAt: 0 }
const V = 'LC0CH6CB8T0000938'

async function journey() {
  vi.resetModules(); localStorage.clear()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.doMock('../src/lib/supabase', () => ({ isConfigured: () => true, supabase: { channel: () => ({ on() { return this }, subscribe() { return this }, send: async () => 'ok' }), removeChannel() {} } }))
  vi.doMock('../src/lib/db', async (orig) => ({ ...(await orig<object>()), isConfigured: () => true, upsertVisits: async () => {}, insertVisitsIfAbsent: async (vs: any[]) => new Set(vs.map((v) => v.id)), upsertTrackingRows: async () => {}, bulkUpsert: async () => {}, deleteTrackingRows: async () => {}, fetchTrackingRows: async () => [], countTrackingRows: async () => 0 }))
  const { useTracking } = await import('../src/store/useTracking')
  const { useYard } = await import('../src/store/useYard')
  const { stampStationDate } = await import('../src/store/useOps')
  const { fmtGateOutStamp } = await import('../src/lib/carStatus')
  const day = (s: string) => vi.setSystemTime(new Date(s))
  const tr = () => useTracking.getState()
  const at = (site: string, by: string) => useYard.setState({ currentSite: site, currentUser: by } as any)
  const gateOutTo = (dest: string) => { const now = Date.now(); tr().transferToYard(V, dest, { queue: false, gateOut: { at: now, stampText: fmtGateOutStamp(now) } }) }
  useYard.setState({ sites: [A, B, C] } as any); at('A', 'เสกสรร')
  day('2026-12-01T02:00:00Z')
  // PDI 4-Sep-26 มาจากไฟล์ (ไม่มีบรรทัดประวัติ) · Gate in 60 RAI 01/12
  useTracking.setState({ loaded: true, rows: { [V]: { vin: V, site: 'A', cells: { Vin: V, 'Car Status': 'In Yard', 'Location yard': A.name, 'Gate In (Rayong yard)': '01/12/2026', 'Gate In Inspector': 'เสกสรร', PDI: '4-Sep-26' }, history: [], updatedAt: 1 } } } as any)
  day('2026-12-01T06:00:00Z'); stampStationDate(V, 'PM'); tr().updateCell(V, '% SOC', '60', 'scan')
  day('2026-12-02T03:00:00Z'); gateOutTo('B')
  at('B', 'พัชรี')
  day('2026-12-05T02:00:00Z'); tr().updateCell(V, 'Car Status', 'In Yard'); tr().updateCell(V, 'Gate In (Rayong yard)', '05/12/2026'); tr().updateCell(V, 'Gate In Inspector', 'พัชรี')
  day('2026-12-05T06:00:00Z'); stampStationDate(V, 'PM'); tr().updateCell(V, '% SOC', '55', 'scan')
  day('2026-12-06T03:00:00Z'); gateOutTo('C')
  at('C', 'วิไลภรณ์')
  day('2026-12-08T02:00:00Z'); tr().updateCell(V, 'Car Status', 'In Yard'); tr().updateCell(V, 'Gate In (Rayong yard)', '08/12/2026'); tr().updateCell(V, 'Gate In Inspector', 'วิไลภรณ์')
  day('2026-12-08T03:00:00Z'); stampStationDate(V, 'PM'); tr().updateCell(V, '% SOC', '50', 'scan')
  if (process.env.DUMP_ROW) (await import('fs')).writeFileSync(process.env.DUMP_ROW, JSON.stringify(tr().rows[V]))
  return { row: tr().rows[V], cols: tr().columns }
}

describe('Work tab แยกยาร์ด', () => {
  afterEach(() => { vi.useRealTimers(); vi.resetModules(); vi.doUnmock('../src/lib/db'); vi.doUnmock('../src/lib/supabase') })

  it('Gate In / Gate Out ของทุกยาร์ด เรียงตามเวลา', async () => {
    const { row } = await journey()
    const Y = await import('../src/lib/yardTimeline')
    expect(Y.gateInByYard(row)).toEqual([
      { yard: '60 RAI', date: '01/12/2026', by: 'เสกสรร' },
      { yard: 'NYB2 Phase 2', date: '05/12/2026', by: 'พัชรี' },
      { yard: 'RAYONG #2(72Rai)', date: '08/12/2026', by: 'วิไลภรณ์' },
    ])
    expect(Y.gateOutByYard(row).map((s) => `${s.yard} ${s.date.slice(0, 10)} ${s.by}`)).toEqual(['60 RAI 02/12/2026 เสกสรร', 'NYB2 Phase 2 06/12/2026 พัชรี'])
  })

  it('PDI จากไฟล์ → ยาร์ดแรก · PM1 / PM2 / PM3 แต่ละยาร์ด พร้อมชื่อคนบันทึก', async () => {
    const { row, cols } = await journey()
    const Y = await import('../src/lib/yardTimeline')
    const H = await import('../src/lib/carHistory')
    expect(Y.stationByYard(row, H.PDI_DATE_KEYS, cols)).toEqual([{ label: 'PDI', yard: '60 RAI', date: '4-Sep-26', by: undefined }])
    expect(Y.stationByYard(row, H.PM_DATE_KEYS, cols)).toEqual([
      { label: 'PM1', yard: '60 RAI', date: '01/12/2026', by: 'เสกสรร' },
      { label: 'PM2', yard: 'NYB2 Phase 2', date: '05/12/2026', by: 'พัชรี' },
      { label: 'PM3', yard: 'RAYONG #2(72Rai)', date: '08/12/2026', by: 'วิไลภรณ์' },
    ])
  })

  it('แถว Work มีรายการแยกยาร์ดใต้ GAI / PDI / PM / GOT · บันทึกซ้ำวันเดิมไม่ย้ายยาร์ดของช่อง', async () => {
    const { row, cols } = await journey()
    const H = await import('../src/lib/carHistory')
    const { rows } = H.buildWorkRows(row, undefined, cols)
    const of = (code: string) => rows.find((w) => w.code === code)!.yards
    expect(of('GAI')).toHaveLength(3)
    expect(of('PM')!.map((s) => s.label)).toEqual(['PM1', 'PM2', 'PM3'])
    expect(of('GOT')).toHaveLength(2)
    expect(of('SOC')).toBeUndefined()
    // ยาร์ดนี้ยังไม่ Gate out → แถวหลักไม่มีชื่อคน (เดิมขึ้นชื่อคนยิงออกของยาร์ดก่อนหน้า)
    expect(rows.find((w) => w.code === 'GOT')!.user).toBeUndefined()
    // PM1 ถูกบันทึกซ้ำ (from === to) ทีหลังที่ยาร์ดอื่น → ยังเป็นของ 60 RAI
    const again = { ...row, history: [...(row.history ?? []), { at: Date.now(), by: 'x', field: 'PM1', from: '01/12/2026', to: '01/12/2026' }] }
    const Y = await import('../src/lib/yardTimeline')
    expect(Y.stationByYard(again, H.PM_DATE_KEYS, cols)[0].yard).toBe('60 RAI')
  })

  it('รถที่อยู่ยาร์ดเดียว PDI ครั้งเดียว → ไม่มีรายการย่อย (เหมือนเดิม) · PM 2 ครั้ง → มีรายการ', async () => {
    const H = await import('../src/lib/carHistory')
    const { defaultColumns } = await import('../src/lib/trackingColumns')
    const one = { vin: 'X', updatedAt: 1, history: [], cells: { Vin: 'X', 'Location yard': '60 RAI', 'Gate In (Rayong yard)': '01/12/2026', PDI: '4-Sep-26', PM1: '01/11/2026', PM2: '01/12/2026' } } as any
    const { rows } = H.buildWorkRows(one, undefined, defaultColumns())
    expect(rows.find((w) => w.code === 'GAI')!.yards).toBeUndefined()
    expect(rows.find((w) => w.code === 'PDI')!.yards).toBeUndefined()
    expect(rows.find((w) => w.code === 'PM')!.yards!.map((s) => `${s.label} ${s.yard}`)).toEqual(['PM1 60 RAI', 'PM2 60 RAI'])
  })
})
