import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement, useState, act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

/** รูปหน้าปัด — บังคับถ่ายทุกครั้งก่อน Save ที่ PM / PDI / FINAL · 04/12: AI อ่านรูปแล้วเสนอค่าให้ฟอร์ม (ถ้าตั้งค่าไว้) */
const compressToDataUrl = vi.fn()
const storePhoto = vi.fn()
const readDash = vi.fn()
vi.mock('../src/lib/photo', () => ({ compressToDataUrl: (f: File, w: number) => compressToDataUrl(f, w) }))
vi.mock('../src/lib/photoStore', () => ({ storePhoto: (d: string) => storePhoto(d), setPhotoSessionToken: () => {} }))
vi.mock('../src/lib/dashRead', async (orig) => ({ ...(await orig<typeof import('../src/lib/dashRead')>()), readDash: (d: string) => readDash(d) }))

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
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ''; compressToDataUrl.mockReset(); storePhoto.mockReset(); readDash.mockReset() })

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
    compressToDataUrl.mockResolvedValue('data:image/jpeg;base64,AAAA')
    storePhoto.mockResolvedValue('/api/photos/d/x.jpg')
    const Form = () => {
      const [photo, setPhoto] = useState('')
      return createElement(DashCapture, { photo, onPhoto: setPhoto, accent: '#2563eb' })
    }
    const host = await mount(createElement(Form))
    const input = host.querySelector('input[type=file]') as HTMLInputElement
    const file = new File([new Uint8Array([1])], 'dash.jpg', { type: 'image/jpeg' })
    Object.defineProperty(input, 'files', { value: [file] })
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
    expect(compressToDataUrl).toHaveBeenCalledWith(file, 1280)
    expect(storePhoto).toHaveBeenCalledWith('data:image/jpeg;base64,AAAA')
    expect(host.querySelector('img')?.getAttribute('src')).toBe('/api/photos/d/x.jpg')
    expect(host.textContent).toContain('ถ่ายใหม่')
    expect(readDash).not.toHaveBeenCalled() // ฟอร์มที่ไม่รับค่า (ไม่มี onRead) ไม่เสียค่าอ่านรูป
  })

  const shoot = async (onRead: (r: unknown) => void) => {
    compressToDataUrl.mockResolvedValue('data:image/jpeg;base64,AAAA')
    storePhoto.mockResolvedValue('/api/photos/d/x.jpg')
    const Form = () => {
      const [photo, setPhoto] = useState('')
      return createElement(DashCapture, { photo, onPhoto: setPhoto, accent: '#2563eb', onRead })
    }
    const host = await mount(createElement(Form))
    const input = host.querySelector('input[type=file]') as HTMLInputElement
    Object.defineProperty(input, 'files', { value: [new File([new Uint8Array([1])], 'dash.jpg', { type: 'image/jpeg' })] })
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
    return host
  }

  it('AI อ่านรูปได้ → ส่งค่าให้ฟอร์ม และบอกว่าอ่านได้อะไร ให้ตรวจก่อน Save', async () => {
    const reading = { soc: 28, odoKm: 12, tire: { fl: 317, fr: 300, rl: 347, rr: 345 }, tireUnit: 'kPa' }
    readDash.mockResolvedValue(reading)
    const onRead = vi.fn()
    const host = await shoot(onRead)
    expect(readDash).toHaveBeenCalledWith('data:image/jpeg;base64,AAAA') // รูปที่ย่อแล้ว ไม่ใช่ URL
    expect(onRead).toHaveBeenCalledWith(reading)
    expect(host.textContent).toContain('SOC 28% · ODO 12 km · ลมยาง 317 / 300 / 347 / 345 kPa')
    expect(host.textContent).toContain('ตรวจให้ตรงกับรูปก่อน Save')
  })

  it('ระหว่างอ่าน: popup กลางจอ "ระบบกำลังอ่านค่า…" · ได้คำตอบแล้วปิดเอง', async () => {
    let answer: (r: unknown) => void = () => {}
    readDash.mockReturnValue(new Promise((res) => { answer = res }))
    const onRead = vi.fn()
    await shoot(onRead)
    const popup = document.querySelector('[data-dash-ai-popup]')
    expect(popup?.textContent).toContain('ระบบกำลังอ่านค่า')
    await act(async () => { answer({ soc: 26, odoKm: 16, tire: { fl: 45.9, fr: 43.7, rl: 44.9, rr: 44.9 }, tireUnit: 'psi' }) })
    expect(document.querySelector('[data-dash-ai-popup]')).toBeNull()
    expect(onRead).toHaveBeenCalledTimes(1)
  })

  it('กด "ข้าม" ระหว่างอ่าน → popup ปิด และคำตอบที่มาทีหลังไม่ถูกเติม (พนักงานกรอกเอง)', async () => {
    let answer: (r: unknown) => void = () => {}
    readDash.mockReturnValue(new Promise((res) => { answer = res }))
    const onRead = vi.fn()
    const host = await shoot(onRead)
    await act(async () => { (document.querySelector('[data-dash-ai-skip]') as HTMLButtonElement).click() })
    expect(document.querySelector('[data-dash-ai-popup]')).toBeNull()
    await act(async () => { answer({ soc: 26, odoKm: 16, tire: { fl: 45.9, fr: 43.7, rl: 44.9, rr: 44.9 }, tireUnit: 'psi' }) })
    expect(onRead).not.toHaveBeenCalled()
    expect(host.textContent).toContain('กรอกค่าให้ตรงกับรูป')
  })

  // 15/12 "หน้านี้ช้า รอนาน" — อัปรูปกับอ่านค่าเคยทำทีละอย่าง ตอนนี้เริ่มพร้อมกัน
  const shootSlowUpload = async (onRead: (r: unknown) => void, big = false) => {
    compressToDataUrl.mockResolvedValue('data:image/jpeg;base64,AAAA')
    let uploaded: (u: string) => void = () => {}
    storePhoto.mockReturnValue(new Promise((res) => { uploaded = res }))
    const order: string[] = []
    const Form = () => {
      const [photo, setPhoto] = useState('')
      return createElement(DashCapture, { photo, big, onPhoto: (p: string) => { order.push('photo'); setPhoto(p) }, accent: '#7c3aed', onRead: (r: unknown) => { order.push('read'); onRead(r) } })
    }
    const host = await mount(createElement(Form))
    const input = host.querySelector('input[type=file]') as HTMLInputElement
    Object.defineProperty(input, 'files', { value: [new File([new Uint8Array([1])], 'dash.jpg', { type: 'image/jpeg' })] })
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
    return { host, order, finishUpload: (u: string) => act(async () => { uploaded(u) }) }
  }

  it('อัปรูปยังไม่เสร็จ → เริ่มอ่านค่าแล้ว popup ขึ้นพร้อมรูปที่ถ่าย (หน้า Self drive ปุ่มใหญ่ด้วย)', async () => {
    let answer: (r: unknown) => void = () => {}
    readDash.mockReturnValue(new Promise((res) => { answer = res }))
    const onRead = vi.fn()
    const { order, finishUpload } = await shootSlowUpload(onRead, true)
    expect(readDash).toHaveBeenCalledWith('data:image/jpeg;base64,AAAA')
    const popup = document.querySelector('[data-dash-ai-popup]')
    expect(popup?.textContent).toContain('ระบบกำลังอ่านค่า')
    expect(popup?.querySelector('img')?.getAttribute('src')).toBe('data:image/jpeg;base64,AAAA')
    await finishUpload('/api/photos/d/x.jpg')
    await act(async () => { answer({ soc: 41, odoKm: 13, tire: { fl: 327, fr: 325, rl: 320, rr: 320 }, tireUnit: 'kPa' }) })
    expect(order).toEqual(['photo', 'read']) // รูปเข้าฟอร์มก่อนค่า — ถ่ายใหม่จะไม่ล้างค่าที่อ่านได้
    expect(document.querySelector('[data-dash-ai-popup]')).toBeNull()
  })

  it('อ่านค่าเสร็จก่อนอัปรูปเสร็จ → รอรูปเข้าฟอร์มก่อนแล้วค่อยเติมค่า', async () => {
    readDash.mockResolvedValue({ soc: 41, odoKm: 13, tire: { fl: 327, fr: 325, rl: 320, rr: 320 }, tireUnit: 'kPa' })
    const onRead = vi.fn()
    const { order, finishUpload } = await shootSlowUpload(onRead)
    expect(onRead).not.toHaveBeenCalled()
    await finishUpload('/api/photos/d/x.jpg')
    expect(order).toEqual(['photo', 'read'])
  })

  it('"ข้าม" กดได้หลังรูปเข้าฟอร์มแล้ว (ถ่ายใหม่จะล้างค่า ค่าที่กรอกเองต้องไม่หาย) · รูปยังถูกเก็บ ไม่เติมค่า', async () => {
    let answer: (r: unknown) => void = () => {}
    readDash.mockReturnValue(new Promise((res) => { answer = res }))
    const onRead = vi.fn()
    const { host, order, finishUpload } = await shootSlowUpload(onRead)
    const skip = () => document.querySelector('[data-dash-ai-skip]') as HTMLButtonElement
    expect(skip().disabled).toBe(true) // ยังบันทึกรูปอยู่
    await finishUpload('/api/photos/d/x.jpg')
    expect(skip().disabled).toBe(false)
    await act(async () => { skip().click() })
    expect(document.querySelector('[data-dash-ai-popup]')).toBeNull()
    await act(async () => { answer({ soc: 41, odoKm: 13, tire: { fl: 327, fr: 325, rl: 320, rr: 320 }, tireUnit: 'kPa' }) })
    expect(order).toEqual(['photo'])
    expect(host.querySelector('img')?.getAttribute('src')).toBe('/api/photos/d/x.jpg')
  })

  it('ถ่ายใหม่ระหว่างอัปรูป → popup โชว์รูปใหม่ ไม่ใช่รูปเก่า', async () => {
    readDash.mockReturnValue(new Promise(() => {}))
    compressToDataUrl.mockResolvedValue('data:image/jpeg;base64,NEW')
    storePhoto.mockReturnValue(new Promise(() => {}))
    const host = await mount(createElement(DashCapture, { photo: '/api/photos/d/old.jpg', onPhoto: () => {}, accent: '#7c3aed', onRead: () => {} }))
    const input = host.querySelector('input[type=file]') as HTMLInputElement
    Object.defineProperty(input, 'files', { value: [new File([new Uint8Array([1])], 'dash.jpg', { type: 'image/jpeg' })] })
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
    expect(document.querySelector('[data-dash-ai-popup] img')?.getAttribute('src')).toBe('data:image/jpeg;base64,NEW')
  })

  it('AI อ่านไม่ได้ / ยังไม่ตั้งค่า → รูปยังอยู่ ไม่เติมอะไร พนักงานกรอกเองเหมือนเดิม', async () => {
    readDash.mockResolvedValue(null)
    const onRead = vi.fn()
    const host = await shoot(onRead)
    expect(onRead).not.toHaveBeenCalled()
    expect(host.querySelector('img')?.getAttribute('src')).toBe('/api/photos/d/x.jpg')
    expect(host.textContent).toContain('กรอกค่าให้ตรงกับรูป')
  })
})

describe('ลมยางเป็น psi (16/12: เกณฑ์ตามรุ่น WI-OP-02 — ไม่รู้รุ่น = 300–350 kPa / 43.5–50.8 psi)', () => {
  it('หัวข้อบอก psi · ค่าในเกณฑ์ไม่ขึ้นแดง', async () => {
    const host = await mount(createElement(TirePressureField, {
      label: TIRE_LABEL, row: null,
      values: { 'Tire Pressure FL': '44', 'Tire Pressure FR': '46', 'Tire Pressure RL': '45.9' },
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

describe('ช่องกรอกค่าผิดปกติ ขึ้นแดง + กระพริบ (07/12)', () => {
  it('แบต 15% / ไมล์ 40 km → ช่องแดง บอกเกณฑ์ · 25% / 16 km ปกติ', async () => {
    const { MeasurementField } = await import('../src/components/MeasurementField')
    const host = await mount(createElement('div', null,
      createElement(MeasurementField, { label: '% SOC', cellKey: '% SOC', row: null, value: '15', onChange: () => {} }),
      createElement(MeasurementField, { label: 'Mileage', cellKey: 'Mileage', row: null, value: '40', onChange: () => {} }),
      createElement(MeasurementField, { label: 'Voltage', cellKey: 'Voltage of 12V', row: null, value: '11', onChange: () => {} }),
    ))
    expect([...host.querySelectorAll('[data-reading-bad]')].map(e => e.getAttribute('data-reading-bad'))).toEqual(['% SOC', 'Mileage'])
    expect(host.textContent).toContain('ต่ำกว่า 20%')
    expect(host.textContent).toContain('เกิน 35 km')
  })
  it('ลมยาง: 33 psi แดงเฉพาะล้อนั้น · ชุด kPa 290 แดง 320 ปกติ · DOLPHIN 320 แดง (เกิน 310)', async () => {
    const psi = await mount(createElement(TirePressureField, { label: TIRE_LABEL, row: null, onChange: () => {},
      values: { 'Tire Pressure FL': '45.9', 'Tire Pressure FR': '33', 'Tire Pressure RL': '44.9', 'Tire Pressure RR': '44.9' } }))
    expect([...psi.querySelectorAll('[data-reading-bad]')].map(e => e.getAttribute('data-reading-bad'))).toEqual(['Tire Pressure FR'])
    expect(psi.textContent).toContain('เกณฑ์ 43.5–50.8 psi')
    act(() => root?.unmount()); root = null
    const kpa = await mount(createElement(TirePressureField, { label: TIRE_LABEL, row: null, onChange: () => {},
      values: { 'Tire Pressure FL': '320', 'Tire Pressure FR': '290', 'Tire Pressure RL': '330', 'Tire Pressure RR': '310' } }))
    expect([...kpa.querySelectorAll('[data-reading-bad]')].map(e => e.getAttribute('data-reading-bad'))).toEqual(['Tire Pressure FR'])
    expect(kpa.textContent).toContain('เกณฑ์ 300–350 kPa')
    act(() => root?.unmount()); root = null
    const dolphin = await mount(createElement(TirePressureField, { label: TIRE_LABEL, onChange: () => {},
      row: { vin: 'TESTDOLPHIN000001', cells: { 'Model name': 'BYD DOLPHIN' }, history: [] } as never,
      values: { 'Tire Pressure FL': '300', 'Tire Pressure FR': '320', 'Tire Pressure RL': '280', 'Tire Pressure RR': '310' } }))
    expect([...dolphin.querySelectorAll('[data-reading-bad]')].map(e => e.getAttribute('data-reading-bad'))).toEqual(['Tire Pressure FR'])
    expect(dolphin.textContent).toContain('เกณฑ์ 280–310 kPa')
  })
})
