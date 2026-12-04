import { createPortal } from 'react-dom'
import { Gauge } from 'lucide-react'
import { MILEAGE_LIMIT_KM } from '../lib/mileage'

/**
 * "เลขไมล์เกิน 30 Km" popup (04/12).
 *  - no onCancel  → a warning to read: one button (PDI / PM / Final Check after a scan)
 *  - with onCancel → a decision: confirm, or go back (saving a reading, Gate-out)
 * It never closes by itself or by a tap outside — someone has to press a button.
 */
export function MileageWarn({ vin, model, km, confirmLabel, cancelLabel, note, onConfirm, onCancel }: {
  vin: string
  model?: string
  km: number
  /** main button — default "รับทราบ" */
  confirmLabel?: string
  cancelLabel?: string
  note?: string
  onConfirm: () => void
  onCancel?: () => void
}) {
  return createPortal((
    <div className="fixed inset-0 z-[120] flex items-center justify-center p-6" data-mileage-warn
      style={{ background: 'rgba(15,23,42,0.6)', backdropFilter: 'blur(4px)' }}>
      <div className="panel-solid w-full max-w-xs text-center fade-up p-6" style={{ borderTop: '4px solid #dc2626' }}>
        <div className="w-16 h-16 rounded-full flex items-center justify-center mx-auto mb-4 pop" style={{ background: 'rgba(220,38,38,0.12)' }}>
          <Gauge size={34} style={{ color: '#dc2626' }} />
        </div>
        <div className="display text-[21px] font-bold" style={{ color: '#b91c1c' }}>เลขไมล์เกิน {MILEAGE_LIMIT_KM} Km</div>
        <div className="mt-3 leading-none">
          <span className="display text-[44px] font-black tabular" style={{ color: '#dc2626' }}>{km.toLocaleString()}</span>
          <span className="text-[15px] font-bold ml-1.5" style={{ color: 'var(--muted)' }}>km</span>
        </div>
        <div className="vin text-[13px] mt-3 font-bold" style={{ color: 'var(--text)' }}>{vin}</div>
        {model && <div className="text-[12.5px] mt-0.5" style={{ color: 'var(--muted)' }}>{model}</div>}
        <div className="text-[12.5px] mt-3 leading-relaxed" style={{ color: 'var(--muted)' }}>
          {note ?? <>เลขไมล์ไม่ควรเกิน <b style={{ color: '#b91c1c' }}>{MILEAGE_LIMIT_KM} km</b> · กรุณาตรวจสอบ</>}
        </div>
        <button className="btn w-full mt-5 py-2.5 font-bold justify-center" data-mileage-confirm
          style={{ background: '#dc2626', color: '#fff', border: 'none' }} onClick={onConfirm}>
          {confirmLabel ?? 'รับทราบ'}
        </button>
        {onCancel && (
          <button className="btn btn-ghost w-full mt-2 py-2.5 justify-center" data-mileage-cancel onClick={onCancel}>{cancelLabel ?? 'ยกเลิก'}</button>
        )}
      </div>
    </div>
  ), document.body)
}
