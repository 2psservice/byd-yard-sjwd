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
  /** ดึงค่าล่าสุดจากคลาวด์ (ไม่ตอบ = ใช้ค่าที่มีอยู่) */
  load: () => Promise<void>
  /** แอดมินตั้งจำนวนหัวของยาร์ด — throw เมื่อบันทึกขึ้นคลาวด์ไม่ได้ (ค่าในเครื่องไม่เปลี่ยน) */
  save: (site: string | null, n: number) => Promise<void>
}

export const useEvChargers = create<EvChargersState>()((set, get) => ({
  map: readCache(),

  load: async () => {
    const v = await db.fetchAppConfig<EvChargerMap>(EV_CHARGERS_CONFIG_ID).catch(() => null)
    if (!v || typeof v !== 'object' || Array.isArray(v)) return
    set({ map: v })
    writeCache(v)
  },

  save: async (site, n) => {
    if (parseChargers(n) == null) throw new Error('bad charger count')
    // the row holds every yard — start from the cloud's copy so another yard's number set a moment ago stays
    const cloud = await db.fetchAppConfig<EvChargerMap>(EV_CHARGERS_CONFIG_ID).catch(() => null)
    const base = cloud && typeof cloud === 'object' && !Array.isArray(cloud) ? cloud : get().map
    const next = { ...base, [chargerKey(site)]: n }
    await db.saveAppConfig(EV_CHARGERS_CONFIG_ID, next)
    set({ map: next })
    writeCache(next)
    sendSync('ev')
  },
}))

// เครื่องอื่นบันทึกงานชาร์จ / แอดมินเปลี่ยนจำนวนหัว → ดึงค่าใหม่
onSync('ev', () => { void useEvChargers.getState().load() })

if (import.meta.env.DEV && typeof window !== 'undefined') (window as any).__evChargers = useEvChargers
