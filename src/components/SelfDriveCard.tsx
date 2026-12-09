/**
 * Car popup → Driver tab (09/12): the car's Self drive — who drove, from → to, and the dashboard at both
 * ends (Gate-out / Gate-in): battery, mileage, the four tyre pressures around the car, and the photo the
 * readings came from. Below it, what the drive itself did: km on the odometer, battery used, time on the road.
 */
import { useState } from 'react'
import { ArrowRight, Car, Clock, Gauge, User, X } from 'lucide-react'
import { selfDriveOf } from '../lib/selfDrive'
import { CarReadings } from './CarReadings'
import { CarTopView } from './CarTopView'

const when = (ms?: number) => (ms ? new Date(ms).toLocaleString('th-TH', { day: '2-digit', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—')
const span = (a?: number, b?: number) => {
  if (!a || !b || b < a) return null
  const m = Math.round((b - a) / 60_000)
  return m >= 60 ? `${Math.floor(m / 60)} ชม. ${m % 60} นาที` : `${m} นาที`
}

export function SelfDriveCard({ cells, carColor }: { cells?: Record<string, string>; carColor?: string }) {
  const d = selfDriveOf(cells)
  const [zoom, setZoom] = useState<string | null>(null)
  if (!d) return null
  const onRoad = !!d.outAt && !d.inAt
  const End = ({ title, at, km, soc, tire, photo, tag }: { title: string; at?: number; km?: number; soc?: number; tire?: string; photo?: string; tag: string }) => (
    <div className="rounded-2xl overflow-hidden flex flex-col" style={{ background: 'linear-gradient(135deg,#0d1726,#1b2c45)' }} data-sd-end={tag}>
      <div className="px-3 pt-2.5 flex items-center justify-between">
        <span className="text-[12px] font-bold" style={{ color: '#c4b5fd' }}>{title}</span>
        <span className="text-[11px] tabular" style={{ color: 'rgba(255,255,255,0.55)' }}>{when(at)}</span>
      </div>
      {at ? (
        <div className="flex flex-col md:flex-row gap-3 p-3 pt-2">
          <CarReadings tone="dark" className="w-full md:w-[270px] shrink-0"
            cells={{ '% SOC': soc != null ? String(soc) : '', Mileage: km != null ? String(km) : '', 'Tire Pressure': tire ?? '' }}>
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
          {tag === 'in' ? 'ยังไม่ถึง · กำลังเดินทาง' : 'ไม่ได้บันทึกตอนออก (รถมาจากที่ที่ไม่ใช้แอป)'}
        </div>
      )}
    </div>
  )
  return (
    <div className="space-y-3" data-selfdrive-card>
      <div className="flex items-center gap-2 flex-wrap">
        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[12px] font-bold" style={{ background: 'rgba(124,58,237,0.12)', color: '#7c3aed' }}>
          <Car size={14} /> Self drive
        </span>
        <span className="text-[14px] font-bold flex items-center gap-1.5">{d.from || '—'} <ArrowRight size={14} style={{ color: 'var(--faint)' }} /> {d.to || '—'}</span>
        <span className="text-[12.5px] flex items-center gap-1" style={{ color: 'var(--muted)' }}><User size={13} /> ผู้ขับ <b style={{ color: 'var(--text)' }}>{d.driver || '—'}</b></span>
        <span className="ml-auto badge" style={onRoad ? { background: 'rgba(124,58,237,0.12)', color: '#7c3aed' } : { background: 'rgba(22,163,74,0.12)', color: '#16a34a' }}>
          {onRoad ? 'กำลังเดินทาง' : 'ถึงแล้ว'}
        </span>
      </div>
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
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
        <End title={`Gate-out · ${d.from || 'ต้นทาง'}`} at={d.outAt} km={d.outKm} soc={d.outSoc} tire={d.outTire} photo={d.outPhoto} tag="out" />
        <End title={`Gate-in · ${d.to || 'ปลายทาง'}`} at={d.inAt} km={d.inKm} soc={d.inSoc} tire={d.inTire} photo={d.inPhoto} tag="in" />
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
