import { useRef, useState } from 'react'
import { ChevronsRight, CheckCircle2 } from 'lucide-react'

/**
 * Slide-to-confirm (04/12) — replaces the big "ถึงแล้ว" tap button on the driving screen.
 * A phone in a pocket or a hand resting on the screen taps buttons by accident; dragging the
 * knob all the way to the right does not happen by accident. Let go early and it springs back.
 */
const KNOB = 56
const PAD = 4
/** how far along the track counts as "all the way" */
export const SLIDE_CONFIRM_AT = 0.9
export const slideConfirmed = (x: number, max: number) => max > 0 && x >= max * SLIDE_CONFIRM_AT

export function SlideToConfirm({ label, onConfirm, color = '#16a34a', testId }: {
  label: string
  onConfirm: () => void
  color?: string
  testId?: string
}) {
  const track = useRef<HTMLDivElement>(null)
  const start = useRef<{ px: number } | null>(null)
  const [x, setX] = useState(0)
  const [dragging, setDragging] = useState(false)
  const [done, setDone] = useState(false)
  const max = () => Math.max(0, (track.current?.clientWidth ?? 0) - KNOB - PAD * 2)

  const fire = () => {
    setDone(true); setX(max())
    onConfirm()
    // the screen normally changes on confirm; if it stays (save refused), the knob goes back
    setTimeout(() => { setDone(false); setX(0) }, 900)
  }
  const end = () => {
    if (!start.current) return
    start.current = null; setDragging(false)
    if (slideConfirmed(x, max())) fire(); else setX(0)
  }
  const pct = max() > 0 ? x / max() : 0

  return (
    <div ref={track} data-testid={testId} data-slide-confirm
      className="relative w-full rounded-2xl overflow-hidden select-none"
      style={{ height: KNOB + PAD * 2, background: '#101a30', border: `1.5px solid ${color}`, boxShadow: `0 10px 30px -10px ${color}99` }}>
      {/* filled part behind the knob */}
      <div className="absolute inset-y-0 left-0" style={{ width: x + KNOB + PAD, background: color, opacity: 0.35 + 0.65 * pct, transition: dragging ? 'none' : 'width .25s ease, opacity .25s ease' }} />
      <div className="absolute inset-0 flex items-center justify-center gap-1.5 text-[15.5px] font-bold pointer-events-none"
        style={{ color: '#fff', paddingLeft: KNOB + PAD, paddingRight: 12, opacity: done ? 1 : Math.max(0.15, 1 - pct * 1.4) }}>
        {done ? <><CheckCircle2 size={19} /> ยืนยันแล้ว</> : <span className="truncate">{label}</span>}
      </div>
      <div role="slider" tabIndex={0} aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct * 100)}
        className="absolute rounded-xl flex items-center justify-center"
        style={{
          top: PAD, left: PAD, width: KNOB, height: KNOB, background: color, color: '#fff', touchAction: 'none', cursor: 'grab',
          transform: `translateX(${x}px)`, transition: dragging ? 'none' : 'transform .25s ease',
          boxShadow: '0 4px 14px rgba(0,0,0,0.35)',
        }}
        onPointerDown={(e) => { if (done) return; e.currentTarget.setPointerCapture(e.pointerId); start.current = { px: e.clientX - x }; setDragging(true) }}
        onPointerMove={(e) => { if (start.current) setX(Math.min(max(), Math.max(0, e.clientX - start.current.px))) }}
        onPointerUp={end}
        onPointerCancel={() => { start.current = null; setDragging(false); setX(0) }}
        onKeyDown={(e) => { if ((e.key === 'Enter' || e.key === ' ') && !done) { e.preventDefault(); fire() } }}>
        <ChevronsRight size={26} />
      </div>
    </div>
  )
}
