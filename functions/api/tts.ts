// Cloudflare Pages Function — natural Thai voice for the readings warning (07/12).
//
//   POST /api/tts   { text }   header x-sjwd-token = a logged-in app session
//     → 200 audio/mpeg (the sentence spoken by a neural Thai voice)
//     → 501 not set up (no AZURE_SPEECH_KEY) — the app falls back to the phone's own voice
//     → 401 not logged in · 400 bad text · 502 the speech service failed
//
// Microsoft Azure Speech (neural text-to-speech), female Thai voice "th-TH-PremwadeeNeural".
// Every sentence is kept in R2 after the first time (tts/…mp3): the same warning is never paid for twice,
// and it starts faster the next time.
//
// One-time setup: Cloudflare Pages → byd-yard-sjwd → Settings → Variables and Secrets
//   AZURE_SPEECH_KEY    (secret)  Azure portal → Speech service → Keys and Endpoint → KEY 1
//   AZURE_SPEECH_REGION (text)    the same page → Location/Region, e.g. southeastasia
//   TTS_VOICE           (optional) another Azure voice name; default th-TH-PremwadeeNeural

interface Env {
  AZURE_SPEECH_KEY?: string
  AZURE_SPEECH_REGION?: string
  TTS_VOICE?: string
  SUPABASE_URL?: string
  SUPABASE_ANON_KEY?: string
  PHOTOS?: {
    put(key: string, value: ArrayBuffer, opts?: { httpMetadata?: { contentType?: string } }): Promise<unknown>
    get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>
  }
}
type Ctx = { request: Request; env: Env }

const VOICE = 'th-TH-PremwadeeNeural'
const MAX_CHARS = 400
// Thai, digits, latin letters, spaces and the few marks the warnings use
const SAFE_TEXT = /^[฀-๿0-9A-Za-z .,%()\-:]+$/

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

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** The SSML sent to Azure: a slightly calmer pace, and a short pause between the warnings (" . "). */
export function ttsSsml(text: string, voice = VOICE): string {
  const parts = text.split(/\s+\.\s+/).map((p) => esc(p.trim())).filter(Boolean)
  return `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="th-TH">` +
    `<voice name="${esc(voice)}"><prosody rate="-6%">${parts.join('<break time="450ms"/>')}</prosody></voice></speak>`
}

async function cacheKey(voice: string, text: string): Promise<string> {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`v1|${voice}|${text}`))
  return `tts/${[...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('')}.mp3`
}

const mp3 = (body: ArrayBuffer) => new Response(body, { headers: { 'content-type': 'audio/mpeg', 'cache-control': 'private, max-age=86400' } })

export const onRequestPost = async ({ request, env }: Ctx): Promise<Response> => {
  if (!env.AZURE_SPEECH_KEY) return new Response('voice not configured', { status: 501 })
  // the key costs money per sentence: only a logged-in app session may use it
  if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY) return new Response('session check not configured', { status: 501 })
  const token = request.headers.get('x-sjwd-token') || ''
  let ok = false
  try { ok = !!token && await sessionOk(env, token) } catch { return new Response('session check failed', { status: 503 }) }
  if (!ok) return new Response('login required', { status: 401 })

  let body: { text?: unknown }
  try { body = await request.json() } catch { return new Response('bad request', { status: 400 }) }
  const text = typeof body.text === 'string' ? body.text.trim() : ''
  if (!text || text.length > MAX_CHARS || !SAFE_TEXT.test(text)) return new Response('bad text', { status: 400 })

  const voice = env.TTS_VOICE || VOICE
  const key = await cacheKey(voice, text)
  try { const hit = await env.PHOTOS?.get(key); if (hit) return mp3(await hit.arrayBuffer()) } catch { /* no cache — make it */ }

  const region = (env.AZURE_SPEECH_REGION || 'southeastasia').trim()
  const res = await fetch(`https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`, {
    method: 'POST',
    headers: {
      'Ocp-Apim-Subscription-Key': env.AZURE_SPEECH_KEY,
      'Content-Type': 'application/ssml+xml',
      'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3',
      'User-Agent': 'sjwd-yard-control',
    },
    body: ttsSsml(text, voice),
  })
  if (!res.ok) return new Response(`speech service ${res.status}`, { status: 502 })
  const audio = await res.arrayBuffer()
  if (!audio.byteLength) return new Response('speech service empty', { status: 502 })
  try { await env.PHOTOS?.put(key, audio, { httpMetadata: { contentType: 'audio/mpeg' } }) } catch { /* not cached this time */ }
  return mp3(audio)
}
