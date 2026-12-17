/**
 * โหมด yard_cars: เครื่องถือเฉพาะรถของยาร์ดที่เลือก — คำถาม "รถคันนี้อยู่ยาร์ดไหน" (ค้นหา / วางรายการ VIN)
 * จึงต้องถามคลาวด์ตาม VIN แทนการไล่แถวทั้งบริษัทในเครื่อง
 *
 * คืนแถว "ระเบียนปัจจุบัน" ของ VIN ที่ตรงกับแต่ละคำค้น (เต็ม 17 ตัว = ตรง · สั้นกว่า = เลขท้าย)
 * โหมดเดิม (tracking) คืน [] เสมอ — ผู้เรียกใช้แถวในเครื่องเหมือนเดิม
 * หน่วง 400 ms หลังพิมพ์ · คำค้นสั้นกว่า 5 ตัวไม่ถาม · ครั้งละไม่เกิน 40 คำ · จำผลไว้ 2 นาที
 */
import { useEffect, useState } from 'react'
import * as db from './db'
import type { TrackRow } from './excelTracking'

const MIN_LEN = 5
const MAX_TERMS = 40
const TTL_MS = 120_000
const cache = new Map<string, { at: number; rows: TrackRow[] }>()

async function lookup(term: string): Promise<TrackRow[]> {
  const hit = cache.get(term)
  if (hit && Date.now() - hit.at < TTL_MS) return hit.rows
  const rows = await db.fetchTrackingRowsByVin(term)
  cache.set(term, { at: Date.now(), rows })
  return rows
}

/** คำค้นหลายคำ (เต็ม 17 ตัว / เลขท้าย) → ระเบียนปัจจุบันจากคลาวด์ (ไม่ซ้ำ VIN) · ล้มเหลว = โยน */
export async function fetchCarsForTerms(terms: string[]): Promise<TrackRow[]> {
  const qs = [...new Set(terms.map(normTerm).filter((t) => t.length >= 3))].slice(0, 200)
  const full = qs.filter((t) => t.length >= 17)
  const part = qs.filter((t) => t.length < 17)
  const out = full.length ? await db.fetchTrackingRowsByVins(full) : []
  for (const t of part) out.push(...await lookup(t))
  const seen = new Set<string>()
  return out.filter((r) => !r.deletedAt && !seen.has(r.vin) && (seen.add(r.vin), true))
}

export function normTerm(s: string): string {
  return s.trim().toUpperCase().replace(/\s+/g, '')
}

export function useCloudRows(terms: string[]): TrackRow[] {
  const [rows, setRows] = useState<TrackRow[]>([])
  const key = terms.map(normTerm).filter((t) => t.length >= MIN_LEN).slice(0, MAX_TERMS).join('|')
  useEffect(() => {
    if (db.getCarsMode() !== 'yard_cars' || !key) { setRows([]); return }
    let cancelled = false
    const t = setTimeout(() => {
      Promise.all(key.split('|').map((q) => lookup(q).catch(() => [] as TrackRow[])))
        .then((parts) => {
          if (cancelled) return
          const seen = new Set<string>()
          const out: TrackRow[] = []
          for (const r of parts.flat()) if (!seen.has(r.vin)) { seen.add(r.vin); out.push(r) }
          setRows(out)
        })
    }, 400)
    return () => { cancelled = true; clearTimeout(t) }
  }, [key])
  return rows
}
