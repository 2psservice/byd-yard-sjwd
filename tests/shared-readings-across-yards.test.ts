import { afterEach, describe, expect, it, vi } from 'vitest'

/**
 * รถย้ายยาร์ด A → B → C (08/12): งาน PDI / PM และ "ค่าที่วัดทุกอย่าง" ตามรถไปทุกยาร์ด
 *  - เดิมตามไปแค่วันที่ + % SOC + ลมยาง · เลขไมล์ / แบต 12V / รูปหน้าปัดของยาร์ดก่อนหน้าถูกซ่อน
 *    และแท็บ PM ไปแสดงค่าของ PDI ครั้งหลังที่ยาร์ดอื่นแทน
 */
const A = { id: 'A', name: '20 RAI', code: '20RAI', createdAt: 0 }
const B = { id: 'B', name: 'NYB2 Phase 2', code: 'NYB2', createdAt: 0 }
const C = { id: 'C', name: 'RAYONG #2(72Rai)', code: 'RY2', createdAt: 0 }
const V = 'LC0CE4CB9T4000123'

async function journey() {
  vi.resetModules(); localStorage.clear()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.doMock('../src/lib/supabase', () => ({ isConfigured: () => true, supabase: { channel: () => ({ on() { return this }, subscribe() { return this }, send: async () => 'ok' }), removeChannel() {} } }))
  vi.doMock('../src/lib/db', async (orig) => ({ ...(await orig<object>()), isConfigured: () => true, upsertVisits: async () => {}, insertVisitsIfAbsent: async (vs: any[]) => new Set(vs.map((v) => v.id)), upsertTrackingRows: async () => {}, bulkUpsert: async () => {}, deleteTrackingRows: async () => {}, fetchTrackingRows: async () => [], countTrackingRows: async () => 0 }))
  const { useTracking } = await import('../src/store/useTracking')
  const { useYard } = await import('../src/store/useYard')
  const { useVisits } = await import('../src/store/useVisits')
  const { stampStationDate } = await import('../src/store/useOps')
  const H = await import('../src/lib/carHistory')
  const { DASH_PHOTO_CELL } = await import('../src/lib/trackingColumns')
  const day = (s: string) => vi.setSystemTime(new Date(s))
  useYard.setState({ sites: [A, B, C], currentSite: 'A', currentUser: 'staffA' } as any)
  day('2026-09-01T03:00:00Z')
  useTracking.setState({ loaded: true, rows: { [V]: { vin: V, site: 'A', cells: { Vin: V, 'Car Status': 'In Yard', 'Location yard': A.name, 'Gate In (Rayong yard)': '01/09/2026' }, history: [], updatedAt: 1 } } } as any)
  const save = (type: 'PDI' | 'PM', vals: Record<string, string>) => {
    stampStationDate(V, type)
    for (const [k, v] of Object.entries(vals)) useTracking.getState().updateCell(V, k, v, 'scan')
  }
  day('2026-09-02T03:00:00Z'); save('PDI', { '% SOC': '80', Mileage: '12', 'Voltage of 12V': '13.20', 'Tire Pressure': '250 / 250 / 250 / 250', [DASH_PHOTO_CELL]: 'https://p/A-pdi.jpg' })
  day('2026-10-02T03:00:00Z'); save('PM', { '% SOC': '70', Mileage: '13', 'Voltage of 12V': '13.10', 'Tire Pressure': '248 / 248 / 248 / 248', [DASH_PHOTO_CELL]: 'https://p/A-pm1.jpg' })
  day('2026-10-10T03:00:00Z'); useTracking.getState().transferToYard(V, 'B', { queue: false })
  useYard.setState({ currentSite: 'B', currentUser: 'staffB' } as any)
  day('2026-10-11T03:00:00Z'); useTracking.getState().updateCell(V, 'Car Status', 'In Yard')
  day('2026-10-12T03:00:00Z'); save('PDI', { '% SOC': '65', Mileage: '20', 'Voltage of 12V': '13.00', 'Tire Pressure': '245 / 245 / 245 / 245', [DASH_PHOTO_CELL]: 'https://p/B-pdi2.jpg' })
  day('2026-11-01T03:00:00Z'); useTracking.getState().transferToYard(V, 'C', { queue: false })
  useYard.setState({ currentSite: 'C', currentUser: 'staffC' } as any)
  day('2026-11-02T03:00:00Z'); useTracking.getState().updateCell(V, 'Car Status', 'In Yard')
  const row = useTracking.getState().rows[V]
  const cols = useTracking.getState().columns
  const vals = (key: string, keys: readonly string[]) => H.stationReadingsHist(row, cols, key, keys).map((x) => x.value)
  return { row, vals, H, DASH: DASH_PHOTO_CELL, visits: Object.values(useVisits.getState().visits) as any[], useTracking }
}

describe('รถย้าย A → B → C', () => {
  afterEach(() => { vi.useRealTimers(); vi.resetModules(); vi.doUnmock('../src/lib/db'); vi.doUnmock('../src/lib/supabase') })

  it('ที่ยาร์ด C: วันที่ PDI / RE PDI / PM ครบตั้งแต่ยาร์ดแรก', async () => {
    const { row, H } = await journey()
    expect(H.filledDates(row.cells, H.PDI_DATE_KEYS as any).map((d: any) => d.k)).toEqual(['PDI', 'RE PDI  Date #1'])
    expect(H.filledDates(row.cells, H.PM_DATE_KEYS as any).map((d: any) => d.k)).toEqual(['PM1'])
  })

  it('แท็บ PDI ที่ยาร์ด C: ค่าของ PDI ทั้งสองครั้ง (ยาร์ด A และ B) รวมเลขไมล์ / 12V / รูปหน้าปัด', async () => {
    const { vals, H, DASH } = await journey()
    expect(vals('% SOC', H.PDI_DATE_KEYS)).toEqual(['80', '65'])
    expect(vals('Mileage', H.PDI_DATE_KEYS)).toEqual(['12', '20'])
    expect(vals('Voltage of 12V', H.PDI_DATE_KEYS)).toEqual(['13.20', '13.00'])
    expect(vals(DASH, H.PDI_DATE_KEYS)).toEqual(['https://p/A-pdi.jpg', 'https://p/B-pdi2.jpg'])
  })

  it('แท็บ PM ที่ยาร์ด C: ค่าของ PM1 เอง (13 km / 13.10 V) ไม่ใช่ค่าของ PDI ครั้งหลังที่ยาร์ด B', async () => {
    const { vals, H, DASH } = await journey()
    expect(vals('Mileage', H.PM_DATE_KEYS)).toEqual(['13'])
    expect(vals('Voltage of 12V', H.PM_DATE_KEYS)).toEqual(['13.10'])
    expect(vals(DASH, H.PM_DATE_KEYS)).toEqual(['https://p/A-pm1.jpg'])
  })

  it('แถวรอบของยาร์ดเดิมเก็บค่า ณ วันที่รถออก: A = 13 km · B = 20 km (ไม่ขยับตามยาร์ดถัดไป)', async () => {
    const { visits, DASH } = await journey()
    const a = visits.find((v) => v.site === 'A')!, b = visits.find((v) => v.site === 'B')!
    expect([a.cells['Mileage'], a.cells['Voltage of 12V'], a.cells[DASH]]).toEqual(['13', '13.10', 'https://p/A-pm1.jpg'])
    expect([b.cells['Mileage'], b.cells['Voltage of 12V'], b.cells[DASH]]).toEqual(['20', '13.00', 'https://p/B-pdi2.jpg'])
  })

  it('รอบที่ปิดก่อนการแก้ (ก้อนรอบไม่มีเลขไมล์): มุมมองของยาร์ดเดิมอ่านค่าจากประวัติ ณ วันที่รถออก', async () => {
    const { row } = await journey()
    const { departedViewFrom } = await import('../src/lib/siteScope')
    const { tripsOf, TRIPS_CELL, LATE_COPIED_KEYS } = await import('../src/lib/tripHistory')
    const old = tripsOf(row.cells).map((t) => { const cells = { ...t.cells }; for (const k of LATE_COPIED_KEYS) delete cells[k]; return { ...t, cells } })
    const legacy = { ...row, cells: { ...row.cells, [TRIPS_CELL]: JSON.stringify(old) } }
    const viewB = departedViewFrom(legacy, 'B', [A, B, C] as any)
    expect(viewB?.cells['Mileage']).toBe('20')
    expect(viewB?.cells['Voltage of 12V']).toBe('13.00')
  })
})
