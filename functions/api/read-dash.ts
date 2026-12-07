// Cloudflare Pages Function — read the instrument-cluster photo with Claude (04/12).
//
//   POST /api/read-dash   body = JPEG / PNG / WebP image (the "ถ่ายหน้าปัด" photo)
//     → 200 { reading: { soc, odoKm, tire: { fl, fr, rl, rr }, tireUnit }, usage }
//     → 501 not set up (no ANTHROPIC_API_KEY) — the app keeps working, staff type the values
//     → 401 not logged in · 413 too big · 415 not an image · 502 the model call failed
//
// The reading only PRE-FILLS the PM / PDI / Final Check form. Staff still look at the
// photo and can change every number before Save — the photo stays the evidence.
// Only what is visible on the screen is returned; anything not shown comes back null
// (the 12V battery is never on the cluster, so it is not asked for).
//
// One-time setup: Cloudflare Pages → byd-yard-sjwd → Settings → Variables and Secrets
//   ANTHROPIC_API_KEY (secret)   a Claude API key — never put it in the repo or in chat
//   SUPABASE_URL, SUPABASE_ANON_KEY   (already set for the photo API) — used to check the
//                                     caller is logged in, so the key cannot be spent by strangers

import Anthropic from '@anthropic-ai/sdk'
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod'
import { z } from 'zod'

interface Env {
  ANTHROPIC_API_KEY?: string
  SUPABASE_URL?: string
  SUPABASE_ANON_KEY?: string
}
type Ctx = { request: Request; env: Env }

const MODEL = 'claude-opus-5-5'
const MAX_BYTES = 2 * 1024 * 1024 // the app sends a ~1280 px JPEG, 100–300 KB
const TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const
type ImageType = (typeof TYPES)[number]

const Reading = z.object({
  soc: z.number().nullable().describe('High-voltage (traction) battery state of charge in percent, e.g. 28. null if not shown.'),
  odo_km: z.number().nullable().describe('Odometer total in km (the value labelled ODO). Not the remaining range, not a trip meter. null if not shown.'),
  tire_fl: z.number().nullable().describe('Front-left tyre pressure, the number exactly as displayed. null if not shown.'),
  tire_fr: z.number().nullable().describe('Front-right tyre pressure. null if not shown.'),
  tire_rl: z.number().nullable().describe('Rear-left tyre pressure. null if not shown.'),
  tire_rr: z.number().nullable().describe('Rear-right tyre pressure. null if not shown.'),
  tire_unit: z.enum(['kPa', 'psi', 'bar']).nullable().describe('Unit printed next to the tyre pressures. null if no tyre pressures are shown.'),
})

const SYSTEM = `You read photos of a car's instrument cluster (mostly BYD / DENZA electric and plug-in hybrid cars, screens in Thai, English or Chinese) taken by yard staff during an inspection. Your reading pre-fills an inspection form that a person then checks against the same photo.

Report only numbers you can actually see on the screen. A wrong number is worse than a missing one: if a value is not on this screen, is cut off, or is too blurred or washed out by glare to read with confidence, return null for it. Never estimate, and never carry a value over from what is typical.

What to look for:
- soc: the traction-battery charge in percent (a number followed by %, usually next to a battery icon or shown large on a charging screen).
- odo_km: the odometer, labelled ODO. Screens also show a remaining range in km (next to a battery or fuel-pump icon) and sometimes a trip distance; those are not the odometer.
- Tyre pressures: four numbers placed around a top-down car outline. Front tyres are the pair at the nose of the outline, rear at the tail; left and right are the car's own left and right as drawn (left side of the outline is the car's left). Report each number exactly as displayed and the unit printed beside it. Small numbers followed by °C next to the pressures are tyre temperatures, not pressures.`

// a checked login is remembered briefly per isolate — a line of cars does not hit the database on every photo
const OK_TTL_MS = 5 * 60_000
const okTokens = new Map<string, number>()
async function sessionOk(env: Env, token: string): Promise<boolean> {
  const at = okTokens.get(token)
  if (at && Date.now() - at < OK_TTL_MS) return true
  const res = await fetch(`${env.SUPABASE_URL!.replace(/\/$/, '')}/rest/v1/rpc/sjwd_session_ok`, {
    method: 'POST',
    headers: { apikey: env.SUPABASE_ANON_KEY!, authorization: `Bearer ${env.SUPABASE_ANON_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({ p_token: token }),
  })
  if (!res.ok) throw new Error(`session check ${res.status}`)
  const ok = (await res.json()) === true
  if (ok) okTokens.set(token, Date.now())
  return ok
}

function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf)
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}

export const onRequestPost = async ({ request, env }: Ctx): Promise<Response> => {
  if (!env.ANTHROPIC_API_KEY) return new Response('dashboard reading not configured', { status: 501 })
  // the key costs money per photo: only a logged-in app session may use it
  if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY) return new Response('session check not configured', { status: 501 })
  const token = request.headers.get('x-sjwd-token') || ''
  let ok = false
  try { ok = !!token && await sessionOk(env, token) } catch { return new Response('session check failed', { status: 503 }) }
  if (!ok) return new Response('login required', { status: 401 })

  const ct = (request.headers.get('content-type') || '').split(';')[0].trim() as ImageType
  if (!TYPES.includes(ct)) return new Response('unsupported type', { status: 415 })
  const buf = await request.arrayBuffer()
  if (!buf.byteLength || buf.byteLength > MAX_BYTES) return new Response('bad size', { status: 413 })

  // one try, 25 s: the app waits 30 s for this function, then lets staff type the values
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 0, timeout: 25_000 })
  try {
    const res = await client.beta.messages.parse({
      model: MODEL,
      max_tokens: 4096,
      // reading a few numbers off a screen is a simple task — low effort keeps each photo fast and cheap
      output_config: { effort: 'low', format: betaZodOutputFormat(Reading) },
      // if the safety classifier ever declines a photo, the API retries on its default fallback model
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: SYSTEM,
      messages: [{
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: ct, data: toBase64(buf) } },
          { type: 'text', text: 'Read this instrument-cluster photo.' },
        ],
      }],
    })
    const r = res.parsed_output
    if (res.stop_reason === 'refusal' || !r) return new Response('could not read the photo', { status: 502 })
    return Response.json({
      reading: {
        soc: r.soc, odoKm: r.odo_km,
        tire: { fl: r.tire_fl, fr: r.tire_fr, rl: r.tire_rl, rr: r.tire_rr },
        tireUnit: r.tire_unit,
      },
      // token counts of this call — lets the real cost per photo be measured
      usage: { model: res.model, input: res.usage.input_tokens, output: res.usage.output_tokens },
    })
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) return new Response('Claude API key rejected', { status: 502 })
    if (err instanceof Anthropic.RateLimitError) return new Response('Claude API rate limited', { status: 429 })
    if (err instanceof Anthropic.APIError) return new Response(`Claude API error ${err.status ?? ''}`.trim(), { status: 502 })
    return new Response('dashboard reading failed', { status: 502 })
  }
}
