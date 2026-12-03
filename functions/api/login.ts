// Cloudflare Pages Function — sign in and get a Supabase Auth session (security phase 2).
//
//   POST /api/login   { username, password }
//     → 200 { user, token, session: { access_token, refresh_token, expires_at } }
//     → 401 wrong username/password · 501 not set up yet (app keeps the old login)
//
// Why a server function: passwords are stored as SHA-256 in app_users, which
// Supabase Auth can't import. So the password is still checked by the existing
// sjwd_login RPC, and this function then signs the person in to Supabase Auth
// as a "shadow" auth user. Staff keep their passwords; nothing changes for them.
//
// The shadow user:
//   - id     = UUID v5 of "<tenant>:<app_users.id>". It is deterministic, so no
//              mapping table is needed and the same person always gets the same auth user.
//   - email  = <app user id>@<tenant>.yard.invalid (never receives mail)
//   - password = HMAC(LOGIN_PEPPER, id). Only this function knows it; the
//              person's real password never goes to Supabase Auth.
//   - app_metadata = { tenant, role, app_user_id } — RLS policies read
//              auth.jwt()->'app_metadata'->>'tenant', so one Supabase project
//              can hold several companies (one schema each) later.
//
// One-time setup: Cloudflare Pages → byd-yard-sjwd → Settings → Variables, add
//   SUPABASE_URL, SUPABASE_ANON_KEY            (already set for the photo API)
//   SUPABASE_SERVICE_ROLE_KEY  (secret)        Supabase → Settings → API
//   LOGIN_PEPPER               (secret)        any long random string, never change it
//   TENANT_ID   (optional, default "sjwd") · DB_SCHEMA (optional, default "public")

interface Env {
  SUPABASE_URL?: string
  SUPABASE_ANON_KEY?: string
  SUPABASE_SERVICE_ROLE_KEY?: string
  LOGIN_PEPPER?: string
  TENANT_ID?: string
  DB_SCHEMA?: string
}
type Ctx = { request: Request; env: Env }

type AppUser = { id: string; name: string; role: string; username: string; active: boolean; token: string }

// fixed namespace for the shadow-user ids (random, generated once — never change)
const NAMESPACE = '6f1c2b0e-8d4a-4f3e-9b7a-2c5d1e0f4a93'

export const onRequestPost = async ({ request, env }: Ctx): Promise<Response> => {
  const { SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, LOGIN_PEPPER } = env
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY || !SUPABASE_SERVICE_ROLE_KEY || !LOGIN_PEPPER) {
    return new Response('login service not configured', { status: 501 })
  }
  const tenant = env.TENANT_ID || 'sjwd'
  const schema = env.DB_SCHEMA || 'public'
  const base = SUPABASE_URL.replace(/\/$/, '')

  let body: { username?: unknown; password?: unknown }
  try { body = await request.json() } catch { return new Response('bad request', { status: 400 }) }
  const username = typeof body.username === 'string' ? body.username : ''
  const password = typeof body.password === 'string' ? body.password : ''
  if (!username || !password) return new Response('bad request', { status: 400 })

  // 1. the existing password check (also creates the legacy session token the
  //    admin RPCs still use)
  const rpc = await fetch(`${base}/rest/v1/rpc/sjwd_login`, {
    method: 'POST',
    headers: {
      apikey: SUPABASE_ANON_KEY, authorization: `Bearer ${SUPABASE_ANON_KEY}`,
      'content-type': 'application/json', 'content-profile': schema, 'accept-profile': schema,
    },
    body: JSON.stringify({ p_username: username, p_password: password }),
  })
  if (!rpc.ok) return new Response('login check failed', { status: 503 })
  const user = (await rpc.json()) as AppUser | null
  if (!user) return new Response('wrong username or password', { status: 401 })

  // 2. make sure the shadow auth user exists with the current role
  const id = await uuidV5(NAMESPACE, `${tenant}:${user.id}`)
  const email = `${user.id.toLowerCase().replace(/[^a-z0-9._-]/g, '-')}@${tenant}.yard.invalid`
  const shadowPassword = await hmacHex(LOGIN_PEPPER, id)
  const app_metadata = { tenant, role: user.role, app_user_id: user.id }
  const admin = { apikey: SUPABASE_SERVICE_ROLE_KEY, authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`, 'content-type': 'application/json' }

  const upd = await fetch(`${base}/auth/v1/admin/users/${id}`, {
    method: 'PUT', headers: admin, body: JSON.stringify({ app_metadata, password: shadowPassword }),
  })
  if (upd.status === 404) {
    const created = await fetch(`${base}/auth/v1/admin/users`, {
      method: 'POST', headers: admin,
      body: JSON.stringify({ id, email, password: shadowPassword, email_confirm: true, app_metadata, user_metadata: { name: user.name } }),
    })
    if (!created.ok) return new Response(`auth user create failed ${created.status}`, { status: 502 })
  } else if (!upd.ok) {
    return new Response(`auth user update failed ${upd.status}`, { status: 502 })
  }

  // 3. sign in as the shadow user → JWT carrying app_metadata.tenant
  const tok = await fetch(`${base}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: SUPABASE_ANON_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: shadowPassword }),
  })
  if (!tok.ok) return new Response(`auth sign-in failed ${tok.status}`, { status: 502 })
  const s = (await tok.json()) as { access_token: string; refresh_token: string; expires_at?: number; expires_in?: number }

  const { token, ...profile } = user
  return Response.json({
    user: profile,
    token,
    session: {
      access_token: s.access_token,
      refresh_token: s.refresh_token,
      expires_at: s.expires_at ?? Math.floor(Date.now() / 1000) + (s.expires_in ?? 3600),
    },
  })
}

/** RFC 4122 version-5 UUID (SHA-1 of namespace + name). */
export async function uuidV5(namespace: string, name: string): Promise<string> {
  const ns = Uint8Array.from(namespace.replace(/-/g, '').match(/../g)!.map(h => parseInt(h, 16)))
  const data = new Uint8Array([...ns, ...new TextEncoder().encode(name)])
  const h = new Uint8Array(await crypto.subtle.digest('SHA-1', data)).slice(0, 16)
  h[6] = (h[6] & 0x0f) | 0x50
  h[8] = (h[8] & 0x3f) | 0x80
  const hex = [...h].map(b => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

async function hmacHex(secret: string, msg: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(msg)))
  return [...sig].map(b => b.toString(16).padStart(2, '0')).join('')
}
