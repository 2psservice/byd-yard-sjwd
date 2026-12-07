/**
 * Short alarm sound, spoken Thai warning and vibration for the readings warning (07/12).
 *
 * The voice is the phone's own Thai voice (Web Speech API): iPhone and most Android phones have one.
 * No Thai voice on the phone = the beeps play instead, so the alarm is never silent or gibberish.
 *
 * Built with Web Audio (no sound file to download). Phones only let a page make sound after a tap,
 * so the audio is unlocked on the first touch anywhere in the app; the warning popup itself appears
 * after a scan or a photo, which always follows a tap. No audio (old browser, muted) = silent, never an error.
 */
let ctx: AudioContext | null = null
let unlocked = false

function audio(): AudioContext | null {
  if (ctx) return ctx
  try {
    const AC = (window as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }).AudioContext
      ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    ctx = AC ? new AC() : null
  } catch { ctx = null }
  return ctx
}

/** Call once at start-up: the first tap anywhere unlocks sound for later alarms. */
export function armAlarmSound(): void {
  if (unlocked || typeof window === 'undefined') return
  const unlock = () => {
    const a = audio()
    if (!a) return
    a.resume?.().catch(() => {})
    // a silent blip — iOS needs a sound started inside the tap
    try { const o = a.createOscillator(); const g = a.createGain(); g.gain.value = 0; o.connect(g).connect(a.destination); o.start(); o.stop(a.currentTime + 0.01) } catch { /* ignore */ }
    // iOS also only lets a page speak after it has spoken inside a tap — an empty sentence does it
    try { const ss = window.speechSynthesis; if (ss) ss.speak(new SpeechSynthesisUtterance('')) } catch { /* ignore */ }
    unlocked = true
    window.removeEventListener('pointerdown', unlock, true)
    window.removeEventListener('keydown', unlock, true)
  }
  window.addEventListener('pointerdown', unlock, true)
  window.addEventListener('keydown', unlock, true)
}

/** A Thai voice on this phone: undefined = the list is not loaded yet (try anyway), null = none. */
function thaiVoice(): SpeechSynthesisVoice | null | undefined {
  const ss = typeof window !== 'undefined' ? window.speechSynthesis : undefined
  if (!ss) return null
  const voices = ss.getVoices()
  if (!voices.length) return undefined
  return voices.find(v => /^th(-|_|$)/i.test(v.lang)) ?? null
}
if (typeof window !== 'undefined') try { window.speechSynthesis?.getVoices() } catch { /* start loading the voice list early */ }

/** Say the warning in Thai. false = this phone cannot (no speech / no Thai voice). */
export function speakThai(text: string): boolean {
  const ss = typeof window !== 'undefined' ? window.speechSynthesis : undefined
  if (!ss || !text) return false
  const voice = thaiVoice()
  if (voice === null) return false
  try {
    ss.cancel() // a new warning replaces the one still talking
    const u = new SpeechSynthesisUtterance(text)
    u.lang = 'th-TH'
    if (voice) u.voice = voice
    u.rate = 0.95; u.volume = 1
    ss.speak(u)
    return true
  } catch { return false }
}

let speechTimer: ReturnType<typeof setTimeout> | undefined

/** Stop talking — the popup was closed before the sentence ended. */
export function stopSpeaking(): void {
  clearTimeout(speechTimer)
  try { window.speechSynthesis?.cancel() } catch { /* ignore */ }
}

/**
 * The alarm sound (07/12, "ให้ตกใจ"): a loud two-tone klaxon — four fast warbling bursts that jump
 * between a piercing 1,600 Hz and 1,050 Hz, with two harsh oscillators slightly out of tune so it
 * rasps instead of beeping politely. About 1.3 s. Runs through a compressor so it is as loud as the
 * phone allows without crackling.
 */
export const ALARM_SECONDS = 1.3
const BURSTS = 4, BURST = 0.26, GAP = 0.07, STEP = 0.055

export function scheduleAlarm(a: BaseAudioContext, out: AudioNode, t0: number): void {
  for (let b = 0; b < BURSTS; b++) {
    const s = t0 + b * (BURST + GAP)
    const g = a.createGain()
    g.gain.setValueAtTime(0.0001, s)
    g.gain.exponentialRampToValueAtTime(0.9, s + 0.008)
    g.gain.setValueAtTime(0.9, s + BURST - 0.02)
    g.gain.exponentialRampToValueAtTime(0.0001, s + BURST)
    g.connect(out)
    for (const [type, detune] of [['square', 0], ['sawtooth', 18]] as const) {
      const o = a.createOscillator()
      o.type = type; o.detune.value = detune
      // warble: hop high/low every 55 ms inside the burst
      for (let k = 0, t = s; t < s + BURST; k++, t += STEP) o.frequency.setValueAtTime(k % 2 ? 1050 : 1600, t)
      o.connect(g); o.start(s); o.stop(s + BURST + 0.01)
    }
  }
}

function alarmSound(times: number): void {
  const a = audio()
  if (!a) return
  try {
    a.resume?.().catch(() => {})
    const comp = a.createDynamicsCompressor()
    comp.threshold.value = -10; comp.knee.value = 6; comp.ratio.value = 12; comp.attack.value = 0.002; comp.release.value = 0.1
    const master = a.createGain(); master.gain.value = 0.8
    master.connect(comp).connect(a.destination)
    for (let i = 0; i < times; i++) scheduleAlarm(a, master, a.currentTime + 0.02 + i * (ALARM_SECONDS + 0.25))
  } catch { /* no sound — the popup still shows */ }
}

/**
 * The readings alarm: vibration, the klaxon, then the warning read out in Thai
 * ("ค่าลมยาง ล้อหน้าขวา 30 พี เอส ไอ ต่ำกว่ามาตรฐาน"). No Thai voice on the phone → the klaxon twice.
 */
export function playAlarm(speech?: string): void {
  try { navigator.vibrate?.([400, 100, 400, 100, 400]) } catch { /* ignore */ }
  const canSpeak = !!speech && thaiVoice() !== null && typeof window !== 'undefined' && !!window.speechSynthesis
  alarmSound(canSpeak ? 1 : 2)
  // the voice starts when the klaxon ends
  if (canSpeak) speechTimer = setTimeout(() => { if (!speakThai(speech!)) alarmSound(1) }, ALARM_SECONDS * 1000 + 150)
}
