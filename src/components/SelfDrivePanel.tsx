import { useState } from 'react'
import { Car, Pencil, User } from 'lucide-react'
import { DashCapture } from './DashCapture'
import { CarReadings } from './CarReadings'
import { CarTopView } from './CarTopView'
import { kmOk, socOk, type SelfDrive } from '../lib/selfDrive'
import { fillFromReading } from '../lib/dashRead'
import { mileageHigh, socLow, tireLow } from '../lib/readingAlerts'

export const TIRE_KEYS = ['Tire Pressure FL', 'Tire Pressure FR', 'Tire Pressure RL', 'Tire Pressure RR'] as const
export const tireOk = (v?: string) => /^\d{1,3}(\.\d)?$/.test((v ?? '').trim()) && Number(v) > 0
/** over 100 = the cluster shows kPa (a tyre is ~35 psi or ~250 kPa) */
export const tireUnitOf = (t: Record<string, string>) => (TIRE_KEYS.some((k) => Number(t[k] || 0) > 100) ? 'kPa' as const : 'psi' as const)

/**
 * The self-drive record at a gate (09/12): dashboard photo (the system reads mileage / battery off it),
 * mileage, battery and — at the start of a drive — who drives and from where.
 *   out   the origin's Gate-out: leaving on a self drive to `to`
 *   in    the destination's Gate-in of a car that left on a self drive (`drive` = its departure)
 *   start the destination's Gate-in of a car that came by itself from somewhere without the app (factory)
 */
export interface SelfDriveForm { photo: string; km: string; soc: string; driver: string; from: string; tire: Record<string, string> }
export const blankSelfDrive = (driver: string): SelfDriveForm => ({ photo: '', km: '', soc: '', driver, from: 'BYD Factory', tire: {} })

/** `strict` (the Driver's start, 09/12): battery and all four tyre pressures are required too — the readings
 *  are what catches a car leaving with too many km or a soft tyre */
export const selfDriveReady = (f: SelfDriveForm, mode: 'out' | 'in' | 'start', strict = false) =>
  !!f.photo && kmOk(f.km) && socOk(f.soc) && (mode === 'in' || (!!f.driver.trim() && (mode === 'out' || !!f.from.trim())))
  && (!strict || (!!f.soc.trim() && TIRE_KEYS.every((k) => tireOk(f.tire?.[k]))))

const fmtAt = (ms?: number) => (ms ? new Date(ms).toLocaleString('th-TH', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—')

export function SelfDrivePanel({ mode, form, onChange, to, drive, showMissing, strict, fixedDriver, carColor, baseCells }: {
  mode: 'out' | 'in' | 'start'
  form: SelfDriveForm
  /** a state setter: updates merge into the LATEST form (the photo read answers after the photo is stored) */
  onChange: (update: (f: SelfDriveForm) => SelfDriveForm) => void
  to?: string
  drive?: SelfDrive | null
  showMissing?: boolean
  /** require battery + four tyre pressures and show them (the Driver's start) */
  strict?: boolean
  /** the driver is the logged-in user — shown, not typed */
  fixedDriver?: boolean
  /** strict: the readings are drawn around the car (like the car card), in its colour; the car's other
   *  last readings (12V) come from its row */
  carColor?: string
  baseCells?: Record<string, string>
}) {
  // strict: the picture is the view; the typed boxes open only to correct a reading (or when one is missing)
  const [editOpen, setEditOpen] = useState(false)
  const missingValue = !kmOk(form.km) || !form.soc.trim() || TIRE_KEYS.some((k) => !tireOk(form.tire?.[k]))
  const showInputs = !strict || editOpen || (!!form.photo && missingValue) || (!!showMissing && missingValue)
  const accent = '#7c3aed'
  const set = (p: Partial<SelfDriveForm>) => onChange((f) => ({ ...f, ...p }))
  const driven = mode === 'in' && drive?.outKm != null && kmOk(form.km) ? Math.round((+form.km - drive.outKm) * 10) / 10 : null
  const used = mode === 'in' && drive?.outSoc != null && form.soc.trim() && socOk(form.soc) ? drive.outSoc - +form.soc : null
  const bad = (ok: boolean) => (showMissing && !ok ? { borderColor: '#dc2626', boxShadow: '0 0 0 2px rgba(220,38,38,0.15)' } : undefined)
  // a reading out of range (battery < 20 %, mileage > 35 km, soft tyre) — red, the start asks to confirm it
  const warn = { color: '#dc2626', borderColor: '#dc2626', background: 'rgba(220,38,38,0.06)' }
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

      {mode !== 'in' && fixedDriver && (
        <div className="flex items-center gap-2 rounded-xl px-3 py-2" style={{ background: 'rgba(255,255,255,0.75)' }} data-sd-driver>
          <User size={15} style={{ color: accent }} />
          <span className="text-[11.5px] font-semibold" style={{ color: 'var(--muted)' }}>คนขับ</span>
          <span className="text-[14px] font-bold">{form.driver}</span>
          <span className="ml-auto text-[10.5px]" style={{ color: 'var(--muted)' }}>ผู้ที่ล็อกอิน</span>
        </div>
      )}
      {mode !== 'in' && !fixedDriver && (
        <div>
          <div className="text-[11.5px] font-semibold mb-1" style={{ color: 'var(--muted)' }}>คนขับ</div>
          <input className="input w-full text-[13px]" value={form.driver} onChange={(e) => set({ driver: e.target.value })}
            placeholder="ชื่อคนขับ" style={bad(!!form.driver.trim())} />
        </div>
      )}

      <div>
        <div className="text-[11.5px] font-semibold mb-1" style={{ color: 'var(--muted)' }}>
          รูปหน้าปัด {mode === 'out' ? 'ตอนออก' : 'ตอนถึง'} · {strict ? 'บังคับถ่าย · ระบบอ่านแบต เลขไมล์ ลมยางให้' : 'ระบบอ่านเลขไมล์และแบตให้'}
        </div>
        <DashCapture photo={form.photo} onPhoto={(p) => set({ photo: p })} accent={accent} missing={showMissing && !form.photo}
          onRead={(r) => onChange((f) => ({
            ...f,
            km: f.km || (r.odoKm != null ? String(r.odoKm) : ''),
            soc: f.soc || (r.soc != null ? String(r.soc) : ''),
            tire: fillFromReading(f.tire ?? {}, { ...r, soc: null, odoKm: null }).values,
          }))} />
      </div>

      {strict && (
        <div className="rounded-2xl pt-3 pb-2" style={{ background: 'linear-gradient(135deg,#0d1726,#1b2c45)' }} data-sd-readings>
          <CarReadings tone="dark" className="w-full px-3"
            cells={{ ...(baseCells ?? {}), '% SOC': form.soc, Mileage: form.km, ...Object.fromEntries(TIRE_KEYS.map((k) => [k, form.tire?.[k] ?? ''])) }}>
            <CarTopView color={carColor} width={96} />
          </CarReadings>
          {!showInputs && (
            <div className="px-3 pt-1.5 text-right">
              <button type="button" onClick={() => setEditOpen(true)} data-sd-edit
                className="inline-flex items-center gap-1 text-[11.5px] font-semibold px-2.5 py-1 rounded-lg" style={{ color: '#c4b5fd', background: 'rgba(255,255,255,0.08)' }}>
                <Pencil size={12} /> แก้ค่า (ถ้าระบบอ่านผิด)
              </button>
            </div>
          )}
        </div>
      )}

      {showInputs && <>
      <div className="grid grid-cols-2 gap-2">
        <label className="block">
          <span className="text-[11.5px] font-semibold" style={{ color: 'var(--muted)' }}>เลขไมล์ (km)</span>
          <input className="input w-full text-[14px] font-bold tabular mt-0.5" inputMode="decimal" value={form.km}
            onChange={(e) => set({ km: e.target.value.replace(/[^\d.]/g, '') })} style={{ ...bad(kmOk(form.km)), ...(strict && mileageHigh(form.km) ? warn : {}) }} placeholder="เช่น 24" />
        </label>
        <label className="block">
          <span className="text-[11.5px] font-semibold" style={{ color: 'var(--muted)' }}>% SOC</span>
          <input className="input w-full text-[14px] font-bold tabular mt-0.5" inputMode="numeric" value={form.soc}
            onChange={(e) => set({ soc: e.target.value.replace(/\D/g, '').slice(0, 3) })} style={{ ...bad(strict ? !!form.soc.trim() && socOk(form.soc) : socOk(form.soc)), ...(strict && socLow(form.soc) ? warn : {}) }} placeholder="เช่น 80" />
        </label>
      </div>

      {strict && (
        <div data-sd-tires>
          <div className="text-[11.5px] font-semibold mb-1" style={{ color: 'var(--muted)' }}>ลมยาง ({tireUnitOf(form.tire ?? {})})</div>
          <div className="grid grid-cols-4 gap-1.5">
            {TIRE_KEYS.map((k) => {
              const v = form.tire?.[k] ?? ''
              return (
                <label key={k} className="block text-center">
                  <span className="text-[10.5px] font-bold" style={{ color: 'var(--muted)' }}>{k.slice(-2)}</span>
                  <input className="input w-full text-[14px] font-bold tabular text-center px-1" inputMode="decimal" value={v}
                    onChange={(e) => onChange((f) => ({ ...f, tire: { ...(f.tire ?? {}), [k]: e.target.value.replace(/[^\d.]/g, '').slice(0, 5) } }))}
                    style={{ ...bad(tireOk(v)), ...(tireLow(v, tireUnitOf(form.tire ?? {})) ? warn : {}) }} />
                </label>
              )
            })}
          </div>
        </div>
      )}
      </>}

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
