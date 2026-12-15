/**
 * "ถ่ายหน้าปัด" — one photo of the instrument cluster, required on every
 * PM / PDI / FINAL save. The photo is the evidence behind the readings (typed
 * pressures were being made up — "320" on almost every car), viewable later on
 * the car's station tab.
 *
 * 04/12: after the photo is taken it is also read by Claude (lib/dashRead →
 * /api/read-dash) and whatever is visible — SOC, ODO, the four tyre pressures —
 * is offered to the form through onRead. The form fills only its empty fields;
 * staff still check the numbers against the photo. No reading (not set up,
 * offline, unreadable) = they type the values as before.
 */
import { useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Camera, Loader2, Sparkles } from 'lucide-react'
import { PhotoLightbox } from './ui'
import { compressToDataUrl } from '../lib/photo'
import { storePhoto } from '../lib/photoStore'
import { readDash, readingSummary, type DashReading } from '../lib/dashRead'

export function DashCapture({ photo, onPhoto, accent, missing, onRead, big, bigLabel }: {
  photo: string
  onPhoto: (photo: string) => void
  accent: string
  /** Save was pressed without a photo — draw attention to the box */
  missing?: boolean
  /** what Claude read off the photo — the form fills its EMPTY fields from it */
  onRead?: (reading: DashReading) => void
  /** until a photo is taken, the control is ONE button that fills the space it is given (the Driver's
   *  Self drive steps). Once there is a photo it is the usual row: thumbnail, what was read, "ถ่ายใหม่". */
  big?: boolean
  bigLabel?: string
}) {
  const fileRef = useRef<HTMLInputElement | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [view, setView] = useState(false)
  // reading the photo: 'reading' while Claude looks at it, then the summary line (or nothing)
  const [ai, setAi] = useState<{ state: 'reading' } | { state: 'done'; text: string } | { state: 'none' } | null>(null)
  const shot = useRef(0) // a retake cancels the answer for the photo before it
  const skipped = useRef(0) // "ข้าม" — the shot whose reading is no longer wanted (its photo is still kept)
  // the photo just taken, shown in the popup while it is still being uploaded
  const [local, setLocal] = useState('')

  const onPick = async (files: FileList | null) => {
    const f = files?.[0]
    if (fileRef.current) fileRef.current.value = ''
    if (!f) return
    setBusy(true); setErr('')
    const mine = ++shot.current
    setAi(null)
    let dataUrl: string
    // larger than the 900 px damage photos — the small psi digits must stay legible
    try { dataUrl = await compressToDataUrl(f, 1280) } catch { setBusy(false); setErr('อ่านไฟล์รูปไม่ได้ — ลองถ่ายใหม่'); return }
    // 15/12: the upload and the reading run at the same time (they were one after the other — a long
    // wait on 4G). The photo is handed to the form first, so a retake's reset never wipes the new values.
    const reading = onRead ? readDash(dataUrl) : null
    if (reading) { setLocal(dataUrl); setAi({ state: 'reading' }) }
    const url = await storePhoto(dataUrl) // never throws: no upload = the data-URL itself
    if (mine === shot.current) onPhoto(url)
    setBusy(false)
    if (!reading) return
    const r = await reading
    if (mine !== shot.current || skipped.current === mine) return // retaken / skipped meanwhile
    setLocal('')
    if (!r) { setAi({ state: 'none' }); return }
    onRead!(r)
    setAi({ state: 'done', text: readingSummary(r) })
  }

  /* reading the photo is a centre-screen popup (07/12): staff were pressing Save before the values
   arrived. It closes by itself when the answer comes; "ข้าม" leaves it and types the values by hand. */
  const popup = ai?.state === 'reading' ? createPortal(
    <div className="fixed inset-0 z-[110] flex items-center justify-center p-6" data-dash-ai-popup
      style={{ background: 'rgba(15,23,42,0.55)', backdropFilter: 'blur(3px)' }}>
      <div className="panel-solid w-full max-w-xs text-center fade-up p-6" style={{ borderTop: `4px solid ${accent}` }}>
        {(local || photo) && <img src={local || photo} alt="หน้าปัด" className="mx-auto mb-4 rounded-lg object-cover" style={{ width: 168, height: 104, border: '1px solid var(--line)' }} />}
        <Loader2 size={34} className="animate-spin mx-auto" style={{ color: accent }} />
        <div className="display text-[19px] font-bold mt-3" style={{ color: accent }}>ระบบกำลังอ่านค่า…</div>
        <div className="text-[12.5px] mt-1.5 leading-relaxed" style={{ color: 'var(--muted)' }}>
          % SOC · เลขไมล์ · ลมยาง 4 ล้อ<br />รอสักครู่ ระบบจะเติมค่าให้เอง
        </div>
        {/* not while the photo is still being saved: on a retake, saving it resets the values (SelfDriveSteps),
            so anything typed after an early "ข้าม" would be wiped */}
        <button className="btn btn-ghost w-full mt-4 py-2.5 justify-center" data-dash-ai-skip disabled={busy}
          style={{ opacity: busy ? 0.5 : 1 }}
          onClick={() => { skipped.current = shot.current; setLocal(''); setAi({ state: 'none' }) }}>
          ข้าม · กรอกค่าเอง
        </button>
      </div>
    </div>, document.body) : null

  const border = missing && !photo ? '#dc2626' : `${accent}55`
  if (big && !photo) {
    return (
      <div className="flex-1 min-h-0 flex flex-col gap-2" data-dash-big>
        <input ref={fileRef} type="file" accept="image/*" capture="environment" hidden onChange={e => onPick(e.target.files)} />
        <button type="button" onClick={() => fileRef.current?.click()} disabled={busy} data-dash-big-btn
          className="flex-1 min-h-0 w-full rounded-[28px] flex flex-col items-center justify-center gap-3 px-4 py-4 text-white transition active:scale-[0.985] overflow-hidden"
          style={{ background: `linear-gradient(160deg, ${accent} 0%, #4c1d95 100%)`, boxShadow: `0 18px 40px -16px ${accent}`, opacity: busy ? 0.7 : 1 }}>
          {/* what the photo should look like (the admin's own example, 11/12) — part of the one button */}
          <span className="w-full flex flex-col items-center gap-1.5 min-h-0 shrink" data-dash-example>
            <span className="text-[12.5px] font-bold tracking-wide" style={{ color: 'rgba(255,255,255,0.85)' }}>ตัวอย่าง · ถ่ายให้เห็นหน้าปัดแบบนี้</span>
            <img src="/dash-example.webp" alt="ตัวอย่างรูปหน้าปัด" draggable={false}
              className="block w-full rounded-2xl object-cover min-h-0" style={{ maxWidth: 420, aspectRatio: '900 / 340', border: '2px solid rgba(255,255,255,0.55)', boxShadow: '0 10px 24px -10px rgba(0,0,0,0.6)' }} />
          </span>
          <span className="rounded-full flex items-center justify-center shrink-0" style={{ width: 104, height: 104, background: 'rgba(255,255,255,0.14)', border: '2px solid rgba(255,255,255,0.3)' }}>
            {busy ? <Loader2 size={50} className="animate-spin" /> : <Camera size={54} strokeWidth={1.6} />}
          </span>
          <span className="display text-[34px] font-black leading-none">{busy ? 'กำลังบันทึกรูป…' : 'ถ่ายหน้าปัด'}</span>
          {!busy && <span className="text-[15px] font-semibold px-6 text-center leading-snug" style={{ color: 'rgba(255,255,255,0.8)' }}>{bigLabel ?? 'ให้เห็น แบต · เลขไมล์ · ลมยาง 4 ล้อ'}</span>}
        </button>
        {err && <div className="text-[13px] font-semibold text-center" style={{ color: '#dc2626' }}>{err}</div>}
        {popup}
      </div>
    )
  }
  return (
    <div className="rounded-xl p-2.5 flex items-center gap-2.5" style={{ background: missing && !photo ? '#fef2f2' : `${accent}0f`, border: `1px dashed ${border}` }}>
      <input ref={fileRef} type="file" accept="image/*" capture="environment" hidden onChange={e => onPick(e.target.files)} />
      {photo && (
        <button onClick={() => setView(true)} className="shrink-0 rounded-lg overflow-hidden" style={{ width: 64, height: 48, border: '1px solid var(--line)' }} title="ดูรูปหน้าปัด">
          <img src={photo} alt="หน้าปัด" className="w-full h-full object-cover" />
        </button>
      )}
      <div className="flex-1 min-w-0 text-[11.5px] leading-snug">
        {busy
          ? <span className="flex items-center gap-1.5 font-semibold" style={{ color: accent }}><Loader2 size={13} className="animate-spin" /> กำลังบันทึกรูป…</span>
          : err
            ? <span style={{ color: '#dc2626' }}>{err}</span>
            : photo
              ? ai?.state === 'reading'
                ? <span className="flex items-center gap-1.5 font-semibold" style={{ color: accent }} data-dash-ai="reading"><Loader2 size={13} className="animate-spin" /> ระบบกำลังอ่านค่าจากรูป…</span>
                : ai?.state === 'done'
                  ? <span data-dash-ai="done"><b style={{ color: accent }}><Sparkles size={12} className="inline -mt-0.5" /> ระบบอ่านได้:</b> <span style={{ color: 'var(--text)' }}>{ai.text}</span>{!big && <><br /><span style={{ color: 'var(--muted)' }}>เติมช่องที่ว่างให้แล้ว — ตรวจให้ตรงกับรูปก่อน Save</span></>}</span>
                  : <span style={{ color: 'var(--muted)' }}>{big ? 'ถ่ายแล้ว · แตะรูปเพื่อดูเต็มจอ' : 'ถ่ายแล้ว — กรอกค่าให้ตรงกับรูป แตะรูปเพื่อดูเต็มจอ'}</span>
              : <span style={{ color: missing ? '#dc2626' : 'var(--muted)' }}>
                  <b>ต้องถ่ายรูปหน้าปัดก่อน Save</b> — ให้เห็น SOC · ODO · ลมยาง 4 ล้อ
                </span>}
      </div>
      <button onClick={() => fileRef.current?.click()} disabled={busy}
        className="btn shrink-0 text-[12px] py-2 px-3 font-bold text-white" style={{ background: accent, opacity: busy ? 0.6 : 1 }}>
        <Camera size={14} /> {photo ? 'ถ่ายใหม่' : 'ถ่ายหน้าปัด'}
      </button>
      {view && photo && <PhotoLightbox photos={[photo]} index={0} onClose={() => setView(false)} />}
      {popup}
    </div>
  )
}
