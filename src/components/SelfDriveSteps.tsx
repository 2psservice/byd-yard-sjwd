/**
 * The Driver's Self drive, one full-screen page per step (11/12) — drivers were lost in the long card.
 * 15/12 (admin): "driver สแกนเลขวิน กดเริ่มขับ ไม่ต้องถ่ายรูปหน้าจอ · กดถึงแล้ว แค่นั้นเป็นการจบงาน"
 *   1 เริ่มขับ                 scan the VIN → one button = Gate-out. No dashboard photo, no readings.
 *   2 กำลังขับ → ถึงแล้ว      a still page: NO GPS, no map, no timers — the phone can be locked on the road.
 *                              "ถึงแล้ว" is the end: no arrival photo, readings, spot or done page — the car
 *                              stays Pre Gate-in at the destination, whose gate receives it
 * (SdDashSteps — the photo and readings pages — is no longer part of the driver's drive.)
 * The pages only draw; the rules (what must be filled, Gate-out, Gate-in) stay where they were (pages/YardOps).
 */
import { useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ArrowRight, BatteryCharging, Check, CheckCircle2, ChevronLeft, Gauge, Loader2, Lock, Navigation, User, X } from 'lucide-react'
import { DashCapture } from './DashCapture'
import { CarTopView } from './CarTopView'
import { CarReadings } from './CarReadings'
import { TIRE_KEYS, selfDriveReady, tireOk, tireUnitOf, type SelfDriveForm } from './SelfDrivePanel'
import { kmOk, socOk, type SelfDrive } from '../lib/selfDrive'
import { fillFromReading } from '../lib/dashRead'
import { mileageHigh, socLow, tireOff, MILEAGE_MAX_KM, SOC_MIN } from '../lib/readingAlerts'

export const SD_STEPS = 2
const ACCENT = '#7c3aed'
const HEAD_BG = 'linear-gradient(135deg,#1e1033,#3b1d6e)'
const WHEEL_TH: Record<string, string> = { FL: 'หน้าซ้าย', FR: 'หน้าขวา', RL: 'หลังซ้าย', RR: 'หลังขวา' }
const hhmm = (ms?: number) => (ms ? new Date(ms).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }) : '—')
const dmy = (ms?: number) => (ms ? new Date(ms).toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: '2-digit' }) : '—')
/** how long a drive took, to the minute: "44 นาที", "1 ชม. 5 นาที" */
export const driveMins = (from?: number, to?: number): string => {
  if (!from || !to || to < from) return '—'
  const m = Math.floor((to - from) / 60_000)
  return m >= 60 ? `${Math.floor(m / 60)} ชม. ${m % 60} นาที` : `${m} นาที`
}

/**
 * The clock for the pages that count minutes. It moves every 20 seconds, not every second — a drive is
 * told in minutes, and a page that redraws each second keeps the phone busy for the whole road trip.
 * Coming back to the app (screen unlocked) reads the clock at once.
 */
export function useMinuteClock(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const tick = () => setNow(Date.now())
    const i = setInterval(tick, 20_000)
    document.addEventListener('visibilitychange', tick)
    window.addEventListener('focus', tick)
    return () => { clearInterval(i); document.removeEventListener('visibilitychange', tick); window.removeEventListener('focus', tick) }
  }, [])
  return now
}

/** leaving time, arriving time and the minutes between — the arrival page and the done page */
export function SdDriveTimes({ outAt, inAt, live, compact }: { outAt?: number; inAt?: number; live?: boolean; /** a short screen: no date line */ compact?: boolean }) {
  const sameDay = !!outAt && !!inAt && dmy(outAt) === dmy(inAt)
  const cell = (k: string, big: string, small?: string, accent?: boolean) => (
    <div className="py-2 px-1 text-center min-w-0">
      <div className="text-[11px] font-semibold" style={{ color: 'var(--muted)' }}>{k}</div>
      <div className="text-[19px] font-black tabular leading-tight" style={accent ? { color: ACCENT } : undefined}>{big}</div>
      {small && !(compact && sameDay) && <div className="text-[10.5px] tabular" style={{ color: 'var(--muted)' }}>{small}</div>}
    </div>
  )
  return (
    <div className="rounded-xl grid grid-cols-3" data-sd-times style={{ background: 'var(--panel)', border: '1px solid var(--line)' }}>
      {cell('เวลาออก', outAt ? `${hhmm(outAt)} น.` : '—', outAt ? dmy(outAt) : undefined)}
      <div style={{ borderLeft: '1px solid var(--line)', borderRight: '1px solid var(--line)' }}>
        {cell(live ? 'เวลาถึง (ตอนนี้)' : 'เวลาถึง', inAt ? `${hhmm(inAt)} น.` : '—', inAt ? (sameDay ? 'วันเดียวกัน' : dmy(inAt)) : undefined)}
      </div>
      {cell('ใช้เวลาขับ', driveMins(outAt, inAt), undefined, true)}
    </div>
  )
}

/** a short phone (or the keyboard is up): tighter spacing so the step still fits one screen */
export function useShortScreen(): boolean {
  const [short, setShort] = useState(() => typeof window !== 'undefined' && window.innerHeight < 720)
  useEffect(() => {
    const on = () => setShort(window.innerHeight < 720)
    window.addEventListener('resize', on)
    return () => window.removeEventListener('resize', on)
  }, [])
  return short
}

export interface SdCar { vin: string; modelName?: string; color?: string; colorHex?: string }

/** the frame every step shares: which step, what to do, from → to and the car; the page's one action at the bottom */
export function SdStepPage({ step, title, from, to, car, back, onBack, children, footer, tag }: {
  step?: number
  title: string
  from: string
  to: string
  car: SdCar
  /** 'close' = leave the Self drive (✕), 'back' = one page back (‹) */
  back?: 'close' | 'back'
  onBack?: () => void
  children: ReactNode
  footer?: ReactNode
  tag: string
}) {
  const short = useShortScreen()
  return createPortal((
    <div className="fixed inset-0 z-[100] flex flex-col" data-sd-step={tag}
      style={{ background: 'var(--app-bg)', height: '100dvh' }}>
      <div className={`shrink-0 text-white px-4 ${short ? 'pb-2' : 'pb-3'}`} style={{ background: HEAD_BG, paddingTop: `calc(env(safe-area-inset-top, 0px) + ${short ? 8 : 12}px)` }}>
        <div className="flex items-center gap-3">
          {onBack && (
            <button type="button" onClick={onBack} data-sd-back aria-label={back === 'back' ? 'ย้อนกลับ' : 'ปิด'}
              className="w-10 h-10 rounded-full flex items-center justify-center shrink-0 active:scale-90 transition"
              style={{ background: 'rgba(255,255,255,0.12)' }}>
              {back === 'back' ? <ChevronLeft size={20} /> : <X size={18} />}
            </button>
          )}
          <div className="min-w-0 flex-1">
            {step != null && <div className="text-[11px] font-bold tracking-wider" style={{ color: '#c4b5fd' }}>ขั้นที่ {step} / {SD_STEPS}</div>}
            <div className={`display ${short ? 'text-[18px]' : 'text-[21px]'} font-bold leading-tight truncate`}>{title}</div>
          </div>
        </div>
        {step != null && (
          <div className={`flex gap-1 ${short ? 'mt-1.5' : 'mt-2.5'}`} aria-hidden>
            {Array.from({ length: SD_STEPS }, (_, i) => (
              <span key={i} className="flex-1 rounded-full" style={{ height: 4, background: i < step ? '#c4b5fd' : 'rgba(255,255,255,0.18)' }} />
            ))}
          </div>
        )}
        <div className={`flex items-center gap-2 ${short ? 'mt-1.5' : 'mt-2.5'} text-[13px] font-bold min-w-0`}>
          <span className="truncate" style={{ color: 'rgba(255,255,255,0.75)' }}>{from || '—'}</span>
          <ArrowRight size={14} className="shrink-0" style={{ color: 'rgba(255,255,255,0.45)' }} />
          <span className="truncate" style={{ color: '#ddd6fe' }}>{to}</span>
        </div>
        <div className="flex items-center gap-1.5 text-[11.5px] mt-0.5 min-w-0" style={{ color: 'rgba(255,255,255,0.6)' }}>
          <span className="vin font-bold shrink-0" style={{ color: '#fff' }}>{car.vin}</span>
          {car.modelName && <><span>·</span><span className="truncate">{car.modelName}</span></>}
        </div>
      </div>
      <div className={`flex-1 min-h-0 overflow-y-auto flex flex-col ${short ? 'px-4 py-2.5 gap-2' : 'p-4 gap-3'}`}>{children}</div>
      {footer && (
        <div className="shrink-0 px-4 pt-2" style={{ paddingBottom: `calc(env(safe-area-inset-bottom, 0px) + ${short ? 8 : 14}px)`, background: 'var(--app-bg)', borderTop: '1px solid var(--line)' }}>
          {footer}
        </div>
      )}
    </div>
  ), document.body)
}

/** Step 1 (15/12): the car scanned, where it goes, ONE button — เริ่มขับ = Gate-out at once */
export function SdStartPage({ car, cells, from, to, driverName, busy, error, onBack, onStart }: {
  car: SdCar
  /** the car's sheet row: its latest battery, mileage and tyres beside the picture (16/12) */
  cells?: Record<string, string>
  from: string
  to: string
  driverName: string
  busy?: boolean
  /** why the last press did not go through (toasts sit under this page) */
  error?: string
  onBack: () => void
  onStart: () => void
}) {
  const short = useShortScreen()
  return (
    <SdStepPage tag="out-start" step={1} title="เริ่มขับ" from={from} to={to} car={car} back="close" onBack={onBack}
      footer={
        <>
          <button type="button" onClick={onStart} disabled={busy} data-sd-start
            className="w-full rounded-2xl py-3 px-3 flex flex-col items-center justify-center transition active:scale-[0.98]"
            style={{ background: ACCENT, color: '#fff', opacity: busy ? 0.6 : 1, boxShadow: `0 8px 24px -8px ${ACCENT}` }}>
            <span className="flex items-center gap-2 text-[20px] font-black"><Navigation size={20} /> {busy ? 'กำลังตรวจสอบ…' : 'เริ่มขับ'}</span>
            <span className="text-[12.5px] font-semibold mt-0.5 max-w-full truncate" style={{ opacity: 0.85 }}>Gate-out ไป {to}</span>
          </button>
        </>
      }>
      {/* 16/12 (admin): the car itself, where it goes from and to, and who drives it — one look before Gate-out */}
      <div className={`my-auto rounded-3xl text-white ${short ? 'pt-2 pb-2' : 'pt-3 pb-3'}`} data-sd-start-card
        style={{ background: 'linear-gradient(135deg,#0d1726,#1b2c45)' }}>
        <CarReadings tone="dark" className="w-full px-4" cells={cells}>
          <CarTopView color={car.colorHex ?? '#cfd6dd'} width={short ? 46 : 80} />
        </CarReadings>
        <div className="mx-4 mt-2 pt-2 min-w-0" style={{ borderTop: '1px solid rgba(255,255,255,0.09)' }}>
          <div className="vin font-bold text-[14px] tracking-wide truncate">{car.vin}</div>
          <div className="text-[11.5px] truncate" style={{ color: 'rgba(255,255,255,0.6)' }}>{[car.modelName, car.color].filter(Boolean).join(' · ') || '—'}</div>
        </div>
        <div className={`mx-4 ${short ? 'mt-2' : 'mt-3'} grid gap-1.5`} data-sd-start-route>
          {([['ต้นทาง', from, 'rgba(255,255,255,0.85)'], ['ปลายทาง', to, '#4ade80'], ['ผู้ขับ', driverName, '#ddd6fe']] as const).map(([k, v, c]) => (
            <div key={k} className="flex items-center gap-3 rounded-xl px-3 py-2" style={{ background: 'rgba(255,255,255,0.06)' }}>
              <span className="text-[12px] font-semibold shrink-0 w-[58px]" style={{ color: 'rgba(255,255,255,0.55)' }}>{k}</span>
              <span className={`${k === 'ปลายทาง' ? 'text-[17px] font-black' : 'text-[15px] font-bold'} min-w-0 truncate`} style={{ color: c }}>{v || '—'}</span>
            </div>
          ))}
        </div>
        {!short && (
          <div className="text-[12px] mt-2.5 px-4 text-center leading-relaxed" style={{ color: 'rgba(255,255,255,0.6)' }}>
            กดเริ่มขับ = Gate-out ออกจาก {from} ทันที<br />ถึงปลายทางแล้วกด <b className="text-white">“ถึงแล้ว”</b> = จบงาน
          </div>
        )}
      </div>
      {error && (
        <div className="rounded-xl px-3 py-2 text-[13px] font-semibold" data-sd-error style={{ background: '#fef2f2', color: '#b91c1c', border: '1px solid rgba(220,38,38,0.3)' }}>{error}</div>
      )}
    </SdStepPage>
  )
}

const fieldBox = (state: 'ok' | 'missing' | 'warn' | 'idle') => (
  state === 'missing' ? { borderColor: '#dc2626', background: '#fef2f2', boxShadow: '0 0 0 2px rgba(220,38,38,0.15)' }
    : state === 'warn' ? { borderColor: '#dc2626', color: '#dc2626', background: 'rgba(220,38,38,0.06)' }
    : state === 'ok' ? { borderColor: 'rgba(22,163,74,0.55)' }
    : undefined)

/**
 * Steps 1–2 (leaving) and 4–5 (arriving): the dashboard photo, then the values read off it.
 * Before the photo the page is ONE button. After it, every value has its own box — an empty one that
 * is required is red from the start, and the action stays grey until nothing is missing.
 */
export function SdDashSteps({ mode, form, onChange, car, from, to, driverName, drive, outAt, busy, error, onBack, onSubmit, children }: {
  mode: 'out' | 'in'
  form: SelfDriveForm
  onChange: (update: (f: SelfDriveForm) => SelfDriveForm) => void
  car: SdCar
  from: string
  to: string
  driverName: string
  /** arriving: the departure, to show the km driven and the battery used */
  drive?: SelfDrive | null
  /** arriving: when the car left (this phone's own Gate-out) — for the time on the road */
  outAt?: number
  busy?: boolean
  /** why the last press did not go through (toasts sit under this page) */
  error?: string
  onBack: () => void
  onSubmit: () => void
  children?: ReactNode
}) {
  const out = mode === 'out'
  const short = useShortScreen()
  const now = useMinuteClock()
  const leftAt = drive?.outAt ?? outAt
  const tire = form.tire ?? {}
  const unit = tireUnitOf(tire)
  // all six are required at both ends (the admin, 11/12): leaving, and arriving at the other yard
  const socGood = !!form.soc.trim() && socOk(form.soc)
  const missing = [
    !kmOk(form.km),
    !socGood,
    ...TIRE_KEYS.map((k) => !tireOk(tire[k])),
  ].filter(Boolean).length
  const ready = selfDriveReady({ ...form, driver: driverName }, mode, true) && missing === 0
  const driven = !out && drive?.outKm != null && kmOk(form.km) ? Math.round((+form.km - drive.outKm) * 10) / 10 : null
  const used = !out && drive?.outSoc != null && form.soc.trim() && socOk(form.soc) ? drive.outSoc - +form.soc : null
  const set = (p: Partial<SelfDriveForm>) => onChange((f) => ({ ...f, ...p }))
  // the grey button is not dead: it takes the driver to the first box still missing
  const press = () => {
    if (ready) { onSubmit(); return }
    document.querySelector<HTMLInputElement>('[data-sd-step] [data-sd-missing] input')?.focus()
  }
  const num = 'input w-full text-center font-black tabular'
  // a plain function, NOT a component: a component declared in here would be a new type on every render,
  // remount its input and drop the focus after each digit typed
  const tireBox = (k: (typeof TIRE_KEYS)[number]) => {
    const v = tire[k] ?? ''
    const w = k.slice(-2)
    const state = !tireOk(v) ? 'missing' : tireOff(v, unit, car.modelName) ? 'warn' : 'ok'
    return (
      <label key={k} className="block" data-sd-field={w} data-sd-missing={state === 'missing' || undefined}>
        <span className="block text-[11.5px] font-bold mb-0.5" style={{ color: 'var(--muted)' }}>{WHEEL_TH[w]} <span style={{ color: 'var(--faint)' }}>{w}</span></span>
        <input className={num} inputMode="decimal" value={v} placeholder="—" style={{ height: short ? 42 : 50, fontSize: short ? 20 : 22, ...fieldBox(state) }}
          onChange={(e) => onChange((f) => ({ ...f, tire: { ...(f.tire ?? {}), [k]: e.target.value.replace(/[^\d.]/g, '').slice(0, 5) } }))} />
      </label>
    )
  }
  const kmState = !kmOk(form.km) ? 'missing' : out && mileageHigh(form.km) ? 'warn' : 'ok'
  const socState = !socGood ? 'missing' : socLow(form.soc) ? 'warn' : 'ok'

  return (
    <SdStepPage tag={`${mode}-${form.photo ? 'values' : 'photo'}`} step={out ? (form.photo ? 2 : 1) : (form.photo ? 5 : 4)}
      title={form.photo ? 'ตรวจค่าจากหน้าปัด' : `ถ่ายหน้าปัด · ${out ? 'ก่อนออก' : 'ตอนถึง'}`}
      from={from} to={to} car={car} back={out ? 'close' : 'back'} onBack={onBack}
      footer={form.photo ? (
        <>
          {error && <div className="rounded-xl px-3 py-2 mb-2 text-[13px] font-semibold" data-sd-error style={{ background: '#fef2f2', color: '#b91c1c', border: '1px solid rgba(220,38,38,0.3)' }}>{error}</div>}
          <button type="button" onClick={press} disabled={busy} aria-disabled={!ready} data-sd-start={out || undefined} data-sd-confirm-arrive={!out || undefined}
            className="w-full h-[52px] rounded-2xl text-[16px] font-bold flex items-center justify-center gap-2 transition-all active:scale-[0.98]"
            style={ready
              ? { background: out ? ACCENT : '#16a34a', color: '#fff', opacity: busy ? 0.6 : 1, boxShadow: `0 8px 24px -8px ${out ? ACCENT : '#16a34a'}` }
              : { background: 'var(--chip)', color: 'var(--muted)' }}>
            {!ready ? <>กรอกให้ครบก่อน · ยังขาด {missing} ช่อง</>
              : out ? <><Navigation size={20} /> {busy ? 'กำลังตรวจสอบ…' : `เริ่มขับ · Gate-out ไป ${to}`}</>
              : <><CheckCircle2 size={20} /> {busy ? 'กำลังบันทึก…' : `ยืนยันถึง · Gate-in ${to}`}</>}
          </button>
          <div className="text-[11.5px] text-center mt-1.5 flex items-center justify-center gap-1.5" style={{ color: 'var(--muted)' }}>
            <User size={12} /> คนขับ <b style={{ color: 'var(--text)' }}>{driverName}</b>
            <span>·</span>
            {out ? `กดเริ่มขับ = Gate-out ออกจาก ${from} ทันที` : 'ระบบ Gate-in ให้ · ต่อไปใส่ตำแหน่งที่จอด'}
          </div>
        </>
      ) : undefined}>
      {/* the same capture control on both pages — it keeps reading the photo while the page changes */}
      {/* a retake starts the values again: the numbers must come from the photo that is kept as evidence */}
      <DashCapture big photo={form.photo} accent={ACCENT}
        onPhoto={(p) => onChange((f) => (f.photo ? { ...f, photo: p, km: '', soc: '', tire: {} } : { ...f, photo: p }))}
        bigLabel={out ? 'ให้เห็น แบต · เลขไมล์ · ลมยาง 4 ล้อ' : 'ถ่ายตอนถึงปลายทาง · ให้เห็น แบต · เลขไมล์ · ลมยาง 4 ล้อ'}
        onRead={(r) => onChange((f) => ({
          ...f,
          km: f.km || (r.odoKm != null ? String(r.odoKm) : ''),
          soc: f.soc || (r.soc != null ? String(r.soc) : ''),
          tire: fillFromReading(f.tire ?? {}, { ...r, soc: null, odoKm: null }).values,
        }))} />
      {form.photo && (
        <>
          <div className="rounded-xl px-3 py-2 text-[13px] font-bold flex items-center gap-2" data-sd-status={missing ? 'missing' : 'ok'}
            style={missing ? { background: '#fef2f2', color: '#b91c1c', border: '1px solid rgba(220,38,38,0.3)' } : { background: 'rgba(22,163,74,0.1)', color: '#15803d', border: '1px solid rgba(22,163,74,0.3)' }}>
            {missing
              ? <>ยังขาด {missing} ช่อง · กรอกช่องสีแดงให้ครบ{out ? 'จึงเริ่มขับได้' : 'จึงยืนยันถึงได้'}</>
              : <><Check size={16} strokeWidth={3} /> ครบแล้ว · ตรวจตัวเลขให้ตรงกับหน้าปัด</>}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <label className="block" data-sd-field="soc" data-sd-missing={socState === 'missing' || undefined}>
              <span className="flex items-center gap-1 text-[12px] font-bold mb-0.5" style={{ color: 'var(--muted)' }}><BatteryCharging size={14} /> แบต (%)</span>
              <input className={num} inputMode="numeric" value={form.soc} placeholder="—" style={{ height: short ? 44 : 56, fontSize: short ? 22 : 26, ...fieldBox(socState) }}
                onChange={(e) => set({ soc: e.target.value.replace(/\D/g, '').slice(0, 3) })} />
              {socState === 'warn' && <span className="block text-[11px] font-semibold mt-0.5" style={{ color: '#dc2626' }}>ต่ำกว่า {SOC_MIN}%</span>}
            </label>
            <label className="block" data-sd-field="km" data-sd-missing={kmState === 'missing' || undefined}>
              <span className="flex items-center gap-1 text-[12px] font-bold mb-0.5" style={{ color: 'var(--muted)' }}><Gauge size={14} /> เลขไมล์ (km)</span>
              <input className={num} inputMode="decimal" value={form.km} placeholder="—" style={{ height: short ? 44 : 56, fontSize: short ? 22 : 26, ...fieldBox(kmState) }}
                onChange={(e) => set({ km: e.target.value.replace(/[^\d.]/g, '') })} />
              {kmState === 'warn' && <span className="block text-[11px] font-semibold mt-0.5" style={{ color: '#dc2626' }}>เกิน {MILEAGE_MAX_KM} km</span>}
            </label>
          </div>

          <div data-sd-tires>
            <div className="text-[12px] font-bold mb-1" style={{ color: 'var(--muted)' }}>ลมยาง 4 ล้อ ({unit})</div>
            <div className="grid items-center" style={{ gridTemplateColumns: '1fr auto 1fr', columnGap: 14, rowGap: short ? 4 : 10 }}>
              {tireBox('Tire Pressure FL')}
              <div className="row-span-2 flex justify-center" style={{ gridRow: 'span 2' }}><CarTopView color={car.colorHex} width={short ? 48 : 62} /></div>
              {tireBox('Tire Pressure FR')}
              {tireBox('Tire Pressure RL')}
              {tireBox('Tire Pressure RR')}
            </div>
          </div>

          {!out && !short && <SdDriveTimes outAt={leftAt} inAt={now} live />}
          {/* a short phone: the same facts on two lines, so the page still fits */}
          {!out && short && (
            <div className="rounded-xl px-3 py-1.5 text-[13px] font-bold tabular" data-sd-times style={{ background: 'var(--panel)', border: '1px solid var(--line)' }}>
              <div>ออก {hhmm(leftAt)} น. → ถึง {hhmm(now)} น. · <span style={{ color: ACCENT }}>ใช้เวลา {driveMins(leftAt, now)}</span></div>
              {driven != null && driven >= 0 && <div style={{ color: 'var(--muted)' }}>วิ่งมา <b style={{ color: ACCENT }}>{driven} km</b>{used != null ? ` · แบตลด ${used}%` : ''}</div>}
            </div>
          )}

          {driven != null && (!short || driven < 0) && (
            <div className="rounded-xl px-3 py-2 text-[14px] font-bold flex items-center justify-between" data-self-drive-driven
              style={{ background: driven < 0 ? 'rgba(220,38,38,0.1)' : 'rgba(124,58,237,0.08)', color: driven < 0 ? '#dc2626' : ACCENT }}>
              <span>{driven < 0 ? 'เลขไมล์ตอนถึงน้อยกว่าตอนออก · ตรวจอีกครั้ง' : `วิ่งมา ${driven} km`}</span>
              {used != null && driven >= 0 && <span className="text-[12.5px] font-semibold" style={{ color: 'var(--muted)' }}>แบตลด {used}%</span>}
            </div>
          )}
        </>
      )}
      {children}
    </SdStepPage>
  )
}

/**
 * Step 3: on the road. A still page — the phone's GPS is NOT used and nothing ticks, so the driver can lock
 * the screen and put the phone away; the drive is kept on the phone and this page comes back when it is opened.
 */
export function SdRoadPage({ car, cells, from, to, driverName, outAt, busy, error, onClearError, onArrive, onClose }: {
  car: SdCar
  cells?: Record<string, string>
  from: string
  to: string
  driverName: string
  outAt?: number
  /** the arrival is being written */
  busy?: boolean
  /** the arrival did not go through — shown in the confirm box */
  error?: string
  /** the confirm box opens / closes: an earlier attempt's error is not shown again */
  onClearError?: () => void
  onArrive: () => void
  onClose: () => void
}) {
  const short = useShortScreen()
  const now = useMinuteClock()
  // "ถึงแล้ว" asks once more (11/12): the phone rides in a pocket or a cup holder, and a stray touch
  // must not take the driver off the road page
  const [ask, setAsk] = useState(false)
  return createPortal((
    <div className="fixed inset-0 z-[100] flex flex-col select-none text-white" data-sd-step="road"
      style={{ background: 'radial-gradient(120% 80% at 50% 0%, #1e1440 0%, #0d0a1c 60%, #07060f 100%)', height: '100dvh' }}>
      <div className="shrink-0 px-4 pb-2" style={{ paddingTop: 'calc(env(safe-area-inset-top, 0px) + 12px)' }}>
        <div className="flex items-center gap-3">
          <button type="button" onClick={onClose} aria-label="ปิดหน้าขับ"
            className="w-10 h-10 rounded-full flex items-center justify-center shrink-0 active:scale-90 transition" style={{ background: 'rgba(255,255,255,0.1)' }}>
            <X size={18} />
          </button>
          <div className="min-w-0 flex-1">
            <div className="text-[11px] font-bold tracking-wider" style={{ color: '#c4b5fd' }}>ขั้นที่ 2 / {SD_STEPS}</div>
            <div className="display text-[21px] font-bold leading-tight">กำลังขับ</div>
          </div>
        </div>
        <div className="flex gap-1 mt-2.5" aria-hidden>
          {Array.from({ length: SD_STEPS }, (_, i) => (
            <span key={i} className="flex-1 rounded-full" style={{ height: 4, background: i < 2 ? '#c4b5fd' : 'rgba(255,255,255,0.16)' }} />
          ))}
        </div>
      </div>

      {/* centred with auto margins, not justify-center: content taller than the screen must start at the top
          and scroll, not be cut off above it */}
      <div className="flex-1 min-h-0 overflow-y-auto px-4 flex flex-col">
      <div className={`my-auto w-full flex flex-col items-center ${short ? 'gap-2' : 'gap-3'} py-1 text-center`}>
        <div>
          <div className="text-[12px] font-bold tracking-[0.16em]" style={{ color: 'rgba(196,181,253,0.8)' }}>ปลายทาง</div>
          <div className="display font-black leading-tight mt-0.5 break-words" style={{ fontSize: short ? 26 : 32, color: '#ddd6fe' }}>{to}</div>
          <div className="text-[12.5px] mt-0.5" style={{ color: 'rgba(255,255,255,0.6)' }}>ออกจาก {from || '—'}</div>
        </div>

        {/* when it left and how long it has been on the road — counted from the Gate-out, so closing the app does not reset it */}
        <div className="w-full grid grid-cols-3 gap-2" data-sd-road-times>
          {([['วันที่', dmy(outAt)], ['เวลาออก', `${hhmm(outAt)} น.`]] as const).map(([k, v]) => (
            <div key={k} className="rounded-xl py-2 px-1" style={{ background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.09)' }}>
              <div className="text-[10.5px] font-bold" style={{ color: 'rgba(255,255,255,0.5)' }}>{k}</div>
              <div className="text-[17px] font-black tabular leading-tight mt-0.5">{v}</div>
            </div>
          ))}
          <div className="rounded-xl py-2 px-1" data-sd-road-timer style={{ background: 'rgba(196,181,253,0.14)', border: '1px solid rgba(196,181,253,0.4)' }}>
            <div className="text-[10.5px] font-bold" style={{ color: '#c4b5fd' }}>ขับมาแล้ว</div>
            <div className="text-[17px] font-black tabular leading-tight mt-0.5" style={{ color: '#ddd6fe' }}>{driveMins(outAt, Math.max(now, outAt ?? 0))}</div>
          </div>
        </div>

        {/* the car as it left: battery and mileage above, each tyre's pressure beside its wheel (like the car card) */}
        <div className="w-full rounded-2xl pt-2.5 pb-2" data-sd-road-car style={{ background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.09)' }}>
          <CarReadings tone="dark" className="w-full px-4" cells={cells}>
            <CarTopView color={car.colorHex ?? '#cfd6dd'} width={short ? 46 : 84} />
          </CarReadings>
          <div className="mx-4 mt-2 pt-2 flex items-center gap-2 text-left min-w-0" style={{ borderTop: '1px solid rgba(255,255,255,0.09)' }}>
            <div className="min-w-0 flex-1">
              <div className="vin font-bold text-[14px] tracking-wide truncate">{car.vin}</div>
              <div className="text-[11.5px] truncate" style={{ color: 'rgba(255,255,255,0.6)' }}>{[car.modelName, car.color].filter(Boolean).join(' · ') || '—'}</div>
            </div>
            <div className="shrink-0 flex items-center gap-1.5 text-[12px]" style={{ color: 'rgba(255,255,255,0.6)' }}><User size={13} /> <b className="text-white">{driverName}</b></div>
          </div>
        </div>

        <div className={`w-full rounded-2xl px-4 ${short ? 'py-2' : 'py-3'} flex items-center gap-3 text-left`} data-sd-road-tip style={{ background: 'rgba(196,181,253,0.1)', border: '1px solid rgba(196,181,253,0.25)' }}>
          <Lock size={22} className="shrink-0" style={{ color: '#c4b5fd' }} />
          <div className="text-[13px] leading-snug">
            <b>ปิดหน้าจอมือถือได้เลย</b> · ไม่ใช้ GPS ระหว่างขับ
            {!short && <div style={{ color: 'rgba(255,255,255,0.6)' }}>ถึงปลายทางแล้วเปิดแอป กด “ถึงแล้ว”</div>}
          </div>
        </div>
      </div>
      </div>

      <div className="shrink-0 px-4 pt-2" style={{ paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 18px)' }}>
        <button type="button" data-testid="drive-arrive" onClick={() => { onClearError?.(); setAsk(true) }}
          className="w-full rounded-2xl py-3.5 flex flex-col items-center justify-center active:scale-[0.98] transition"
          style={{ background: '#16a34a', color: '#fff', boxShadow: '0 10px 28px -10px rgba(22,163,74,0.7)' }}>
          <span className="flex items-center gap-2 text-[20px] font-black"><Check size={22} strokeWidth={3} /> ถึงแล้ว</span>
          <span className="text-[12.5px] font-semibold mt-0.5" style={{ opacity: 0.85 }}>ถึง {to} · กดแล้วจบงาน</span>
        </button>
      </div>

      {/* in the middle of the screen, away from the button that opened it — a second stray touch on the
          same spot lands on nothing */}
      {ask && (
        <div className="absolute inset-0 z-10 flex items-center justify-center p-5" data-sd-arrive-ask style={{ background: 'rgba(4,3,12,0.78)' }}>
          <div className="w-full max-w-sm rounded-3xl p-5 text-center pop" style={{ background: '#fff', color: 'var(--text)' }}>
            <div className="w-14 h-14 rounded-full flex items-center justify-center mx-auto mb-2.5" style={{ background: 'rgba(22,163,74,0.12)' }}>
              <Check size={30} strokeWidth={3} style={{ color: '#16a34a' }} />
            </div>
            <div className="display text-[21px] font-bold leading-tight"><span className="block break-words">ถึง {to}</span><span className="block">แล้วใช่ไหม?</span></div>
            <div className="text-[13px] mt-1.5" style={{ color: 'var(--muted)' }}>ขับมาแล้ว <b className="tabular" style={{ color: 'var(--text)' }}>{driveMins(outAt, Math.max(now, outAt ?? 0))}</b> </div>
            <div className="text-[13px] mt-1 font-semibold" style={{ color: 'var(--text)' }}>กดยืนยัน = จบงาน · รถรอ Gate-in ที่ {to}</div>
            {error && <div className="rounded-xl px-3 py-2 mt-3 text-[13px] font-semibold text-left" data-sd-error style={{ background: '#fef2f2', color: '#b91c1c', border: '1px solid rgba(220,38,38,0.3)' }}>{error}</div>}
            <button type="button" data-sd-arrive-yes disabled={busy} onClick={onArrive}
              className="w-full h-14 rounded-2xl mt-4 text-[17px] font-black text-white flex items-center justify-center gap-2 active:scale-[0.98] transition"
              style={{ background: '#16a34a', boxShadow: '0 10px 24px -10px rgba(22,163,74,0.7)', opacity: busy ? 0.7 : 1 }}>
              {busy ? <><Loader2 size={20} className="animate-spin" /> กำลังบันทึก…</> : <><Check size={20} strokeWidth={3} /> ใช่ · ถึงแล้ว</>}
            </button>
            <button type="button" data-sd-arrive-no disabled={busy} onClick={() => { onClearError?.(); setAsk(false) }}
              className="w-full h-12 rounded-2xl mt-2 text-[15px] font-bold flex items-center justify-center"
              style={{ background: 'var(--chip)', color: 'var(--text)' }}>
              ยังไม่ถึง · ขับต่อ
            </button>
          </div>
        </div>
      )}
    </div>
  ), document.body)
}
