// Cloudflare Pages Function — the link printed in a charger's QR sticker (07/12).
//
//   POST /api/ev-qr/link   { site, head }   header x-sjwd-token = a logged-in app session
//     → 200 { link }   · 401 not logged in · 501 not set up
//
// Only someone logged in to the app can make a sticker; the sticker itself then works without login
// (see ./index.ts). The key never leaves the server except inside that link.

import { evQrKey, evQrLink, validHead } from '../../../src/lib/evQr'

interface Env { SUPABASE_URL?: string; SUPABASE_ANON_KEY?: string; LOGIN_PEPPER?: string; EV_QR_SECRET?: string }
type Ctx = { request: Request; env: Env }

export const onRequestPost = async ({ request, env }: Ctx): Promise<Response> => {
  if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY || !(env.EV_QR_SECRET || env.LOGIN_PEPPER)) return new Response('not configured', { status: 501 })
  const token = request.headers.get('x-sjwd-token') || ''
  if (!token) return new Response('login required', { status: 401 })
  const ok = await fetch(`${env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/rpc/sjwd_session_ok`, {
    method: 'POST',
    headers: { apikey: env.SUPABASE_ANON_KEY, authorization: `Bearer ${env.SUPABASE_ANON_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({ p_token: token }),
  }).then((r) => (r.ok ? r.json() : false)).catch(() => false)
  if (ok !== true) return new Response('login required', { status: 401 })

  let body: { site?: unknown; head?: unknown }
  try { body = await request.json() } catch { return new Response('bad request', { status: 400 }) }
  const site = typeof body.site === 'string' ? body.site : ''
  const head = validHead(body.head)
  if (!site || !head) return new Response('bad request', { status: 400 })
  const k = await evQrKey((env.EV_QR_SECRET || env.LOGIN_PEPPER)!, site, head)
  return Response.json({ link: evQrLink(new URL(request.url).origin, site, head, k) }, { headers: { 'cache-control': 'no-store' } })
}
