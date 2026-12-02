import { afterEach, describe, expect, it, vi } from 'vitest'
import { onRequestPost, uuidV5 } from '../functions/api/login'

/**
 * Security phase 2 · /api/login: the password is still checked by sjwd_login, then the person
 * signs in to Supabase Auth as a "shadow" user whose JWT carries the tenant. Nothing in the
 * running app calls this yet — it is unused until the app switches over.
 */
const env = {
  SUPABASE_URL: 'https://x.supabase.co', SUPABASE_ANON_KEY: 'anon',
  SUPABASE_SERVICE_ROLE_KEY: 'service', LOGIN_PEPPER: 'pepper',
}
const req = (body: unknown) => new Request('https://app/api/login', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })
const USER = { id: 'u7', name: 'สมชาย', role: 'pm', username: 'somchai', active: true, token: 'legacy-tok' }

type Call = { url: string; method: string; headers: Record<string, string>; body: any }
function server(opts: { user?: typeof USER | null; authUserExists?: boolean } = {}) {
  const calls: Call[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input), method = init?.method ?? 'GET'
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>))
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    calls.push({ url, method, headers, body })
    if (url.endsWith('/rpc/sjwd_login')) return Response.json(opts.user === undefined ? USER : opts.user)
    if (url.includes('/auth/v1/admin/users/') && method === 'PUT') return new Response('{}', { status: opts.authUserExists ? 200 : 404 })
    if (url.endsWith('/auth/v1/admin/users') && method === 'POST') return new Response('{}', { status: 200 })
    if (url.includes('/auth/v1/token?grant_type=password')) return Response.json({ access_token: 'jwt', refresh_token: 'rt', expires_at: 2000000000 })
    return new Response('unexpected', { status: 500 })
  })
  return calls
}

describe('POST /api/login', () => {
  afterEach(() => vi.restoreAllMocks())

  it('ยังไม่ได้ตั้ง service key / pepper → 501 (แอปใช้ล็อกอินแบบเดิมต่อ)', async () => {
    const res = await onRequestPost({ request: req({ username: 'a', password: 'b' }), env: { SUPABASE_URL: env.SUPABASE_URL, SUPABASE_ANON_KEY: 'anon' } })
    expect(res.status).toBe(501)
  })

  it('ไม่ส่งชื่อ/รหัส → 400', async () => {
    server()
    expect((await onRequestPost({ request: req({ username: 'a' }), env })).status).toBe(400)
  })

  it('รหัสผิด → 401 และไม่แตะ Supabase Auth', async () => {
    const calls = server({ user: null })
    const res = await onRequestPost({ request: req({ username: 'somchai', password: 'x' }), env })
    expect(res.status).toBe(401)
    expect(calls.filter(c => c.url.includes('/auth/v1/'))).toHaveLength(0)
  })

  it('ล็อกอินครั้งแรก → สร้าง shadow user (tenant ใน app_metadata) แล้วคืน JWT + โทเค็นเดิม', async () => {
    const calls = server({ authUserExists: false })
    const res = await onRequestPost({ request: req({ username: 'somchai', password: 'pw' }), env })
    expect(res.status).toBe(200)
    const out = await res.json() as any
    expect(out).toEqual({
      user: { id: 'u7', name: 'สมชาย', role: 'pm', username: 'somchai', active: true },
      token: 'legacy-tok',
      session: { access_token: 'jwt', refresh_token: 'rt', expires_at: 2000000000 },
    })
    const create = calls.find(c => c.method === 'POST' && c.url.endsWith('/auth/v1/admin/users'))!
    expect(create.headers.authorization).toBe('Bearer service')
    expect(create.body).toMatchObject({
      id: await uuidV5('6f1c2b0e-8d4a-4f3e-9b7a-2c5d1e0f4a93', 'sjwd:u7'),
      email: 'u7@sjwd.yard.invalid', email_confirm: true,
      app_metadata: { tenant: 'sjwd', role: 'pm', app_user_id: 'u7' },
    })
    // the person's real password never goes to Supabase Auth
    expect(JSON.stringify(calls.filter(c => c.url.includes('/auth/v1/')).map(c => c.body))).not.toContain('"pw"')
  })

  it('ล็อกอินครั้งต่อไป → อัปเดต role ที่ user เดิม ไม่สร้างซ้ำ', async () => {
    const calls = server({ authUserExists: true })
    expect((await onRequestPost({ request: req({ username: 'somchai', password: 'pw' }), env })).status).toBe(200)
    expect(calls.some(c => c.method === 'POST' && c.url.endsWith('/auth/v1/admin/users'))).toBe(false)
    expect(calls.find(c => c.method === 'PUT')!.body.app_metadata).toEqual({ tenant: 'sjwd', role: 'pm', app_user_id: 'u7' })
  })

  it('tenant / schema จาก env → ถาม sjwd_login ใน schema นั้น และ id แยกจาก tenant อื่น', async () => {
    const calls = server({ authUserExists: false })
    await onRequestPost({ request: req({ username: 'somchai', password: 'pw' }), env: { ...env, TENANT_ID: 'acme', DB_SCHEMA: 't_acme' } })
    const rpc = calls.find(c => c.url.endsWith('/rpc/sjwd_login'))!
    expect(rpc.headers['content-profile']).toBe('t_acme')
    const create = calls.find(c => c.method === 'POST' && c.url.endsWith('/auth/v1/admin/users'))!
    expect(create.body.email).toBe('u7@acme.yard.invalid')
    expect(create.body.id).not.toBe(await uuidV5('6f1c2b0e-8d4a-4f3e-9b7a-2c5d1e0f4a93', 'sjwd:u7'))
  })

  it('uuidV5 ตรงตามมาตรฐาน (ตัวอย่าง RFC: DNS namespace + "www.example.com")', async () => {
    expect(await uuidV5('6ba7b810-9dad-11d1-80b4-00c04fd430c8', 'www.example.com')).toBe('2ed6657d-e927-568b-95e1-2665a8aea6a2')
  })
})
