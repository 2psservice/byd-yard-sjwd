/**
 * Car popup → Driver tab (09/12): the car's Self drive — who drove, from → to, and the dashboard at both
 * ends (Gate-out / Gate-in): battery, mileage, the four tyre pressures around the car, and the photo the
 * readings came from. Below it, what the drive itself did: km on the odometer, battery used, time on the road.
 */
import { useMemo, useState } from 'react'
import { ArrowRight, Car, ChevronDown, Clock, Gauge, Route, User, X } from 'lucide-react'
import { allSelfDrives, awaitingArrival, type SelfDrive } from '../lib/selfDrive'
import { tripSummary } from '../lib/driverTrips'
import { CarReadings } from './CarReadings'
import { CarTopView } from './CarTopView'
import { LiveTrackingMap } from './LiveTrackingMap'
import type { Trip } from '../types'

const when = (ms?: number) => (ms ? new Date(ms).toLocaleString('th-TH', { day: '2-digit', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—')
const span = (a?: number, b?: number) => {
  if (!a || !b || b < a) return null
  const m = Math.round((b - a) / 60_000)
  return m >= 60 ? `${Math.floor(m / 60)} ชม. ${m % 60} นาที` : `${m} นาที`
}

const SLACK_MS = 15 * 60_000
const mins = (sec: number) => { const m = Math.round(sec / 60); return m >= 60 ? `${Math.floor(m / 60)} ชม. ${m % 60} นาที` : `${m} นาที` }

/** every self drive of the car, newest first — the newest open, the older ones folded to one line */
export function SelfDriveList({ cells, carColor, trips }: { cells?: Record<string, string>; carColor?: string; trips?: Trip[] }) {
  const drives = useMemo(() => allSelfDrives(cells), [cells])
  const [open, setOpen] = useState<Record<number, boolean>>({})
  if (!drives.length) return null
  return (
    <div className="space-y-3" data-selfdrive-list>
      {drives.length > 1 && (
        <div className="text-[12.5px] font-bold" style={{ color: 'var(--muted)' }}>Self drive ทั้งหมด {drives.length} ครั้ง · ล่าสุดอยู่บน</div>
      )}
      {drives.map((d, i) => (
        <SelfDriveCard key={`${d.outAt ?? ''}|${d.inAt ?? ''}|${i}`} drive={d} carColor={carColor} trips={trips} live={awaitingArrival(cells)} model={cells?.['Model name'] || cells?.['Model']}
          no={drives.length > 1 ? drives.length - i : undefined}
          open={open[i] ?? i === 0} onToggle={drives.length > 1 ? () => setOpen((o) => ({ ...o, [i]: !(o[i] ?? i === 0) })) : undefined} />
      ))}
    </div>
  )
}

export function SelfDriveCard({ drive: d, carColor, trips, no, open = true, onToggle, live = true, model }: {
  drive: SelfDrive | null; carColor?: string; trips?: Trip[]
  /** the car's model — its tyre range (WI-OP-02: DOLPHIN 280–310 kPa, the others 300–350) */
  model?: string
  /** the car is on the road right now (a drive with no arrival that is NOT live was cancelled / received another way) */
  live?: boolean
  /** "ครั้งที่ N" when the car has more than one */
  no?: number
  open?: boolean
  onToggle?: () => void
}) {
  const [zoom, setZoom] = useState<string | null>(null)
  // the GPS trip of this drive: the one the driver's phone recorded between เริ่มขับ and ถึงแล้ว
  const trip = useMemo(() => {
    if (!d?.outAt) return null
    const end = (d.inAt ?? Date.now()) + SLACK_MS
    const cands = (trips ?? []).filter((t) => t.path.length > 1 && t.startedAt >= d.outAt! - SLACK_MS && t.startedAt <= end)
    // only the drive's own trip (it starts from the yard's name). A Self drive records no GPS since 11/12, and
    // falling back to "any trip in the window" drew an in-yard move of the same car as the road route
    return cands.find((t) => (t.from ?? '') === d.from) ?? null
  }, [trips, d?.outAt, d?.inAt, d?.from]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!d) return null
  const gps = trip ? tripSummary(trip) : null
  const first = trip?.path[0], last = trip?.path[trip.path.length - 1]
  const onRoad = !!d.outAt && !d.inAt && live
  const closed = !!d.outAt && !d.inAt && !live
  const End = ({ title, at, km, soc, tire, photo, tag }: { title: string; at?: number; km?: number; soc?: number; tire?: string; photo?: string; tag: string }) => (
    <div className="rounded-2xl overflow-hidden flex flex-col" style={{ background: 'linear-gradient(135deg,#0d1726,#1b2c45)' }} data-sd-end={tag}>
      <div className="px-3 pt-2.5 flex items-center justify-between">
        <span className="text-[12px] font-bold" style={{ color: '#c4b5fd' }}>{title}</span>
        <span className="text-[11px] tabular" style={{ color: 'rgba(255,255,255,0.55)' }}>{when(at)}</span>
      </div>
      {at ? (
        <div className="flex flex-col md:flex-row gap-3 p-3 pt-2">
          <CarReadings tone="dark" className="w-full md:w-[270px] shrink-0"
            cells={{ '% SOC': soc != null ? String(soc) : '', Mileage: km != null ? String(km) : '', 'Tire Pressure': tire ?? '', 'Model name': model ?? '' }}>
            <CarTopView color={carColor} width={78} />
          </CarReadings>
          <div className="flex-1 min-w-0 flex flex-col">
            {photo ? (
              <button type="button" onClick={() => setZoom(photo)} className="flex-1 flex flex-col" data-sd-photo={tag}>
                <img src={photo} alt={`หน้าปัด ${title}`} className="w-full flex-1 min-h-[120px] max-h-[220px] object-cover rounded-xl" style={{ border: '1px solid rgba(255,255,255,0.15)' }} />
                <span className="block text-[10.5px] mt-1 text-center" style={{ color: 'rgba(255,255,255,0.5)' }}>รูปหน้าปัด · แตะเพื่อดูใหญ่</span>
              </button>
            ) : (
              <div className="flex-1 min-h-[120px] rounded-xl flex items-center justify-center text-[11.5px]" style={{ background: 'rgba(255,255,255,0.06)', color: 'rgba(255,255,255,0.45)' }}>ไม่มีรูปหน้าปัด</div>
            )}
          </div>
        </div>
      ) : (
        <div className="flex-1 flex items-center justify-center text-[12.5px] py-16" style={{ color: 'rgba(255,255,255,0.5)' }}>
          {tag === 'in' ? (closed ? 'ไม่ได้บันทึกการถึงของการขับนี้' : 'ยังไม่ถึง · กำลังเดินทาง') : 'ไม่ได้บันทึกตอนออก (รถมาจากที่ที่ไม่ใช้แอป)'}
        </div>
      )}
    </div>
  )
  const header = (
    <div className="flex items-center gap-2 flex-wrap">
      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[12px] font-bold" style={{ background: 'rgba(124,58,237,0.12)', color: '#7c3aed' }}>
        <Car size={14} /> Self drive{no ? ` · ครั้งที่ ${no}` : ''}
      </span>
      <span className="text-[14px] font-bold flex items-center gap-1.5">{d.from || '—'} <ArrowRight size={14} style={{ color: 'var(--faint)' }} /> {d.to || '—'}</span>
      <span className="text-[12.5px] flex items-center gap-1" style={{ color: 'var(--muted)' }}><User size={13} /> ผู้ขับ <b style={{ color: 'var(--text)' }}>{d.driver || '—'}</b></span>
      <span className="text-[12px] tabular" style={{ color: 'var(--muted)' }}>{when(d.outAt ?? d.inAt)}</span>
      {!open && (
        <span className="text-[12px] tabular" style={{ color: 'var(--muted)' }}>
          · วิ่ง <b style={{ color: '#7c3aed' }}>{d.driven != null ? `${d.driven} km` : '—'}</b> · แบตลด <b style={{ color: 'var(--text)' }}>{d.socUsed != null ? `${d.socUsed}%` : '—'}</b> · {span(d.outAt, d.inAt) ?? '—'}
        </span>
      )}
      <span className="ml-auto badge" style={onRoad ? { background: 'rgba(124,58,237,0.12)', color: '#7c3aed' } : closed ? { background: 'var(--chip)', color: 'var(--muted)' } : { background: 'rgba(22,163,74,0.12)', color: '#16a34a' }}>
        {onRoad ? 'กำลังเดินทาง' : closed ? 'ไม่ได้บันทึกถึง' : 'ถึงแล้ว'}
      </span>
      {onToggle && <ChevronDown size={18} style={{ color: 'var(--muted)', transform: open ? 'rotate(180deg)' : undefined, transition: 'transform .15s' }} />}
    </div>
  )
  if (!open) {
    return (
      <button type="button" onClick={onToggle} className="w-full text-left rounded-xl px-3 py-2.5 hover:bg-[var(--chip)] transition" style={{ border: '1px solid var(--line)' }} data-selfdrive-card="closed">
        {header}
      </button>
    )
  }
  return (
    <div className="space-y-3 rounded-xl" data-selfdrive-card="open">
      {onToggle ? <button type="button" onClick={onToggle} className="w-full text-left">{header}</button> : header}
      {/* the drive itself */}
      <div className="grid grid-cols-3 rounded-xl overflow-hidden" style={{ border: '1px solid var(--line)' }} data-sd-summary>
        {([
          [<Gauge size={13} key="g" />, 'วิ่งไป (เลขไมล์)', d.driven != null ? `${d.driven} km` : '—', '#7c3aed'],
          [<Car size={13} key="b" />, 'แบตลด', d.socUsed != null ? `${d.socUsed}%` : '—', 'var(--text)'],
          [<Clock size={13} key="c" />, 'ใช้เวลา', span(d.outAt, d.inAt) ?? (onRoad ? 'กำลังขับ…' : '—'), 'var(--text)'],
        ] as const).map(([ic, label, val, color], i) => (
          <div key={label} className="py-2.5 text-center" style={{ borderLeft: i ? '1px solid var(--line)' : undefined }}>
            <div className="flex items-center justify-center gap-1 text-[11px] font-semibold" style={{ color: 'var(--muted)' }}>{ic}{label}</div>
            <div className="text-[18px] font-black tabular mt-0.5" style={{ color }}>{val}</div>
          </div>
        ))}
      </div>
      {/* the route on the road, like a navigation app */}
      {trip && first && last ? (
        <div className="relative" data-sd-route>
          <LiveTrackingMap height={360} path={trip.path} routeColor="#4f46e5"
            markers={[
              { vin: 'from', lat: first.lat, lng: first.lng, color: '#111827', label: d.from || 'ต้นทาง' },
              { vin: 'to', lat: last.lat, lng: last.lng, color: '#7c3aed', label: d.inAt ? (d.to || 'ปลายทาง') : 'ล่าสุด' },
            ]} />
          {gps && (
            <div className="absolute top-3 right-3 z-[500] rounded-lg px-3 py-2 text-white shadow-lg" style={{ background: '#4338ca' }} data-sd-route-box>
              <div className="flex items-center gap-1.5 text-[16px] font-black leading-none"><Car size={16} /> {mins(gps.durationSec)}</div>
              <div className="text-[13px] font-bold mt-1">{gps.distanceM >= 1000 ? `${(gps.distanceM / 1000).toFixed(1)} กม.` : `${gps.distanceM} ม.`}</div>
              <div className="text-[10.5px] mt-0.5" style={{ opacity: 0.75 }}>เฉลี่ย {gps.avgKmh} · สูงสุด {gps.maxKmh} km/h</div>
            </div>
          )}
        </div>
      ) : (
        <div className="rounded-xl py-5 text-center text-[12.5px] flex items-center justify-center gap-1.5" style={{ background: 'var(--chip)', color: 'var(--muted)' }}>
          <Route size={14} /> การขับนี้ไม่ได้บันทึกเส้นทาง GPS · ดูระยะทางจากเลขไมล์ด้านบน
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
        <End title={`Gate-out · ${d.from || 'ต้นทาง'}`} at={d.outAt} km={d.outKm} soc={d.outSoc} tire={d.outTire} photo={d.outPhoto} tag="out" />
        <End title={`ถึง · ${d.to || 'ปลายทาง'}`} at={d.inAt} km={d.inKm} soc={d.inSoc} tire={d.inTire} photo={d.inPhoto} tag="in" />
      </div>
      {zoom && (
        <div className="fixed inset-0 z-[120] flex items-center justify-center p-4" style={{ background: 'rgba(0,0,0,0.8)' }} onClick={() => setZoom(null)}>
          <img src={zoom} alt="หน้าปัด" className="max-w-full max-h-full rounded-xl" />
          <button className="absolute top-4 right-4 p-2 rounded-full" style={{ background: 'rgba(255,255,255,0.15)', color: '#fff' }}><X size={20} /></button>
        </div>
      )}
    </div>
  )
}
