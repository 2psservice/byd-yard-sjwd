import { describe, expect, it } from 'vitest'
import { MILEAGE_LIMIT_KM, mileageKm, mileageOver } from '../src/lib/mileage'

describe('เลขไมล์ไม่ควรเกิน 30 km', () => {
  it('ขีดจำกัดคือ 30', () => expect(MILEAGE_LIMIT_KM).toBe(30))
  it('อ่านเลขจากช่อง Mileage ได้หลายแบบ', () => {
    expect(mileageKm('21')).toBe(21)
    expect(mileageKm('21 km')).toBe(21)
    expect(mileageKm(' 30.5 ')).toBe(30.5)
    expect(mileageKm('1,234')).toBe(1234)
    expect(mileageKm('')).toBeNull()
    expect(mileageKm('—')).toBeNull()
    expect(mileageKm(undefined)).toBeNull()
  })
  it('30 พอดี = ยังไม่เกิน · 31 / 30.1 = เกิน', () => {
    expect(mileageOver('30')).toBe(false)
    expect(mileageOver('29')).toBe(false)
    expect(mileageOver('30.1')).toBe(true)
    expect(mileageOver('31')).toBe(true)
    expect(mileageOver('45 km')).toBe(true)
  })
  it('ยังไม่มีเลขไมล์ = ไม่เตือน', () => {
    expect(mileageOver('')).toBe(false)
    expect(mileageOver(undefined)).toBe(false)
  })
})
