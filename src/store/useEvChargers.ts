/**
 * จำนวนหัวชาร์จของแต่ละยาร์ด — ดู lib/evChargers.ts
 *
 * แหล่งจริงคือ app_config (ทุกเครื่องเห็นตรงกัน) · สำเนาในเครื่อง (localStorage) ใช้ตอนออฟไลน์ /
 * ก่อนคลาวด์ตอบ — เครื่องที่ยังไม่เคยโหลดได้ใช้ค่าเริ่มต้น
 */
import { create } from 'zustand'
import * as db from '../lib/db'
import { onSync, sendSync } from '../lib/syncBus'
import { EV_CHARGERS_CACHE_KEY, EV_CHARGERS_CONFIG_ID, chargerKey, parseChargers, type EvChargerMap } from '../lib/evChargers'

function readCache(): EvChargerMap {
  try {
    const v = JSON.parse(localStorage.getItem(EV_CHARGERS_CACHE_KEY) || '{}')
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as EvChargerMap) : {}
  } catch { return {} }
}
function writeCache(m: EvChargerMap): void {
  try { localStorage.setItem(EV_CHARGERS_CACHE_KEY, JSON.stringify(m)) } catch { /* private mode */ }
}

interface EvChargersState {
  map: EvChargerMap
  /** ดึงค่าล่าสุดจากคลาวด์ (ไม่ตอบ = ใช้ค่าที่มีอยู่) · `maxAgeMs` = ข้ามถ้าเพิ่งดึงสำเร็จภายในเวลานี้
   *  (ค่านี้แทบไม่เปลี่ยน — ไม่ต้องถามทุกรอบของการดึงงานชาร์จ) */
  load: (maxAgeMs?: number) => Promise<void>
  /** แอดมินตั้งจำนวนหัวของยาร์ด — throw เมื่ออ่าน/บันทึกคลาวด์ไม่ได้ (ค่าในเครื่องไม่เปลี่ยน) */
  save: (site: string | null, n: number) => Promise<void>
}

const isMap = (v: unknown): v is EvChargerMap => !!v && typeof v === 'object' && !Array.isArray(v)
let loadedAt = 0

export const useEvChargers = create<EvChargersState>()((set, get) => ({
  map: readCache(),

  load: async (maxAgeMs = 0) => {
    if (maxAgeMs > 0 && loadedAt && Date.now() - loadedAt < maxAgeMs) return
    const v = await db.fetchAppConfig<EvChargerMap>(EV_CHARGERS_CONFIG_ID).catch(() => null)
    if (!isMap(v)) return
    loadedAt = Date.now()
    set({ map: v })
    writeCache(v)
  },

  save: async (site, n) => {
    if (parseChargers(n) == null) throw new Error('bad charger count')
    // the row holds every yard — it is rebuilt from the cloud's own copy, so another yard's number set a
    // moment ago stays. A read that merely FAILED is not "no row yet": saving then would write this
    // device's (possibly empty) copy over every other yard's number.
    const cur = await db.readAppConfig<EvChargerMap>(EV_CHARGERS_CONFIG_ID)
    if (!cur.ok) throw new Error('could not read the current charger counts')
    const next = { ...(isMap(cur.value) ? cur.value : {}), [chargerKey(site)]: n }
    await db.saveAppConfig(EV_CHARGERS_CONFIG_ID, next)
    loadedAt = Date.now()
    set({ map: next })
    writeCache(next)
    sendSync('ev', { chargers: true })
  },
}))

// แอดมินเปลี่ยนจำนวนหัว → ดึงค่าใหม่ (สัญญาณ 'ev' ของงานชาร์จทั่วไปไม่เกี่ยว ไม่ต้องดึง)
onSync('ev', (p) => { if (p?.chargers) void useEvChargers.getState().load() })

if (import.meta.env.DEV && typeof window !== 'undefined') (window as any).__evChargers = useEvChargers
