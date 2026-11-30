/**
 * "ถ่ายหน้าปัด" — one photo of the instrument cluster, required on every
 * PM / PDI / FINAL save. Staff still type SOC / mileage / tyre pressures; the
 * photo is the evidence behind them (typed pressures were being made up —
 * "320" on almost every car), viewable later on the car's station tab.
 */
import { useRef, useState } from 'react'
import { Camera, Loader2 } from 'lucide-react'
import { PhotoLightbox } from './ui'
import { compressImage } from '../lib/photo'

export function DashCapture({ photo, onPhoto, accent, missing }: {
  photo: string
  onPhoto: (photo: string) => void
  accent: string
  /** Save was pressed without a photo — draw attention to the box */
  missing?: boolean
}) {
  const fileRef = useRef<HTMLInputElement | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [view, setView] = useState(false)

  const onPick = async (files: FileList | null) => {
    const f = files?.[0]
    if (fileRef.current) fileRef.current.value = ''
    if (!f) return
    setBusy(true); setErr('')
    // larger than the 900 px damage photos — the small psi digits must stay legible
    try { onPhoto(await compressImage(f, 1280)) } catch { setErr('อ่านไฟล์รูปไม่ได้ — ลองถ่ายใหม่') } finally { setBusy(false) }
  }

  const border = missing && !photo ? '#dc2626' : `${accent}55`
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
              ? <span style={{ color: 'var(--muted)' }}>ถ่ายแล้ว — กรอกค่าให้ตรงกับรูป แตะรูปเพื่อดูเต็มจอ</span>
              : <span style={{ color: missing ? '#dc2626' : 'var(--muted)' }}>
                  <b>ต้องถ่ายรูปหน้าปัดก่อน Save</b> — ให้เห็น SOC · ODO · ลมยาง 4 ล้อ
                </span>}
      </div>
      <button onClick={() => fileRef.current?.click()} disabled={busy}
        className="btn shrink-0 text-[12px] py-2 px-3 font-bold text-white" style={{ background: accent, opacity: busy ? 0.6 : 1 }}>
        <Camera size={14} /> {photo ? 'ถ่ายใหม่' : 'ถ่ายหน้าปัด'}
      </button>
      {view && photo && <PhotoLightbox photos={[photo]} index={0} onClose={() => setView(false)} />}
    </div>
  )
}
