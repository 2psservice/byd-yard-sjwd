/**
 * Car popup → Driver tab (01/12): every drive of this car — #, from → to, driver, date, start–end,
 * speed (avg / max) and distance. Tap a drive to see its GPS route on the map.
 * Reads this device's trips and the cloud's (driver_trips), so an admin PC sees drives made on phones.
 */
import { useEffect, useMemo, useState } from 'react'
import { ChevronRight, Gauge, Route, User, Map as MapIcon } from 'lucide-react'
import { useYard } from '../store/useYard'
import { fetchDriverTrips } from '../lib/db'
import { mergeTrips, tripSummary, labelTrips } from '../lib/driverTrips'
import { LiveTrackingMap } from './LiveTrackingMap'
import type { Trip } from '../types'
import { SelfDriveList } from './SelfDriveCard'
import { allSelfDrives } from '../lib/selfDrive'

const dmy = (t: number) => { const d = new Date(t); return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getFullYear()).slice(-2)}` }
const hm = (t: number) => { const d = new Date(t); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` }
const dur = (sec: number) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`

/** This car's drives (this device + cloud), oldest first, and whether the cloud answered. */
export function useCarTrips(vin: string, history?: { at?: number; field?: string; to?: string }[]): { trips: Trip[]; cloud: 'loading' | 'ok' | 'unavailable' } {
  const all = useYard((s) => s.trips)
  const local = useMemo(() => all.filter((t) => t.vin === vin), [all, vin])
  const [cloud, setCloud] = useState<Trip[] | null | undefined>(undefined)
  useEffect(() => {
    let dead = false
    setCloud(undefined)
    fetchDriverTrips(vin).then((r) => { if (!dead) setCloud(r) }).catch(() => { if (!dead) setCloud(null) })
    return () => { dead = true }
  }, [vin, local.length])
  const trips = useMemo(() => labelTrips(mergeTrips(local, cloud ?? []), history), [local, cloud, history])
  return { trips, cloud: cloud === undefined ? 'loading' : cloud === null ? 'unavailable' : 'ok' }
}

export function DriverTripsTab({ trips, cloud, cells, carColor }: { trips: Trip[]; cloud: 'loading' | 'ok' | 'unavailable'; cells?: Record<string, string>; carColor?: string }) {
  const [open, setOpen] = useState<string | null>(null)
  const sd = allSelfDrives(cells).length > 0
  return (
    <div className="space-y-3">
    {sd && <div className="panel-solid p-5"><SelfDriveList cells={cells} carColor={carColor} trips={trips} /></div>}
    <div className="panel-solid p-5 space-y-2" data-driver-tab>
      {sd && trips.length > 0 && <div className="text-[12px] font-bold pb-1" style={{ color: 'var(--muted)' }}>เส้นทาง GPS ทุกเที่ยวขับ</div>}
      {trips.length === 0 ? (
        <div className="text-center text-[13px] py-6" style={{ color: 'var(--faint)' }}>
          {cloud === 'loading' ? 'กำลังโหลด…' : 'ยังไม่มีการขับ (กด เริ่มขับ ในเมนู Driver)'}
        </div>
      ) : trips.map((t, i) => {
        const s = tripSummary(t)
        const isOpen = open === t.id
        const last = t.path[t.path.length - 1]
        return (
          <div key={t.id} className="border-b hairline pb-2 last:border-b-0">
            <button type="button" onClick={() => setOpen(isOpen ? null : t.id)} data-trip-row
              className="w-full flex items-center gap-2 text-[13px] flex-wrap text-left py-1 rounded-lg hover:bg-[var(--chip)] transition">
              <span className="badge" style={{ background: 'var(--chip)', color: 'var(--muted)' }}>{i + 1}</span>
              <span className="font-medium tabular">{t.from || '—'}</span>
              <ChevronRight size={14} style={{ color: 'var(--faint)' }} />
              <span className="font-semibold tabular" style={{ color: 'var(--brand)' }}>{t.endedAt ? (t.to || '—') : 'กำลังขับ…'}</span>
              <span className="flex items-center gap-1 ml-2" style={{ color: 'var(--text)' }}><User size={12} style={{ color: 'var(--muted)' }} /> {t.driver || '—'}</span>
              <span className="tabular" style={{ color: 'var(--muted)' }}>{dmy(t.startedAt)} {hm(t.startedAt)}–{t.endedAt ? hm(t.endedAt) : '…'} ({dur(s.durationSec)})</span>
              <span className="flex items-center gap-1 ml-auto tabular" style={{ color: 'var(--muted)' }}>
                {/* a drive without GPS (Self drive, 11/12): no speed or distance to show — not "0 km/h" */}
                {t.path.length > 1 ? <>
                <Gauge size={12} /> เฉลี่ย <b style={{ color: 'var(--text)' }}>{s.avgKmh}</b> · สูงสุด <b style={{ color: 'var(--text)' }}>{s.maxKmh}</b> km/h
                <Route size={12} className="ml-1.5" /> {s.distanceM >= 1000 ? `${(s.distanceM / 1000).toFixed(2)} กม.` : `${s.distanceM} ม.`}
                </> : <span data-trip-nogps>ไม่ได้บันทึก GPS</span>}
                <MapIcon size={13} className="ml-1.5" style={{ color: isOpen ? 'var(--brand)' : 'var(--faint)' }} />
              </span>
            </button>
            {isOpen && (
              <div className="mt-2" data-trip-map>
                {t.path.length > 1 && last ? (
                  <LiveTrackingMap height={240} path={t.path} focusVin={t.vin}
                    markers={[{ vin: t.vin, lat: last.lat, lng: last.lng, color: 'var(--brand)', label: t.to || '' }]} />
                ) : (
                  <div className="text-center text-[12.5px] py-4 rounded-xl" style={{ background: 'var(--chip)', color: 'var(--muted)' }}>ไม่มีจุด GPS ของเที่ยวนี้</div>
                )}
                {t.sim && <div className="text-[11px] mt-1" style={{ color: 'var(--faint)' }}>เส้นทางจากโหมดจำลอง (มือถือไม่มีสัญญาณ GPS)</div>}
              </div>
            )}
          </div>
        )
      })}
      {cloud === 'unavailable' && (
        <div className="text-[11.5px] pt-1" style={{ color: 'var(--faint)' }}>แสดงเฉพาะการขับที่บันทึกบนเครื่องนี้ — ยังเชื่อมตารางเที่ยวขับบนคลาวด์ไม่ได้</div>
      )}
    </div>
    </div>
  )
}

/**
 * Driver station (02/12): under a scanned car, its drive history — newest first, each line when, who,
 * from → to. Every drive of the car accumulates here, from every phone (cloud + this device).
 * Tap a line to see its route.
 */
export function DriverTripHistory({ vin, history }: { vin: string; history?: { at?: number; field?: string; to?: string }[] }) {
  const { trips, cloud } = useCarTrips(vin, history)
  const [open, setOpen] = useState<string | null>(null)
  const list = useMemo(() => [...trips].reverse(), [trips])
  return (
    <div className="panel overflow-hidden" data-drive-history>
      <div className="px-4 py-2.5 border-b hairline flex items-center gap-2">
        <Route size={15} style={{ color: 'var(--st-yard)' }} />
        <span className="font-semibold text-[13.5px]">ประวัติการขับ</span>
        <span className="text-[11.5px]" style={{ color: 'var(--muted)' }}>· {trips.length} เที่ยว</span>
      </div>
      {list.length === 0 ? (
        <div className="p-5 text-center text-[12.5px]" style={{ color: 'var(--faint)' }}>{cloud === 'loading' ? 'กำลังโหลด…' : 'ยังไม่มีประวัติการขับ'}</div>
      ) : list.map((t, i) => {
        const s = tripSummary(t)
        const isOpen = open === t.id
        const last = t.path[t.path.length - 1]
        return (
          <div key={t.id} className="border-b hairline last:border-b-0">
            <button type="button" onClick={() => setOpen(isOpen ? null : t.id)} data-history-row
              className="w-full px-4 py-2.5 text-left flex items-start gap-3 active:bg-[var(--chip)]">
              <span className="badge mt-0.5 shrink-0" style={{ background: 'var(--chip)', color: 'var(--muted)' }}>{trips.length - i}</span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 text-[14px] font-bold">
                  <span>{t.from || '—'}</span>
                  <ChevronRight size={14} style={{ color: 'var(--faint)' }} />
                  <span style={{ color: 'var(--st-yard)' }}>{t.endedAt ? (t.to || '—') : 'กำลังขับ…'}</span>
                </div>
                <div className="text-[12px] mt-0.5 flex flex-wrap gap-x-2" style={{ color: 'var(--muted)' }}>
                  <span className="flex items-center gap-1"><User size={11} /> {t.driver || '—'}</span>
                  <span className="tabular">{dmy(t.startedAt)} {hm(t.startedAt)}–{t.endedAt ? hm(t.endedAt) : '…'}</span>
                  {t.path.length > 1 && <span className="tabular">· {s.maxKmh} km/h สูงสุด</span>}
                </div>
              </div>
              <MapIcon size={15} className="mt-1 shrink-0" style={{ color: isOpen ? 'var(--brand)' : 'var(--faint)' }} />
            </button>
            {isOpen && (
              <div className="px-3 pb-3">
                {t.path.length > 1 && last
                  ? <LiveTrackingMap height={180} compact path={t.path} focusVin={t.vin} markers={[{ vin: t.vin, lat: last.lat, lng: last.lng, color: 'var(--brand)', label: t.to || '' }]} />
                  : <div className="text-center text-[12px] py-3 rounded-xl" style={{ background: 'var(--chip)', color: 'var(--muted)' }}>ไม่มีจุด GPS ของเที่ยวนี้</div>}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
