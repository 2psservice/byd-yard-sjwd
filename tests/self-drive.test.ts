import { describe, expect, it } from 'vitest'
import { arriveCells, awaitingArrival, departCells, kmOk, selfDriveOf, socOk, SD } from '../src/lib/selfDrive'
import { selfDriveReady, blankSelfDrive } from '../src/components/SelfDrivePanel'
import { buildWorkRows } from '../src/lib/carHistory'
import { defaultColumns } from '../src/lib/trackingColumns'

/** Self drive (09/12): ขับเองจาก Rayong 1 / Factory → Rayong 2 · บันทึกตอนออกและตอนถึง */
const OUT = Date.UTC(2026, 11, 9, 1, 10), IN = Date.UTC(2026, 11, 9, 2, 5)

describe('selfDrive', () => {
  it('ออกจากยาร์ดต้นทาง → รอรับ · ถึงปลายทาง → วิ่งกี่ km แบตใช้กี่ %', () => {
    // on the road = waiting at the destination's gate, moved there by this drive's own transfer (same time)
    let cells: Record<string, string> = { Vin: 'V', Mileage: '9', 'Car Status': 'Pre Gate-in', 'Location yard': 'RAYONG #2(72Rai)', 'Self Drive Open': String(OUT) }
    Object.assign(cells, departCells({ from: 'Rayong 1', to: 'RAYONG #2(72Rai)', driver: 'สมชาย', km: '12', soc: '80', photo: 'https://p/out.jpg', at: OUT }))
    expect(awaitingArrival(cells)).toBe(true)
    expect(cells.Mileage).toBe('12')
    Object.assign(cells, arriveCells({ km: '31', soc: '74', photo: 'https://p/in.jpg', at: IN }))
    const d = selfDriveOf(cells)!
    expect(awaitingArrival(cells)).toBe(false)
    expect(d).toMatchObject({ from: 'Rayong 1', to: 'RAYONG #2(72Rai)', driver: 'สมชาย', outKm: 12, inKm: 31, driven: 19, socUsed: 6, outPhoto: 'https://p/out.jpg', inPhoto: 'https://p/in.jpg' })
    expect(cells.Mileage).toBe('31')
    expect(cells['% SOC']).toBe('74')
  })

  it('จาก Factory (ไม่มีแอป): ปลายทางบันทึกเองตอนถึง · ไม่มีค่าตอนออก', () => {
    const cells: Record<string, string> = { Vin: 'V' }
    Object.assign(cells, arriveCells({ km: '28', soc: '90', photo: 'https://p/in.jpg', at: IN, start: { from: 'BYD Factory', driver: 'คนขับ A', to: 'RAYONG #2(72Rai)' } }))
    const d = selfDriveOf(cells)!
    expect(d).toMatchObject({ from: 'BYD Factory', driver: 'คนขับ A', inKm: 28 })
    expect(d.driven).toBeUndefined()
    expect(awaitingArrival(cells)).toBe(false)
  })

  it('ขับรอบใหม่ล้างค่าตอนถึงของรอบก่อน · รูปที่ยังไม่อัปโหลด (data:) ไม่ลงช่อง', () => {
    const cells: Record<string, string> = { [SD.flag]: 'Y', [SD.inAt]: String(IN), [SD.inKm]: '31', 'Car Status': 'Pre Gate-in', 'Location yard': 'B', 'Self Drive Open': String(OUT) }
    Object.assign(cells, departCells({ from: 'A', to: 'B', driver: 'x', km: '40', soc: '', photo: 'data:image/jpeg;base64,xx', at: OUT }))
    expect(awaitingArrival(cells)).toBe(true)
    expect(cells[SD.outPhoto]).toBe('') // blank, not the phone's data: photo (that is written on its own, after)
    expect(cells['% SOC']).toBeUndefined()
  })

  it('ฟอร์มครบ: ต้องมีรูป + เลขไมล์ · ออก/มาเองต้องมีชื่อคนขับ · มาเองต้องมีต้นทาง', () => {
    const f = { ...blankSelfDrive('admin'), photo: 'https://p/x.jpg', km: '12' }
    expect(selfDriveReady(f, 'out')).toBe(true)
    expect(selfDriveReady({ ...f, driver: ' ' }, 'out')).toBe(false)
    expect(selfDriveReady({ ...f, driver: '' }, 'in')).toBe(true)
    expect(selfDriveReady({ ...f, from: '' }, 'start')).toBe(false)
    expect(selfDriveReady({ ...f, photo: '' }, 'in')).toBe(false)
    expect(kmOk('12.5')).toBe(true); expect(kmOk('')).toBe(false)
    expect(socOk('')).toBe(true); expect(socOk('101')).toBe(false)
  })

  it('แท็บ Work: แถว Self drive ใต้ Gate In เฉพาะรถที่เคยขับเอง', () => {
    const cols = defaultColumns()
    const cells: Record<string, string> = { Vin: 'V', ...departCells({ from: 'Rayong 1', to: 'RAYONG #2(72Rai)', driver: 'สมชาย', km: '12', soc: '80', photo: '', at: OUT }), ...arriveCells({ km: '31', soc: '74', photo: '', at: IN }) }
    const { rows } = buildWorkRows({ vin: 'V', cells, history: [], updatedAt: 1 } as any, undefined, cols)
    expect(rows[1]).toMatchObject({ code: 'SDV', done: true, user: 'สมชาย', note: 'Rayong 1 → RAYONG #2(72Rai) · วิ่ง 19 km' })
    const plain = buildWorkRows({ vin: 'W', cells: { Vin: 'W' }, history: [], updatedAt: 1 } as any, undefined, cols)
    expect(plain.rows.some((w) => w.code === 'SDV')).toBe(false)
  })

  it('tyre pressures at each end are kept apart (the car cells only hold the latest)', () => {
    const tire = { 'Tire Pressure FL': '36', 'Tire Pressure FR': '36', 'Tire Pressure RL': '35', 'Tire Pressure RR': '30' }
    const cells: Record<string, string> = {}
    Object.assign(cells, departCells({ from: 'A', to: 'B', driver: 'x', km: '12', soc: '80', photo: '', at: OUT, tire }))
    Object.assign(cells, arriveCells({ km: '31', soc: '74', photo: '', at: IN, tire: { ...tire, 'Tire Pressure RR': '33' } }))
    const d = selfDriveOf(cells)!
    expect(d.outTire).toBe('36 / 36 / 35 / 30')
    expect(d.inTire).toBe('36 / 36 / 35 / 33')
    expect(cells['Tire Pressure RR']).toBe('33')
  })

  it('three drives: each one stays, newest first — the cells only hold the latest', async () => {
    const { logCurrentDrive, allSelfDrives } = await import('../src/lib/selfDrive')
    let cells: Record<string, string> = { Vin: 'V' }
    const drive = (from: string, to: string, out: number, kmOut: string, kmIn: string, photo: string) => {
      Object.assign(cells, departCells({ from, to, driver: 'x', km: kmOut, soc: '80', photo: 'https://p/o.jpg', at: out }))
      Object.assign(cells, arriveCells({ km: kmIn, soc: '70', photo, at: out + 3_600_000 }))
      cells = { ...cells, ...logCurrentDrive(cells) }
    }
    drive('Rayong 1', 'RAYONG #2', OUT, '12', '60', 'https://p/1.jpg')
    drive('RAYONG #2', 'Rayong 1', OUT + 86_400_000, '60', '108', 'data:image/jpeg;base64,xx')
    drive('Rayong 1', 'RAYONG #2', OUT + 2 * 86_400_000, '108', '157', 'https://p/3.jpg')
    const all = allSelfDrives(cells)
    expect(all.map((d) => d.driven)).toEqual([49, 48, 48])
    expect(all[0].from).toBe('Rayong 1')
    expect(all[1].inPhoto).toBeUndefined() // a phone-only photo is not copied into the list
    // logging the same arrival twice does not add it twice
    expect(allSelfDrives({ ...cells, ...logCurrentDrive(cells) }).length).toBe(3)
  })

  it('"awaiting arrival" belongs to the waiting round the drive opened: a cancelled drive or a later round is not one', () => {
    const base: Record<string, string> = { Vin: 'V', 'Car Status': 'Pre Gate-in', 'Location yard': 'RAYONG #2', 'Self Drive Open': String(OUT) }
    Object.assign(base, departCells({ from: 'Rayong 1', to: 'RAYONG #2', driver: 'x', km: '12', soc: '80', photo: '', at: OUT }))
    expect(awaitingArrival(base)).toBe(true)
    // received some other way (old app version, admin, file): In Yard, no arrival recorded
    expect(awaitingArrival({ ...base, 'Car Status': 'In Yard' })).toBe(false)
    // the admin moved the car back to the origin (still waiting at a gate there): not this drive's destination
    expect(awaitingArrival({ ...base, 'Location yard': 'Rayong 1' })).toBe(false)
    // a later round: the round-scoped mark was closed away with the round the drive opened
    const { ['Self Drive Open']: _gone, ...laterRound } = base
    expect(awaitingArrival(laterRound)).toBe(false)
    // …and a mark left by an OLDER drive does not open this one
    expect(awaitingArrival({ ...base, 'Self Drive Open': String(OUT - 86_400_000) })).toBe(false)
  })
})
