/**
 * โหมด yard_cars: เครื่องถือรถที่ออกจากยาร์ดไม่เกิน 48 ชม. — รายงานที่ย้อนไปไกลกว่านั้นดึงระเบียนปิดของยาร์ดนี้จากคลาวด์
 * ตอนเปิดรายงาน (useSiteHistoryRows) แล้วรวมกับแถวในเครื่อง (mergeHistory: แถวในเครื่องชนะ)
 * โหมดเดิม (tracking) คืน [] / null — เครื่องถือทั้งบริษัทอยู่แล้ว ผู้เรียกใช้แถวในเครื่องเหมือนเดิม
 */
import { useEffect, useState } from 'react'
import * as db from './db'
import { fetchSiteClosedCars, countSiteClosedCars, RECENT_DEPARTED_MS } from './yardCarsDb'
import type { TrackRow } from './excelTracking'

const TTL_MS = 5 * 60_000
const rowsCache = new Map<string, { at: number; rows: TrackRow[] }>()
const countCache = new Map<string, { at: number; n: number | null }>()
const DAY = 24 * 3600_000

/** ระเบียนปิดของยาร์ด siteId ที่ออกตั้งแต่ sinceMs (ปัดลงเป็นต้นวัน) — ไม่ถามถ้าช่วงนั้นอยู่ใน 48 ชม. ที่เครื่องถืออยู่ */
export function useSiteHistoryRows(siteId: string | null, sinceMs: number | null, withHistory = false): { rows: TrackRow[]; loading: boolean } {
  const [state, setState] = useState<{ rows: TrackRow[]; loading: boolean }>({ rows: [], loading: false })
  const since = sinceMs == null ? null : Math.floor(sinceMs / DAY) * DAY
  useEffect(() => {
    const need = db.getCarsMode() === 'yard_cars' && !!siteId && since != null && since < Date.now() - RECENT_DEPARTED_MS
    if (!need) { setState({ rows: [], loading: false }); return }
    const key = `${siteId}|${since}|${withHistory ? 'h' : ''}`
    const hit = rowsCache.get(key)
    if (hit && Date.now() - hit.at < TTL_MS) { setState({ rows: hit.rows, loading: false }); return }
    let alive = true
    setState((s) => ({ rows: s.rows, loading: true }))
    fetchSiteClosedCars(siteId!, since!, withHistory)
      .then((rows) => { rowsCache.set(key, { at: Date.now(), rows }); if (alive) setState({ rows, loading: false }) })
      .catch(() => { if (alive) setState((s) => ({ rows: s.rows, loading: false })) })
    return () => { alive = false }
  }, [siteId, since, withHistory])
  return state
}

/** แถวในเครื่อง + ระเบียนปิดย้อนหลัง (VIN ที่เครื่องมีอยู่แล้วไม่ซ้ำ · หลายรอบของ VIN เดียวเอารอบล่าสุด) */
export function mergeHistory(local: TrackRow[], history: TrackRow[]): TrackRow[] {
  if (!history.length) return local
  const have = new Set(local.map((r) => r.vin))
  const best = new Map<string, TrackRow>()
  for (const r of history) {
    if (have.has(r.vin)) continue
    const b = best.get(r.vin)
    if (!b || (r.seq ?? 0) > (b.seq ?? 0)) best.set(r.vin, r)
  }
  return best.size ? [...local, ...best.values()] : local
}

/** การ์ด Gate-out (ไม่มีกรอบเวลา): จำนวนระเบียนปิดทั้งหมดของยาร์ดนี้ · null = ใช้ตัวนับในเครื่อง */
export function useSiteClosedCount(siteId: string | null): number | null {
  const [n, setN] = useState<number | null>(null)
  useEffect(() => {
    if (db.getCarsMode() !== 'yard_cars' || !siteId) { setN(null); return }
    const hit = countCache.get(siteId)
    if (hit && Date.now() - hit.at < TTL_MS) { setN(hit.n); return }
    let alive = true
    countSiteClosedCars(siteId).then((c) => { countCache.set(siteId, { at: Date.now(), n: c }); if (alive) setN(c) }).catch(() => {})
    return () => { alive = false }
  }, [siteId])
  return n
}

/** 'YYYY-MM-DD' → เวลาเริ่มวัน (เวลาเครื่อง) · อื่น ๆ ('all' / ว่าง) = null */
export function dayKeyStartMs(key: string | null | undefined): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key ?? '')
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime() : null
}
