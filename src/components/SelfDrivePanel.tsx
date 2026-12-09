import { Car } from 'lucide-react'
import { DashCapture } from './DashCapture'
import { kmOk, socOk, type SelfDrive } from '../lib/selfDrive'

/**
 * The self-drive record at a gate (09/12): dashboard photo (the system reads mileage / battery off it),
 * mileage, battery and — at the start of a drive — who drives and from where.
 *   out   the origin's Gate-out: leaving on a self drive to `to`
 *   in    the destination's Gate-in of a car that left on a self drive (`drive` = its departure)
 *   start the destination's Gate-in of a car that came by itself from somewhere without the app (factory)
 */
export interface SelfDriveForm { photo: string; km: string; soc: string; driver: string; from: string }
export const blankSelfDrive = (driver: string): SelfDriveForm => ({ photo: '', km: '', soc: '', driver, from: 'BYD Factory' })

export const selfDriveReady = (f: SelfDriveForm, mode: 'out' | 'in' | 'start') =>
  !!f.photo && kmOk(f.km) && socOk(f.soc) && (mode === 'in' || (!!f.driver.trim() && (mode === 'out' || !!f.from.trim())))

const fmtAt = (ms?: number) => (ms ? new Date(ms).toLocaleString('th-TH', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—')

export function SelfDrivePanel({ mode, form, onChange, to, drive, showMissing }: {
  mode: 'out' | 'in' | 'start'
  form: SelfDriveForm
  /** a state setter: updates merge into the LATEST form (the photo read answers after the photo is stored) */
  onChange: (update: (f: SelfDriveForm) => SelfDriveForm) => void
  to?: string
  drive?: SelfDrive | null
  showMissing?: boolean
}) {
  const accent = '#7c3aed'
  const set = (p: Partial<SelfDriveForm>) => onChange((f) => ({ ...f, ...p }))
  const driven = mode === 'in' && drive?.outKm != null && kmOk(form.km) ? Math.round((+form.km - drive.outKm) * 10) / 10 : null
  const used = mode === 'in' && drive?.outSoc != null && form.soc.trim() && socOk(form.soc) ? drive.outSoc - +form.soc : null
  const bad = (ok: boolean) => (showMissing && !ok ? { borderColor: '#dc2626', boxShadow: '0 0 0 2px rgba(220,38,38,0.15)' } : undefined)
  return (
    <div className="rounded-2xl p-3 space-y-2.5" data-self-drive={mode}
      style={{ background: 'rgba(124,58,237,0.07)', border: '1px solid rgba(124,58,237,0.25)' }}>
      <div className="flex items-center gap-1.5 text-[13px] font-bold" style={{ color: accent }}>
        <Car size={15} />
        {mode === 'out' ? `Self drive · ขับไป ${to ?? ''}` : mode === 'in' ? `รับรถ Self drive จาก ${drive?.from || '—'}` : 'Self drive · รถขับมาเอง'}
      </div>

      {mode === 'in' && drive && (
        <div className="grid grid-cols-3 gap-2 text-[11.5px]">
          {([['คนขับ', drive.driver || '—'], ['ออกเมื่อ', fmtAt(drive.outAt)], ['ไมล์ตอนออก', drive.outKm != null ? `${drive.outKm} km` : '—']] as const).map(([k, v]) => (
            <div key={k} className="rounded-lg px-2 py-1.5" style={{ background: 'rgba(255,255,255,0.7)' }}>
              <div style={{ color: 'var(--muted)' }}>{k}</div>
              <div className="font-bold text-[12.5px]">{v}</div>
            </div>
          ))}
        </div>
      )}

      {mode === 'start' && (
        <div>
          <div className="text-[11.5px] font-semibold mb-1" style={{ color: 'var(--muted)' }}>มาจาก</div>
          <div className="flex flex-wrap gap-1.5">
            {['BYD Factory', 'Rayong 1'].map((o) => (
              <button key={o} type="button" onClick={() => set({ from: o })}
                className="px-3 py-1.5 rounded-lg text-[12.5px] font-semibold"
                style={form.from === o ? { background: accent, color: '#fff' } : { background: 'var(--chip)', color: 'var(--muted)' }}>{o}</button>
            ))}
            <input className="input text-[12.5px] py-1.5 flex-1 min-w-[120px]" placeholder="ที่อื่น…" value={['BYD Factory', 'Rayong 1'].includes(form.from) ? '' : form.from}
              onChange={(e) => set({ from: e.target.value })} style={bad(!!form.from.trim())} />
          </div>
        </div>
      )}

      {mode !== 'in' && (
        <div>
          <div className="text-[11.5px] font-semibold mb-1" style={{ color: 'var(--muted)' }}>คนขับ</div>
          <input className="input w-full text-[13px]" value={form.driver} onChange={(e) => set({ driver: e.target.value })}
            placeholder="ชื่อคนขับ" style={bad(!!form.driver.trim())} />
        </div>
      )}

      <div>
        <div className="text-[11.5px] font-semibold mb-1" style={{ color: 'var(--muted)' }}>
          รูปหน้าปัด {mode === 'out' ? 'ตอนออก' : 'ตอนถึง'} · ระบบอ่านเลขไมล์และแบตให้
        </div>
        <DashCapture photo={form.photo} onPhoto={(p) => set({ photo: p })} accent={accent} missing={showMissing && !form.photo}
          onRead={(r) => onChange((f) => ({
            ...f,
            km: f.km || (r.odoKm != null ? String(r.odoKm) : ''),
            soc: f.soc || (r.soc != null ? String(r.soc) : ''),
          }))} />
      </div>

      <div className="grid grid-cols-2 gap-2">
        <label className="block">
          <span className="text-[11.5px] font-semibold" style={{ color: 'var(--muted)' }}>เลขไมล์ (km)</span>
          <input className="input w-full text-[14px] font-bold tabular mt-0.5" inputMode="decimal" value={form.km}
            onChange={(e) => set({ km: e.target.value.replace(/[^\d.]/g, '') })} style={bad(kmOk(form.km))} placeholder="เช่น 24" />
        </label>
        <label className="block">
          <span className="text-[11.5px] font-semibold" style={{ color: 'var(--muted)' }}>% SOC</span>
          <input className="input w-full text-[14px] font-bold tabular mt-0.5" inputMode="numeric" value={form.soc}
            onChange={(e) => set({ soc: e.target.value.replace(/\D/g, '').slice(0, 3) })} style={bad(socOk(form.soc))} placeholder="เช่น 80" />
        </label>
      </div>

      {driven != null && (
        <div className="rounded-lg px-3 py-2 text-[13px] font-bold flex items-center justify-between" data-self-drive-driven
          style={{ background: driven < 0 ? 'rgba(220,38,38,0.1)' : 'rgba(255,255,255,0.8)', color: driven < 0 ? '#dc2626' : accent }}>
          <span>{driven < 0 ? 'เลขไมล์ตอนถึงน้อยกว่าตอนออก · ตรวจอีกครั้ง' : `วิ่งมา ${driven} km`}</span>
          {used != null && driven >= 0 && <span className="text-[12px] font-semibold" style={{ color: 'var(--muted)' }}>แบตลด {used}%</span>}
        </div>
      )}
    </div>
  )
}
