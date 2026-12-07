import { describe, expect, it } from 'vitest'
import { evQrKey, evQrKeyOk, evQrLink, finishByQr, qrPct, qrSheetCells, validHead, QR_KEY_LEN } from '../src/lib/evQr'
import type { EvCharge } from '../src/lib/evCharging'

const T0 = Date.UTC(2026, 11, 7, 2, 0) // 09:00 Bangkok
const charge = (over: Partial<EvCharge> = {}): EvCharge => ({
  id: 'LC0CE4CB9T0194444#x', site: 'nyb2', vin: 'LC0CE4CB9T0194444', model: 'M6', color: 'WHITE', from: '', remark: '',
  vinPhoto: '', beforePhoto: '/api/photos/a.jpg', beforePct: 65, beforeAt: T0, beforeBy: 'somchai',
  afterPhoto: '', afterPct: null, afterAt: 0, afterBy: '', updatedAt: T0, ...over,
})

describe('QR หัวชาร์จ — กุญแจในลิงก์', () => {
  it('กุญแจคงที่ต่อยาร์ด+หัว · ต่างยาร์ด/ต่างหัว/ต่างรหัสลับ = ใช้ไม่ได้', async () => {
    const k = await evQrKey('secret-1', 'nyb2', 1)
    expect(k).toHaveLength(QR_KEY_LEN)
    expect(await evQrKey('secret-1', 'nyb2', 1)).toBe(k)
    expect(await evQrKeyOk('secret-1', 'nyb2', 1, k)).toBe(true)
    expect(await evQrKeyOk('secret-1', 'nyb2', 2, k)).toBe(false)
    expect(await evQrKeyOk('secret-1', 'rayong', 1, k)).toBe(false)
    expect(await evQrKeyOk('secret-2', 'nyb2', 1, k)).toBe(false)
    expect(await evQrKeyOk('', 'nyb2', 1, k)).toBe(false)
    expect(await evQrKeyOk('secret-1', 'nyb2', 1, k.slice(0, -1) + (k.endsWith('A') ? 'B' : 'A'))).toBe(false)
    expect(await evQrKeyOk('secret-1', 'nyb2', 1, '')).toBe(false)
  })
  it('ลิงก์ใน QR', async () => {
    expect(evQrLink('https://app.example/', 'nyb2', 1, 'abc')).toBe('https://app.example/ev-qr?s=nyb2&h=1&k=abc')
  })
  it('หัวชาร์จ 1–10 · % 0–100 จำนวนเต็ม', () => {
    expect(validHead('1')).toBe(1); expect(validHead(0)).toBeNull(); expect(validHead(11)).toBeNull(); expect(validHead('x')).toBeNull()
    expect(qrPct('80')).toBe(80); expect(qrPct(100)).toBe(100); expect(qrPct('101')).toBeNull(); expect(qrPct('8.5')).toBeNull(); expect(qrPct('')).toBeNull()
  })
})

describe('บันทึกหลังชาร์จจาก QR', () => {
  it('จบรอบ: รูป + % + เวลา + "QR หัวชาร์จ 1"', () => {
    const at = T0 + 3.5 * 3600_000
    const c = finishByQr(charge(), 90, '/api/photos/b.jpg', 1, at)
    expect(c).toMatchObject({ afterPct: 90, afterPhoto: '/api/photos/b.jpg', afterAt: at, afterBy: 'QR หัวชาร์จ 1', updatedAt: at })
  })
  it('จบระหว่างหยุดพัก: ปิดช่วงพักที่เวลาเดียวกัน', () => {
    const at = T0 + 4 * 3600_000
    const c = finishByQr(charge({ pauses: [{ at: T0 + 3600_000, by: 'somchai' }] }), 80, 'p', 2, at)
    expect(c.pauses).toEqual([{ at: T0 + 3600_000, by: 'somchai', until: at, untilBy: 'QR หัวชาร์จ 2' }])
  })
  it('ช่องในชีต: สรุป EV ตามเวลาไทย + % SOC หลังชาร์จ (ให้หน้า Units/การเตือนเห็นค่าที่ชาร์จแล้ว)', () => {
    const c = finishByQr(charge(), 90, 'p', 1, T0 + (3 * 60 + 37) * 60_000)
    const cells = qrSheetCells(c, 7 * 3600_000)
    expect(cells['% SOC']).toBe('90')
    expect(Object.values(cells).find((v) => v.includes('→'))).toBe('65% → 90% · 3:37 ชม. · 07/12/26')
  })
})
