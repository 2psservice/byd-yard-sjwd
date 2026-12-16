import type { ReactNode } from 'react'
import { tireReadings } from '../lib/tireReadings'
import { MILEAGE_MAX_KM, SOC_MIN, mileageHigh, socLow, tireOff, tireRangeText } from '../lib/readingAlerts'

/**
 * The car's last readings around its picture (04/12), like the BYD app:
 * battery % and mileage across the top, each tyre's pressure beside its wheel (FL FR / RL RR).
 * Values come from the cells the PDI / PM stations write (% SOC, Mileage, Tire Pressure — psi, see tireReadings).
 * Used by Check → ข้อมูล (light card) and the admin car popup's Overview (dark hero card).
 */
export function CarReadings({ cells, children, tone = 'light', className = 'w-full px-4' }: {
  cells?: Record<string, string>
  children: ReactNode
  tone?: 'light' | 'dark'
  className?: string
}) {
  const dark = tone === 'dark'
  const ink = dark ? '#ffffff' : '#0f172a'
  const muted = dark ? 'rgba(255,255,255,0.5)' : 'var(--muted)'
  const faint = dark ? 'rgba(255,255,255,0.28)' : 'var(--faint)'
  const ok = dark ? '#4ade80' : '#16a34a'
  const warn = dark ? '#fbbf24' : '#d97706'
  const bad = dark ? '#f87171' : '#dc2626'

  const socRaw = String(cells?.['% SOC'] ?? '').trim()
  const soc = Number(socRaw.replace(/[^\d.]/g, ''))
  const hasSoc = socRaw !== '' && /\d/.test(socRaw) && Number.isFinite(soc)
  const km = String(cells?.['Mileage'] ?? '').replace(/[^\d.]/g, '')
  // out of range (07/12): battery under 20 %, mileage over 35 km, tyre out of the model's range (WI-OP-02) → red and blinking
  const kmOver = mileageHigh(cells?.['Mileage'])
  const socBad = hasSoc && socLow(soc)
  // 12V battery: first number in the cell (the station form may add a date after it)
  const v12 = String(cells?.['Voltage of 12V'] ?? '').match(/\d+(?:\.\d+)?/)?.[0] ?? ''
  const v12Color = !v12 ? faint : Number(v12) < 12 ? bad : Number(v12) < 12.4 ? warn : ink
  const tires = tireReadings(cells)
  const socColor = !hasSoc ? muted : soc >= 50 ? ok : soc >= SOC_MIN ? warn : bad
  const model = (cells?.['Model name'] || cells?.['Model'] || '').trim()
  const anyTireLow = tires.values.some(v => !!v && tireOff(v, tires.unit, model))

  const Tire = ({ i, label, side }: { i: number; label: string; side: 'l' | 'r' }) => {
    const v = tires.values[i]
    const low = !!v && tireOff(v, tires.unit, model)
    return (
      <div className={`flex flex-col ${side === 'l' ? 'items-end' : 'items-start'}`} data-tire={label}>
        <span className="text-[9.5px] font-bold tracking-wider" style={{ color: muted }}>{label}</span>
        <span className="leading-none whitespace-nowrap">
          <span className={`text-[20px] font-black tabular${low ? ' alarm-blink' : ''}`} style={{ color: low ? bad : v ? ink : faint }} data-tire-low={low || undefined}>{v || '—'}</span>
          {v && <span className="text-[11px] font-bold ml-0.5" style={{ color: muted }}>{tires.unit}</span>}
        </span>
      </div>
    )
  }

  return (
    <div className={className}>
      {/* top bar: battery · mileage */}
      <div className="flex items-start justify-between mb-1">
        <div>
          <div className="flex items-center gap-2" data-soc>
            <div className="relative rounded-[4px]" style={{ width: 34, height: 16, border: `2px solid ${socColor}` }}>
              <div className="absolute left-[2px] top-[2px] bottom-[2px] rounded-[2px]" style={{ width: hasSoc ? Math.max(2, Math.round(26 * Math.min(100, soc) / 100)) : 0, background: socColor }} />
              <div className="absolute -right-[5px] top-[4px] rounded-r-[2px]" style={{ width: 3, height: 6, background: socColor }} />
            </div>
            <span className={`text-[22px] font-black tabular leading-none${socBad ? ' alarm-blink' : ''}`} style={{ color: socColor }} data-soc-low={socBad || undefined}>{hasSoc ? `${soc}%` : '—'}</span>
          </div>
          <div className="flex items-baseline gap-1.5 mt-1.5" data-v12>
            <span className="text-[9.5px] font-bold tracking-wider" style={{ color: muted }}>แบต 12V</span>
            <span className="text-[15px] font-black tabular leading-none" style={{ color: v12Color }}>{v12 || '—'}</span>
            {v12 && <span className="text-[11px] font-bold" style={{ color: muted }}>V</span>}
          </div>
        </div>
        <div className="text-right" data-mileage>
          <span className={`text-[26px] font-black tabular leading-none${kmOver ? ' alarm-blink' : ''}`} style={{ color: kmOver ? bad : ink }}>{km ? Number(km).toLocaleString() : '—'}</span>
          <span className="text-[12px] font-bold ml-1" style={{ color: muted }}>km</span>
          <div className="text-[9.5px] font-bold tracking-wider" style={{ color: kmOver ? bad : muted }} data-mileage-over={kmOver || undefined}>
            {kmOver ? `เลขไมล์ · เกิน ${MILEAGE_MAX_KM} km` : 'เลขไมล์'}
          </div>
        </div>
      </div>
      {/* car with each tyre beside its wheel */}
      <div className="grid items-center" style={{ gridTemplateColumns: '1fr auto 1fr', columnGap: 10 }}>
        <div className="flex flex-col justify-between h-full py-[18%]"><Tire i={0} label="FL" side="l" /><Tire i={2} label="RL" side="l" /></div>
        <div className="flex justify-center">{children}</div>
        <div className="flex flex-col justify-between h-full py-[18%]"><Tire i={1} label="FR" side="r" /><Tire i={3} label="RR" side="r" /></div>
      </div>
      <div className="text-center text-[9.5px] font-bold tracking-wider mt-0.5" style={{ color: anyTireLow ? bad : muted }}>
        {anyTireLow ? `ลมยางนอกเกณฑ์ ${tireRangeText(model, tires.unit)}` : 'ลมยาง (FL / FR / RL / RR)'}
      </div>
    </div>
  )
}
