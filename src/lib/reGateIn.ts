/**
 * แก้ Car Status จาก Gate-out กลับเป็นสถานะในลาน (เช่น In Yard) ด้วยมือ = รถกลับเข้าลาน → ลงบล็อก WCL เหมือนยิง Gate-in
 *
 * ของเดิม: ตอน Gate-out ระบบล้างช่องจอด (markDeparted) แต่การแก้สถานะกลับด้วยมือแก้แค่ช่องในชีต ระเบียนตำแหน่งยังเป็น
 * DEPARTED ไม่มีช่อง — รถ "In Yard" แต่ไม่มีตำแหน่ง ใบหารถขึ้น "ไม่พบตำแหน่ง" (NYB2 18 ธ.ค. 2569: LGXCE4CC2T2217492
 * Gate-out 28 พ.ย. แก้กลับ 15 ธ.ค.) · ตัดสินใจ 18 ธ.ค.: ให้ลง WCL (บล็อกรับรถเข้า) แล้วหน้างานย้ายไปช่องจริงด้วย Re-location
 */
import { useYard } from '../store/useYard'
import { useTracking } from '../store/useTracking'
import { deriveCarStatus } from './carStatus'
import * as db from './db'

/** สถานะที่ไม่ใช่ "รถอยู่ในลาน" — แก้เป็นค่าพวกนี้ไม่นับเป็นการกลับเข้าลาน */
const NOT_IN_YARD = new Set(['', 'Gate-out', 'Pre Gate-out', 'Pre Gate-in'])

/** VIN ที่การแก้ key = value ครั้งนี้พากลับเข้าลานจาก Gate-out (อ่านสถานะก่อนแก้) */
export function backFromGateOut(key: string, value: string, before: { vin: string; cells: Record<string, string> }[]): string[] {
  if (key !== 'Car Status' || NOT_IN_YARD.has(value.trim())) return []
  return before.filter((r) => deriveCarStatus(r.cells) === 'Gate-out').map((r) => r.vin)
}

/** ลงช่องว่างของบล็อก WCL ของยาร์ดที่เลือก (ทางเดียวกับยิง Gate-in) · คืนจำนวนคันที่ได้ช่อง WCL */
export async function reGateInToWcl(vins: string[]): Promise<number> {
  const y = useYard.getState()
  if (!vins.length || !y.currentSite) return 0
  // ระเบียนตำแหน่งของรถที่ออกไปแล้วมักไม่อยู่ในเครื่อง — ดึงจากคลาวด์ก่อน ไม่งั้นจะสร้างระเบียนใหม่ทับของเดิม
  const missing = vins.filter((v) => !y.units[v])
  if (missing.length && db.isConfigured()) {
    try {
      const got = await Promise.race([db.fetchUnitsByVins(missing), new Promise<never>((_, rej) => setTimeout(() => rej(new Error('timeout')), 8000))])
      if (got.length) useYard.setState((s) => { const units = { ...s.units }; for (const u of got) if (!units[u.vin]) units[u.vin] = u; return { units } })
    } catch { /* ออฟไลน์: สร้างระเบียนใหม่ตามทางของ Gate-in */ }
  }
  const rows = useTracking.getState().rows
  const st = useYard.getState()
  st.importUnits(vins.map((vin) => {
    const c = rows[vin]?.cells ?? {}
    return { vin, model: c['Model name'] ?? c['Model'] ?? '', color: c['Color'] ?? '' }
  }))
  for (const vin of vins) useYard.getState().gateIn(vin)
  const units = useYard.getState().units
  return vins.filter((v) => units[v]?.block === 'WCL').length
}
