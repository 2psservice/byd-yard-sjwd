/**
 * EV Charging — จำนวนหัวชาร์จของยาร์ด (11/12)
 *
 * หน้างานมีหัวชาร์จจำกัด (เช่น 2 หัว) แต่ระบบเคยให้เริ่มชาร์จได้ไม่จำกัด: รถที่ชาร์จเสร็จแล้ว
 * ไม่ถูกบันทึกหลังชาร์จ แล้วพนักงานเริ่มคันต่อไปเลย — ระบบจึงขึ้นว่ากำลังชาร์จมากกว่าหัวที่มีจริง
 * และเวลาชาร์จของคันเก่าเดินต่อไม่หยุด
 *
 * กติกา: รถที่ "อยู่บนหัวชาร์จ" = รอบที่ยังไม่จบและไม่ได้หยุดพัก (หยุดพัก = ถอดสาย / ย้ายหัวไปคันอื่น
 * หัวนั้นว่าง) · อยู่บนหัวครบจำนวนแล้ว เริ่มคันใหม่ไม่ได้ และกดชาร์จต่อของคันที่พักไว้ไม่ได้ —
 * ต้องบันทึกหลังชาร์จ (หรือหยุดพัก) คันก่อนหน้าก่อน
 *
 * จำนวนหัวตั้งโดยแอดมิน แยกรายยาร์ด เก็บใน app_config แถวเดียว (id = EV_CHARGERS_CONFIG_ID,
 * value = { <site id>: จำนวน }) ทุกเครื่องเห็นตรงกัน · ยังไม่เคยตั้ง = EV_CHARGERS_DEFAULT
 */
import { isCharging, openPause, type EvCharge } from './evCharging'

export const EV_CHARGERS_CONFIG_ID = 'evChargers'
export const EV_CHARGERS_CACHE_KEY = 'sjwd.evChargers'
export const EV_CHARGERS_DEFAULT = 2
export const EV_CHARGERS_MAX = 99

export type EvChargerMap = Record<string, number>

/** แถวของยาร์ดใน map — เครื่องที่ไม่ได้เลือกยาร์ดใช้ช่อง '*' */
export const chargerKey = (site?: string | null) => site || '*'

/** ค่าที่แอดมินพิมพ์ → จำนวนหัว 1–EV_CHARGERS_MAX หรือ null (ใช้ไม่ได้) */
export function parseChargers(v: unknown): number | null {
  const t = String(v ?? '').trim()
  if (!/^\d{1,3}$/.test(t)) return null
  const n = Number(t)
  return n >= 1 && n <= EV_CHARGERS_MAX ? n : null
}

/** จำนวนหัวชาร์จของยาร์ด — ค่าที่เก็บไว้เพี้ยน / ยังไม่เคยตั้ง = ค่าเริ่มต้น */
export function chargerLimitOf(map: EvChargerMap | null | undefined, site?: string | null): number {
  return parseChargers(map?.[chargerKey(site)]) ?? EV_CHARGERS_DEFAULT
}

/** รอบนี้ใช้หัวชาร์จอยู่: ยังไม่จบ และไม่ได้หยุดพัก */
export const onCharger = (c: EvCharge) => isCharging(c) && !openPause(c)

export interface ChargerUse {
  limit: number
  /** รถที่อยู่บนหัวชาร์จตอนนี้ (เริ่มก่อนอยู่ก่อน) */
  cars: EvCharge[]
  used: number
  /** หัวเต็ม — เริ่มคันใหม่ / ชาร์จต่อไม่ได้ */
  full: boolean
}

/** การใช้หัวชาร์จของยาร์ด จากรอบชาร์จของยาร์ดนั้น (ผู้เรียกกรองยาร์ดมาแล้ว) */
export function chargerUse(list: Iterable<EvCharge>, limit: number): ChargerUse {
  const cars: EvCharge[] = []
  for (const c of list) if (onCharger(c)) cars.push(c)
  cars.sort((a, b) => a.beforeAt - b.beforeAt)
  return { limit, cars, used: cars.length, full: cars.length >= limit }
}

/** ข้อความเมื่อหัวเต็ม */
export const chargersFullText = (u: Pick<ChargerUse, 'used' | 'limit'>) =>
  `หัวชาร์จเต็ม ${u.used}/${u.limit} หัว — ชาร์จคันต่อไปไม่ได้ กรุณาบันทึกหลังชาร์จคันก่อนหน้า`
