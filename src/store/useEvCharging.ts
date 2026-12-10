/**
 * รอบชาร์จแบต EV — ดู lib/evCharging.ts
 *
 * แหล่งจริงคือตาราง ev_charges ในคลาวด์ (ทุกเครื่องเห็นตรงกัน) · รอบที่บันทึกขึ้น
 * คลาวด์ไม่สำเร็จ (ยังไม่ได้รัน supabase-ev-charging.sql / เน็ตหลุด) เก็บไว้ในเครื่อง
 * แล้วส่งใหม่ตอนโหลดครั้งถัดไป — พนักงานไม่ต้องถ่ายรูปซ้ำ
 */
import { create } from 'zustand'
import * as db from '../lib/db'
import { onSync, sendSync } from '../lib/syncBus'
import { isCharging, type EvCharge } from '../lib/evCharging'

const PENDING_KEY = 'sjwd-ev-pending'

function readPending(): Record<string, EvCharge> {
  try { return JSON.parse(localStorage.getItem(PENDING_KEY) || '{}') as Record<string, EvCharge> } catch { return {} }
}
function writePending(p: Record<string, EvCharge>): void {
  try {
    if (Object.keys(p).length) localStorage.setItem(PENDING_KEY, JSON.stringify(p))
    else localStorage.removeItem(PENDING_KEY)
  } catch { /* quota / private mode — the in-memory copy still retries this session */ }
}

interface EvState {
  charges: Record<string, EvCharge>
  /** รอบที่ยังไม่ขึ้นคลาวด์ */
  pending: Record<string, EvCharge>
  loaded: boolean
  /** ตาราง ev_charges ยังไม่มี / เขียนไม่ได้ */
  cloudMissing: boolean
  /** ตารางยังไม่มีคอลัมน์ pauses — รอบที่มีการหยุดพักขึ้นคลาวด์ได้ทุกช่องยกเว้นช่วงพัก (เก็บไว้ในเครื่องรอส่ง) */
  pausesMissing: boolean
  /** ดึงรอบของยาร์ดนี้ที่เริ่มตั้งแต่ sinceMs (+ รอบที่ยังชาร์จอยู่) — ใหม่กว่าชนะ */
  load: (siteId: string | null, sinceMs: number) => Promise<void>
  /** บันทึกรอบ (เริ่ม / หยุดพัก / ชาร์จต่อ / จบ) — true = ขึ้นคลาวด์แล้ว */
  save: (c: EvCharge) => Promise<boolean>
}

let lastQuery: { siteId: string | null; sinceMs: number } | null = null

export const useEvCharging = create<EvState>()((set, get) => ({
  charges: {},
  pending: readPending(),
  loaded: false,
  cloudMissing: false,
  pausesMissing: false,

  load: async (siteId, sinceMs) => {
    // a wider earlier query stays in force — the admin page asks for a month, the station for two days
    if (!lastQuery || lastQuery.siteId !== siteId || sinceMs < lastQuery.sinceMs) lastQuery = { siteId, sinceMs }
    const pending = get().pending
    const charges = { ...get().charges }
    for (const c of Object.values(pending)) charges[c.id] = c
    set({ charges })
    const q = lastQuery
    const t0 = Date.now()
    const cloud = await db.fetchEvCharges(q.siteId, q.sinceMs)
    if (!cloud) { set({ loaded: true, cloudMissing: db.isConfigured() }); return }
    const byId = new Map(cloud.map((c) => [c.id, c]))

    // The answer holds the rounds since `sinceMs` and EVERY round still open. So a round this device still
    // shows as charging, or still has queued, that is NOT in the answer has been finished (or removed) on
    // another device — a round started before `sinceMs` then simply stops being sent. Ask for those by id:
    // without it an old round finished elsewhere stayed "charging" here until the app was reloaded, held a
    // charger in the count (lib/evChargers), and invited staff to record its finish a second time.
    const inScope = (c: EvCharge) => !q.siteId || c.site === q.siteId
    const gone = new Set<string>()
    {
      const local = get().charges, queued = get().pending
      const ask = new Set<string>()
      for (const c of Object.values(local)) if (isCharging(c) && inScope(c) && !byId.has(c.id) && (c.updatedAt ?? 0) < t0) ask.add(c.id)
      for (const c of Object.values(queued)) if (inScope(c) && !byId.has(c.id) && (c.updatedAt ?? 0) < t0) ask.add(c.id)
      if (ask.size) {
        const found = await db.fetchEvChargesByIds([...ask])
        if (found) {
          for (const c of found) byId.set(c.id, c)
          for (const id of ask) if (!byId.has(id)) gone.add(id) // the cloud has no such round any more
        }
      }
    }

    // A queued edit the cloud has since outranked (the round was finished on another phone / by the
    // charger's QR after this device's edit failed to upload) is dropped, not sent again: re-uploading it
    // wrote the old unfinished copy over the finish — photo, % and time lost, the car back on a charger.
    // The one edit never dropped is a FINISH recorded here while the cloud's copy is still open: a later
    // pause / resume / time edit from a device that had not heard of the finish must not erase the
    // after-charge photo and % — the finish stays queued, stamped above that copy so it wins everywhere.
    const waiting = { ...get().pending }
    let dropped = false
    for (const c of Object.values(waiting)) {
      const up = byId.get(c.id)
      if (!up || (up.updatedAt ?? 0) <= (c.updatedAt ?? 0)) continue
      if (c.afterAt && !up.afterAt) {
        // an admin's correction of the start time made meanwhile is kept when it still fits the finish
        const beforeAt = up.beforeAt && up.beforeAt < c.afterAt ? up.beforeAt : c.beforeAt
        waiting[c.id] = { ...c, beforeAt, updatedAt: (up.updatedAt ?? 0) + 1 }
      } else delete waiting[c.id]
      dropped = true
    }
    if (dropped) { set({ pending: waiting }); writePending(waiting) }

    const merged = { ...get().charges }
    for (const c of Object.values(waiting)) merged[c.id] = c // incl. a finish re-stamped just above
    for (const c of byId.values()) {
      // an edit still waiting on this device outranks the cloud copy of the same moment — the cloud may
      // hold that very round minus its pauses (column not added yet)
      const mine = waiting[c.id]
      if (mine && (mine.updatedAt ?? 0) >= (c.updatedAt ?? 0)) continue
      const cur = merged[c.id]
      if (!cur || (cur.updatedAt ?? 0) <= (c.updatedAt ?? 0)) merged[c.id] = c
    }
    // removed in the cloud, and nothing of it waits here to go up (a round just started here and not yet
    // uploaded is still queued, so it is never taken for a removed one)
    for (const id of gone) if (!waiting[id] && merged[id] && isCharging(merged[id])) delete merged[id]
    // rows came back without the pauses column → say so on every device, not only the one that paused
    set({ charges: merged, loaded: true, cloudMissing: false, ...(cloud.length ? { pausesMissing: !db.evPausesReady() } : {}) })
    for (const c of Object.values(get().pending)) void get().save(c)
  },

  save: async (c) => {
    const pending = { ...get().pending, [c.id]: c }
    set({ charges: { ...get().charges, [c.id]: c }, pending })
    writePending(pending)
    const res = await db.upsertEvCharge(c)
    if (res === 'fail') { set({ cloudMissing: true }); return false }
    if (res === 'no-pauses') {
      // everything but the pauses is up: other devices see the round, and this device keeps it queued so
      // the pauses go up by themselves once the column exists
      set({ cloudMissing: false, pausesMissing: true })
      sendSync('ev')
      return true
    }
    const rest = { ...get().pending }
    // a newer local edit of the same round may have arrived while this one was in flight
    if (rest[c.id] && rest[c.id].updatedAt <= c.updatedAt) delete rest[c.id]
    set({ pending: rest, cloudMissing: false, pausesMissing: c.pauses?.length ? false : get().pausesMissing })
    writePending(rest)
    sendSync('ev')
    return true
  },
}))

// เครื่องอื่นบันทึกรอบชาร์จ → ดึงใหม่ด้วยเงื่อนไขเดิม
onSync('ev', () => {
  if (lastQuery) useEvCharging.getState().load(lastQuery.siteId, lastQuery.sinceMs).catch((e) => console.error('[ev] sync pull', e))
})

if (import.meta.env.DEV && typeof window !== 'undefined') (window as any).__ev = useEvCharging
