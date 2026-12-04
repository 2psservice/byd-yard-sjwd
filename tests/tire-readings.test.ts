import { describe, it, expect } from 'vitest'
import { tireReadings } from '../src/lib/tireReadings'

describe('tireReadings (Check → ข้อมูล)', () => {
  it('reads the new combined cell, unit written once at the end', () => {
    expect(tireReadings({ 'Tire Pressure': '37 / 36 / 37 / 36 psi' })).toEqual({ values: ['37', '36', '37', '36'], unit: 'psi' })
  })
  it('prefers the per-wheel cells (psi)', () => {
    expect(tireReadings({
      'Tire Pressure': '320 / 321 / 330 / 300',
      'Tire Pressure FL': '32', 'Tire Pressure FR': '33', 'Tire Pressure RL': '', 'Tire Pressure RR': '31',
    })).toEqual({ values: ['32', '33', '', '31'], unit: 'psi' })
  })
  it('kPa numbers in the per-wheel cells are kPa, not psi (04/12: 322 psi)', () => {
    expect(tireReadings({
      'Tire Pressure': '322 / 320 / 328 / 329 psi',
      'Tire Pressure FL': '322', 'Tire Pressure FR': '320', 'Tire Pressure RL': '328', 'Tire Pressure RR': '329',
    })).toEqual({ values: ['322', '320', '328', '329'], unit: 'kPa' })
  })
  it('older readings with no unit and large numbers are kPa', () => {
    expect(tireReadings({ 'Tire Pressure': '320 / 321 / 330 / 300' }).unit).toBe('kPa')
  })
  it('a skipped wheel stays empty', () => {
    expect(tireReadings({ 'Tire Pressure': '36 / — / 37 / 36 psi' }).values).toEqual(['36', '', '37', '36'])
  })
  it('nothing recorded', () => {
    expect(tireReadings({}).values).toEqual(['', '', '', ''])
    expect(tireReadings(undefined).unit).toBe('psi')
  })
})
