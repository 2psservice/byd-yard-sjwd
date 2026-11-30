// Cloudflare Pages Function — AI reads a photo of the car's instrument cluster.
//
//   POST /api/dash-read   body = image blob (jpeg/png/webp, ≤ 2 MB)
//                         → { soc, odo, unit, FL, FR, RL, RR, readable, note }
//
// PM / PDI / FINAL staff photograph the dashboard instead of typing SOC, ODO
// and the four tyre pressures (typed values were being made up — "320" on
// almost every car). The app fills the fields from this answer; staff still
// press Save, and any value they change is marked "แก้มือ".
//
// One-time setup: Cloudflare Pages → byd-yard-sjwd → Settings → Variables →
// add secret ANTHROPIC_API_KEY (from platform.claude.com, with a spend limit).
// SUPABASE_URL / SUPABASE_ANON_KEY must be set too (login check). Until the key
// exists this API answers 501 and staff type the values as before.

import Anthropic from '@anthropic-ai/sdk'
import { sessionOk } from './photos/[[path]]' // shared 5-min token cache

interface Env {
  ANTHROPIC_API_KEY?: string
  SUPABASE_URL?: string
  SUPABASE_ANON_KEY?: string
}
type Ctx = { request: Request; env: Env }

export type DashReading = {
  soc: number | null
  odo: number | null
  unit: 'psi' | 'kPa' | 'bar' | null
  FL: number | null
  FR: number | null
  RL: number | null
  RR: number | null
  readable: boolean
  note: string
}

const MAX_BYTES = 2 * 1024 * 1024
const TYPES = new Set(['image/jpeg', 'image/png', 'image/webp'])
const MODEL = 'claude-opus-5-5'

const num = { anyOf: [{ type: 'number' }, { type: 'null' }] }
const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['soc', 'odo', 'unit', 'FL', 'FR', 'RL', 'RR', 'readable', 'note'],
  properties: {
    soc: num, odo: num,
    unit: { anyOf: [{ type: 'string', enum: ['psi', 'kPa', 'bar'] }, { type: 'null' }] },
    FL: num, FR: num, RL: num, RR: num,
    readable: { type: 'boolean' },
    note: { type: 'string' },
  },
}

const PROMPT = `This is a photo of a BYD car's instrument cluster, taken by yard staff.
Read these values exactly as displayed:
- soc: battery state of charge in % (the number next to the battery icon, e.g. "46%" → 46).
- odo: the odometer, labelled "ODO", in km. Never use TRIP A/TRIP B or the remaining driving range (the large "km" number) as odo.
- FL, FR, RL, RR: tyre pressures. The car icon points up (front). Left side of the icon = FL (upper) and RL (lower); right side = FR (upper) and RR (lower). Use the pressure number, not the °C temperature below it.
- unit: the pressure unit shown (psi, kPa or bar).
If a value is not visible, cut off, blurred, or you are not sure, return null for it. Do not guess.
readable: false if this is not an instrument cluster or nothing could be read.
note: one short sentence in Thai only when something is missing or unclear, otherwise "".`

export const onRequestPost = async ({ request, env }: Ctx): Promise<Response> => {
  if (!env.ANTHROPIC_API_KEY) return new Response('AI not configured', { status: 501 })
  // Every call spends API credit, so the login check is required here (unlike
  // the photo upload, which skips it when the Supabase vars are missing).
  if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY) return new Response('session check not configured', { status: 503 })
  const token = request.headers.get('x-sjwd-token') || ''
  let ok = false
  try { ok = !!token && await sessionOk(env, token) } catch { return new Response('session check failed', { status: 503 }) }
  if (!ok) return new Response('login required', { status: 401 })
  const ct = (request.headers.get('content-type') || '').split(';')[0].trim()
  if (!TYPES.has(ct)) return new Response('unsupported type', { status: 415 })
  const buf = await request.arrayBuffer()
  if (!buf.byteLength || buf.byteLength > MAX_BYTES) return new Response('bad size', { status: 413 })

  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 0, timeout: 40_000 })
  let res: Anthropic.Beta.BetaMessage
  try {
    res = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 4000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
      messages: [{
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: ct as 'image/jpeg', data: toBase64(buf) } },
          { type: 'text', text: PROMPT },
        ],
      }],
    })
  } catch (e) {
    const status = e instanceof Anthropic.APIError ? e.status : undefined
    return new Response(`AI error ${status ?? ''}`.trim(), { status: 502 })
  }
  if (res.stop_reason !== 'end_turn') return new Response(`AI stopped: ${res.stop_reason}`, { status: 502 })
  const text = res.content.flatMap(b => (b.type === 'text' ? [b.text] : [])).join('')
  let parsed: DashReading
  try { parsed = JSON.parse(text) } catch { return new Response('AI bad output', { status: 502 }) }
  return Response.json(clean(parsed))
}

/** กันค่าหลุดโลก: เลขต้องเป็นจำนวนจริงในช่วงที่หน้าปัดแสดงได้ */
function clean(r: DashReading): DashReading {
  const inRange = (v: unknown, lo: number, hi: number) =>
    typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : null
  const unit = r.unit === 'psi' || r.unit === 'kPa' || r.unit === 'bar' ? r.unit : null
  const tireMax = unit === 'kPa' ? 600 : unit === 'bar' ? 6 : 90
  const tire = (v: unknown) => inRange(v, 0, tireMax)
  return {
    soc: inRange(r.soc, 0, 100),
    odo: inRange(r.odo, 0, 1_000_000),
    unit,
    FL: tire(r.FL), FR: tire(r.FR), RL: tire(r.RL), RR: tire(r.RR),
    readable: r.readable === true,
    note: typeof r.note === 'string' ? r.note.slice(0, 200) : '',
  }
}

function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf)
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}
