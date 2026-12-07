import { describe, expect, it } from 'vitest'
import { formatV12Input, v12Problem, v12Valid } from '../src/lib/voltage12'

const type = (keys: string) => [...keys].reduce((acc, k) => formatV12Input(acc + k), '')

describe('แบต 12V — ไม่เกิน 2 หลักหน้าจุด', () => {
  it('พิมพ์ 1-3-2-4 ได้ 13.24 (ไม่ต้องกดจุดเอง)', () => {
    expect(type('1324')).toBe('13.24')
    expect(type('134')).toBe('13.4')
    expect(type('13.24')).toBe('13.24')
  })
  it('ตัดส่วนเกิน: ทศนิยมไม่เกิน 2 · จุดเดียว · ตัวอักษรอื่นทิ้ง · คอมม่าเป็นจุด', () => {
    expect(formatV12Input('13.245')).toBe('13.24')
    expect(formatV12Input('13..2')).toBe('13.2')
    expect(formatV12Input('13.2.4')).toBe('13.24')
    expect(formatV12Input('12,6')).toBe('12.6')
    expect(formatV12Input('12.6 V')).toBe('12.6')
    expect(formatV12Input('134.5')).toBe('13.45')
    expect(formatV12Input('9.8')).toBe('9.8')
  })
  it('ครบหรือยัง', () => {
    expect(v12Valid('13.24')).toBe(true)
    expect(v12Valid('12.6')).toBe(true)
    expect(v12Valid('9.8')).toBe(true)
    expect(v12Valid('13')).toBe(true)
    expect(v12Valid('134')).toBe(false)
    expect(v12Valid('13.')).toBe(false)
    expect(v12Valid('')).toBe(false)
    expect(v12Valid('0')).toBe(false)
    expect(v12Valid('25')).toBe(false)
  })
  it('ข้อความใต้ช่อง', () => {
    expect(v12Problem('')).toBe('ต้องกรอกแบต 12V')
    expect(v12Problem('13.')).toContain('13.24')
    expect(v12Problem('13.24')).toBe('')
  })
})
