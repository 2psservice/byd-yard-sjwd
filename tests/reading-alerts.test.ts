import { describe, expect, it } from 'vitest'
import { alertSpeech, alertsKey, alertsSpeech, formAlerts, readingAlerts, tireRange, tireRangeKpa, tireRangeText } from '../src/lib/readingAlerts'

describe('ค่าผิดปกติ: แบต < 20% · ไมล์ > 35 km · ลมยางนอกเกณฑ์รุ่น (WI-OP-02, 16/12)', () => {
  it('รถปกติ ไม่เตือน (ตัวอย่างการ์ด ATTO 2: 25% · 11 km · 320/319/314/324 kPa)', () => {
    expect(readingAlerts({ 'Model name': 'BYD ATTO 2', '% SOC': '25', Mileage: '11', 'Tire Pressure': '320 / 319 / 314 / 324' })).toEqual([])
  })
  it('เกณฑ์ตามรุ่น: DOLPHIN 280–310 kPa · SEAL / SEALION 5 / SEALION 6 และรุ่นอื่น 300–350 kPa', () => {
    expect(tireRangeKpa('BYD DOLPHIN')).toEqual([280, 310])
    expect(tireRangeKpa('DOLPHIN DYNAMIC')).toEqual([280, 310])
    for (const m of ['BYD SEAL', 'BYD SEALION 5', 'BYD SEALION 6', 'BYD ATTO 3', 'DENZA D9', '']) expect(tireRangeKpa(m)).toEqual([300, 350])
  })
  it('psi แปลงจาก kPa: DOLPHIN 40.6–45 psi · อื่น 43.5–50.8 psi', () => {
    expect(tireRange('BYD DOLPHIN', 'psi')).toEqual({ min: 40.6, max: 45 })
    expect(tireRange('BYD SEALION 6', 'psi')).toEqual({ min: 43.5, max: 50.8 })
    expect(tireRangeText('BYD DOLPHIN', 'kPa')).toBe('280–310 kPa')
  })
  it('ขอบพอดี ไม่เตือน: 20% · 35 km · DOLPHIN 280 และ 310 kPa · SEAL 300 และ 350 kPa', () => {
    expect(readingAlerts({ 'Model name': 'BYD DOLPHIN', '% SOC': '20', Mileage: '35', 'Tire Pressure': '280 / 310 / 300 / 290' })).toEqual([])
    expect(readingAlerts({ 'Model name': 'BYD SEAL', 'Tire Pressure': '300 / 350 / 330 / 330 kPa' })).toEqual([])
  })
  it('แบต 19% → เตือน', () => {
    expect(readingAlerts({ '% SOC': '19' })).toMatchObject([{ kind: 'soc', value: '19%', rule: 'ต่ำกว่า 20%' }])
  })
  it('ไมล์ 36 → เตือน', () => {
    expect(readingAlerts({ Mileage: '36' })).toMatchObject([{ kind: 'mileage', value: '36 km', rule: 'เกิน 35 km' }])
  })
  it('DOLPHIN: 275 ต่ำ · 320 สูง → เตือนเฉพาะล้อนั้น บอกว่าต่ำหรือเกิน', () => {
    const a = readingAlerts({ 'Model name': 'BYD DOLPHIN', 'Tire Pressure': '275 / 300 / 320 / 290' })
    expect(a).toMatchObject([
      { kind: 'tire', wheel: 'FL', value: '275 kPa', rule: 'ต่ำกว่า 280 kPa', high: false },
      { kind: 'tire', wheel: 'RL', value: '320 kPa', rule: 'เกิน 310 kPa', high: true },
    ])
  })
  it('SEALION 6: 290 ต่ำ · 355 สูง · 320 ปกติ (320 ของ DOLPHIN คือเกิน)', () => {
    const a = readingAlerts({ 'Model name': 'BYD SEALION 6', 'Tire Pressure': '290 / 320 / 355 / 340' })
    expect(a.map(x => `${x.wheel}:${x.rule}`)).toEqual(['FL:ต่ำกว่า 300 kPa', 'RL:เกิน 350 kPa'])
  })
  it('psi: DOLPHIN 39 ต่ำ · 45.9 เกิน · 42 ปกติ', () => {
    const a = readingAlerts({ 'Model name': 'BYD DOLPHIN', 'Tire Pressure FL': '39', 'Tire Pressure FR': '42', 'Tire Pressure RL': '45.9', 'Tire Pressure RR': '44' })
    expect(a.map(x => `${x.wheel}:${x.rule}`)).toEqual(['FL:ต่ำกว่า 40.6 psi', 'RL:เกิน 45 psi'])
  })
  it('หลายข้อพร้อมกัน เรียง แบต → ไมล์ → FL FR RL RR', () => {
    const a = readingAlerts({ '% SOC': '10', Mileage: '50', 'Tire Pressure': '290 / 320 / 360 / 330 kPa' })
    expect(a.map(x => x.kind + (x.wheel ?? ''))).toEqual(['soc', 'mileage', 'tireFL', 'tireRL'])
  })
  it('ยังไม่มีค่า → ไม่เตือน', () => {
    expect(readingAlerts({})).toEqual([])
    expect(readingAlerts(undefined)).toEqual([])
    expect(readingAlerts({ '% SOC': '', Mileage: '—', 'Tire Pressure': '— / — / — / — psi' })).toEqual([])
  })
  it('ฟอร์มที่กำลังกรอก (ส่งรุ่นมาด้วย) + key ยืนยันแล้ว', () => {
    const a = formAlerts({ soc: '15', mileage: '12', tire: { 'Tire Pressure FL': '300', 'Tire Pressure FR': '' }, model: 'BYD DOLPHIN' })
    expect(a.map(x => x.kind)).toEqual(['soc'])
    expect(alertsKey(a)).toBe('soc=15%')
    expect(alertsKey(formAlerts({ soc: '14' }))).not.toBe(alertsKey(a)) // แก้ค่า = ถามใหม่
    expect(formAlerts({ tire: { 'Tire Pressure FL': '320' }, model: 'BYD DOLPHIN' }).map(x => x.rule)).toEqual(['เกิน 310 kPa'])
    expect(formAlerts({ tire: { 'Tire Pressure FL': '320' }, model: 'BYD SEAL' })).toEqual([])
  })
})

describe('เสียงพูดแจ้งเตือน (ภาษาไทย)', () => {
  it('ลมยาง psi', () => {
    expect(alertSpeech(readingAlerts({ 'Tire Pressure FL': '45', 'Tire Pressure FR': '30', 'Tire Pressure RL': '45', 'Tire Pressure RR': '45' })[0]))
      .toBe('ค่าลมยาง ล้อหน้าขวา 30 พี เอส ไอ ต่ำกว่ามาตรฐาน')
  })
  it('ลมยางเกิน → "สูงกว่ามาตรฐาน"', () => {
    expect(alertSpeech(readingAlerts({ 'Model name': 'BYD DOLPHIN', 'Tire Pressure': '300 / 300 / 300 / 325' })[0]))
      .toBe('ค่าลมยาง ล้อหลังขวา 325 กิโลปาสกาล สูงกว่ามาตรฐาน')
  })
  it('ลมยาง kPa · แบต · ไมล์', () => {
    const a = readingAlerts({ '% SOC': '18', Mileage: '40', 'Tire Pressure': '320 / 320 / 295 / 320' })
    expect(a.map(alertSpeech)).toEqual([
      'แบตเตอรี่ 18 เปอร์เซ็นต์ ต่ำกว่ามาตรฐาน',
      'เลขไมล์ 40 กิโลเมตร เกินมาตรฐาน',
      'ค่าลมยาง ล้อหลังซ้าย 295 กิโลปาสกาล ต่ำกว่ามาตรฐาน',
    ])
    expect(alertsSpeech(a).split(' . ')).toHaveLength(3)
  })
  it('เลขไมล์หลักพัน ไม่มีจุลภาคในเสียงพูด', () => {
    expect(alertSpeech(readingAlerts({ Mileage: '1250' })[0])).toBe('เลขไมล์ 1250 กิโลเมตร เกินมาตรฐาน')
  })
})
