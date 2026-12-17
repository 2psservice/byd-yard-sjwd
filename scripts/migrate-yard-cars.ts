/**
 * แยกยาร์ดขั้นที่ 3 — ย้าย tracking_rows + visits → yard_cars (ดู src/lib/yardCars.ts)
 *
 *   npx esbuild scripts/migrate-yard-cars.ts --bundle --platform=node --format=esm --target=node20 --outfile=.yard-cars/run.mjs
 *   SUPABASE_URL=… SUPABASE_ANON_KEY=… node .yard-cars/run.mjs [--out <dir>] [--remap <จาก>=<ไป>]…
 *
 * ปกติ "อ่านอย่างเดียว" (dry run): ดึงข้อมูลจริง คำนวณระเบียนด้วยกติกาเดียวกับแอป แล้วเขียนผลลงไฟล์ใน <dir>
 *   summary.json      ยอดรวม + ยอดต่อยาร์ด (In Yard / Pre Gate-in / ออกแล้ว) + จำนวนที่หายาร์ดไม่เจอ
 *   unassigned.txt    VIN ที่หายาร์ดไม่เจอ (ไม่พิมพ์ลง log)
 * --write (คืน cutover เท่านั้น · docs/cutover-step3.md): เติมตารางพัก yard_cars_load (ล้างของเก่าก่อน) + yard_cars_load_run
 *   ต้องตั้ง SUPABASE_SERVICE_ROLE_KEY เอง (แอดมินพิมพ์ในเครื่องตัวเอง — ห้ามใส่ใน .env / repo) · ไม่แตะ yard_cars
 *   ปฏิเสธถ้าแผนมี duplicateKeys / multiArrived
 * อ่านทั้งตาราง (~70k แถว รวมประวัติ) — รันนอกเวลางาน
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Site } from '../src/types'
import type { TrackRow } from '../src/lib/excelTracking'
import type { Visit } from '../src/lib/visits'
import { planYardCars, tallyBySite } from '../src/lib/yardCars'

const BASE = (process.env.SUPABASE_URL ?? '').replace(/\/+$/, '')
const WRITE = process.argv.includes('--write')
const KEY = (WRITE ? process.env.SUPABASE_SERVICE_ROLE_KEY : process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY) ?? ''
const argOut = process.argv.indexOf('--out')
const OUT = argOut > 0 ? process.argv[argOut + 1] : 'yard-cars-dryrun'
const REMAP: Record<string, string> = {}
process.argv.forEach((a, i) => {
  if (a !== '--remap') return
  const [from, to] = (process.argv[i + 1] ?? '').split('=')
  if (!from || !to) { console.error('--remap ต้องเป็น <siteId เดิม>=<siteId ใหม่>'); process.exit(2) }
  REMAP[from] = to
})
if (!BASE || !KEY) { console.error(WRITE ? 'SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY ไม่ได้ตั้งค่า' : 'SUPABASE_URL / SUPABASE_ANON_KEY ไม่ได้ตั้งค่า'); process.exit(2) }
const HEADERS = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'x-sjwd-device': 'migrate-yard-cars' }
const PAGE = 1000
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function get<T>(path: string): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      const r = await fetch(`${BASE}/rest/v1/${path}`, { headers: HEADERS })
      if (r.ok) return (await r.json()) as T
      const body = await r.text()
      if (r.status < 500 || attempt >= 4) throw new Error(`HTTP ${r.status}: ${body.slice(0, 200)}`)
    } catch (e) {
      if (attempt >= 4) throw e
    }
    await sleep(1000 * 2 ** attempt)
  }
}

/** keyset ตามคอลัมน์ key (ไม่ซ้ำ) */
async function allBy<T extends Record<string, unknown>>(table: string, select: string, key: string, filter = ''): Promise<T[]> {
  const out: T[] = []
  let after = ''
  for (;;) {
    const page = await get<T[]>(`${table}?select=${select}${filter ? `&${filter}` : ''}${after ? `&${key}=gt.${encodeURIComponent(after)}` : ''}&order=${key}.asc&limit=${PAGE}`)
    out.push(...page)
    process.stdout.write(`\r${table}: ${out.length}`)
    if (page.length < PAGE) { process.stdout.write('\n'); return out }
    after = String(page[page.length - 1][key])
  }
}

/** เขียน (เฉพาะ --write) — ลองซ้ำเมื่อเครือข่าย/5xx · 4xx = หยุดทันที */
async function send(method: 'POST' | 'DELETE', path: string, body?: unknown, prefer = 'return=minimal'): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      const r = await fetch(`${BASE}/rest/v1/${path}`, {
        method, headers: { ...HEADERS, 'Content-Type': 'application/json', Prefer: prefer },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      if (r.ok) return
      const text = await r.text()
      if (r.status < 500 || attempt >= 4) throw new Error(`${method} ${path.split('?')[0]} HTTP ${r.status}: ${text.slice(0, 300)}`)
    } catch (e) {
      if (attempt >= 4 || /HTTP 4\d\d/.test(String(e))) throw e
    }
    await sleep(1000 * 2 ** attempt)
  }
}

type DbTrack = { vin: string; cells: Record<string, string> | null; updated_at: string | null; site: string | null; history: TrackRow['history'] | null; deleted_at: string | null }
type DbVisit = { id: string; vin: string; round: number; site_id: string | null; cells: Record<string, string> | null; history: Visit['history'] | null; closed_at: string | null; gate_out_at: string | null; updated_at: string | null }
const ms = (s: string | null) => (s ? new Date(s).getTime() : 0)

async function main() {
  const readAt = new Date().toISOString() // ก่อนอ่าน tracking_rows — SQL cutover ใช้ตรวจว่าแผนยังสด
  const t0 = Date.now()
  const sites = (await get<{ id: string; name: string; code: string | null }[]>('sites?select=id,name,code'))
    .map((s) => ({ id: s.id, name: s.name, code: s.code ?? undefined, custom: true, createdAt: 0 }) as Site)
  const live = (await allBy<DbTrack>('tracking_rows', 'vin,cells,updated_at,site,history,deleted_at', 'vin', 'deleted_at=is.null'))
    .map((r): TrackRow => ({ vin: r.vin, cells: r.cells ?? {}, site: r.site ?? undefined, history: r.history ?? undefined, updatedAt: ms(r.updated_at) || undefined }))
  const visits = (await allBy<DbVisit>('visits', '*', 'id'))
    .map((r): Visit => ({ id: r.id, vin: r.vin, round: Number(r.round) || 1, site: r.site_id ?? undefined, cells: r.cells ?? {}, history: r.history ?? [], closedAt: ms(r.closed_at), gateOutAt: ms(r.gate_out_at), updatedAt: ms(r.updated_at) }))

  const { records, report } = planYardCars(live, visits, sites, { remap: REMAP })
  const bySite = tallyBySite(records)
  const names = Object.fromEntries(sites.map((s) => [s.id, s.name]))
  const summary = {
    at: new Date().toISOString(),
    records: records.length,
    ...report,
    unassigned: report.unassigned.length,
    duplicateKeys: report.duplicateKeys.length,
    multiArrived: report.multiArrived.length,
    bySite: Object.fromEntries(Object.entries(bySite).map(([id, t]) => [`${names[id] ?? id} (${id})`, t])),
    openPerDevice: Object.fromEntries(Object.entries(bySite).map(([id, t]) => [names[id] ?? id, t.inYard + t.preGateIn])),
  }
  mkdirSync(OUT, { recursive: true })
  writeFileSync(join(OUT, 'summary.json'), JSON.stringify(summary, null, 2))
  writeFileSync(join(OUT, 'unassigned.txt'), report.unassigned.join('\n'))
  writeFileSync(join(OUT, 'problems.json'), JSON.stringify({ duplicateKeys: report.duplicateKeys, multiArrived: report.multiArrived }, null, 2))
  console.log(`records ${records.length} · open ${report.open} · unassigned ${report.unassigned.length} · duplicate ${report.duplicateKeys.length} · multiArrived ${report.multiArrived.length}`)
  console.log(`ผลอยู่ที่ ${OUT}/summary.json · อ่าน+คำนวณ ${Math.round((Date.now() - t0) / 1000)} วิ`)
  if (!WRITE) return

  if (report.duplicateKeys.length || report.multiArrived.length) {
    console.error('ไม่เขียน: แผนมี duplicateKeys / multiArrived (ดู problems.json) — แก้ข้อมูลก่อน')
    process.exit(3)
  }
  const t1 = Date.now()
  await send('DELETE', 'yard_cars_load_run?id=gte.0')
  await send('DELETE', 'yard_cars_load?seq=gte.0')
  const BATCH = 500
  for (let i = 0; i < records.length; i += BATCH) {
    const chunk = records.slice(i, i + BATCH).map((r) => ({
      src: r.src, src_key: r.src_key, site_id: r.site_id, vin: r.vin, seq: r.seq,
      cells: r.cells, history: r.history ?? [], car_status: r.car_status,
      arrived_at: r.arrived_at, departed_at: r.departed_at, updated_at: r.updated_at,
    }))
    await send('POST', 'yard_cars_load', chunk)
    process.stdout.write(`\ryard_cars_load: ${Math.min(i + BATCH, records.length)}/${records.length}`)
  }
  process.stdout.write('\n')
  await send('POST', 'yard_cars_load_run', [{
    id: 1, read_at: readAt, records: records.length,
    report: { ...summary, bySite: undefined, remap: REMAP, unassignedVins: report.unassigned },
  }])
  console.log(`เขียน yard_cars_load ครบ ${records.length} ระเบียน · ${Math.round((Date.now() - t1) / 1000)} วิ — ต่อด้วย supabase-yard-cars-cutover.sql`)
}

main().catch((e) => { console.error(e); process.exit(1) })
