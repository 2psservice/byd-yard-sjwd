import { afterEach, describe, expect, it } from 'vitest'
import { createElement, act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

/** 15/12 admin: "Gate in ไม่ต้องถ่ายหน้าจอ" · "ไม่ต้องใส่เลขไมล์ แบตเตอรี่" */
const { SelfDrivePanel, blankSelfDrive } = await import('../src/components/SelfDrivePanel')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root | null = null
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = '' })

describe('Gate-in of a Self drive car', () => {
  it('shows who drove it and when it left · no dashboard photo, no mileage, no battery', async () => {
    const host = document.createElement('div'); document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(createElement(SelfDrivePanel, {
        mode: 'in', form: blankSelfDrive('gate B'), onChange: () => {}, showMissing: true,
        drive: { flag: true, from: 'RAYONG #1 (55Rai)', to: 'RAYONG #2(72Rai)', driver: 'driver A', outAt: new Date('2026-12-15T03:10:00Z').getTime(), outKm: 7 },
      } as never))
    })
    expect(host.textContent).toContain('รับรถ Self drive จาก RAYONG #1 (55Rai)')
    expect(host.textContent).toContain('driver A')
    expect(host.querySelector('input')).toBeNull()
    expect(host.textContent).not.toContain('ถ่ายหน้าปัด')
    expect(host.textContent).not.toContain('เลขไมล์')
    expect(host.textContent).not.toContain('SOC')
  })
})
