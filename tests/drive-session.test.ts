import { describe, expect, it } from 'vitest'
import { DRIVE_RESUME_MAX_MS, driveInProgress, loadDriveSession, saveDriveSession, type DriveSession } from '../src/lib/driveSession'

const mem = () => {
  const m = new Map<string, string>()
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v) }, removeItem: (k: string) => { m.delete(k) } }
}
const T0 = 1_800_000_000_000
const drive = (over: Partial<DriveSession> = {}): DriveSession => ({
  vin: 'LC0CE4CB9T4330080', user: 'somchai', site: 'nyb2', at: T0,
  free: { from: 'A39', at: T0, wasGateIn: false }, ...over,
})

describe('drive session (ปิดจอระหว่างขับ แล้วเปิดกลับมาต้องอยู่หน้าขับเดิม)', () => {
  it('ขับอยู่ → เปิดแอปใหม่ได้การขับเดิมคืน (คันเดิม ต้นทางเดิม)', () => {
    const st = mem()
    saveDriveSession(drive(), st)
    const back = loadDriveSession(T0 + 5 * 60_000, 'somchai', 'nyb2', st)
    expect(back?.vin).toBe('LC0CE4CB9T4330080')
    expect(back?.free?.from).toBe('A39')
    expect(driveInProgress(T0 + 5 * 60_000, st)).toBe(true)
  })
  it('หน้าฟอร์มใส่ตำแหน่ง และงานส่งเข้าสถานี ก็กลับมาที่เดิม', () => {
    const st = mem()
    saveDriveSession(drive({ parkAsk: true }), st)
    expect(loadDriveSession(T0 + 1000, 'somchai', 'nyb2', st)?.parkAsk).toBe(true)
    saveDriveSession(drive({ free: null, proc: { kind: 'to-station', queueId: 'q1', queueName: 'PDI 04/12', fromLabel: 'A1.1', destLabel: 'PDI 04/12', dest: null, prevStatus: 'In Yard' } }), st)
    expect(loadDriveSession(T0 + 1000, 'somchai', 'nyb2', st)?.proc?.queueId).toBe('q1')
  })
  it('จอดเสร็จ / ยกเลิก → ลบ ไม่กลับมาหน้าขับอีก', () => {
    const st = mem()
    saveDriveSession(drive(), st)
    saveDriveSession(null, st)
    expect(loadDriveSession(T0 + 1000, 'somchai', 'nyb2', st)).toBeNull()
    expect(driveInProgress(T0 + 1000, st)).toBe(false)
  })
  it('คนอื่นล็อกอิน หรือเปลี่ยนยาร์ด → ไม่เอาการขับของคนเดิมมา', () => {
    const st = mem()
    saveDriveSession(drive(), st)
    expect(loadDriveSession(T0 + 1000, 'somsak', 'nyb2', st)).toBeNull()
    expect(loadDriveSession(T0 + 1000, 'somchai', 'rayong', st)).toBeNull()
  })
  it('ค้างเกิน 4 ชม. (ข้ามกะ) หรือเวลาเครื่องย้อน → ไม่กลับมา', () => {
    const st = mem()
    saveDriveSession(drive(), st)
    expect(loadDriveSession(T0 + DRIVE_RESUME_MAX_MS + 1, 'somchai', 'nyb2', st)).toBeNull()
    expect(loadDriveSession(T0 - 1000, 'somchai', 'nyb2', st)).toBeNull()
    expect(driveInProgress(T0 + DRIVE_RESUME_MAX_MS + 1, st)).toBe(false)
  })
  it('ข้อมูลในเครื่องเสีย / เก็บไม่ได้ → ไม่พัง', () => {
    const st = mem()
    st.setItem('sjwd-drive-session', '{not json')
    expect(loadDriveSession(T0, 'somchai', 'nyb2', st)).toBeNull()
    expect(driveInProgress(T0, st)).toBe(false)
    const full = { getItem: () => null, setItem: () => { throw new Error('QuotaExceededError') }, removeItem: () => {} }
    expect(() => saveDriveSession(drive(), full)).not.toThrow()
  })
})
