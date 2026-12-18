/**
 * "Grouping to Dealer" import — reads the FIS grouping workbook and pulls the
 * sheet for the active site (NYB2 → the "NYB" sheet, Rayong → "RY", …). Each
 * sheet lists the VINs planned for delivery with their Grouping Number + dealer;
 * the app stamps those grouping numbers onto the yard's tracking rows and fills
 * in each car's yard Location + Lane load for the printable grouping / find-car
 * sheets.
 */
import { titlePlanDay } from './seqPlan'

export interface GroupingParseRow {
  vin: string
  modelName: string       // full "BYD ATTO 2 PREMIUM GREY"
  model: string           // short "ATTO 2"
  color: string
  deliveryLocation: string // dealer
  grouping: string        // "ATL260706-001"
  receiveDate: string     // วันที่ในการเข้ารับ (as shown), optional
  /** หมายเหตุ — whatever the planner wrote against this car ("TEST", a hold, a
   *  swap note). It is the one column the office fills in by hand, so it has to
   *  survive the import and reach the printed ใบ Grouping / ใบหารถ the yard
   *  actually walks with. Empty when the sheet has no such column. */
  remark: string
  /** Trailer Name (18/12) — the truck that takes the group ("Slide on - 2PS KEAW"). The file merges it down the
   *  whole group, so every car of the group carries the group's one value. '' when the sheet has none. */
  trailerName: string
}

export interface GroupingParseResult {
  sheetName: string
  title: string           // sheet title row, e.g. "NYB2 - Grouping to Dealer ( 17 Units / 5 Group) Date 06 July 2026"
  headerDate: string      // date pulled from the title, else ''
  rows: GroupingParseRow[]
  /** Unit count the sheet's own title claims (0 when the title has none) —
   *  compared against rows.length so a short read is never silent. */
  titleUnits: number
  /** VIN-looking rows skipped, by reason. */
  skipped: { noGrouping: number }
  /** VIN row counts for every sheet in the workbook — names a sheet holding
   *  data we did not read (a plan split across continuation sheets). */
  sheetVinCounts: { sheet: string; vins: number }[]
  /** The yard's OTHER sheets in this workbook (not read), with their plan dates (yyyy-mm-dd, '' = none). */
  siblings: { sheet: string; day: string }[]
}

/**
 * Yard prefix for a location on the printed sheets ("60-D02", "3DL-D02"): the yard's name with spaces and
 * symbols taken out, first 3 characters, upper case — "3D LCB" → "3DL", "3D RINCHA" → "3DR",
 * "3D THUNGKRAT" → "3DT", "NYB2 Phase 2" → "NYB", "Rayong" → "RAY". A "<number> Rai" yard goes by its
 * number ("60 RAI" → "60", "20 Rai" → "20", "38 Rai" → "38"), as the yards are called.
 * (admin 09/11 — it used to be the first letter, so 3D LCB and 3D RINCHA both printed "3-D02".)
 */
export function yardLocPrefix(siteName: string): string {
  const s = (siteName || '').trim()
  const rai = s.match(/(\d+)\s*rai/i)
  if (rai) return rai[1]
  return s.replace(/[^A-Za-z0-9]/g, '').slice(0, 3).toUpperCase() || s.charAt(0).toUpperCase() || 'X'
}

/** Letters and digits only, lower case: "3D RINCHA" → "3drincha", "RAYONG #2(72Rai)" → "rayong272rai". */
const nameKey = (s: unknown) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')

/**
 * The names a sheet may carry IN FULL for this yard (the sheet's name with its date taken off):
 * the yard's own name ("3D RINCHA 12.12.26" for 3D RINCHA), with "THUNGKRAT" and "THUNGKART" both.
 * (admin 12/12 — the 3D yards' sheets had to be renamed "3DR …" by hand before every upload.)
 */
function siteExactKeys(siteName: string): string[] {
  const k = nameKey(siteName)
  if (!k) return []
  const keys = new Set([k])
  if (k.includes('thungkrat')) keys.add(k.replace('thungkrat', 'thungkart'))
  if (k.includes('thungkart')) keys.add(k.replace('thungkart', 'thungkrat'))
  return [...keys]
}

/** Per-site config: which workbook sheet to read + the yard-location prefix (yardLocPrefix).
 *  exactKeys (a sheet named after the yard in full) are tried before the short sheetKeys. */
export function siteGroupingConfig(siteName: string): { sheetKeys: string[]; prefix: string; notKeys?: string[]; exactKeys: string[] } {
  const n = (siteName || '').toLowerCase()
  const prefix = yardLocPrefix(siteName)
  const exactKeys = siteExactKeys(siteName)
  if (n.includes('nyb')) return { sheetKeys: ['nyb'], prefix, exactKeys }
  // two Rayong yards (02/12): RAYONG #2 (72 Rai) reads the "RY2 …" sheet, the first Rayong yard "RY …" —
  // "ry" alone matched both, so the 72 Rai yard imported the other yard's cars
  if (n.includes('rayong') && /#\s*2|rayong\s*2\b|72/.test(n)) return { sheetKeys: ['ry2', 'rayong2'], prefix, exactKeys }
  if (n.includes('rayong')) return { sheetKeys: ['ry', 'rayong'], notKeys: ['ry2', 'rayong2'], prefix, exactKeys }
  // the Auto Tran yards are told apart by their RAI number
  if (n.includes('38')) return { sheetKeys: ['38'], prefix, exactKeys }
  if (n.includes('20')) return { sheetKeys: ['20'], prefix, exactKeys }
  return { sheetKeys: [n.replace(/[^a-z0-9]/g, '').slice(0, 3)].filter(Boolean), prefix, exactKeys }
}

/** The yard part of a sheet name: its date taken off ("3D RINCHA 12.12.26" → "3drincha", "RY2 02.12.26" → "ry2"). */
export function sheetYardKey(sheetName: string): string {
  return nameKey(String(sheetName ?? '').replace(/(\d{1,2})[./-](\d{1,2})[./-](\d{2}|\d{4})(?!\d)/g, ' '))
}

/** Block code inside a yard location: a single or doubled letter collapses to one
 *  letter (block "OO" → "O", "A" → "A") to match the grouping sheet, while a real
 *  multi-letter block name is kept whole ("WCL" → "WCL", not "W"). */
export function blockCode(block: string): string {
  const b = block.trim().toUpperCase()
  return /^([A-Z])\1?$/.test(b) ? b.charAt(0) : b
}

/** Yard lane code for a placed unit: block name + zero-padded column —
 *  e.g. "A28", "T12", "WCL28". The code reads from the block NAME (a doubled
 *  drawn id "TT" collapses to "T"), no yard prefix. Empty when unplaced. */
export function yardLocCode(u: { block?: string; slot?: number } | undefined | null): string {
  if (!u || !u.block || !u.slot) return ''
  return `${blockCode(u.block)}${String(u.slot).padStart(2, '0')}`
}

/** Full yard location: block name + 2-digit column (ช่อง) + 2-digit order —
 *  e.g. "T1201" = block T, column 12, 1st car down that column. Matches how
 *  the yard extends its lane codes (T12 → T1201, T1202, …). Empty when
 *  unplaced. Used by the Unit List "Location" column. */
export function yardLocFull(u: { block?: string; row?: number; slot?: number } | undefined | null): string {
  if (!u || !u.block || !u.row || !u.slot) return ''
  return `${blockCode(u.block)}${String(u.slot).padStart(2, '0')}${String(u.row).padStart(2, '0')}`
}

/** Reverse of yardLocFull: "T1201" → { block: 'T', slot: 12, row: 1 }. The
 *  block code is letters only (single or multi-letter, e.g. "WCL"), followed
 *  by exactly 4 digits — 2-digit ช่อง then 2-digit คันที่. Returns null for
 *  anything else (blank, a bare yard name, a malformed cell). */
export function parseYardLocCode(code: string): { block: string; slot: number; row: number } | null {
  const m = (code || '').trim().toUpperCase().match(/^([A-Z]+)(\d{2})(\d{2})$/)
  if (!m) return null
  const slot = Number(m[2]), row = Number(m[3])
  if (!slot || !row) return null
  return { block: m[1], slot, row }
}

/** Sort key for a yard location code ("20-A28" → ["A", 28], "N-O15" → ["O", 15]).
 *  The yard prefix is ALPHANUMERIC ("N-", "R-", "20-", "38-"), so it must be stripped
 *  with [A-Za-z0-9]+ — a letters-only strip leaves "20-A28" untouched and every key
 *  collapses to ["", 20], which silently turns the sort into a no-op. */
export function locSortKey(loc: string): [string, number] {
  const m = (loc || '').replace(/^[A-Za-z0-9]+-/, '').match(/^([A-Za-z]*)(\d*)/)
  return [(m?.[1] ?? '').toUpperCase(), m?.[2] ? +m[2] : 0]
}

/** Comparator ordering cars the way a driver walks the yard: block A→B→C→…→WCL,
 *  then column ascending. Cars with no location ('' / '—') sink to the bottom. */
export function byYardLocation(a: string, b: string): number {
  const ea = !a || a === '—'
  const eb = !b || b === '—'
  if (ea || eb) return ea && eb ? 0 : ea ? 1 : -1
  const [la, na] = locSortKey(a), [lb, nb] = locSortKey(b)
  return la < lb ? -1 : la > lb ? 1 : na - nb
}

/** Tracking-row cell that snapshots a car's last known yard slot (yardLocCode
 *  format, e.g. "N25") the moment it gate-outs. markDeparted / markDepartedMany
 *  clear the LIVE unit's block/row/slot immediately — the yard needs the slot
 *  free for the next car — so any Grouping / find-car sheet built after that
 *  would otherwise show "ไม่พบ" for a car that has simply already left. This
 *  cell is the fallback that keeps a reprinted sheet showing where it stood. */
export const LAST_LOCATION_KEY = 'Last Yard Location'

const norm = (s: unknown) => String(s ?? '').trim().toLowerCase().replace(/[\s._\-#]/g, '')
// real VINs never contain I, O or Q (ISO 3779) — rejects placeholder codes
const isVin = (s: string) => /^[A-Z0-9]{11,20}$/.test(s) && !/[IOQ]/.test(s)

/** Every workbook sheet whose (normalised) name matches the site, for the first site key that has any.
 *  Skips the raw master "Sheet3"-style dumps by requiring a key hit. */
export function siteSheets(sheetNames: string[], keys: string[], notKeys: string[] = [], exactKeys: string[] = []): string[] {
  // a sheet named after the yard in full ("3D RINCHA 12.12.26") is the yard's too, beside the short keys below —
  // "ATL LCB 100Rai …" is not 3D LCB's, because the WHOLE yard part must equal the yard's name
  const exact = (nm: string) => exactKeys.includes(sheetYardKey(nm))
  // the sheet's own yard tag is its first word ("RY2 02.12.26" → "ry2"); a key that carries a yard number
  // ("ry2") must equal that tag exactly — matching it anywhere in the name would also hit "RY 2.12.26"
  const head = (nm: string) => norm(nm.trim().split(/\s+/)[0] ?? '')
  const excluded = (nm: string) => notKeys.some((k) => head(nm) === k)
  for (const key of keys) {
    const hits = sheetNames.filter((nm) => exact(nm) || (!excluded(nm) && (/\d/.test(key) ? head(nm) === key : norm(nm).includes(key))))
    if (hits.length) return hits
  }
  // both kinds of name are candidates (an old "3DR 05.12.26" beside a new "3D RINCHA 12.12.26"), so the newest plan still wins
  return sheetNames.filter(exact)
}

/** "08.11.26" / "8-11-2026" in a sheet name → yyyy-mm-dd · none = '' */
export function sheetNameDay(name: string): string {
  const m = /(\d{1,2})[./-](\d{1,2})[./-](\d{2}|\d{4})(?!\d)/.exec(name)
  if (!m) return ''
  const [d, mo] = [+m[1], +m[2]]
  if (d < 1 || d > 31 || mo < 1 || mo > 12) return ''
  const y = m[3].length === 2 ? 2000 + +m[3] : +m[3]
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}

/**
 * Which of the yard's sheets to read. A planner often keeps the yard's earlier sheet in the next file
 * (08/11 "FIS Ready to Grouping for delivery 8 Nov 2026 Special": "NYB 2 29.10.26" before "NYB2 08.11.26"),
 * and taking the FIRST sheet named for the yard imported the 26 October plan again. The sheet with the
 * newest plan date wins: the "Date …" of its title row, else the date in its name. A sheet with no date
 * ranks last, and ties keep the workbook's order — so a file with one yard sheet reads as it always has.
 */
export function pickSiteSheet(candidates: { sheet: string; title: string }[]): { sheet: string; day: string } | null {
  let best: { sheet: string; day: string } | null = null
  for (const c of candidates) {
    const day = titlePlanDay(c.title) || sheetNameDay(c.sheet)
    if (!best || day > best.day) best = { sheet: c.sheet, day }
  }
  return best
}

/** @param sheetOverride read this sheet instead of the one matched by site —
 *  used to pull in a plan continued on a second sheet. */
export async function parseGroupingWorkbook(file: File, siteName: string, sheetOverride?: string): Promise<GroupingParseResult> {
  const XLSX = await import('xlsx')
  const buf = await file.arrayBuffer()
  const wb = XLSX.read(buf, { type: 'array' })

  const { sheetKeys, notKeys, exactKeys } = siteGroupingConfig(siteName)
  const titleOf = (nm: string) => {
    const a = XLSX.utils.sheet_to_json<any[]>(wb.Sheets[nm], { header: 1, defval: '', raw: false, blankrows: false })
    return String(a.find((r) => String(r?.[0] ?? '').trim())?.[0] ?? '').trim()
  }
  const candidates = siteSheets(wb.SheetNames, sheetKeys, notKeys, exactKeys).map((nm) => ({ sheet: nm, title: titleOf(nm) }))
  const sheetName = sheetOverride && wb.SheetNames.includes(sheetOverride)
    ? sheetOverride
    : pickSiteSheet(candidates)?.sheet ?? null
  // the yard's other sheets in this file, so the page can say which one was read and offer the rest
  const siblings = candidates.filter((c) => c.sheet !== sheetName)
    .map((c) => ({ sheet: c.sheet, day: titlePlanDay(c.title) || sheetNameDay(c.sheet) }))
  if (!sheetName) {
    throw new Error(`ไม่พบ sheet สำหรับ site "${siteName}" (มองหา: ${[siteName, ...sheetKeys.map((k) => k.toUpperCase())].join(', ')}) — sheet ในไฟล์: ${wb.SheetNames.join(', ')}`)
  }

  const ws = wb.Sheets[sheetName]
  // Trailer Name (18/12) is a merged cell: its value sits in the merge's first row only. Spread it over every row
  // the merge covers — one truck may take two neighbouring groups — before the sheet is read row by row.
  // Only that column: a merged หมายเหตุ keeps its own rule (read per row, never carried down).
  {
    const ref = ws?.['!ref'] ? XLSX.utils.decode_range(ws['!ref']) : null
    const head = ref ? XLSX.utils.sheet_to_json<any[]>(ws, { header: 1, defval: '', raw: false, blankrows: false }).slice(0, 6) : []
    const hRow = head.find((r) => (r as any[]).some((h) => ['trailername'].includes(norm(String(h ?? '')))))
    const tCol = hRow ? (hRow as any[]).findIndex((h) => norm(String(h ?? '')) === 'trailername') : -1
    if (ref && tCol >= 0) {
      const col = ref.s.c + tCol
      for (const m of (ws['!merges'] ?? []) as { s: { r: number; c: number }; e: { r: number; c: number } }[]) {
        if (m.s.c > col || m.e.c < col) continue
        const top = ws[XLSX.utils.encode_cell({ r: m.s.r, c: m.s.c })]
        if (!top || top.v == null || String(top.v).trim() === '') continue
        for (let r = m.s.r + 1; r <= m.e.r; r++) {
          const a = XLSX.utils.encode_cell({ r, c: col })
          if (!ws[a] || String(ws[a].v ?? '').trim() === '') ws[a] = { t: 's', v: String(top.w ?? top.v) }
        }
      }
    }
  }
  const aoa = XLSX.utils.sheet_to_json<any[]>(ws, { header: 1, defval: '', raw: false, blankrows: false })

  // title row (first non-empty cell) + the date embedded in it
  const title = String(aoa.find((r) => String(r?.[0] ?? '').trim())?.[0] ?? '').trim()
  const headerDate = (title.match(/date\s+(.+)$/i)?.[1] ?? '').trim()

  // header row: has a Vin column AND a Grouping-number column
  let headerAt = -1
  let headers: string[] = []
  for (let r = 0; r < Math.min(6, aoa.length); r++) {
    const hs = (aoa[r] as any[]).map((h) => String(h ?? '').trim())
    const has = (...names: string[]) => hs.some((h) => names.includes(norm(h)))
    if (has('vin', 'vinno') && has('groupingnumber', 'grouppingnumber', 'grouping')) { headerAt = r; headers = hs; break }
  }
  if (headerAt < 0) throw new Error(`sheet "${sheetName}" ไม่มีคอลัมน์ Vin + Grouping Number`)

  const idx = (...names: string[]) => headers.findIndex((h) => names.includes(norm(h)))
  const vinI = idx('vin', 'vinno')
  const modelNameI = idx('modelname')
  const modelI = idx('model')
  const colorI = idx('color')
  const deliveryI = idx('deliverylocation', 'delivery')
  const groupI = idx('grouppingnumber', 'groupingnumber', 'grouping')
  const dateI = idx('วันที่ในการเข้ารับ', 'วันที่รับ', 'date')
  const remarkI = idx('หมายเหตุ', 'remark', 'remarks', 'note', 'notes')
  // "Trailer Name" first, wherever it stands — a plain "Trailer" column only when there is none
  const trailerI = [idx('trailername'), idx('trailer', 'ชื่อรถเทรลเลอร์', 'รถเทรลเลอร์')].find((i) => i >= 0) ?? -1

  const rows: GroupingParseRow[] = []
  let skipNoGrouping = 0
  // The Grouping Number is written once per group and the rest of that group's
  // rows are left blank (a merged cell). Reading each row on its own therefore
  // kept only the first car of every group — carry the last number down instead,
  // which is what the merged cell means. Only rows before the FIRST number have
  // no group to inherit and are genuinely un-assignable.
  let lastGrouping = ''
  for (let r = headerAt + 1; r < aoa.length; r++) {
    const row = aoa[r] as any[]
    const cellGroup = String(row[groupI] ?? '').trim()
    if (cellGroup) lastGrouping = cellGroup
    const vin = String(row[vinI] ?? '').trim().toUpperCase()
    if (!isVin(vin)) continue
    const grouping = cellGroup || lastGrouping
    if (!grouping) { skipNoGrouping++; continue }
    rows.push({
      vin,
      modelName: modelNameI >= 0 ? String(row[modelNameI] ?? '').trim() : '',
      model: modelI >= 0 ? String(row[modelI] ?? '').trim() : '',
      color: colorI >= 0 ? String(row[colorI] ?? '').trim() : '',
      deliveryLocation: deliveryI >= 0 ? String(row[deliveryI] ?? '').trim() : '',
      grouping,
      receiveDate: dateI >= 0 ? String(row[dateI] ?? '').trim() : '',
      // the หมายเหตุ column is often merged down a whole group, like the
      // Grouping Number — but unlike it, a blank there means "nothing to say
      // about this car", so it is read per row and never carried down.
      remark: remarkI >= 0 ? String(row[remarkI] ?? '').trim() : '',
      trailerName: trailerI >= 0 ? String(row[trailerI] ?? '').trim() : '',
    })
  }
  // a merged cell keeps its value in ONE row of the group (the first) — every car of the group takes it
  const trailerOf = new Map<string, string>()
  for (const r of rows) if (r.trailerName && !trailerOf.has(r.grouping)) trailerOf.set(r.grouping, r.trailerName)
  for (const r of rows) if (!r.trailerName) r.trailerName = trailerOf.get(r.grouping) ?? ''
  if (!rows.length) throw new Error(`sheet "${sheetName}" ไม่พบแถวข้อมูล VIN`)

  // "( 124 Units / 25 Groups)" — the sheet's own claim, to check the read against
  const titleUnits = +(title.match(/\(\s*(\d+)\s*units?/i)?.[1] ?? 0)
  // how many VINs each sheet holds, so a plan continued on another sheet is named
  const sheetVinCounts = wb.SheetNames.map((nm) => {
    const a = XLSX.utils.sheet_to_json<any[]>(wb.Sheets[nm], { header: 1, defval: '', raw: false, blankrows: false })
    let vins = 0
    for (const rw of a) for (const c of rw as any[]) if (isVin(String(c ?? '').trim().toUpperCase())) { vins++; break }
    return { sheet: nm, vins }
  })
  return { sheetName, title, headerDate, rows, titleUnits, skipped: { noGrouping: skipNoGrouping }, sheetVinCounts, siblings }
}
