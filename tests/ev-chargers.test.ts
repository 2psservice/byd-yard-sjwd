import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { evChargeId, pauseCharge, resumeCharge, type EvCharge } from '../src/lib/evCharging'
import {
  EV_CHARGERS_DEFAULT, chargerKey, chargerLimitOf, chargerUse, chargersFullText, onCharger, parseChargers,
} from '../src/lib/evChargers'

/** EV Charging: จำนวนหัวชาร์จของยาร์ด — อยู่บนหัวครบแล้วเริ่มคันใหม่ไม่ได้ (11/12) */

const at = (h: number, m = 0) => new Date(2026, 11, 11, h, m).getTime()
function ev(vin: string, before: number, after = 0, site = 'R1'): EvCharge {
  return {
    id: evChargeId(vin, before), site, vin, model: 'M6', color: 'BLACK', from: 'C0', remark: '',
    vinPhoto: 'v', beforePhoto: 'b', beforePct: 10, beforeAt: before, beforeBy: 'A',
    afterPhoto: after ? 'a' : '', afterPct: after ? 80 : null, afterAt: after, afterBy: after ? 'B' : '', updatedAt: after || before,
  }
}

describe('จำนวนหัวชาร์จ', () => {
  it('ยังไม่เคยตั้ง = 2 หัว · ตั้งรายยาร์ด · ค่าเพี้ยนใช้ค่าเริ่มต้น', () => {
    expect(EV_CHARGERS_DEFAULT).toBe(2)
    expect(chargerLimitOf(null, 'R1')).toBe(2)
    expect(chargerLimitOf({}, 'R1')).toBe(2)
    expect(chargerLimitOf({ R1: 8 }, 'R1')).toBe(8)
    expect(chargerLimitOf({ R1: 8 }, 'R2')).toBe(2) // another yard keeps its own number
    expect(chargerLimitOf({ '*': 5 }, null)).toBe(5)
    expect(chargerKey(null)).toBe('*')
    for (const bad of [0, -1, 1.5, 1000, 'x', null]) expect(chargerLimitOf({ R1: bad as never }, 'R1')).toBe(2)
  })

  it('ช่องที่แอดมินพิมพ์: 1–99 เท่านั้น', () => {
    expect(parseChargers('8')).toBe(8)
    expect(parseChargers(' 12 ')).toBe(12)
    expect(parseChargers(99)).toBe(99)
    for (const bad of ['', '0', '100', '2.5', '-1', 'สอง', undefined]) expect(parseChargers(bad)).toBeNull()
  })

  it('รถบนหัวชาร์จ = ยังไม่จบและไม่ได้หยุดพัก · ครบจำนวน = เต็ม', () => {
    const a = ev('V1', at(7, 27)), b = ev('V2', at(9, 7)), done = ev('V3', at(6), at(8))
    expect(onCharger(a)).toBe(true)
    expect(onCharger(done)).toBe(false)
    let u = chargerUse([b, done, a], 2)
    expect(u).toMatchObject({ used: 2, limit: 2, full: true })
    expect(u.cars.map((c) => c.vin)).toEqual(['V1', 'V2']) // started first, listed first
    expect(chargersFullText(u)).toBe('หัวชาร์จเต็ม 2/2 หัว — ชาร์จคันต่อไปไม่ได้ กรุณาบันทึกหลังชาร์จคันก่อนหน้า')
    // the admin sets 8 chargers: the same two cars leave six free
    expect(chargerUse([a, b, done], 8)).toMatchObject({ used: 2, full: false })
    // recording "after charge" for one frees its charger
    u = chargerUse([{ ...a, afterAt: at(12), afterPct: 90 }, b], 2)
    expect(u).toMatchObject({ used: 1, full: false })
  })

  it('หยุดพัก = ถอดสาย หัวว่าง · ชาร์จต่อ = กลับมาใช้หัว', () => {
    const a = ev('V1', at(7)), b = pauseCharge(ev('V2', at(8)), 'A', at(9))
    expect(onCharger(b)).toBe(false)
    expect(chargerUse([a, b], 2)).toMatchObject({ used: 1, full: false })
    const c = ev('V3', at(9, 30))
    expect(chargerUse([a, b, c], 2)).toMatchObject({ used: 2, full: true }) // V2 cannot resume now
    expect(chargerUse([a, resumeCharge(b, 'A', at(10)), c], 2)).toMatchObject({ used: 3, full: true })
  })

  it('เกินจำนวนอยู่ก่อนแล้ว (รอบค้างเก่า) ก็ยังเต็ม จนกว่าจะเหลือน้อยกว่าจำนวนหัว', () => {
    const stale = [ev('V1', at(1)), ev('V2', at(2)), ev('V3', at(3))]
    expect(chargerUse(stale, 2)).toMatchObject({ used: 3, full: true })
    expect(chargerUse(stale.slice(1), 2).full).toBe(true)
    expect(chargerUse(stale.slice(2), 2).full).toBe(false)
  })
})

describe('ค่าที่แอดมินตั้ง (app_config) — ทุกเครื่องเห็นตรงกัน', () => {
  let cloud: Record<string, unknown> | null
  let failSave = false, failRead = false
  const sent: string[] = []
  beforeEach(() => {
    cloud = null; failSave = false; failRead = false; sent.length = 0
    localStorage.clear()
    vi.resetModules()
    vi.doMock('../src/lib/db', () => ({
      fetchAppConfig: async () => (failRead ? null : cloud),
      readAppConfig: async () => (failRead ? { ok: false } : { ok: true, value: cloud }),
      saveAppConfig: async (_id: string, v: Record<string, unknown>) => { if (failSave) throw new Error('offline'); cloud = v },
    }))
    vi.doMock('../src/lib/syncBus', () => ({ onSync: () => {}, sendSync: (e: string, p?: object) => { sent.push(e + JSON.stringify(p ?? {})) } }))
  })
  afterEach(() => { vi.doUnmock('../src/lib/db'); vi.doUnmock('../src/lib/syncBus') })

  it('ตั้งของยาร์ดหนึ่ง ไม่ทับของยาร์ดอื่นที่อีกคนเพิ่งตั้ง · แจ้งเครื่องอื่น · เก็บสำเนาในเครื่อง', async () => {
    const { useEvChargers } = await import('../src/store/useEvChargers')
    cloud = { R2: 4 } // set by another admin a moment ago; this device has not loaded it
    await useEvChargers.getState().save('R1', 8)
    expect(cloud).toEqual({ R2: 4, R1: 8 })
    expect(useEvChargers.getState().map).toEqual({ R2: 4, R1: 8 })
    expect(sent).toEqual(['ev{"chargers":true}']) // its own signal: ordinary charge saves do not make phones re-read the number
    expect(JSON.parse(localStorage.getItem('sjwd.evChargers')!)).toEqual({ R2: 4, R1: 8 })
    // a fresh start of the app reads the cached copy before the cloud answers
    vi.resetModules()
    const again = await import('../src/store/useEvChargers')
    expect(chargerLimitOf(again.useEvChargers.getState().map, 'R1')).toBe(8)
  })

  it('บันทึกไม่ขึ้น = ค่าในเครื่องไม่เปลี่ยน · ค่าใช้ไม่ได้ถูกปฏิเสธ · คลาวด์ไม่ตอบ = ใช้ค่าที่มี', async () => {
    const { useEvChargers } = await import('../src/store/useEvChargers')
    cloud = { R1: 3 }
    await useEvChargers.getState().load()
    expect(chargerLimitOf(useEvChargers.getState().map, 'R1')).toBe(3)
    failSave = true
    await expect(useEvChargers.getState().save('R1', 9)).rejects.toThrow()
    expect(chargerLimitOf(useEvChargers.getState().map, 'R1')).toBe(3)
    await expect(useEvChargers.getState().save('R1', 0)).rejects.toThrow()
    cloud = null
    await useEvChargers.getState().load()
    expect(chargerLimitOf(useEvChargers.getState().map, 'R1')).toBe(3)
  })

  it('อ่านค่าปัจจุบันจากคลาวด์ไม่ได้ = ไม่บันทึก (ไม่เอาสำเนาในเครื่องไปทับจำนวนหัวของยาร์ดอื่น)', async () => {
    const { useEvChargers } = await import('../src/store/useEvChargers')
    cloud = { A: 6, B: 4 } // this device has never loaded it
    failRead = true
    await expect(useEvChargers.getState().save('C', 3)).rejects.toThrow()
    expect(cloud).toEqual({ A: 6, B: 4 })
    failRead = false
    await useEvChargers.getState().save('C', 3)
    expect(cloud).toEqual({ A: 6, B: 4, C: 3 })
  })

  it('ค่านี้แทบไม่เปลี่ยน: ดึงซ้ำภายในช่วงที่กำหนดถูกข้าม', async () => {
    let reads = 0
    vi.doMock('../src/lib/db', () => ({ fetchAppConfig: async () => { reads++; return { R1: 5 } }, readAppConfig: async () => ({ ok: true, value: null }), saveAppConfig: async () => {} }))
    const { useEvChargers } = await import('../src/store/useEvChargers')
    await useEvChargers.getState().load(15 * 60_000)
    await useEvChargers.getState().load(15 * 60_000)
    await useEvChargers.getState().load(60_000)
    expect(reads).toBe(1)
    await useEvChargers.getState().load() // asked outright (the admin changed it)
    expect(reads).toBe(2)
  })
})

describe('รอบชาร์จที่เครื่องนี้ยังเห็นว่าชาร์จอยู่ แต่จบไปแล้วที่เครื่องอื่น', () => {
  const DAY = 86_400_000
  let rows: EvCharge[]          // the cloud's ev_charges table
  let upserts: EvCharge[]
  let failUpsert = false, failByIds = false
  const NOW = new Date(2026, 11, 11, 10, 0).getTime()
  const since = NOW - DAY
  beforeEach(() => {
    rows = []; upserts = []; failUpsert = false; failByIds = false
    localStorage.clear()
    vi.resetModules()
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW)
    vi.doMock('../src/lib/db', () => ({
      isConfigured: () => true, evPausesReady: () => true,
      // the real query: rounds started since `sinceMs`, plus every round still open
      fetchEvCharges: async (site: string | null, sinceMs: number) => rows.filter((r) => (!site || r.site === site) && (r.beforeAt >= sinceMs || !r.afterAt)).map((r) => ({ ...r })),
      fetchEvChargesByIds: async (ids: string[]) => (failByIds ? null : rows.filter((r) => ids.includes(r.id)).map((r) => ({ ...r }))),
      upsertEvCharge: async (c: EvCharge) => { if (failUpsert) return 'fail'; upserts.push(c); rows = [...rows.filter((r) => r.id !== c.id), { ...c }]; return 'ok' },
    }))
    vi.doMock('../src/lib/syncBus', () => ({ onSync: () => {}, sendSync: () => {} }))
  })
  afterEach(() => { vi.useRealTimers(); vi.doUnmock('../src/lib/db'); vi.doUnmock('../src/lib/syncBus') })
  const settle = () => new Promise((r) => setTimeout(r, 0))

  it('รอบเก่า (เริ่มก่อนเมื่อวาน) ที่อีกเครื่อง / QR บันทึกจบแล้ว: ไม่ค้างนับเป็นใช้หัวชาร์จ', async () => {
    const { useEvCharging } = await import('../src/store/useEvCharging')
    const x = ev('X1', NOW - 2.5 * DAY), y = ev('Y1', NOW - 3_600_000)
    rows = [x, y]
    await useEvCharging.getState().load('R1', since)
    const list = () => Object.values(useEvCharging.getState().charges)
    expect(chargerUse(list(), 2)).toMatchObject({ used: 2, full: true })
    // finished with the charger's QR sticker: the row leaves BOTH of the station's queries
    vi.setSystemTime(NOW + 60_000)
    rows = [{ ...x, afterAt: NOW + 30_000, afterPct: 85, afterBy: 'QR', updatedAt: NOW + 30_000 }, y]
    await useEvCharging.getState().load('R1', since)
    expect(useEvCharging.getState().charges[x.id]).toMatchObject({ afterAt: NOW + 30_000, afterPct: 85 })
    expect(chargerUse(list(), 2)).toMatchObject({ used: 1, full: false })
    expect(upserts).toEqual([])
  })

  it('รอบที่ถูกลบจากคลาวด์หายจากเครื่อง · ถามคลาวด์ไม่ได้ = ไม่ทิ้งอะไร · รอบที่เพิ่งเริ่มและยังไม่ขึ้นคลาวด์ยังอยู่', async () => {
    const { useEvCharging } = await import('../src/store/useEvCharging')
    const x = ev('X1', NOW - 2.5 * DAY)
    rows = [x]
    await useEvCharging.getState().load('R1', since)
    vi.setSystemTime(NOW + 60_000)
    rows = []
    failByIds = true
    await useEvCharging.getState().load('R1', since)
    expect(useEvCharging.getState().charges[x.id]).toBeTruthy() // no answer about it: kept
    failByIds = false
    await useEvCharging.getState().load('R1', since)
    expect(useEvCharging.getState().charges[x.id]).toBeUndefined()
    // a start saved here while the cloud is unreachable stays, and goes up on the next load
    failUpsert = true
    const z = ev('Z1', NOW + 60_000)
    expect(await useEvCharging.getState().save(z)).toBe(false)
    vi.setSystemTime(NOW + 120_000)
    failUpsert = false
    await useEvCharging.getState().load('R1', since); await settle()
    expect(useEvCharging.getState().charges[z.id]).toBeTruthy()
    expect(upserts.map((c) => c.id)).toEqual([z.id])
    expect(useEvCharging.getState().pending).toEqual({})
  })

  it('งานค้างส่งที่เก่ากว่าของคลาวด์ถูกทิ้ง ไม่ส่งไปทับการบันทึกหลังชาร์จของเครื่องอื่น', async () => {
    const { useEvCharging } = await import('../src/store/useEvCharging')
    const base = pauseCharge(ev('X1', NOW - 3 * 3_600_000), 'A', NOW - 2 * 3_600_000)
    rows = [base]
    await useEvCharging.getState().load('R1', since)
    // this phone resumes with no signal: saved here, queued
    failUpsert = true
    const resumed = resumeCharge(base, 'A', NOW)
    expect(await useEvCharging.getState().save(resumed)).toBe(false)
    expect(Object.keys(useEvCharging.getState().pending)).toEqual([base.id])
    // five minutes later the car is finished from another device
    const finished = { ...resumed, afterAt: NOW + 300_000, afterPct: 92, afterPhoto: 'a', afterBy: 'B', updatedAt: NOW + 300_000 }
    rows = [finished]
    vi.setSystemTime(NOW + 600_000)
    failUpsert = false
    await useEvCharging.getState().load('R1', since); await settle()
    expect(upserts).toEqual([]) // the old copy was NOT sent again
    expect(rows[0]).toMatchObject({ afterAt: NOW + 300_000, afterPct: 92 })
    expect(useEvCharging.getState().charges[base.id]).toMatchObject({ afterAt: NOW + 300_000 })
    expect(useEvCharging.getState().pending).toEqual({})
    expect(onCharger(useEvCharging.getState().charges[base.id])).toBe(false)
  })

  it('การบันทึกหลังชาร์จที่ค้างส่ง ไม่ถูกทิ้งเพราะอีกเครื่องกดหยุดพัก / แอดมินแก้เวลา ทีหลัง (รอบในคลาวด์ยังไม่จบ)', async () => {
    const { useEvCharging } = await import('../src/store/useEvCharging')
    const base = ev('X1', NOW - 3 * 3_600_000)
    rows = [base]
    await useEvCharging.getState().load('R1', since)
    // after-charge recorded here with no signal
    failUpsert = true
    const done = { ...base, afterAt: NOW, afterPct: 80, afterPhoto: 'after.jpg', afterBy: 'A', updatedAt: NOW }
    expect(await useEvCharging.getState().save(done)).toBe(false)
    // five minutes later another phone, which still sees the car charging, pauses it — and the admin moves the start time
    rows = [{ ...pauseCharge(base, 'B', NOW + 300_000), beforeAt: base.beforeAt - 600_000, updatedAt: NOW + 300_000 }]
    vi.setSystemTime(NOW + 600_000)
    failUpsert = false
    await useEvCharging.getState().load('R1', since); await settle()
    expect(upserts).toHaveLength(1)
    expect(rows[0]).toMatchObject({ afterAt: NOW, afterPct: 80, afterPhoto: 'after.jpg', afterBy: 'A', beforeAt: base.beforeAt - 600_000 })
    expect(rows[0].updatedAt).toBeGreaterThan(NOW + 300_000) // wins on every device
    expect(useEvCharging.getState().charges[base.id]).toMatchObject({ afterAt: NOW, afterPhoto: 'after.jpg' })
    expect(useEvCharging.getState().pending).toEqual({})
  })

  it('งานค้างส่งที่ใหม่กว่าของคลาวด์ยังถูกส่งตามเดิม', async () => {
    const { useEvCharging } = await import('../src/store/useEvCharging')
    const base = ev('X1', NOW - 3_600_000)
    rows = [base]
    await useEvCharging.getState().load('R1', since)
    failUpsert = true
    const done = { ...base, afterAt: NOW, afterPct: 80, afterPhoto: 'a', afterBy: 'A', updatedAt: NOW }
    await useEvCharging.getState().save(done)
    vi.setSystemTime(NOW + 60_000)
    failUpsert = false
    await useEvCharging.getState().load('R1', since); await settle()
    expect(upserts.map((c) => c.afterAt)).toEqual([NOW])
    expect(rows[0].afterAt).toBe(NOW)
  })
})
