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
  let failSave = false
  const sent: string[] = []
  beforeEach(() => {
    cloud = null; failSave = false; sent.length = 0
    localStorage.clear()
    vi.resetModules()
    vi.doMock('../src/lib/db', () => ({
      fetchAppConfig: async () => cloud,
      saveAppConfig: async (_id: string, v: Record<string, unknown>) => { if (failSave) throw new Error('offline'); cloud = v },
    }))
    vi.doMock('../src/lib/syncBus', () => ({ onSync: () => {}, sendSync: (e: string) => { sent.push(e) } }))
  })
  afterEach(() => { vi.doUnmock('../src/lib/db'); vi.doUnmock('../src/lib/syncBus') })

  it('ตั้งของยาร์ดหนึ่ง ไม่ทับของยาร์ดอื่นที่อีกคนเพิ่งตั้ง · แจ้งเครื่องอื่น · เก็บสำเนาในเครื่อง', async () => {
    const { useEvChargers } = await import('../src/store/useEvChargers')
    cloud = { R2: 4 } // set by another admin a moment ago; this device has not loaded it
    await useEvChargers.getState().save('R1', 8)
    expect(cloud).toEqual({ R2: 4, R1: 8 })
    expect(useEvChargers.getState().map).toEqual({ R2: 4, R1: 8 })
    expect(sent).toEqual(['ev'])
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
})
