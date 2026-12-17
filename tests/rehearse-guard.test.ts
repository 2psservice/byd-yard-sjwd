import { describe, expect, it } from 'vitest'
import { rehearsalBlocks } from '../src/lib/rehearse'

const U = 'https://x.supabase.co/rest/v1/'
describe('ซ้อม yard_cars: อ่านได้ทุกอย่าง เขียนได้แค่ yard_cars', () => {
  it('อ่านไม่ถูกกัน', () => {
    expect(rehearsalBlocks(U + 'ops_queues?select=*', 'GET')).toBe(false)
    expect(rehearsalBlocks(U + 'yard_units?select=vin', undefined)).toBe(false)
  })
  it('เขียน yard_cars / yard_cars_put / login ได้', () => {
    expect(rehearsalBlocks(U + 'yard_cars?site_id=eq.A', 'PATCH')).toBe(false)
    expect(rehearsalBlocks(U + 'rpc/yard_cars_put', 'POST')).toBe(false)
    expect(rehearsalBlocks(U + 'rpc/sjwd_login', 'POST')).toBe(false)
  })
  it('ตารางที่ใช้ร่วมกับหน้างานถูกกัน', () => {
    for (const t of ['yard_units', 'ops_queues', 'damages', 'station_checks', 'tracking_rows', 'visits', 'app_heartbeats', 'yard_cars_load', 'rpc/sjwd_admin_save_user'])
      expect(rehearsalBlocks(U + t, 'POST')).toBe(true)
    expect(rehearsalBlocks(U + 'yard_units?vin=eq.X', 'DELETE')).toBe(true)
    expect(rehearsalBlocks('https://x.supabase.co/storage/v1/object/p/a.jpg', 'POST')).toBe(true)
  })
})
