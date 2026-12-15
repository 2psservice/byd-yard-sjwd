import type { QueueItem } from '../store/useOps'

/**
 * ส่งคิวขึ้นคลาวด์แบบ "ส่งเฉพาะที่เครื่องนี้เปลี่ยน" (3-way merge) แทนการเขียนทับทั้งก้อน
 *
 * 15 ธ.ค. NYB2: แผนส่งรถ 33 คัน → Update Sequence เพิ่ม 4 คันเป็น 37 → มือถืออีกเครื่องเปิดแอป ตัวกระทบยอด
 * ตรา "ออกแล้ว" ให้ 6 คัน แล้วส่งคิวทั้งก้อนจากสำเนาในเครื่อง (33 คัน) ทับคลาวด์ — 4 คันใหม่หายไป 2 รอบ
 *
 *  base  = คิวตามที่เครื่องนี้เห็นบนคลาวด์ครั้งล่าสุด (ดึงมา / ส่งสำเร็จ / สำเนาในเครื่องตอนเปิดแอป)
 *  local = คิวในเครื่องหลังแก้
 *  cloud = คิวบนคลาวด์ตอนนี้ (อ่านก่อนส่ง)
 *
 *  - รถที่เครื่องนี้เอาออก (มีใน base ไม่มีใน local) → ออก
 *  - รถที่เครื่องอื่นเอาออก (มีใน base ไม่มีใน cloud) → ไม่ใส่กลับ
 *  - รถที่เครื่องอื่นเพิ่ม (มีใน cloud ไม่มีใน base) → เก็บไว้ ต่อท้าย
 *  - ช่องของรายการ: ใช้ค่าของเครื่องนี้เฉพาะช่องที่เครื่องนี้แก้ (ต่างจาก base) ที่เหลือใช้ของคลาวด์
 * ไม่มี base (ไม่ควรเกิด) → ไม่ลบอะไรของคลาวด์: รายการของเครื่องนี้ + รถที่มีเฉพาะบนคลาวด์
 */
export function mergeQueueItems(base: QueueItem[] | undefined, local: QueueItem[], cloud: QueueItem[]): QueueItem[] {
  const cloudBy = new Map(cloud.map((i) => [i.vin, i]))
  const localVins = new Set(local.map((i) => i.vin))
  if (!base) {
    return [...local.map((l) => { const c = cloudBy.get(l.vin); return c ? { ...c, ...l } : l }), ...cloud.filter((c) => !localVins.has(c.vin))]
  }
  const baseBy = new Map(base.map((i) => [i.vin, i]))
  const out: QueueItem[] = []
  for (const l of local) {
    const c = cloudBy.get(l.vin), b = baseBy.get(l.vin)
    if (!c) { if (!b) out.push(l); continue } // new here → add · gone from the cloud since → stays gone
    out.push(b ? mergeItem(b, l, c) : { ...c, ...l })
  }
  for (const c of cloud) if (!localVins.has(c.vin) && !baseBy.has(c.vin)) out.push(c) // added elsewhere
  return out
}

function mergeItem(b: QueueItem, l: QueueItem, c: QueueItem): QueueItem {
  const out: Record<string, unknown> = { ...c }
  const lb = l as unknown as Record<string, unknown>, bb = b as unknown as Record<string, unknown>
  for (const k of new Set([...Object.keys(lb), ...Object.keys(bb)])) {
    if (same(lb[k], bb[k])) continue
    if (lb[k] === undefined) delete out[k]
    else out[k] = lb[k]
  }
  return out as unknown as QueueItem
}

const same = (a: unknown, b: unknown) => a === b || (typeof a === 'object' && typeof b === 'object' && JSON.stringify(a) === JSON.stringify(b))

/** สองรายการคิวเท่ากันไหม (ใช้ตัดสินว่าต้องอัปเดตจอหลังรวมหรือไม่) */
export const sameItems = (a: QueueItem[], b: QueueItem[]) => a.length === b.length && JSON.stringify(a) === JSON.stringify(b)
