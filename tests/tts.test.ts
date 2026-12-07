import { afterEach, describe, expect, it, vi } from 'vitest'

describe('เสียงพูดธรรมชาติ (cloud) — ฝั่งแอป', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.resetModules() })
  it('ประโยคเดิมไม่ดึงซ้ำ (จำไว้ในเครื่อง) · ส่ง token ที่ล็อกอิน', async () => {
    const fetchMock = vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const { fetchSpeech, setTtsSessionToken } = await import('../src/lib/tts')
    setTtsSessionToken(() => 'tok')
    const a = await fetchSpeech('ค่าลมยาง ล้อหน้าขวา 30 พี เอส ไอ ต่ำกว่ามาตรฐาน')
    const b = await fetchSpeech('ค่าลมยาง ล้อหน้าขวา 30 พี เอส ไอ ต่ำกว่ามาตรฐาน')
    expect(a?.byteLength).toBe(3); expect(b?.byteLength).toBe(3)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect((init.headers as Record<string, string>)['x-sjwd-token']).toBe('tok')
  })
  it('ยังไม่ได้ตั้งค่า (501) → null และไม่ถามซ้ำจนเปิดแอปใหม่ · เน็ตหลุด → null', async () => {
    const fetchMock = vi.fn(async () => new Response('voice not configured', { status: 501 }))
    vi.stubGlobal('fetch', fetchMock)
    const { fetchSpeech } = await import('../src/lib/tts')
    expect(await fetchSpeech('แบตเตอรี่ 18 เปอร์เซ็นต์ ต่ำกว่ามาตรฐาน')).toBeNull()
    expect(await fetchSpeech('เลขไมล์ 40 กิโลเมตร เกินมาตรฐาน')).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    vi.resetModules()
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline') }))
    const again = await import('../src/lib/tts')
    expect(await again.fetchSpeech('x')).toBeNull()
  })
})
