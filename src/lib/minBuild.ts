/**
 * บังคับอัปเดตเมื่อเครื่องต่ำกว่า build ขั้นต่ำ (app_config 'client_build_guard' · supabase-client-build-guard.sql)
 *
 * อัปเดตทั่วไปยังเป็นแถบให้กดเอง (ดู lib/autoUpdate — ฟอร์มที่กรอกค้างไม่หาย) แต่ถ้าผู้ดูแลระบบยก min_build แล้ว
 * ฐานข้อมูลปฏิเสธทุกการบันทึกจากเครื่องที่เก่ากว่า (SJWD_OLD_APP) — ทำงานต่อบนเครื่องนั้นไม่ได้อยู่แล้ว
 * จึงปิดหน้าจอแล้วโหลดเวอร์ชันใหม่ทันที ไม่ถาม (ตัดสินใจ 18 ธ.ค. 2569)
 * กันรีโหลดวน: ถ้าเพิ่งบังคับไปไม่ถึง FORCE_COOLDOWN_MS แล้วยังเก่า (เซิร์ฟเวอร์/แคชยังส่งไฟล์ชุดเก่า) ไม่รีโหลดเอง
 * แสดงหน้าบังคับพร้อมปุ่มให้ลองใหม่แทน
 */
export const MIN_BUILD_POLL_MS = 3 * 60_000
export const FORCE_COOLDOWN_MS = 2 * 60_000
const KEY = 'sjwd-force-update-at'

export interface BuildGuard { enforce?: boolean; min_build?: number | string | null }

/** เครื่องนี้ (build_at) ต่ำกว่าขั้นต่ำที่บังคับอยู่ไหม */
export function belowMinBuild(buildAt: number, g: BuildGuard | null | undefined): boolean {
  if (!g || g.enforce === false) return false
  const min = Number(g.min_build)
  if (!Number.isFinite(min) || min <= 0) return false
  return buildAt < min
}

/** บังคับรีโหลดเองได้ไหม (ไม่เพิ่งบังคับไป) */
export function mayForceReload(now: number, lastAt: number | null): boolean {
  if (lastAt == null) return true
  const since = now - lastAt
  return since < 0 || since >= FORCE_COOLDOWN_MS
}

export function readLastForce(): number | null {
  try { const v = Number(localStorage.getItem(KEY)); return Number.isFinite(v) && v > 0 ? v : null } catch { return null }
}
export function markForce(now: number): void {
  try { localStorage.setItem(KEY, String(now)) } catch { /* ไม่มีที่เก็บ = ไม่มีตัวกันวน แต่ยังอัปเดตได้ */ }
}
