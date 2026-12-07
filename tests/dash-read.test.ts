import { describe, expect, it } from 'vitest'
import { cleanReading, fillFromReading, readingSummary, readingValues, type DashReading } from '../src/lib/dashRead'

const full: DashReading = { soc: 28, odoKm: 12, tire: { fl: 317, fr: 300, rl: 347, rr: 345 }, tireUnit: 'kPa' }
const socOnly: DashReading = { soc: 25, odoKm: null, tire: { fl: null, fr: null, rl: null, rr: null }, tireUnit: null }

describe('AI อ่านรูปหน้าปัด → เติมค่าในฟอร์ม', () => {
  it('เติมเฉพาะช่องที่ว่าง — ค่าที่พนักงานพิมพ์ไว้ไม่ถูกทับ', () => {
    const { values, filled } = fillFromReading({ '% SOC': '30', 'Mileage': '' }, full)
    expect(values['% SOC']).toBe('30')          // typed by a person → kept
    expect(values['Mileage']).toBe('12')
    expect(values['Tire Pressure FL']).toBe('317')
    expect(values['Tire Pressure RR']).toBe('345')
    expect(filled).toEqual(['Mileage', 'Tire Pressure FL', 'Tire Pressure FR', 'Tire Pressure RL', 'Tire Pressure RR'])
  })
  it('รูปที่มีแค่ % แบต (จอชาร์จ) → เติมแค่ SOC ที่เหลือปล่อยว่างให้กรอกเอง', () => {
    const { values, filled } = fillFromReading({}, socOnly)
    expect(filled).toEqual(['% SOC'])
    expect(values['Mileage']).toBeUndefined()
    expect(readingValues(socOnly)['Tire Pressure FL']).toBe('')
  })
  it('ไม่มีแบต 12V ในค่าที่ AI เติม (หน้าปัดไม่แสดง)', () => {
    expect(Object.keys(readingValues(full))).not.toContain('Voltage of 12V')
  })
  it('คำตอบจากเซิร์ฟเวอร์ที่ผิดรูป / ค่าเพี้ยน ถูกคัดออก', () => {
    expect(cleanReading(null)).toBeNull()
    expect(cleanReading('x')).toBeNull()
    expect(cleanReading({ soc: null, odoKm: null, tire: {} })).toBeNull()             // nothing read
    expect(cleanReading({ soc: 140, odoKm: 12, tire: {} })?.soc).toBeNull()           // SOC over 100% is not a reading
    expect(cleanReading({ soc: -3, odoKm: '12', tire: { fl: NaN } })).toBeNull()      // negatives / strings / NaN dropped
    expect(cleanReading({ soc: 28, odoKm: 12, tire: { fl: 317, fr: 300, rl: 347, rr: 345 }, tireUnit: 'kPa' })).toEqual(full)
    expect(cleanReading({ soc: 10, tire: { fl: 36 }, tireUnit: 'furlongs' })?.tireUnit).toBeNull()
  })
  it('ข้อความสรุปในกล่องรูป', () => {
    expect(readingSummary(full)).toBe('SOC 28% · ODO 12 km · ลมยาง 317 / 300 / 347 / 345 kPa')
    expect(readingSummary(socOnly)).toBe('SOC 25%')
    expect(readingSummary({ ...socOnly, soc: null, tire: { fl: 36, fr: null, rl: 37, rr: 36 }, tireUnit: 'psi' })).toBe('ลมยาง 36 / — / 37 / 36 psi')
  })
})
