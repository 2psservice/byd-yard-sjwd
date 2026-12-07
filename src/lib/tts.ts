/**
 * Natural Thai voice for the warnings (07/12): the sentence is spoken by a neural voice in the cloud
 * (/api/tts → Azure, cached in R2), decoded here and played through the app's Web Audio context
 * (already unlocked by the first tap, so it plays even though it arrives after a network trip).
 * Not set up / offline / slow → null, and the caller falls back to the phone's own voice.
 */
const TTS_URL = '/api/tts'
const TIMEOUT_MS = 4500

let sessionToken: () => string | null = () => null
export function setTtsSessionToken(get: () => string | null): void { sessionToken = get }

/** sentence → mp3 bytes, for this app session (the same warning comes back car after car) */
const bytes = new Map<string, ArrayBuffer>()
/** set after a 501: the voice is not set up — stop asking until the app reloads */
let notConfigured = false

export async function fetchSpeech(text: string): Promise<ArrayBuffer | null> {
  if (!text || notConfigured || typeof fetch === 'undefined') return null
  const hit = bytes.get(text)
  if (hit) return hit.slice(0)
  try {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
    const tok = sessionToken()
    const res = await fetch(TTS_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(tok ? { 'x-sjwd-token': tok } : {}) },
      body: JSON.stringify({ text }),
      signal: ctrl.signal,
    })
    clearTimeout(timer)
    if (res.status === 501) { notConfigured = true; return null }
    if (!res.ok) return null
    const buf = await res.arrayBuffer()
    if (!buf.byteLength) return null
    bytes.set(text, buf)
    return buf.slice(0)
  } catch {
    return null
  }
}
