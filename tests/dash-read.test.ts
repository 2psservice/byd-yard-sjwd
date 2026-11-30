import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * รูปหน้าปัด → AI อ่าน SOC / ODO / ลมยาง 4 ล้อ (functions/api/dash-read.ts)
 * และฝั่งแอปที่แปลงคำตอบเป็นช่องในฟอร์ม + บันทึกว่าช่องไหนถูกแก้มือ (src/lib/dashRead.ts)
 */
const create = vi.fn()
// an outage is thrown from a plain function, not from the vi.fn — vitest
// reports an error thrown by a mock as a test failure even when it is caught
let outage: Error | null = null
vi.mock('@anthropic-ai/sdk', () => {
  class APIError extends Error { status?: number }
  class Anthropic {
    static APIError = APIError
    beta = { messages: { create: async (args: unknown) => { if (outage) throw outage; return create(args) } } }
  }
  return { default: Anthropic }
})

const { onRequestPost } = await import('../functions/api/dash-read')
const { readingToFields, dashSource, fieldTag, toTireUnit } = await import('../src/lib/dashRead')

const SB = { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_ANON_KEY: 'anon' }
const env = (extra: Record<string, string> = {}) => ({ ANTHROPIC_API_KEY: 'sk-test', ...SB, ...extra })
// the session RPC says yes to token "good"
const sessionRpc = () => vi.spyOn(globalThis, 'fetch').mockImplementation(async (_u, init) =>
  new Response(JSON.stringify(JSON.parse(String((init as RequestInit).body)).p_token === 'good')))
const req = (body: BodyInit = new Uint8Array([1, 2, 3]), type = 'image/jpeg', token = 'good') =>
  new Request('https://app/api/dash-read', { method: 'POST', body, headers: { 'content-type': type, ...(token ? { 'x-sjwd-token': token } : {}) } })
const aiSays = (json: object, stop = 'end_turn') =>
  create.mockResolvedValue({ stop_reason: stop, content: [{ type: 'text', text: JSON.stringify(json) }] })

// the reference photo the yard sent: SOC 46 %, ODO 33131 km, 37/36/37/36 psi
const PHOTO_ANSWER = { soc: 46, odo: 33131, unit: 'psi', FL: 37, FR: 36, RL: 37, RR: 36, readable: true, note: '' }

describe('POST /api/dash-read', () => {
  beforeEach(() => { create.mockReset(); sessionRpc() })
  afterEach(() => vi.restoreAllMocks())

  it('ตั้ง API key แต่ไม่ได้ตั้งตัวตรวจเซสชัน → 503 (ไม่ยอมเปิดให้ใครก็ได้ใช้เครดิต)', async () => {
    const res = await onRequestPost({ request: req(), env: { ANTHROPIC_API_KEY: 'sk-test' } })
    expect(res.status).toBe(503); expect(create).not.toHaveBeenCalled()
  })

  it('ยังไม่ตั้ง API key → 501 (แอปกลับไปกรอกเอง)', async () => {
    const res = await onRequestPost({ request: req(), env: {} })
    expect(res.status).toBe(501); expect(create).not.toHaveBeenCalled()
  })

  it('โทเค็นใช้ไม่ได้ → 401', async () => {
    const res = await onRequestPost({ request: req(undefined, 'image/jpeg', 'bad'), env: env() })
    expect(res.status).toBe(401); expect(create).not.toHaveBeenCalled()
  })

  it('ไฟล์ไม่ใช่รูป → 415 · รูปใหญ่เกิน 2 MB → 413', async () => {
    expect((await onRequestPost({ request: req(undefined, 'text/plain'), env: env() })).status).toBe(415)
    expect((await onRequestPost({ request: req(new Uint8Array(2 * 1024 * 1024 + 1)), env: env() })).status).toBe(413)
    expect(create).not.toHaveBeenCalled()
  })

  it('อ่านรูปตัวอย่าง → ค่าครบ ส่งรูปเป็น base64 ด้วย Opus 5.5 + structured output', async () => {
    aiSays(PHOTO_ANSWER)
    const res = await onRequestPost({ request: req(), env: env() })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(PHOTO_ANSWER)
    const args = create.mock.calls[0][0]
    expect(args.model).toBe('claude-opus-5-5')
    expect(args.output_config.format.type).toBe('json_schema')
    expect(args.messages[0].content[0]).toMatchObject({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'AQID' } })
  })

  it('ค่าหลุดโลกถูกตัดทิ้งเป็น null (ไม่เดา)', async () => {
    aiSays({ ...PHOTO_ANSWER, soc: 146, odo: -5, FL: 900 })
    const out = await (await onRequestPost({ request: req(), env: env() })).json() as Record<string, unknown>
    expect(out).toMatchObject({ soc: null, odo: null, FL: null, FR: 36 })
  })

  it('AI ปฏิเสธ / ตอบไม่จบ → 502', async () => {
    aiSays(PHOTO_ANSWER, 'refusal')
    expect((await onRequestPost({ request: req(), env: env() })).status).toBe(502)
    aiSays(PHOTO_ANSWER, 'max_tokens')
    expect((await onRequestPost({ request: req(), env: env() })).status).toBe(502)
  })

  it('เรียก AI ไม่สำเร็จ (API ล่ม) → 502', async () => {
    outage = new Error('down')
    try {
      expect((await onRequestPost({ request: req(), env: env() })).status).toBe(502)
    } finally { outage = null }
  })
})

describe('แปลงคำตอบ AI เป็นช่องในฟอร์ม', () => {
  it('รูปตัวอย่าง → SOC 46 · Mileage 33131 · ลม 37/36/37/36 psi', () => {
    expect(readingToFields(PHOTO_ANSWER as never)).toEqual({
      '% SOC': '46', Mileage: '33131',
      'Tire Pressure FL': '37', 'Tire Pressure FR': '36', 'Tire Pressure RL': '37', 'Tire Pressure RR': '36',
    })
  })

  it('ช่องที่อ่านไม่ได้ (null) ไม่ถูกเติม — ปล่อยให้กรอกเอง', () => {
    const f = readingToFields({ ...PHOTO_ANSWER, odo: null, RR: null } as never)
    expect(f).not.toHaveProperty('Mileage'); expect(f).not.toHaveProperty('Tire Pressure RR')
  })

  it('หน้าปัดแสดง kPa / bar → แปลงเป็น psi', () => {
    expect(toTireUnit(250, 'kPa')).toBe(36)
    expect(toTireUnit(2.5, 'bar')).toBe(36)
    expect(toTireUnit(37, 'psi')).toBe(37)
  })
})

describe('บันทึกว่าช่องไหน AI อ่าน ช่องไหนแก้มือ', () => {
  const ai = readingToFields(PHOTO_ANSWER as never)

  it('ไม่แก้อะไร → "AI"', () => {
    expect(dashSource(ai, { ...ai, 'Voltage of 12V': '12.6' })).toBe('AI')
  })

  it('แก้ลม FL เป็น 320 และลบเลขไมล์ → ระบุชื่อช่องที่แก้', () => {
    expect(dashSource(ai, { ...ai, 'Tire Pressure FL': '320', Mileage: '' })).toBe('AI · แก้มือ: Mileage,FL')
  })

  it('ไม่ได้ถ่ายรูป → ว่าง', () => {
    expect(dashSource({}, { '% SOC': '50' })).toBe('')
  })

  it('ป้ายข้างช่อง: AI / แก้มือ / ไม่มีป้ายถ้าไม่ได้มาจาก AI', () => {
    expect(fieldTag(ai, '% SOC', '46')).toBe('AI')
    expect(fieldTag(ai, '% SOC', '50')).toBe('แก้มือ')
    expect(fieldTag(ai, 'Voltage of 12V', '12.6')).toBeUndefined()
  })
})
