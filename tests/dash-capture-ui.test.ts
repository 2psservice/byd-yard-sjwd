import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { act } from 'react'

/** ปุ่ม "ถ่ายหน้าปัด" + ป้าย AI / แก้มือ บนช่องลมยาง — render จริงใน jsdom */
const readDashboard = vi.fn()
vi.mock('../src/lib/dashRead', async (orig) => ({ ...(await orig<object>()), readDashboard: (f: File) => readDashboard(f) }))

const { DashCapture } = await import('../src/components/DashCapture')
const { TirePressureField, TIRE_LABEL } = await import('../src/components/MeasurementField')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root | null = null
const mount = async (el: ReturnType<typeof createElement>) => {
  const host = document.createElement('div'); document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => { root!.render(el) })
  return host
}
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ''; readDashboard.mockReset() })

describe('DashCapture', () => {
  it('ยังไม่ถ่าย → บอกให้ถ่ายหน้าปัด มีปุ่มกล้อง', async () => {
    const host = await mount(createElement(DashCapture, { photo: '', accent: '#2563eb', onResult: () => {} }))
    expect(host.textContent).toContain('ถ่ายหน้าปัด')
    expect(host.textContent).toContain('SOC · ODO · ลมยาง 4 ล้อ')
    expect(host.querySelector('input[type=file][capture=environment]')).not.toBeNull()
  })

  it('เลือกรูป → ส่งให้ AI แล้วคืนค่าให้ฟอร์ม + โชว์หมายเหตุ', async () => {
    const onResult = vi.fn()
    readDashboard.mockResolvedValue({ photo: '/api/photos/d/x.jpg', fields: { '% SOC': '46' }, note: 'อ่านไม่ได้: RR — กรอกเอง' })
    // the parent keeps the photo, as the PM / PDI forms do
    const Form = () => {
      const [photo, setPhoto] = useState('')
      return createElement(DashCapture, { photo, accent: '#2563eb', onResult: r => { setPhoto(r.photo); onResult(r) } })
    }
    const host = await mount(createElement(Form))
    const input = host.querySelector('input[type=file]') as HTMLInputElement
    const file = new File([new Uint8Array([1])], 'dash.jpg', { type: 'image/jpeg' })
    Object.defineProperty(input, 'files', { value: [file] })
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
    expect(readDashboard).toHaveBeenCalledWith(file)
    expect(onResult).toHaveBeenCalledWith(expect.objectContaining({ fields: { '% SOC': '46' } }))
    expect(host.textContent).toContain('อ่านไม่ได้: RR')
    expect(host.querySelector('img')?.getAttribute('src')).toBe('/api/photos/d/x.jpg')
  })

  it('มีรูปแล้ว → รูปย่อ + ปุ่มถ่ายใหม่', async () => {
    const host = await mount(createElement(DashCapture, { photo: '/api/photos/d/x.jpg', accent: '#2563eb', onResult: () => {} }))
    expect(host.querySelector('img')?.getAttribute('src')).toBe('/api/photos/d/x.jpg')
    expect(host.textContent).toContain('ถ่ายใหม่')
  })
})

describe('ช่องลมยาง', () => {
  it('ป้าย AI / แก้มือ ต่อล้อ และหัวข้อบอกหน่วย psi', async () => {
    const host = await mount(createElement(TirePressureField, {
      label: TIRE_LABEL, row: null,
      values: { 'Tire Pressure FL': '37', 'Tire Pressure FR': '320' },
      tags: { 'Tire Pressure FL': 'AI', 'Tire Pressure FR': 'แก้มือ' },
      onChange: () => {},
    }))
    expect(host.textContent).toContain('psi')
    expect(host.textContent).toContain('AI')
    expect(host.textContent).toContain('แก้มือ')
    // no pass/fail range (yard's call) — any number is plain, only text is red
    const inputs = [...host.querySelectorAll('input')] as HTMLInputElement[]
    expect(inputs.every(i => !i.style.border.includes('rgb(220, 38, 38)'))).toBe(true)
  })
})
