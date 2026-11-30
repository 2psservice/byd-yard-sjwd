/**
 * "ถ่ายหน้าปัด" button for the PM / PDI / FINAL measurements: take one photo
 * of the instrument cluster, let the AI read SOC / ODO / tyre pressures, and
 * hand the values back to the form. Shows the photo (tap to enlarge) so staff
 * can compare it with the filled numbers before Save.
 */
import { useRef, useState } from 'react'
import { Camera, Loader2 } from 'lucide-react'
import { PhotoLightbox } from './ui'
import { readDashboard, type DashResult } from '../lib/dashRead'

export function DashCapture({ photo, onResult, accent }: {
  photo: string
  onResult: (r: DashResult) => void
  accent: string
}) {
  const fileRef = useRef<HTMLInputElement | null>(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [err, setErr] = useState('')
  const [view, setView] = useState(false)

  const onPick = async (files: FileList | null) => {
    const f = files?.[0]
    if (fileRef.current) fileRef.current.value = ''
    if (!f) return
    setBusy(true); setErr(''); setNote('')
    try {
      const r = await readDashboard(f)
      setNote(r.note)
      onResult(r)
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'AI อ่านหน้าปัดไม่สำเร็จ — กรอกเอง')
    } finally { setBusy(false) }
  }

  return (
    <div className="rounded-xl p-2.5 flex items-center gap-2.5" style={{ background: `${accent}0f`, border: `1px dashed ${accent}55` }}>
      <input ref={fileRef} type="file" accept="image/*" capture="environment" hidden onChange={e => onPick(e.target.files)} />
      {photo
        ? <button onClick={() => setView(true)} className="shrink-0 rounded-lg overflow-hidden" style={{ width: 64, height: 48, border: '1px solid var(--line)' }} title="ดูรูปหน้าปัด">
            <img src={photo} alt="หน้าปัด" className="w-full h-full object-cover" />
          </button>
        : null}
      <div className="flex-1 min-w-0 text-[11.5px] leading-snug">
        {busy
          ? <span className="flex items-center gap-1.5 font-semibold" style={{ color: accent }}><Loader2 size={13} className="animate-spin" /> AI กำลังอ่านหน้าปัด…</span>
          : err
            ? <span style={{ color: '#dc2626' }}>{err}</span>
            : photo
              ? <span style={{ color: note ? '#b45309' : 'var(--muted)' }}>{note || 'AI กรอกค่าให้แล้ว — เทียบกับรูปก่อนกด Save'}</span>
              : <span style={{ color: 'var(--muted)' }}>ถ่ายรูปหน้าปัดให้เห็น SOC · ODO · ลมยาง 4 ล้อ แล้ว AI จะกรอกให้</span>}
      </div>
      <button onClick={() => fileRef.current?.click()} disabled={busy}
        className="btn shrink-0 text-[12px] py-2 px-3 font-bold text-white" style={{ background: accent, opacity: busy ? 0.6 : 1 }}>
        <Camera size={14} /> {photo ? 'ถ่ายใหม่' : 'ถ่ายหน้าปัด'}
      </button>
      {view && photo && <PhotoLightbox photos={[photo]} index={0} onClose={() => setView(false)} />}
    </div>
  )
}
