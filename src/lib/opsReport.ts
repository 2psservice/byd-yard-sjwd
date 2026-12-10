/**
 * Operation report (รายงานส่งทุกเบรค) — the 14-menu report the admin used to
 * key into Excel by hand. Every menu derives LIVE from what the field records:
 * gate scans, queue checks (PDI / FINAL / PM / Wash), defects. The Excel
 * export mirrors the office's Report_operation workbook sheet-for-sheet.
 */
import type { TrackRow } from './excelTracking'
import type { Unit } from '../types'
import { isSequenceQueue, queueTypeOf, type WorkQueue, type QueueItem } from '../store/useOps'
import { PM_KEYS } from './trackingColumns'

// A "Control Stock Sheet" tick is a stock count, not a body defect — the rule
// lives with the checklist definition so every screen filters the same way.
export { isAccessoryCheckEntry } from './finalCheckList'
import { isAccessoryCheckEntry } from './finalCheckList'

export type MenuKind = 'stock' | 'list' | 'defect' | 'time' | 'selfdrive'
export interface ReportMenu { id: string; label: string; kind: MenuKind }

export const REPORT_MENUS: ReportMenu[] = [
  { id: 'stock',    label: 'Daily report stock', kind: 'stock' },
  { id: 'gatein',   label: 'Gate-IN',            kind: 'list' },
  { id: 'gateout',  label: 'Gate-OUT',           kind: 'list' },
  { id: 'pdiout',   label: 'PDI-OUT',            kind: 'list' },
  { id: 'washsale', label: 'Wash for Sales',     kind: 'list' },
  { id: 'hold',     label: 'Hold',               kind: 'list' },
  { id: 'pdi',      label: 'PDI',                kind: 'list' },
  { id: 'fc',       label: 'Final Check NYB',    kind: 'list' },
  { id: 'fcdefect', label: 'FC (Defect)',        kind: 'defect' },
  { id: 'fctime',   label: 'เช็คเวลา FC',          kind: 'time' },
  { id: 'washpm',   label: 'Wash for PM',        kind: 'list' },
  { id: 'pm',       label: 'PM',                 kind: 'list' },
  { id: 'pmdefect', label: 'PM (Defect)',        kind: 'defect' },
  { id: 'pmtime',   label: 'เช็คเวลา PM',          kind: 'time' },
  { id: 'selfdrive', label: 'Self drive',        kind: 'selfdrive' },
]

export interface ListRow {
  no: number; vin: string; modelName: string; model: string; color: string
  date: string; lot: string; remark: string
  /** 'P1'…'P5' — the shift period the station recorded the car in, by the same clock and the same
   *  break schedule the P1–P5 table counts with, so a car's row and the table always agree.
   *  '' when there is no recorded time (a sheet date alone) — the table leaves those out of the periods too. */
  period: string
  /** ผู้บันทึก — who recorded the car at the station (the station user). A car the system closed from a
   *  date an imported file put on the sheet, with no station record, reads FILE_CLOSED_BY instead. */
  by: string
}
/** ผู้บันทึก of a car closed from a date in an imported file, never scanned at the station. */
export const FILE_CLOSED_BY = 'จากไฟล์ · ไม่ได้สแกน'
export interface DefectRowOut {
  no: number; vin: string; position: string; defect: string; date: string
  status: string; lot: string; remark: string
  // The office's defect sheet carries more than the 8 columns the Excel export
  // mirrors — the PDI board shows the full set. Every one of these is already
  // recorded by the field (the Defect picker) or the tracking sheet; nothing
  // here is a new thing anyone has to type twice.
  model: string          // "DOLPHIN"
  from: string           // tracking 'From' — where the car came in from
  stockStatus: string    // tracking 'Stock of Status'
  categoryNG: string     // NG / HEAVY NG
  categoryRepair: string // Re paint / Re Dent / Part …
  incharge: string       // SJWD / BYD
  repairDate: string     // when it was actually repaired ('' while open)
}
export interface TimeMatrix {
  title: string
  plan: number
  models: { name: string; total: number; p: number[]; okTotal: number; okP: number[] }[]
  ok: number[]; okTotal: number
  ng: number[]; ngTotal: number
  total: number
  /** OK count per model, summed from the 1st of the month through this day —
   *  the "GRAND TOTAL" column the PDI shift-print shows beside the day's own
   *  numbers, so a model with nothing done today can still read its month's
   *  running tally instead of a bare 0. */
  mtdOkByModel: Map<string, number>
}

export const TIME_PERIODS = ['08:30 - 10:00', '10:10 - 12:00', '13:00 - 15:00', '15:10 - 17:30', '18:00 - 20:00']
const MODEL_ROWS = ['ATTO 1', 'ATTO 2', 'ATTO 3', 'D9', 'DOLPHIN', 'M6', 'SEAL', 'SEAL 5', 'SEALION 5', 'SEALION 6', 'SEALION 7']

const PDI_KEYS = ['PDI', ...Array.from({ length: 8 }, (_, i) => `RE PDI  Date #${i + 1}`)]

/** "2026-08-12" for a timestamp, device-local. */
export const dayKeyOfTs = (ts: number) => {
  const d = new Date(ts)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const fmtDay = (k: string) => k.split('-').reverse().join('/')

/** Parse a station date cell ("29/07/2026", "2026-07-29", "29-Jul-26", epoch ms). */
function parseDayCell(s?: string): number | undefined {
  const t = (s ?? '').trim()
  if (!t) return undefined
  if (/^\d{12,}$/.test(t)) return parseInt(t, 10) // epoch ms cell (Gate In Time)
  let m = t.match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2,4})/)
  if (m) { const y = +m[3] < 100 ? 2000 + +m[3] : +m[3]; return new Date(y, +m[2] - 1, +m[1]).getTime() }
  m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/)
  if (m) return new Date(+m[1], +m[2] - 1, +m[3]).getTime()
  m = t.match(/^(\d{1,2})[-\s]([A-Za-z]{3})[A-Za-z]*[-\s](\d{2,4})$/)
  if (m) {
    const mo = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'].indexOf(m[2].toLowerCase())
    if (mo >= 0) { const y = +m[3] < 100 ? 2000 + +m[3] : +m[3]; return new Date(y, mo, +m[1]).getTime() }
  }
  return undefined
}
const cellOnDay = (s: string | undefined, day: string) => {
  const ts = parseDayCell(s)
  return ts !== undefined && dayKeyOfTs(ts) === day
}

/** P1..P5 bucket for a timestamp (index 0..4) by the yard's break schedule. */
export function periodOf(ts: number): number {
  const d = new Date(ts)
  const min = d.getHours() * 60 + d.getMinutes()
  if (min <= 10 * 60 + 5) return 0   // …–10:05 → P1
  if (min < 13 * 60) return 1        // …–12:59 → P2 (work after 12:00 but before 13:00 still counts in P2)
  if (min <= 15 * 60 + 5) return 2   // 13:00–15:05 → P3
  if (min <= 17 * 60 + 45) return 3  // …–17:45 → P4
  return 4                           // 17:46 onward → P5, including anything after 20:00
}

/** Row tint per period on the station lists: P1 light yellow · P2 light green · P3 orange · P4 purple ·
 *  P5 light blue, each in a light and a deeper shade so neighbouring rows alternate. `screen` is a
 *  translucent tint that reads in both themes; `excel` a solid fill. */
export const PERIOD_TINTS: { screen: [string, string]; excel: [string, string] }[] = [
  { screen: ['rgba(250, 204, 21, 0.14)', 'rgba(250, 204, 21, 0.30)'], excel: ['FFFEF9C3', 'FFFEF08A'] },
  { screen: ['rgba(34, 197, 94, 0.12)', 'rgba(34, 197, 94, 0.26)'], excel: ['FFDCFCE7', 'FFBBF7D0'] },
  { screen: ['rgba(249, 115, 22, 0.16)', 'rgba(249, 115, 22, 0.32)'], excel: ['FFFED7AA', 'FFFDBA74'] },
  { screen: ['rgba(168, 85, 247, 0.13)', 'rgba(168, 85, 247, 0.28)'], excel: ['FFF3E8FF', 'FFE9D5FF'] },
  { screen: ['rgba(56, 189, 248, 0.14)', 'rgba(56, 189, 248, 0.30)'], excel: ['FFE0F2FE', 'FFBAE6FD'] },
]
/** The tint of a list row's 'P1'…'P5' label, undefined without one. */
export const periodTint = (period: string) => PERIOD_TINTS[Number(period.slice(1)) - 1]
/** Light (0) or deeper (1) shade for each row: alternates down the list and starts light again
 *  wherever the period changes, so every P block reads as its own striped band. */
export function periodShades(periods: string[]): (0 | 1)[] {
  let run = 0
  return periods.map((p, i) => { run = i > 0 && p === periods[i - 1] ? run + 1 : 0; return (run % 2) as 0 | 1 })
}

export interface ReportCtx {
  rows: TrackRow[]           // site-scoped tracking rows
  units: Unit[]              // site-scoped units (damages live here)
  queues: WorkQueue[]        // site-scoped work queues
  day: string                // 'YYYY-MM-DD'
  /** A DATE RANGE, oldest first, when the office is looking at more than one
   *  day ("ช่วงวันที่"). Absent = just `day`. Every rule below stays a
   *  single-day rule; the range is applied by running each day and merging
   *  (see buildListRange / buildDefectsRange / buildTimeMatrixRange), so a
   *  range can never quietly count a day differently from the day view. */
  days?: string[]
  siteLabel: string
}

/** The days this report covers — the range when there is one, else the day. */
export const reportDays = (ctx: ReportCtx): string[] =>
  ctx.days && ctx.days.length ? ctx.days : [ctx.day]

/** Every day from `a` to `b` inclusive, oldest first (either order in). */
export function daysInRange(a: string, b: string): string[] {
  const lo = a <= b ? a : b, hi = a <= b ? b : a
  const out: string[] = []
  const d = new Date(`${lo}T00:00:00`)
  const end = new Date(`${hi}T00:00:00`)
  if (isNaN(d.getTime()) || isNaN(end.getTime())) return [b]
  // a year's worth is already far more than the office ever prints
  for (let i = 0; d <= end && i < 400; i++, d.setDate(d.getDate() + 1)) {
    out.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`)
  }
  return out
}

function rowMap(ctx: ReportCtx) { return new Map(ctx.rows.map((r) => [r.vin, r])) }

/** The "(M-D-N)" gate-in batch a car arrived in — the report's LOT column. */
function lotMap(ctx: ReportCtx): Map<string, string> {
  const m = new Map<string, string>()
  for (const q of ctx.queues) {
    if (!(q.name ?? '').trim().startsWith('(')) continue
    for (const i of q.items) if (!m.has(i.vin)) m.set(i.vin, q.name.trim())
  }
  return m
}

function toListRow(no: number, vin: string, ctx: ReportCtx, lots: Map<string, string>, opts?: { date?: string; lot?: string; remark?: string; period?: string; by?: string }): ListRow {
  const c = rowMap(ctx).get(vin)?.cells ?? {}
  return {
    no, vin,
    modelName: c['Model name'] || c['Model'] || '',
    model: c['Model'] || c['Model name'] || '',
    color: c['Color'] || '',
    date: opts?.date ?? fmtDay(ctx.day),
    lot: opts?.lot ?? (c['LOT'] || lots.get(vin) || ''),
    remark: opts?.remark ?? '',
    period: opts?.period ?? '',
    by: opts?.by ?? '',
  }
}

/** 'P1'…'P5' for a recorded time, '' without one. */
export const periodLabel = (ts?: number) => (ts === undefined ? '' : `P${periodOf(ts) + 1}`)

const itemTs = (i: QueueItem) => i.checkedAt ?? i.doneAt
const itemOnDay = (i: QueueItem, day: string) => { const t = itemTs(i); return t != null && dayKeyOfTs(t) === day }

/** Type-scoped station queues (never sequences / pre-gate-in batches). */
function typeQueues(ctx: ReportCtx, type: 'PDI' | 'FINAL' | 'PM' | 'WASH'): WorkQueue[] {
  return ctx.queues.filter((q) =>
    !isSequenceQueue(q) && !(q.name ?? '').trim().startsWith('(') && queueTypeOf(q) === type)
}

/** Checked/done items of a queue type on the day, deduped by vin (latest wins).
 *  Each item carries the NAME of the queue it was recorded under — that name is
 *  what the yard calls the batch ("repdi 22 คัน") and what the reports label
 *  the work with.
 *
 *  `gatedOut` items are skipped outright: that flag means a car LEFT the yard
 *  while this station's queue item still sat unchecked, and the gate-out
 *  reconciler auto-closed it as housekeeping (see useOps.ts) — nobody actually
 *  inspected the car, there is just no more work left to do on it. That
 *  closure stamps `doneAt` with today's timestamp same as a real check would,
 *  so without this guard a car that left the yard weeks ago could silently
 *  inflate today's PM/PDI/FINAL CHECK count the moment any device noticed the
 *  departure — exactly what happened when a single stale PM queue item closed
 *  out and the office saw one more "checked today" car than anyone actually
 *  checked. */
function checkedItems(ctx: ReportCtx, type: 'PDI' | 'FINAL' | 'PM' | 'WASH', nameFilter?: (n: string) => boolean) {
  const out = new Map<string, QueueItem & { queueName: string }>()
  for (const q of typeQueues(ctx, type)) {
    if (nameFilter && !nameFilter(q.name ?? '')) continue
    for (const i of q.items) {
      if (i.gatedOut) continue
      if (!itemOnDay(i, ctx.day)) continue
      const prev = out.get(i.vin)
      if (!prev || (itemTs(i) ?? 0) > (itemTs(prev) ?? 0)) out.set(i.vin, { ...i, queueName: (q.name ?? '').trim() })
    }
  }
  return [...out.values()].sort((a, b) => (itemTs(a) ?? 0) - (itemTs(b) ?? 0))
}

const fmtTime = (ts?: number) => ts ? `${fmtDay(dayKeyOfTs(ts))} ${new Date(ts).toTimeString().slice(0, 5)}` : ''

/**
 * Every car a station recorded on the day — the ONE list the PDI table and the
 * PDI shift matrix both count from, so the two can never disagree again (the
 * table read 103 while the matrix read 39).
 *
 * `clock` is the time the FIELD actually recorded, and only that: recordCheck
 * stamps `checkedAt` when an operator saves OK/NG at the station. `doneAt` is
 * not a clock — the reconciler back-fills it from a date cell on the sheet, at
 * local midnight, which printed as a real-looking "00:00" and dropped every
 * such car into P1. A car known only from a sheet date has no time, and says so.
 */
interface StationDone { vin: string; clock?: number; by?: string; result?: 'OK' | 'NG'; lot?: string }

/** The sheet column(s) each station's save stamps its date into (history `field` = the column label). */
const STAMP_FIELD: Record<'PDI' | 'FINAL' | 'PM', RegExp> = {
  PDI: /pdi/i,                    // PDI · RE PDI #1…#8
  PM: /^PM\s*#?\d+$/i,            // PM1 … PM15
  FINAL: /^final check date$/i,
}

/**
 * When — and by whom — the station itself recorded this car on the day: the row's own audit line.
 *
 * A car scanned at a station with NO queue item behind it on that device does
 * not go through recordCheck, so there is no `checkedAt` to read; the save stamps
 * the date ladder on the sheet instead, and the list printed a bare date while
 * the car beside it (which happened to be in a lot) showed a time. Worse, the
 * queue reconciler on another device then closes that car's queue item from the
 * sheet date — still with no time — so the shift matrix counted it in the total
 * but in no period (PM 26/10: 35 done, P4 showed 8). The stamp's own audit entry
 * carries the moment it was written, and `src: 'scan'` marks it as a FIELD write —
 * an import writes no history at all and an office cell edit carries no `src`, so
 * neither can be mistaken for the yard recording the work. A scan on a car whose
 * sheet already held the day's date (an imported file wrote it first) logs a line
 * too, with no cell change (stampStationDate), so that work keeps its time as well.
 * The latest such line of the day wins.
 */
function scanStamp(r: TrackRow | undefined, day: string, type: 'PDI' | 'FINAL' | 'PM'): { at: number; by: string } | undefined {
  let hit: { at: number; by: string } | undefined
  for (const h of r?.history ?? []) {
    if (h.src !== 'scan' || !STAMP_FIELD[type].test((h.field ?? '').trim())) continue
    if (!cellOnDay(h.to, day)) continue
    if (!hit || h.at > hit.at) hit = { at: h.at, by: h.by }
  }
  return hit
}

/** The sheet date cells each station's save writes on the day (a cheap pre-check before reading history). */
const STAMP_KEYS: Record<'PDI' | 'FINAL' | 'PM', readonly string[]> = { PDI: PDI_KEYS, PM: PM_KEYS, FINAL: ['Final check date'] }

/** Who closed a queue item that has no station record: the office user who ticked it, or the file whose
 *  date the reconciler closed it from (it signs those 'ไฟล์ Co-Inspection'). */
const closedBy = (i: QueueItem) => (i.doneBy === 'ไฟล์ Co-Inspection' ? FILE_CLOSED_BY : i.doneBy ?? '')

function stationDone(ctx: ReportCtx, type: 'PDI' | 'FINAL' | 'PM'): StationDone[] {
  const out = new Map<string, StationDone>()
  const rows = rowMap(ctx)
  // a queue item closed from the sheet date has no checkedAt — the station's own stamp still knows the time
  for (const i of checkedItems(ctx, type)) {
    const s = i.checkedAt ? undefined : scanStamp(rows.get(i.vin), ctx.day, type)
    // a person who ticked it done in the queue (not the file sign-off) is the record: their tick's time
    const ticked = !i.checkedAt && !s && i.doneBy && i.doneBy !== 'ไฟล์ Co-Inspection' ? i.doneAt : undefined
    // PDI / PM / FINAL count only what someone recorded, always with a time and a name (admin: PM 07/11,
    // PDI and Final 09/11): an item closed from an imported file's date, or with no record of who did it
    // at all, is not the day's work
    if (!i.checkedAt && !s && ticked === undefined) continue
    out.set(i.vin, {
      vin: i.vin, clock: i.checkedAt ?? s?.at ?? ticked,
      by: i.checkedAt ? i.checkedBy || i.doneBy || '' : s?.by ?? closedBy(i),
      result: i.result, lot: i.queueName,
    })
  }
  // …plus every car the SHEET says was done today that no queue item covers
  // (scanned straight at the station, or its queue archived / closed on an earlier day).
  // Only a date the STATION wrote today (a scan line) counts, so a date an imported file carries is never
  // counted as the yard's work.
  const lotOf = (vin: string) => {
    let best: { at: number; name: string } | undefined
    for (const q of typeQueues(ctx, type)) if (q.items.some((i) => i.vin === vin) && (!best || q.createdAt > best.at)) best = { at: q.createdAt, name: (q.name ?? '').trim() }
    return best?.name
  }
  for (const r of ctx.rows) {
    if (out.has(r.vin) || !STAMP_KEYS[type].some((k) => cellOnDay(r.cells[k], ctx.day))) continue
    const s = scanStamp(r, ctx.day, type)
    if (!s) continue
    out.set(r.vin, { vin: r.vin, clock: s?.at, by: s?.by, lot: lotOf(r.vin) })
  }
  // newest work on top; a car with no recorded time (a file date alone) goes last
  const untimed = (d: StationDone) => (d.clock === undefined ? 1 : 0)
  return [...out.values()].sort((a, b) => untimed(a) - untimed(b) || (b.clock ?? 0) - (a.clock ?? 0))
}

// ── list builders ───────────────────────────────────────────────────────────

export function buildList(ctx: ReportCtx, id: string): ListRow[] {
  const lots = lotMap(ctx)
  const out: ListRow[] = []
  const push = (vin: string, opts?: { date?: string; lot?: string; remark?: string; period?: string; by?: string }) =>
    out.push(toListRow(out.length + 1, vin, ctx, lots, opts))

  if (id === 'gatein') {
    for (const r of ctx.rows) {
      const ts = parseDayCell(r.cells['Gate In Time'])
      if (ts !== undefined && dayKeyOfTs(ts) === ctx.day) { push(r.vin, { date: fmtTime(ts), remark: r.cells['Gate In Inspector'] || '' }); continue }
      if (ts === undefined && cellOnDay(r.cells['Gate In (Rayong yard)'], ctx.day)) push(r.vin)
    }
  } else if (id === 'gateout') {
    for (const r of ctx.rows) {
      const ts = parseDayCell(r.cells['Gate Out Time'])
      if (ts !== undefined && dayKeyOfTs(ts) === ctx.day) { push(r.vin, { date: fmtTime(ts) }); continue }
      if (ts === undefined && cellOnDay(r.cells['Gate Out time stamp'], ctx.day)) push(r.vin)
    }
  } else if (id === 'pdiout') {
    // passed PDI on the day AND already assigned a delivery group → released
    for (const r of ctx.rows) {
      if (!PDI_KEYS.some((k) => cellOnDay(r.cells[k], ctx.day))) continue
      const g = (r.cells['Grouping  Number'] || '').trim()
      if (g) push(r.vin, { lot: g })
    }
  } else if (id === 'washsale') {
    // driver's delivery flow: scan #1 moves the car into Wash for sale
    const seen = new Set<string>()
    for (const q of ctx.queues) {
      if (!isSequenceQueue(q)) continue
      for (const i of q.items) if (i.atWashAt && dayKeyOfTs(i.atWashAt) === ctx.day && !seen.has(i.vin)) {
        seen.add(i.vin); push(i.vin, { date: fmtTime(i.atWashAt) })
      }
    }
    for (const i of checkedItems(ctx, 'WASH', (n) => !/pm/i.test(n)))
      if (!seen.has(i.vin)) { seen.add(i.vin); push(i.vin, { date: fmtTime(itemTs(i)) }) }
  } else if (id === 'hold') {
    for (const r of ctx.rows) {
      const s = `${r.cells['Final Status'] ?? ''} ${r.cells['Status'] ?? ''} ${r.cells['Car Status'] ?? ''}`.toLowerCase()
      if (s.includes('hold')) push(r.vin, { date: '', lot: (r.cells['Grouping  Number'] || '').trim() || undefined })
    }
  } else if (id === 'pdi' || id === 'fc' || id === 'pm') {
    const type = id === 'pdi' ? 'PDI' : id === 'fc' ? 'FINAL' : 'PM'
    // date + time when the field recorded one; date alone when it did not —
    // never a fabricated 00:00
    // LOT M-D-lot = the WORK QUEUE this car was recorded under ("repdi 22 คัน"),
    // which is how the yard names a batch. It used to print the sheet's own LOT
    // cell (26A217) — a shipping lot from the import file that says nothing
    // about the day's PDI work. A car with no queue behind it has no batch to
    // name, so it stays blank rather than borrowing an unrelated number.
    for (const d of stationDone(ctx, type))
      push(d.vin, {
        date: d.clock ? fmtTime(d.clock) : fmtDay(ctx.day),
        period: periodLabel(d.clock),
        by: d.by ?? '',
        remark: d.result === 'NG' ? 'NG' : '',
        ...(id === 'pdi' || id === 'pm' ? { lot: d.lot ?? '' } : {}),
      })
  } else if (id === 'washpm') {
    for (const i of checkedItems(ctx, 'WASH', (n) => /pm/i.test(n)))
      push(i.vin, { date: fmtTime(itemTs(i)) })
  }
  // the station lists run newest first and count from the oldest up: the top row carries the total
  if (isStationList(id)) return out.map((r, i) => ({ ...r, no: out.length - i }))
  return out
}

/** The PDI / PM / Final lists: newest work on top, numbered down to 1 at the bottom. */
const isStationList = (id: string) => id === 'pdi' || id === 'pm' || id === 'fc'

// ── defect builders — defects the stations recorded on the day, scoped to the
//    cars that went through that station's queues (FC vs PM) ─────────────────

export function buildDefects(ctx: ReportCtx, id: 'fcdefect' | 'pmdefect' | 'pdidefect'): DefectRowOut[] {
  const type = id === 'fcdefect' ? 'FINAL' : id === 'pdidefect' ? 'PDI' : 'PM'
  const stationVins = new Set<string>()
  for (const q of typeQueues(ctx, type)) for (const i of q.items) stationVins.add(i.vin)
  const lots = lotMap(ctx)
  const rows = rowMap(ctx)
  const out: DefectRowOut[] = []
  for (const u of ctx.units) {
    if (!stationVins.has(u.vin)) continue
    for (const d of u.damages) {
      if (dayKeyOfTs(d.at) !== ctx.day) continue
      if (isAccessoryCheckEntry(d)) continue // stock count, not a defect — see above
      const c = rows.get(u.vin)?.cells ?? {}
      out.push({
        no: out.length + 1, vin: u.vin,
        position: d.areaTh || d.area || '',
        defect: d.itemTh || d.item || d.type || '',
        date: fmtDay(ctx.day),
        status: d.statusRepair || 'Waiting Repair',
        lot: c['LOT'] || lots.get(u.vin) || '',
        remark: d.note || d.remark || '',
        model: u.modelName || c['Model name'] || c['Model'] || '',
        from: c['From'] || '',
        stockStatus: c['Stock of Status'] || '',
        categoryNG: String(d.categoryNG ?? ''),
        categoryRepair: d.categoryRepair ?? '',
        incharge: d.incharge ?? '',
        repairDate: d.repairDate ? fmtDay(dayKeyOfTs(d.repairDate)) : '',
      })
    }
  }
  return out
}

// ── เช็คเวลา matrix — realtime counts per break period ──────────────────────

/** Which of the fixed MODEL_ROWS a sheet's free-text model name belongs to —
 *  shared by the day matrix and the month-to-date tally so a car can never
 *  land on a different row in one than the other. Spacing in the sheet is not
 *  consistent ("ATTO3" vs "ATTO 3"); longest match wins so "SEAL 5" lands on
 *  SEAL 5, not SEAL. */
function resolveModelKey(cells: Record<string, string>): string {
  const label = (cells['Model'] || cells['Model name'] || '').toUpperCase().replace(/^BYD\s*/, '').replace(/^DENZA\s*/, '').trim()
  const flat = label.replace(/\s+/g, '')
  const squash = (m: string) => m.replace(/\s+/g, '')
  return MODEL_ROWS.filter((m) => flat.startsWith(squash(m))).sort((a, b) => b.length - a.length)[0]
    ?? MODEL_ROWS.filter((m) => flat.includes(squash(m))).sort((a, b) => b.length - a.length)[0]
    ?? (label || '—')
}

/** OK count per model, summed from the 1st of `ctx.day`'s month through
 *  `ctx.day` itself (inclusive) — a model with nothing checked today still
 *  shows how much it has actually gone through this month. */
function monthToDateOkByModel(ctx: ReportCtx, type: 'PDI' | 'FINAL' | 'PM'): Map<string, number> {
  const [y, m, d] = ctx.day.split('-').map(Number)
  const totals = new Map<string, number>()
  for (let day = 1; day <= d; day++) {
    const dayKey = `${y}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`
    const dayCtx = { ...ctx, day: dayKey }
    const rows = rowMap(dayCtx)
    for (const i of stationDone(dayCtx, type)) {
      if (i.result === 'NG') continue
      const key = resolveModelKey(rows.get(i.vin)?.cells ?? {})
      totals.set(key, (totals.get(key) ?? 0) + 1)
    }
  }
  return totals
}

export function buildTimeMatrix(ctx: ReportCtx, id: 'fctime' | 'pmtime' | 'pditime'): TimeMatrix {
  const type = id === 'fctime' ? 'FINAL' : id === 'pditime' ? 'PDI' : 'PM'
  const title = id === 'fctime' ? `Final check (FC) ${ctx.siteLabel}`
    : id === 'pditime' ? `PDI ${ctx.siteLabel}`
    : `Preventive Maintenance (PM) ${ctx.siteLabel}`
  const rows = rowMap(ctx)
  // Plan = every car in the day's queues of this type (checked or not); when a
  // queue spans days, count queues created that day, else any queue with a
  // check recorded that day
  const qs = typeQueues(ctx, type)
  let planQs = qs.filter((q) => dayKeyOfTs(q.createdAt || 0) === ctx.day)
  if (!planQs.length) planQs = qs.filter((q) => q.items.some((i) => itemOnDay(i, ctx.day)))
  const plan = planQs.reduce((a, q) => a + q.items.length, 0)

  const byModel = new Map<string, { total: number; p: number[]; okTotal: number; okP: number[] }>()
  for (const m of MODEL_ROWS) byModel.set(m, { total: 0, p: [0, 0, 0, 0, 0], okTotal: 0, okP: [0, 0, 0, 0, 0] })
  const ok = [0, 0, 0, 0, 0]; const ng = [0, 0, 0, 0, 0]
  let okTotal = 0, ngTotal = 0, total = 0
  for (const i of stationDone(ctx, type)) {
    // a car with no recorded time is still work that was done — it counts in
    // Volume and Total, it just has no shift to sit in
    const p = i.clock !== undefined ? periodOf(i.clock) : null
    const c = rows.get(i.vin)?.cells ?? {}
    const key = resolveModelKey(c)
    if (!byModel.has(key)) byModel.set(key, { total: 0, p: [0, 0, 0, 0, 0], okTotal: 0, okP: [0, 0, 0, 0, 0] })
    const slot = byModel.get(key)!
    slot.total++; total++
    if (p !== null) slot.p[p]++
    if (i.result === 'NG') { ngTotal++; if (p !== null) ng[p]++ } else {
      okTotal++; slot.okTotal++
      if (p !== null) { ok[p]++; slot.okP[p]++ }
    }
  }
  return {
    title, plan,
    models: [...byModel.entries()].map(([name, v]) => ({ name, ...v })),
    ok, okTotal, ng, ngTotal, total,
    mtdOkByModel: monthToDateOkByModel(ctx, type),
  }
}

// ── Excel export — mirrors the office's Report_operation workbook ───────────

// ── date range — one day's rules, run over every day and merged ─────────────
// The office asked to look at a stretch of days at once ("ช่วงวันที่"). Rather
// than teach every rule about ranges — and risk a range counting a day
// differently from the day view — each day is built exactly as it is built on
// its own, then the results are put end to end. One day in, and these behave
// identically to the single-day builders.

export function buildListRange(ctx: ReportCtx, id: string): ListRow[] {
  const days = reportDays(ctx)
  if (days.length === 1) return buildList({ ...ctx, day: days[0] }, id)
  const out: ListRow[] = []
  // the station lists put the newest work on top, so across days the newest day comes first too
  const station = isStationList(id)
  for (const day of station ? [...days].reverse() : days) out.push(...buildList({ ...ctx, day }, id))
  return out.map((r, i) => ({ ...r, no: station ? out.length - i : i + 1 }))
}

export function buildDefectsRange(ctx: ReportCtx, id: 'fcdefect' | 'pmdefect' | 'pdidefect'): DefectRowOut[] {
  const days = reportDays(ctx)
  if (days.length === 1) return buildDefects({ ...ctx, day: days[0] }, id)
  const out: DefectRowOut[] = []
  for (const day of days) out.push(...buildDefects({ ...ctx, day }, id))
  return out.map((r, i) => ({ ...r, no: i + 1 }))
}

export function buildTimeMatrixRange(ctx: ReportCtx, id: 'fctime' | 'pmtime' | 'pditime'): TimeMatrix {
  const days = reportDays(ctx)
  if (days.length === 1) return buildTimeMatrix({ ...ctx, day: days[0] }, id)
  const parts = days.map((day) => buildTimeMatrix({ ...ctx, day }, id))
  const sum5 = (pick: (m: TimeMatrix) => number[]) =>
    parts.reduce((acc, m) => acc.map((n, i) => n + (pick(m)[i] ?? 0)), [0, 0, 0, 0, 0])
  // one row per model across the whole range, in first-seen order
  const models = new Map<string, { name: string; total: number; p: number[]; okTotal: number; okP: number[] }>()
  for (const m of parts) for (const mr of m.models) {
    const cur = models.get(mr.name)
    if (!cur) models.set(mr.name, { name: mr.name, total: mr.total, p: [...mr.p], okTotal: mr.okTotal, okP: [...mr.okP] })
    else {
      cur.total += mr.total; cur.p = cur.p.map((n, i) => n + (mr.p[i] ?? 0))
      cur.okTotal += mr.okTotal; cur.okP = cur.okP.map((n, i) => n + (mr.okP[i] ?? 0))
    }
  }
  return {
    title: parts[0].title,
    plan: parts.reduce((n, m) => n + m.plan, 0),
    models: [...models.values()],
    ok: sum5((m) => m.ok), okTotal: parts.reduce((n, m) => n + m.okTotal, 0),
    ng: sum5((m) => m.ng), ngTotal: parts.reduce((n, m) => n + m.ngTotal, 0),
    total: parts.reduce((n, m) => n + m.total, 0),
    // "as of" the range's last day — mtdOkByModel is already a running total,
    // summing it across days in the range would count the same work twice
    mtdOkByModel: parts[parts.length - 1].mtdOkByModel,
  }
}

const LIST_SHEETS: { id: string; sheet: string }[] = [
  { id: 'gatein', sheet: 'Gate-IN' }, { id: 'gateout', sheet: 'Gate-OUT' },
  { id: 'pdiout', sheet: 'PDI-OUT' }, { id: 'washsale', sheet: 'Wash for Sales' },
  { id: 'hold', sheet: 'Hold' }, { id: 'pdi', sheet: 'PDI' },
  { id: 'fc', sheet: 'Final Check' }, { id: 'washpm', sheet: 'Wash for PM' },
  { id: 'pm', sheet: 'PM' },
]

/** Save a finished workbook to the user's machine. */
export async function downloadWorkbook(wb: any, filename: string) {
  const buf = await wb.xlsx.writeBuffer()
  const blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

/** The sheet writers, shared by every Excel export so one workbook cannot end
 *  up styled differently from another (borders, Tahoma 10, grey headers). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function sheetWriters(wb: any) {
  const border = { top: { style: 'thin' }, left: { style: 'thin' }, bottom: { style: 'thin' }, right: { style: 'thin' } }
  const fill = (argb: string) => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } })
  const font = { name: 'Tahoma', size: 10 }

  /** `period`: add the P1–P5 column after Date (the station boards' own workbook). The operation
   *  report leaves it off — its sheets follow the office's Report_operation form column for column. */
  const addListSheet = (name: string, rows: ListRow[], lotHeader = 'LOT\nM-D-lot', opts?: { period?: boolean }) => {
    const ws = wb.addWorksheet(name)
    const withP = !!opts?.period
    const last = withP ? 10 : 8
    ws.columns = [{ width: 6 }, { width: 21 }, { width: 30 }, { width: 13 }, { width: 12 }, { width: 17 },
      ...(withP ? [{ width: 8 }, { width: 20 }] : []), { width: 15 }, { width: 16 }]
    const r1 = ws.addRow(['Total', rows.length])
    r1.font = { ...font, bold: true }
    const hr = ws.addRow(['No.', 'Vin', 'Model Name', 'Model', 'Color', 'Date', ...(withP ? ['P1-P5', 'ผู้บันทึก'] : []), lotHeader, 'Remark'])
    hr.eachCell((cell: any) => { cell.font = { ...font, bold: true }; cell.border = border; cell.fill = fill('FFD9D9D9'); cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true } })
    if (withP) hr.getCell(7).font = { ...font, bold: true, color: { argb: 'FF0000FF' } } // blue, as on the P1–P5 sheet
    const shades = periodShades(rows.map((r) => r.period))
    rows.forEach((r, ri) => {
      const row = ws.addRow([r.no, r.vin, r.modelName, r.model, r.color, r.date, ...(withP ? [r.period, r.by] : []), r.lot, r.remark])
      row.eachCell({ includeEmpty: true }, (cell: any, col: number) => { if (col <= last) { cell.font = font; cell.border = border } })
      if (withP) {
        const pc = row.getCell(7); pc.alignment = { horizontal: 'center' }; pc.font = { ...font, bold: true }
        const tint = periodTint(r.period)
        if (tint) for (let c = 1; c <= last; c++) row.getCell(c).fill = fill(tint.excel[shades[ri]])
      }
    })
  }
  const addDefectSheet = (name: string, rows: DefectRowOut[]) => {
    const ws = wb.addWorksheet(name)
    ws.columns = [{ width: 6 }, { width: 21 }, { width: 22 }, { width: 20 }, { width: 12 }, { width: 15 }, { width: 15 }, { width: 16 }]
    const hr = ws.addRow(['No.', 'Vin', 'Postion', 'Defect/NG', 'Date', 'Status', 'LOT\nM-D-lot', 'Remark'])
    hr.eachCell((cell: any) => { cell.font = { ...font, bold: true }; cell.border = border; cell.fill = fill('FFD9D9D9'); cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true } })
    for (const r of rows) {
      const row = ws.addRow([r.no, r.vin, r.position, r.defect, r.date, r.status, r.lot, r.remark])
      row.eachCell({ includeEmpty: true }, (cell: any, col: number) => { if (col <= 8) { cell.font = font; cell.border = border } })
    }
  }
  const addTimeSheet = (name: string, m: TimeMatrix) => {
    const ws = wb.addWorksheet(name)
    ws.columns = [{ width: 16 }, { width: 11 }, ...TIME_PERIODS.map(() => ({ width: 15 }))]
    const bAll = (row: any, opts?: { fillC?: string; bold?: boolean; color?: string }) =>
      row.eachCell({ includeEmpty: true }, (cell: any, col: number) => {
        if (col > 7) return
        cell.font = { ...font, bold: opts?.bold, color: opts?.color ? { argb: opts.color } : undefined }
        cell.border = border
        cell.alignment = { horizontal: 'center', vertical: 'middle' }
        if (opts?.fillC) cell.fill = fill(opts.fillC)
      })
    const t = ws.addRow([m.title]); ws.mergeCells(1, 1, 1, 7); bAll(t, { bold: true })
    const h1 = ws.addRow(['Task', 'Volume', 'P1', 'P2', 'P3', 'P4', 'P5']); bAll(h1, { bold: true, fillC: 'FFD9D9D9' })
    h1.getCell(3).font = { ...font, bold: true, color: { argb: 'FF0000FF' } }
    for (let c = 3; c <= 7; c++) h1.getCell(c).font = { ...font, bold: true, color: { argb: 'FF0000FF' } }
    const h2 = ws.addRow(['', '', ...TIME_PERIODS]); bAll(h2)
    ws.mergeCells(2, 1, 3, 1); ws.mergeCells(2, 2, 3, 2)
    const planRow = ws.addRow(['Plan', m.plan, ...TIME_PERIODS.map(() => m.plan ? Math.round((m.plan / 5) * 10) / 10 : '')]); bAll(planRow)
    for (const mr of m.models) { const row = ws.addRow([mr.name, mr.total, ...mr.p.map((n) => n || '')]); bAll(row) }
    const okRow = ws.addRow(['OK', m.okTotal, ...m.ok]); bAll(okRow, { fillC: 'FFD8E4BC' })
    const okR = ws.addRow(['Ratio(OK)', pctStr(m.okTotal, m.total), ...m.ok.map((n) => pctStr(n, m.total))]); bAll(okR, { fillC: 'FFD8E4BC' })
    const ngRow = ws.addRow(['NG', m.ngTotal, ...m.ng]); bAll(ngRow, { fillC: 'FFFCD5B4', color: 'FFFF0000' })
    const ngR = ws.addRow(['Ratio(NG)', pctStr(m.ngTotal, m.total), ...m.ng.map((n) => pctStr(n, m.total))]); bAll(ngR, { fillC: 'FFFCD5B4', color: 'FFFF0000' })
    const totRow = ws.addRow(['Total', m.total]); bAll(totRow, { bold: true, fillC: 'FFFFFF00' })
  }

  /** The office's WIDE defect sheet — the 13 columns the PDI board shows,
   *  not the 8-column summary the operation report carries. */
  const addWideDefectSheet = (name: string, rows: DefectRowOut[]) => {
    const ws = wb.addWorksheet(name)
    ws.columns = [{ width: 6 }, { width: 21 }, { width: 13 }, { width: 14 }, { width: 16 }, { width: 14 },
      { width: 17 }, { width: 12 }, { width: 13 }, { width: 22 }, { width: 30 }, { width: 15 }, { width: 13 }]
    const hr = ws.addRow(['No', 'Vin', 'Model', 'From', 'Stock of Status', 'Category NG',
      'Category (Repair)', 'Incharge', 'Date', 'Position', 'Defect', 'Status Repair', 'Repair Date'])
    hr.eachCell((cell: any) => { cell.font = { ...font, bold: true }; cell.border = border; cell.fill = fill('FFD9D9D9'); cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true } })
    for (const r of rows) {
      const row = ws.addRow([r.no, r.vin, r.model, r.from, r.stockStatus, r.categoryNG,
        r.categoryRepair, r.incharge, r.date, r.position, r.defect, r.status, r.repairDate])
      row.eachCell({ includeEmpty: true }, (cell: any, col: number) => { if (col <= 13) { cell.font = font; cell.border = border } })
    }
  }

  return { addListSheet, addDefectSheet, addWideDefectSheet, addTimeSheet }
}

export async function exportOpsReport(ctx: ReportCtx) {
  const XJS: any = await import('exceljs')
  const ExcelJS = XJS.default ?? XJS
  const wb = new ExcelJS.Workbook()
  wb.creator = 'SJWD Yard Control'
  const { addListSheet, addDefectSheet, addTimeSheet } = sheetWriters(wb)

  for (const s of LIST_SHEETS) {
    const rows = buildListRange(ctx, s.id)
    addListSheet(`${s.sheet}(${ctx.siteLabel})`.slice(0, 31), rows, s.id === 'pdiout' || s.id === 'hold' ? 'Group No' : 'LOT\nM-D-lot')
    if (s.id === 'fc') { addDefectSheet('FC(Defect)', buildDefectsRange(ctx, 'fcdefect')); addTimeSheet('เช็คเวลาFC', buildTimeMatrixRange(ctx, 'fctime')) }
    if (s.id === 'pm') { addDefectSheet('PM(Defect)', buildDefectsRange(ctx, 'pmdefect')); addTimeSheet('เช็คเวลาPM', buildTimeMatrixRange(ctx, 'pmtime')) }
  }

  // the file says WHICH days it covers — a range file named after one day
  // would be filed under the wrong date the moment it left the office
  const days = reportDays(ctx)
  const span = days.length > 1 ? `${days[0]}_to_${days[days.length - 1]}` : ctx.day
  await downloadWorkbook(wb, `Report_operation_${ctx.siteLabel.replace(/[^\w]+/g, '')}_${span}.xlsx`)
}

/**
 * One station board's own workbook — one sheet per tab, exactly what is on
 * screen. PDI and PM share it, as they share the board itself.
 *
 * The operation report carries these lists too, but each as one sheet inside a
 * 13-sheet workbook and with the 8-column defect summary. The yard sends a
 * station's day on its own, so it gets its own file: the list, the full
 * 13-column defect sheet the office's form uses, and the P1–P5 shift table.
 * Its list carries a P1–P5 column so each car shows which period of the day it was done in.
 */
export async function exportStationReport(ctx: ReportCtx, kind: 'PDI' | 'PM') {
  const XJS: any = await import('exceljs')
  const ExcelJS = XJS.default ?? XJS
  const wb = new ExcelJS.Workbook()
  wb.creator = 'SJWD Yard Control'
  const { addListSheet, addWideDefectSheet, addTimeSheet } = sheetWriters(wb)
  const id = kind === 'PDI' ? 'pdi' : 'pm'

  addListSheet(`${kind}(${ctx.siteLabel})`.slice(0, 31), buildListRange(ctx, id), undefined, { period: true })
  addWideDefectSheet(`${kind}(Defect)`, buildDefectsRange(ctx, `${id}defect` as 'pdidefect' | 'pmdefect'))
  addTimeSheet(`ตาราง ${kind}`, buildTimeMatrixRange(ctx, `${id}time` as 'pditime' | 'pmtime'))

  await downloadWorkbook(wb, `${kind}_${ctx.siteLabel.replace(/[^\w]+/g, '')}_${ctx.day}.xlsx`)
}

const pctStr = (n: number, total: number) => (total ? `${Math.round((n / total) * 100)}%` : '0%')

// re-export for the page's day marking
export const pmLadderKeys = PM_KEYS

// ── งานพิเศษ (SPECIAL) queue export — one ad-hoc lot, OK/NG per car ──────────
// Unlike PDI/PM/FINAL, a SPECIAL queue has no date ladder on the master sheet
// (stampStationDate is a documented no-op for it) — the queue ITSELF is the
// only record of the lot's result, so the export reads straight off the
// queue's items rather than the day-scoped ReportCtx builders above.

export interface SpecialQueueRow {
  no: number
  vin: string
  modelName: string
  model: string
  color: string
  result: 'OK' | 'NG' | 'รอตรวจ'
  checkedBy: string
  checkedAt: string
}

export function buildSpecialQueueRows(q: WorkQueue, rows: TrackRow[]): SpecialQueueRow[] {
  const byVin = new Map(rows.map((r) => [r.vin, r]))
  return q.items.map((i, idx) => {
    const c = byVin.get(i.vin)?.cells ?? {}
    const checked = i.stage === 'checked'
    return {
      no: idx + 1,
      vin: i.vin,
      modelName: c['Model name'] || c['Model'] || '',
      model: c['Model'] || c['Model name'] || '',
      color: c['Color'] || '',
      result: checked ? (i.result ?? 'OK') : 'รอตรวจ',
      checkedBy: checked ? (i.checkedBy ?? '') : '',
      checkedAt: checked && i.checkedAt ? fmtTime(i.checkedAt) : '',
    }
  })
}

export async function exportSpecialQueue(q: WorkQueue, rows: TrackRow[]) {
  const XJS: any = await import('exceljs')
  const ExcelJS = XJS.default ?? XJS
  const wb = new ExcelJS.Workbook()
  wb.creator = 'SJWD Yard Control'
  const border = { top: { style: 'thin' }, left: { style: 'thin' }, bottom: { style: 'thin' }, right: { style: 'thin' } }
  const fill = (argb: string) => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } })
  const font = { name: 'Tahoma', size: 10 }

  const sheetName = (q.name || 'งานพิเศษ').replace(/[[\]*/\\?:]/g, ' ').slice(0, 31)
  const ws = wb.addWorksheet(sheetName)
  ws.columns = [{ width: 6 }, { width: 21 }, { width: 22 }, { width: 14 }, { width: 12 }, { width: 10 }, { width: 15 }, { width: 16 }]

  const rowsOut = buildSpecialQueueRows(q, rows)
  const okCount = rowsOut.filter((r) => r.result === 'OK').length
  const ngCount = rowsOut.filter((r) => r.result === 'NG').length

  const title = ws.addRow([q.name || 'งานพิเศษ'])
  ws.mergeCells(1, 1, 1, 8)
  title.font = { ...font, bold: true, size: 12 }
  const sum = ws.addRow([`รวม ${rowsOut.length} คัน`, `OK ${okCount}`, `NG ${ngCount}`, `รอตรวจ ${rowsOut.length - okCount - ngCount}`])
  sum.font = { ...font, bold: true }

  const hr = ws.addRow(['No.', 'Vin', 'Model Name', 'Model', 'Color', 'Result', 'Checked By', 'Checked At'])
  hr.eachCell((cell: any) => { cell.font = { ...font, bold: true }; cell.border = border; cell.fill = fill('FFD9D9D9'); cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true } })

  for (const r of rowsOut) {
    const row = ws.addRow([r.no, r.vin, r.modelName, r.model, r.color, r.result, r.checkedBy, r.checkedAt])
    row.eachCell({ includeEmpty: true }, (cell: any, col: number) => {
      if (col > 8) return
      cell.font = font; cell.border = border
      if (col === 6) {
        if (r.result === 'OK') { cell.font = { ...font, bold: true, color: { argb: 'FF16A34A' } }; cell.fill = fill('FFD8E4BC') }
        else if (r.result === 'NG') { cell.font = { ...font, bold: true, color: { argb: 'FFDC2626' } }; cell.fill = fill('FFFCD5B4') }
      }
    })
  }

  await downloadWorkbook(wb, `${sheetName.replace(/\s+/g, '_')}_${new Date().toISOString().slice(0, 10)}.xlsx`)
}
