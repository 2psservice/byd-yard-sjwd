/**
 * ซ้อมโหมด yard_cars บนฐานจริง (docs/cutover-step3.md "ซ้อมแอปบนฐานจริง") — เฉพาะ dev server (`npm run dev`)
 * เปิด ?rehearse=yard_cars · ปิด ?rehearse=off · ไม่แตะสวิตช์บนคลาวด์ เครื่องหน้างาน (build จริง) ไม่รู้เรื่อง
 *
 * ระหว่างซ้อม เครื่องนี้ "อ่านได้ทุกอย่าง เขียนได้แค่ yard_cars" (rehearsalFetch) — ตารางที่ใช้ร่วมกับหน้างาน
 * (yard_units, ops_queues, damages, …) ไม่ถูกแตะ · yard_cars เองถูกสร้างใหม่ทั้งตารางตอน cutover จริงอยู่แล้ว
 */
const KEY = 'sjwd-cars-mode-rehearse'

function read(): { on: boolean; toggled: boolean } {
  if (!import.meta.env.DEV || typeof window === 'undefined') return { on: false, toggled: false }
  try {
    const q = new URLSearchParams(window.location.search).get('rehearse')
    const was = localStorage.getItem(KEY) === '1'
    const on = q === 'yard_cars' ? true : q === 'off' ? false : was
    if (on !== was) { if (on) localStorage.setItem(KEY, '1'); else localStorage.removeItem(KEY) }
    return { on, toggled: on !== was }
  } catch { return { on: false, toggled: false } }
}
const state = read()
export const REHEARSING = state.on
/** เพิ่งสลับเข้า/ออกโหมดซ้อม — แคชรถในเครื่องเป็นของอีกโหมด ต้องล้างแล้วโหลดใหม่ (useYard ทำ) */
export const REHEARSE_TOGGLED = state.toggled

/** คำขอเขียนที่อนุญาตระหว่างซ้อม (path หลัง /rest/v1/) */
const WRITE_OK = [/^yard_cars(\?|$)/, /^rpc\/yard_cars_put$/, /^rpc\/sjwd_login$/, /^rpc\/sjwd_logout$/]

/** true = คำขอนี้ถูกกันระหว่างซ้อม (ทดสอบได้โดยไม่ต้องมี fetch จริง) */
export function rehearsalBlocks(url: string, method: string | undefined): boolean {
  const m = (method ?? 'GET').toUpperCase()
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return false
  const i = url.indexOf('/rest/v1/')
  if (i < 0) return true // storage / functions / อื่น ๆ ที่เขียน — กันหมด
  const path = url.slice(i + '/rest/v1/'.length)
  return !WRITE_OK.some((re) => re.test(path))
}

export const rehearsalFetch: typeof fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  const method = init?.method ?? (typeof input === 'object' && 'method' in input ? input.method : 'GET')
  if (rehearsalBlocks(url, method)) {
    console.warn('[rehearse] กันการเขียน', method, url.replace(/^https?:\/\/[^/]+/, ''))
    return new Response(JSON.stringify({ code: 'REHEARSE', message: 'ซ้อม yard_cars: เครื่องนี้ไม่เขียนตารางที่ใช้ร่วมกับหน้างาน', details: null, hint: null }),
      { status: 403, headers: { 'content-type': 'application/json' } })
  }
  return fetch(input, init)
}
