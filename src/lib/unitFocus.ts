/**
 * One car, fresh from the cloud, adopted into the store — damages included.
 *
 * Every screen that focuses a single VIN (ตรวจสอบข้อมูลรถ, Walk Around Check,
 * PDI, admin Unit detail) used to read whatever copy this device happened to
 * hold. Two ways that copy lies:
 *
 *  - it is STALE: the defect was recorded on another device after this
 *    device's last site pull, so the local copy simply predates it;
 *  - it is FROZEN: gate-out marks the unit DEPARTED, and every site-wide pull
 *    filters DEPARTED out — so from that moment no pull ever refreshes the
 *    car again, and whatever this device held (often damage-less) is what
 *    every screen shows forever.
 *
 * Either way the defect sits safely in the database while the screen says
 * there is none — หน้างานลง Defect แล้ว แต่เปิดดูไม่เจอ. The per-VIN fetch has
 * no status or site filter and costs one row, so a focused car can always
 * afford the truth.
 */
import { fetchUnitsByVins, isConfigured } from './db'
import { useYard, attachPendingDamages, keepLocalPhotos } from '../store/useYard'

const inFlight = new Map<string, Promise<boolean>>()

/** Fetch this VIN's unit (with damages) and adopt it over the local copy.
 *  Local-only pending defects are re-attached, never lost. Resolves false when
 *  the cloud has no such unit (caller may retry). A call made while the same
 *  VIN is already being fetched shares that fetch and its answer. */
export function refreshUnitFocus(vin: string): Promise<boolean> {
  if (!isConfigured() || !vin) return Promise.resolve(false)
  const running = inFlight.get(vin)
  if (running) return running
  const run = (async () => {
    try {
      const [u] = await fetchUnitsByVins([vin])
      if (!u) return false
      // สำเนาจากคลาวด์มาแบบไม่มีรูป (ดึงเป็นก้อน) — รูปที่โหลดไว้แล้วต้องตามไป และ
      // หน้าจอที่โฟกัสคันนี้ให้ดึงรูปของมันต่อ (ครั้งเดียวต่อคัน)
      useYard.setState((s) => ({ units: { ...s.units, [u.vin]: attachPendingDamages(s.pendingDamages, keepLocalPhotos(s.units[u.vin], u)) } }))
      if (u.damages.length) useYard.getState().loadPhotosFor(u.vin).catch(() => {})
      return true
    } catch (e) {
      console.error('[db] refreshUnitFocus', vin, e)
      return false
    } finally {
      inFlight.delete(vin)
    }
  })()
  inFlight.set(vin, run)
  return run
}
