/**
 * DrivingScreen — Tesla-style full-screen driving HUD shown while a driver is
 * moving a car to its slot. Big live GPS speed (km/h) replaces the "P", the car
 * PNG sits under it, and every fix is recorded into the car's trip. A live
 * Leaflet mini-map shows the path being laid down.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { X, Navigation, MapPin, Gauge, Crosshair, Satellite, ArrowUp, Check } from 'lucide-react'
import { CarTopView } from './CarTopView'
import { LiveTrackingMap } from './LiveTrackingMap'
import { useGeoTracker } from '../lib/useGeoTracker'
import { useYard, useTrips } from '../store/useYard'
import { useTracking } from '../store/useTracking'
import { tireReadings } from '../lib/tireReadings'
import { mileageHigh, tireOff } from '../lib/readingAlerts'
import { haversineM } from '../lib/geo'
import type { Unit } from '../types'

export function DrivingScreen({
  unit, driverName, dest, destLabel, fromLabel = 'Preload', onArrive, onCancel, arriveLabel,
}: {
  unit: Unit
  driverName: string
  dest: { lat: number; lng: number } | null
  destLabel: string
  fromLabel?: string
  onArrive: () => void
  onCancel: () => void
  /** what sliding the bottom control does, after "เลื่อนเพื่อ" (default "ยืนยันจอด <destLabel>") */
  arriveLabel?: string
}) {
  const appendGps = useYard((s) => s.appendGps)
  // the car being driven (09/12): VIN, model, colour, last tyre pressures and mileage — from its sheet row
  const cells = useTracking((s) => s.rows[unit.vin]?.cells)
  const trips = useTrips()
  const mountedAt = useRef(Date.now())
  const [elapsed, setElapsed] = useState(0)

  const readout = useGeoTracker(true, dest, (p, sim) => appendGps(unit.vin, p, sim))

  // the timer counts from when the TRIP started, not from when this screen was drawn — a driver who
  // locks the phone and comes back (the app reloads) sees the real drive time, not 0:00 again (04/12)
  const tripStartedAt = useMemo(() => {
    for (let i = trips.length - 1; i >= 0; i--) {
      if (trips[i].vin === unit.vin && !trips[i].endedAt) return trips[i].startedAt
    }
    return null
  }, [trips, unit.vin])
  useEffect(() => {
    const from = tripStartedAt ?? mountedAt.current
    const tick = () => setElapsed(Math.max(0, Math.floor((Date.now() - from) / 1000)))
    tick()
    const i = setInterval(tick, 1000)
    return () => clearInterval(i)
  }, [tripStartedAt])

  // short phones: the speed, the car and the map did not all fit, and the "ต้นทาง" pill slid under
  // the stat tiles — the car and the map give way to the space there is
  const vh = useViewportHeight()
  const compact = vh < 900
  // very short phones (SE / small Android): the car info strip took the room the speed had — smaller
  // speed and destination, no GPS caption, a lower map and button
  const tight = vh < 780
  const mapH = vh < 700 ? 64 : tight ? 84 : compact ? 110 : 150
  // everything but the car and the map (car info strip, speed, labels, stat tiles, timer, button)
  const fixedH = tight ? 484 : 560
  const carW = Math.max(52, Math.min(132, Math.floor((vh - fixedH - mapH) / 1.97)))

  // live path of the current (open) trip
  const path = useMemo(() => {
    for (let i = trips.length - 1; i >= 0; i--) {
      if (trips[i].vin === unit.vin && !trips[i].endedAt) return trips[i].path
    }
    return []
  }, [trips, unit.vin])

  const distance = useMemo(() => {
    let d = 0
    for (let i = 1; i < path.length; i++) d += haversineM(path[i - 1], path[i])
    return Math.round(d)
  }, [path])

  const remaining = useMemo(() => {
    if (!dest || readout.lat == null) return null
    return Math.round(haversineM({ lat: readout.lat, lng: readout.lng! }, dest))
  }, [dest, readout.lat, readout.lng])

  const color = unit.colorHex ?? '#cfd6dd'
  const modelName = (cells?.['Model name'] || unit.modelName || cells?.['Model'] || '').trim()
  const colorName = (cells?.['Color'] || unit.color || '').trim()
  const km = String(cells?.['Mileage'] ?? '').replace(/[^\d.]/g, '')
  const kmOver = mileageHigh(cells?.['Mileage'])
  const tires = tireReadings(cells)
  const hasTires = tires.values.some(Boolean)
  const Tire = ({ i, label, side }: { i: number; label: string; side: 'l' | 'r' }) => {
    const v = tires.values[i]
    const low = !!v && tireOff(v, tires.unit, modelName)
    return (
      <div className={`flex flex-col ${side === 'l' ? 'items-end' : 'items-start'}`} data-drive-tire={label}>
        <span className="text-[9px] font-bold tracking-wider" style={{ color: 'rgba(255,255,255,0.45)' }}>{label}</span>
        <span className="leading-none whitespace-nowrap">
          <span className={`text-[17px] font-black tabular${low ? ' alarm-blink' : ''}`} style={{ color: low ? '#f87171' : v ? '#fff' : 'rgba(255,255,255,0.25)' }}>{v || '—'}</span>
          {v && <span className="text-[10px] font-bold ml-0.5" style={{ color: 'rgba(255,255,255,0.5)' }}>{tires.unit}</span>}
        </span>
      </div>
    )
  }
  const m = Math.floor(elapsed / 60)
  const s = String(elapsed % 60).padStart(2, '0')
  const acquiring = readout.status === 'acquiring'

  const markers = readout.lat != null
    ? [{ vin: unit.vin, lat: readout.lat, lng: readout.lng!, color: '#2563eb', label: '▲', active: true }]
    : path.length ? [{ vin: unit.vin, lat: path[path.length - 1].lat, lng: path[path.length - 1].lng, color: '#2563eb', active: true }] : []

  return createPortal((
    <div className="fixed inset-0 z-[100] flex flex-col select-none"
      style={{ background: 'radial-gradient(120% 80% at 50% 0%, #16203a 0%, #0b1120 55%, #060a14 100%)' }}>

      {/* moving lane backdrop */}
      <div className="absolute inset-0 overflow-hidden pointer-events-none" style={{ opacity: 0.5 }}>
        <div className="road-lane road-lane-l" />
        <div className="road-lane road-lane-r" />
      </div>

      {/* top bar */}
      {/* clear of the iPhone Dynamic Island / notch — this overlay covers the whole screen, status bar included */}
      <div className="relative flex items-center justify-between px-4" style={{ paddingTop: 'calc(env(safe-area-inset-top, 0px) + 16px)' }}>
        <button onClick={onCancel}
          className="w-10 h-10 rounded-full flex items-center justify-center active:scale-90 transition"
          style={{ background: 'rgba(255,255,255,0.08)', color: '#fff', backdropFilter: 'blur(4px)' }}>
          <X size={18} />
        </button>
        <GpsBadge status={readout.status} acc={readout.acc} />
      </div>

      {/* which car this is: VIN · model · colour · mileage */}
      <div className="relative mx-4 mt-2.5 rounded-xl px-3 py-2 flex items-center gap-3" data-drive-car
        style={{ background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.08)' }}>
        <div className="min-w-0 flex-1">
          <div className="font-mono font-bold text-[14px] tracking-wide text-white truncate">{unit.vin}</div>
          <div className="flex items-center gap-1.5 text-[11.5px] mt-0.5 min-w-0" style={{ color: 'rgba(255,255,255,0.65)' }}>
            <span className="truncate">{modelName || '—'}</span>
            {colorName && <>
              <span style={{ color: 'rgba(255,255,255,0.3)' }}>·</span>
              <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: color, border: '1px solid rgba(255,255,255,0.35)' }} />
              <span className="truncate">{colorName}</span>
            </>}
          </div>
        </div>
        {km && (
          <div className="text-right shrink-0" data-drive-mileage>
            <div className="leading-none">
              <span className={`text-[20px] font-black tabular${kmOver ? ' alarm-blink' : ''}`} style={{ color: kmOver ? '#f87171' : '#fff' }}>{Number(km).toLocaleString()}</span>
              <span className="text-[11px] font-bold ml-0.5" style={{ color: 'rgba(255,255,255,0.5)' }}>km</span>
            </div>
            <div className="text-[9.5px] font-bold tracking-wider mt-0.5" style={{ color: kmOver ? '#f87171' : 'rgba(255,255,255,0.45)' }}>เลขไมล์ล่าสุด</div>
          </div>
        )}
      </div>

      {/* speed + car */}
      <div className="relative flex-1 flex flex-col items-center justify-center min-h-0">
        {/* big speed (replaces the P) */}
        <div className="flex flex-col items-center -mb-1">
          <div className="flex items-end gap-2 leading-none">
            <span className="display font-black tabular" style={{
              fontSize: tight ? 52 : compact ? 76 : 96, color: '#fff', textShadow: '0 4px 30px rgba(96,165,250,0.45)',
              letterSpacing: '-3px',
            }}>{acquiring ? '–' : readout.speedKmh}</span>
            <span className={`font-bold ${tight ? 'mb-2' : 'mb-4'}`} style={{ fontSize: tight ? 14 : 17, color: 'rgba(255,255,255,0.55)' }}>km/h</span>
          </div>
          {!tight && (
            <div className="flex items-center gap-1.5 text-[12px] font-semibold -mt-1" style={{ color: '#60a5fa' }}>
              <Gauge size={13} /> {acquiring ? 'กำลังหาสัญญาณ GPS…' : 'ความเร็วจาก GPS มือถือ'}
            </div>
          )}
        </div>

        {/* route: ปลายทาง (บน) ▲ ต้นทาง (ล่าง) — direction of travel */}
        <div className="relative flex flex-col items-center mt-1.5">
          {/* destination above */}
          <div className="flex flex-col items-center">
            <div className="text-[9.5px] font-bold uppercase tracking-[0.18em]" style={{ color: 'rgba(74,222,128,0.7)' }}>ปลายทาง</div>
            <div className="flex items-center gap-1.5 leading-none mt-0.5">
              <Navigation size={16} style={{ color: '#4ade80' }} />
              <span className="display font-black" style={{ fontSize: tight ? 21 : 28, color: '#4ade80', textShadow: '0 2px 16px rgba(74,222,128,0.4)' }}>{destLabel}</span>
            </div>
            <ArrowUp size={tight ? 16 : 22} className="arrow-up mt-1" style={{ color: '#4ade80' }} />
          </div>

          {/* the last tyre pressures beside each wheel, when the car has them */}
          {hasTires ? (
            <div className="grid items-center" style={{ gridTemplateColumns: '1fr auto 1fr', columnGap: 12 }}>
              <div className="flex flex-col justify-between h-full py-[18%]"><Tire i={0} label="FL" side="l" /><Tire i={2} label="RL" side="l" /></div>
              <CarTopView color={color} width={carW} />
              <div className="flex flex-col justify-between h-full py-[18%]"><Tire i={1} label="FR" side="r" /><Tire i={3} label="RR" side="r" /></div>
            </div>
          ) : <CarTopView color={color} width={carW} />}

          {/* origin below */}
          <div className="flex flex-col items-center -mt-1">
            <div style={{ width: 2, height: 14, background: 'linear-gradient(rgba(255,255,255,0.05),rgba(255,255,255,0.3))' }} />
            <div className="px-3 py-1.5 rounded-full flex items-center gap-2"
              style={{ background: 'rgba(255,255,255,0.07)', border: '1px solid rgba(255,255,255,0.1)' }}>
              <span className="text-[9px] font-bold uppercase tracking-[0.16em]" style={{ color: 'rgba(255,255,255,0.4)' }}>ต้นทาง</span>
              <span className="text-[13px] font-bold text-white">{fromLabel}</span>
            </div>
          </div>
        </div>
      </div>

      {/* stat row */}
      <div className="relative grid grid-cols-3 gap-2 px-4 mb-2">
        {[
          { ic: <Crosshair size={14} />, label: 'ความแม่นยำ', val: readout.acc != null ? `±${readout.acc.toFixed(0)} ม.` : '—' },
          { ic: <Navigation size={14} />, label: 'เหลืออีก', val: remaining != null ? `${remaining} ม.` : '—' },
          { ic: <MapPin size={14} />, label: 'วิ่งแล้ว', val: `${distance} ม.` },
        ].map((x) => (
          <div key={x.label} className="rounded-xl py-2 px-2 text-center" style={{ background: 'rgba(255,255,255,0.06)' }}>
            <div className="flex items-center justify-center gap-1 text-[10px] font-semibold mb-0.5" style={{ color: 'rgba(255,255,255,0.5)' }}>
              {x.ic} {x.label}
            </div>
            <div className="text-[15px] font-bold tabular" style={{ color: '#fff' }}>{x.val}</div>
          </div>
        ))}
      </div>

      {/* live mini-map */}
      <div className="relative px-4 mb-2">
        <LiveTrackingMap markers={markers} path={path} follow height={mapH}
          accuracy={readout.lat != null && readout.acc != null ? { lat: readout.lat, lng: readout.lng!, acc: readout.acc } : null} />
        <div className="absolute top-3 left-7 px-2 py-1 rounded-md text-[10px] font-bold flex items-center gap-1 z-[500]"
          style={{ background: 'rgba(6,10,20,0.7)', color: '#fff', backdropFilter: 'blur(4px)' }}>
          <span className="live" style={{ color: '#4ade80' }}>●</span> บันทึกเส้นทาง GPS
        </div>
      </div>

      {/* driver + timer + actions */}
      <div className="relative px-4" style={{ paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 20px)' }}>
        <div className="flex items-center justify-between mb-2.5 text-[12.5px]" style={{ color: 'rgba(255,255,255,0.65)' }}>
          <span className="flex items-center gap-1.5">
            <span className="w-6 h-6 rounded-full flex items-center justify-center text-[11px] font-bold text-white"
              style={{ background: 'var(--st-yard)' }}>{driverName.slice(0, 1)}</span>
            {driverName}
          </span>
          <span className="flex items-center gap-1.5 tabular font-mono font-semibold text-[14px]" style={{ color: '#fff' }}>
            <span className="live" style={{ color: '#4ade80' }}>●</span> {m}:{s}
          </span>
        </div>
        {/* a plain button again (09/12 — the admin asked for "ถึงแล้ว" instead of the slider) */}
        <button type="button" data-testid="drive-arrive" onClick={onArrive}
          className={`w-full rounded-2xl ${tight ? 'py-2.5' : 'py-3.5'} flex flex-col items-center justify-center active:scale-[0.98] transition`}
          style={{ background: '#16a34a', color: '#fff', boxShadow: '0 10px 28px -10px rgba(22,163,74,0.7)' }}>
          <span className="flex items-center gap-2 text-[19px] font-black"><Check size={22} strokeWidth={3} /> ถึงแล้ว</span>
          <span className="text-[12px] font-semibold mt-0.5" style={{ opacity: 0.85 }}>{arriveLabel ?? `ยืนยันจอด ${destLabel}`}</span>
        </button>
      </div>
    </div>
  ), document.body)
}

function useViewportHeight(): number {
  const [h, setH] = useState(() => (typeof window === 'undefined' ? 900 : window.innerHeight))
  useEffect(() => {
    const on = () => setH(window.innerHeight)
    window.addEventListener('resize', on)
    return () => window.removeEventListener('resize', on)
  }, [])
  return h
}

function GpsBadge({ status, acc }: { status: string; acc?: number }) {
  const real = status === 'real'
  const sim = status === 'sim'
  const color = real ? '#4ade80' : sim ? '#fbbf24' : '#94a3b8'
  const text = real ? 'GPS แม่นยำ' : sim ? 'โหมดจำลอง' : 'กำลังเชื่อมต่อ'
  return (
    <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11.5px] font-bold"
      style={{ background: 'rgba(255,255,255,0.08)', color, backdropFilter: 'blur(4px)', border: `1px solid ${color}40` }}>
      <Satellite size={13} /> {text}{real && acc != null ? ` ±${acc.toFixed(0)}ม.` : ''}
    </div>
  )
}
