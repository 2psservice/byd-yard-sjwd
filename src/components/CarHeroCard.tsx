import type { ReactNode } from 'react'
import { MapPin } from 'lucide-react'
import { CarReadings } from './CarReadings'
import { CarTopView } from './CarTopView'
import { cellByHeader } from '../lib/modelName'
import { storageDays } from '../lib/trackingColumns'

/** Status pill colour on the dark hero card (Final Status / PDI status). */
export function darkStatusPill(v: string): { color: string } {
  const s = (v || '').toLowerCase()
  if (s.startsWith('ok')) return { color: '#34d399' }
  if (s.includes('repair')) return { color: '#f87171' }
  if (s.includes('wait')) return { color: '#fbbf24' }
  return { color: '#93c5fd' }
}

/** The car's key fields as the hero card lists them: [label, value, colour]. */
export function heroFieldsOf(c: Record<string, string>, head = ''): [string, string, string][] {
  return [
    // MODEL = the short model ("ATTO 2"); the full name with its trim is SUB MODEL below
    ['MODEL', c['Model'] || head || '—', '#ffffff'],
    // the car's full model with its trim ("BYD ATTO 2 (PREMIUM)") — the same value the Vehicle Label and IR print
    ['SUB MODEL', cellByHeader(c, 'Sub-Model') || c['Model name'] || '—', '#ffffff'],
    ['COLOR', c['Color'] || '—', '#ffffff'],
    ['LOCATION', c['Location yard'] || '—', '#fbbf24'],
    // STORAGE = days in the yard counted from Gate In (the workbook's meaning),
    // not the often-empty "storage Yard" cell that used to leave this "—"
    ['STORAGE', storageDays(c) ? `${storageDays(c)} วัน` : '—', '#7dd3fc'],
    ['GROUPING', c['Grouping  Number'] || '—', '#7dd3fc'],
    ['COMPANY', c['company'] || '—', '#ffffff'],
    ['STATUS (PDI)', c['Status'] || '—', '#fbbf24'],
    ['PIC', c['PIC (PDI)'] || '—', '#ffffff'],
    ['GATE IN', c['Gate In (Rayong yard)'] || '—', '#ffffff'],
    ['TAX', c['Status Tax'] || '—', '#ffffff'],
  ]
}

/**
 * The dark hero card of a car: key fields on the left; status, battery / 12V / mileage and the
 * tyre pressures around the car picture on the right, and where it stands. Shared by the car popup's
 * Overview (Units) and the Yard Plan slot card, so both read the same values the same way.
 */
export function CarHeroCard({ cells, head = '', carColor, pos, className = '', children }: {
  cells: Record<string, string>
  head?: string
  carColor: string
  pos: string
  className?: string
  children?: ReactNode
}) {
  const finalStatus = cells['Final Status'] || cells['Status'] || '—'
  const pill = darkStatusPill(finalStatus)
  return (
    <div className={`rounded-2xl p-5 relative overflow-hidden ${className}`} data-car-hero
      style={{ background: 'linear-gradient(135deg,#0c1a2e,#101f36 60%,#0c1a2e)', border: '1px solid rgba(255,255,255,0.06)' }}>
      <div className="flex items-start justify-between gap-4 flex-wrap">
        {/* left fields */}
        <div className="grid gap-y-1.5 flex-1 min-w-[240px]" style={{ gridTemplateColumns: 'auto 1fr' }}>
          {heroFieldsOf(cells, head).map(([label, val, col]) => (
            <div key={label} className="contents">
              <div className="text-[11px] font-bold tracking-wide pr-5 py-0.5" style={{ color: 'rgba(255,255,255,0.4)' }}>{label}</div>
              <div className="text-[13px] font-semibold py-0.5 clip" style={{ color: col }}>{val}</div>
            </div>
          ))}
          {children}
        </div>
        {/* right: status + car photo */}
        <div className="flex flex-col items-center gap-3 shrink-0 mx-auto max-w-full min-w-0">
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[12px] font-bold" style={{ color: pill.color, background: 'rgba(255,255,255,0.06)', border: `1px solid ${pill.color}40` }}>
            <span className="dot" style={{ background: pill.color }} />{(finalStatus || '').toUpperCase()}
          </span>
          {/* battery % · mileage across the top, tyre pressure beside each wheel (same as Check → ข้อมูล) */}
          <CarReadings cells={cells} tone="dark" className="w-[300px] max-w-full">
            <CarTopView color={carColor} width={120} />
          </CarReadings>
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[12px] font-semibold" style={{ color: '#86efac', background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(134,239,172,0.3)' }}>
            <MapPin size={12} /> {pos}
          </span>
        </div>
      </div>
    </div>
  )
}
