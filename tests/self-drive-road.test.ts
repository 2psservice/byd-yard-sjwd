import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement, act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

/** 15/12 admin: "กด ถึงแล้ว เป็นการจบงานเลย ไม่ต้องถ่ายหน้าจอถึง" · "สถานะรถเมื่อถึงแล้วให้เป็น Pre Gate-in" */
const { SdRoadPage, SdStartPage, SD_STEPS } = await import('../src/components/SelfDriveSteps')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root | null = null
const render = async (props: Record<string, unknown>) => {
  const host = document.createElement('div'); document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(createElement(SdRoadPage, {
      car: { vin: 'TESTSD00000000001', modelName: 'BYD DOLPHIN' }, from: 'RAYONG #1 (55Rai)', to: 'RAYONG #2(72Rai)',
      driverName: 'driver A', outAt: Date.now() - 30 * 60_000, onArrive: () => {}, onClose: () => {}, ...props,
    } as never))
  })
}
const q = (sel: string) => document.querySelector(sel) as HTMLButtonElement | null
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = '' })

describe('Self drive · ถึงแล้ว จบงาน', () => {
  it('2 steps only (15/12): เริ่มขับ · กำลังขับ → ถึงแล้ว', () => {
    expect(SD_STEPS).toBe(2)
  })

  it('เริ่มขับ = one page, one button: no dashboard photo, no readings to fill', async () => {
    const onStart = vi.fn()
    const host = document.createElement('div'); document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(createElement(SdStartPage, {
        car: { vin: 'TESTSD00000000001', modelName: 'BYD DOLPHIN' }, from: 'RAYONG #1 (55Rai)', to: 'RAYONG #2(72Rai)',
        driverName: 'driver A', onBack: () => {}, onStart,
      }))
    })
    const page = document.querySelector('[data-sd-step="out-start"]')!
    expect(page.textContent).toContain('ขั้นที่ 1 / 2')
    expect(page.querySelector('input')).toBeNull() // no camera, no boxes to type in
    expect(page.textContent).not.toContain('ถ่ายหน้าปัด')
    const btn = page.querySelector('[data-sd-start]') as HTMLButtonElement
    expect(btn.textContent).toContain('เริ่มขับ')
    expect(btn.textContent).toContain('Gate-out ไป RAYONG #2(72Rai)')
    await act(async () => { btn.click() })
    expect(onStart).toHaveBeenCalledTimes(1)
  })

  it('"ถึงแล้ว" → confirm says Gate-in and the job ends · confirming calls the arrival once', async () => {
    const onArrive = vi.fn()
    await render({ onArrive })
    expect(document.body.textContent).toContain('กดแล้วจบงาน')
    expect(document.body.textContent).not.toContain('ถ่ายหน้าปัดตอนถึง')
    await act(async () => { q('[data-testid=drive-arrive]')!.click() })
    expect(document.body.textContent).toContain('กดยืนยัน = จบงาน · รถรอ Gate-in ที่ RAYONG #2(72Rai)')
    await act(async () => { q('[data-sd-arrive-yes]')!.click() })
    expect(onArrive).toHaveBeenCalledTimes(1)
  })

  it('while the Gate-in is written the buttons wait · an error shows in the confirm box', async () => {
    await render({ busy: true, error: 'อ่านข้อมูลรถจากระบบไม่ได้ (สัญญาณไม่ดี)' })
    await act(async () => { q('[data-testid=drive-arrive]')!.click() })
    expect(q('[data-sd-arrive-yes]')!.disabled).toBe(true)
    expect(q('[data-sd-arrive-yes]')!.textContent).toContain('กำลังบันทึก')
    expect(q('[data-sd-arrive-no]')!.disabled).toBe(true)
    expect(document.querySelector('[data-sd-error]')?.textContent).toContain('สัญญาณไม่ดี')
  })

  it('an earlier error is cleared when the confirm box opens again', async () => {
    const onClearError = vi.fn()
    await render({ error: 'อ่านข้อมูลรถจากระบบไม่ได้', onClearError })
    await act(async () => { q('[data-testid=drive-arrive]')!.click() })
    expect(onClearError).toHaveBeenCalled()
  })
})
