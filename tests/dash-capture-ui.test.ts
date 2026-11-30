import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement, useState, act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

/** รูปหน้าปัด — บังคับถ่ายทุกครั้งก่อน Save ที่ PM / PDI / FINAL (ไม่มี AI · กรอกค่าเอง) */
const compressImage = vi.fn()
vi.mock('../src/lib/photo', () => ({ compressImage: (f: File, w: number) => compressImage(f, w), compressToDataUrl: vi.fn() }))

const { DashCapture } = await import('../src/components/DashCapture')
const { TirePressureField, TIRE_LABEL, joinTirePressure } = await import('../src/components/MeasurementField')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root | null = null
const mount = async (el: ReturnType<typeof createElement>) => {
  const host = document.createElement('div'); document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => { root!.render(el) })
  return host
}
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ''; compressImage.mockReset() })

describe('DashCapture', () => {
  it('ยังไม่ถ่าย → บอกว่าต้องถ่ายก่อน Save มีปุ่มกล้อง', async () => {
    const host = await mount(createElement(DashCapture, { photo: '', onPhoto: () => {}, accent: '#2563eb' }))
    expect(host.textContent).toContain('ต้องถ่ายรูปหน้าปัดก่อน Save')
    expect(host.querySelector('input[type=file][capture=environment]')).not.toBeNull()
  })

  it('กด Save โดยไม่มีรูป → กล่องขึ้นสีแดง', async () => {
    const host = await mount(createElement(DashCapture, { photo: '', onPhoto: () => {}, accent: '#2563eb', missing: true }))
    expect((host.firstElementChild as HTMLElement).style.border).toContain('rgb(220, 38, 38)')
  })

  it('ถ่ายรูป → ย่อ 1280px อัปโหลด แล้วโชว์รูปย่อ + ปุ่มถ่ายใหม่', async () => {
    compressImage.mockResolvedValue('/api/photos/d/x.jpg')
    const Form = () => {
      const [photo, setPhoto] = useState('')
      return createElement(DashCapture, { photo, onPhoto: setPhoto, accent: '#2563eb' })
    }
    const host = await mount(createElement(Form))
    const input = host.querySelector('input[type=file]') as HTMLInputElement
    const file = new File([new Uint8Array([1])], 'dash.jpg', { type: 'image/jpeg' })
    Object.defineProperty(input, 'files', { value: [file] })
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
    expect(compressImage).toHaveBeenCalledWith(file, 1280)
    expect(host.querySelector('img')?.getAttribute('src')).toBe('/api/photos/d/x.jpg')
    expect(host.textContent).toContain('ถ่ายใหม่')
  })
})

describe('ลมยางเป็น psi ไม่มีช่วงเตือน', () => {
  it('หัวข้อบอก psi · ตัวเลขใด ๆ ไม่ขึ้นแดง', async () => {
    const host = await mount(createElement(TirePressureField, {
      label: TIRE_LABEL, row: null,
      values: { 'Tire Pressure FL': '33', 'Tire Pressure FR': '40', 'Tire Pressure RL': '320' },
      onChange: () => {},
    }))
    expect(host.textContent).toContain('Tire Pressure (psi)')
    const inputs = [...host.querySelectorAll('input')] as HTMLInputElement[]
    expect(inputs.every(i => !i.style.border.includes('rgb(220, 38, 38)'))).toBe(true)
  })

  it('ค่ารวมมีหน่วยต่อท้าย แยกจากค่า kPa เดิมได้', () => {
    expect(joinTirePressure({ 'Tire Pressure FL': '37', 'Tire Pressure FR': '36', 'Tire Pressure RL': '37', 'Tire Pressure RR': '36' }))
      .toBe('37 / 36 / 37 / 36 psi')
  })
})
