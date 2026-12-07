import { describe, expect, it } from 'vitest'
import { alertSpeech, alertsKey, alertsSpeech, formAlerts, readingAlerts } from '../src/lib/readingAlerts'

describe('ค่าผิดปกติ: แบต < 20% · ไมล์ > 35 km · ลมยาง < 35 psi / 310 kPa', () => {
  it('รถปกติ ไม่เตือน (ตัวอย่างการ์ด ATTO 2: 25% · 11 km · 320/319/314/324 kPa)', () => {
    expect(readingAlerts({ '% SOC': '25', Mileage: '11', 'Tire Pressure': '320 / 319 / 314 / 324' })).toEqual([])
  })
  it('ขอบพอดี ไม่เตือน: 20% · 35 km · 35 psi · 310 kPa', () => {
    expect(readingAlerts({ '% SOC': '20', Mileage: '35', 'Tire Pressure FL': '35', 'Tire Pressure FR': '35', 'Tire Pressure RL': '36', 'Tire Pressure RR': '40' })).toEqual([])
    expect(readingAlerts({ 'Tire Pressure': '310 / 310 / 330 / 330 kPa' })).toEqual([])
  })
  it('แบต 19% → เตือน', () => {
    expect(readingAlerts({ '% SOC': '19' })).toMatchObject([{ kind: 'soc', value: '19%', rule: 'ต่ำกว่า 20%' }])
  })
  it('ไมล์ 36 → เตือน', () => {
    expect(readingAlerts({ Mileage: '36' })).toMatchObject([{ kind: 'mileage', value: '36 km', rule: 'เกิน 35 km' }])
  })
  it('ลมยาง psi ต่ำกว่า 35 → เตือนเฉพาะล้อนั้น', () => {
    const a = readingAlerts({ 'Tire Pressure FL': '33.5', 'Tire Pressure FR': '36', 'Tire Pressure RL': '36', 'Tire Pressure RR': '34' })
    expect(a.map(x => x.wheel)).toEqual(['FL', 'RR'])
    expect(a[0]).toMatchObject({ value: '33.5 psi', rule: 'ต่ำกว่า 35 psi' })
  })
  it('ลมยาง kPa ต่ำกว่า 310 → เตือน (300 kPa ไม่ใช่ 300 psi)', () => {
    const a = readingAlerts({ 'Tire Pressure': '317 / 300 / 347 / 345' })
    expect(a).toMatchObject([{ kind: 'tire', wheel: 'FR', value: '300 kPa', rule: 'ต่ำกว่า 310 kPa' }])
  })
  it('หลายข้อพร้อมกัน เรียง แบต → ไมล์ → FL FR RL RR', () => {
    const a = readingAlerts({ '% SOC': '10', Mileage: '50', 'Tire Pressure': '300 / 320 / 305 / 330 kPa' })
    expect(a.map(x => x.kind + (x.wheel ?? ''))).toEqual(['soc', 'mileage', 'tireFL', 'tireRL'])
  })
  it('ยังไม่มีค่า → ไม่เตือน', () => {
    expect(readingAlerts({})).toEqual([])
    expect(readingAlerts(undefined)).toEqual([])
    expect(readingAlerts({ '% SOC': '', Mileage: '—', 'Tire Pressure': '— / — / — / — psi' })).toEqual([])
  })
  it('ฟอร์มที่กำลังกรอก + key ยืนยันแล้ว', () => {
    const a = formAlerts({ soc: '15', mileage: '12', tire: { 'Tire Pressure FL': '36', 'Tire Pressure FR': '' } })
    expect(a.map(x => x.kind)).toEqual(['soc'])
    expect(alertsKey(a)).toBe('soc=15%')
    expect(alertsKey(formAlerts({ soc: '14' }))).not.toBe(alertsKey(a)) // แก้ค่า = ถามใหม่
  })
})

describe('เสียงพูดแจ้งเตือน (ภาษาไทย)', () => {
  it('ลมยาง psi', () => {
    expect(alertSpeech(readingAlerts({ 'Tire Pressure FL': '36', 'Tire Pressure FR': '30', 'Tire Pressure RL': '36', 'Tire Pressure RR': '36' })[0]))
      .toBe('ค่าลมยาง ล้อหน้าขวา 30 พี เอส ไอ ต่ำกว่ามาตรฐาน')
  })
  it('ลมยาง kPa · แบต · ไมล์', () => {
    const a = readingAlerts({ '% SOC': '18', Mileage: '40', 'Tire Pressure': '320 / 320 / 305 / 320' })
    expect(a.map(alertSpeech)).toEqual([
      'แบตเตอรี่ 18 เปอร์เซ็นต์ ต่ำกว่ามาตรฐาน',
      'เลขไมล์ 40 กิโลเมตร เกินมาตรฐาน',
      'ค่าลมยาง ล้อหลังซ้าย 305 กิโลปาสกาล ต่ำกว่ามาตรฐาน',
    ])
    expect(alertsSpeech(a).split(' . ')).toHaveLength(3)
  })
  it('เลขไมล์หลักพัน ไม่มีจุลภาคในเสียงพูด', () => {
    expect(alertSpeech(readingAlerts({ Mileage: '1250' })[0])).toBe('เลขไมล์ 1250 กิโลเมตร เกินมาตรฐาน')
  })
})
