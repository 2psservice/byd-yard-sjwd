import { useEffect } from 'react'
import { createPortal } from 'react-dom'
import { AlertTriangle, BatteryLow, Gauge, CircleDot } from 'lucide-react'
import { playAlarm, stopSpeaking } from '../lib/alarm'
import { alertsSpeech, type ReadingAlert } from '../lib/readingAlerts'

/**
 * "ค่าผิดปกติ" popup (07/12): battery under 20 %, mileage over 35 km, a tyre out of its model's range (16/12: WI-OP-02).
 * Beeps, reads the problems out in Thai and vibrates when it opens; the bad numbers blink red.
 *  - no onCancel  → a warning to read: one button (after a scan)
 *  - with onCancel → a decision: confirm, or go back (saving the readings, Gate-out)
 * It never closes by itself or by a tap outside — someone has to press a button.
 */
export function ReadingsAlert({ vin, model, alerts, note, confirmLabel, cancelLabel, onConfirm, onCancel }: {
  vin: string
  model?: string
  alerts: ReadingAlert[]
  note?: string
  confirmLabel?: string
  cancelLabel?: string
  onConfirm: () => void
  onCancel?: () => void
}) {
  // beep + the warning read out in Thai; closing the popup stops the voice
  useEffect(() => { playAlarm(alertsSpeech(alerts)); return () => stopSpeaking() }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const icon = (k: ReadingAlert['kind']) => k === 'soc' ? <BatteryLow size={18} /> : k === 'mileage' ? <Gauge size={18} /> : <CircleDot size={18} />
  return createPortal((
    <div className="fixed inset-0 z-[120] flex items-center justify-center p-5" data-readings-alert
      style={{ background: 'rgba(15,23,42,0.62)', backdropFilter: 'blur(4px)' }}>
      <div className="panel-solid w-full max-w-sm text-center fade-up p-5 alarm-frame" style={{ borderTop: '5px solid #dc2626' }}>
        <div className="w-16 h-16 rounded-full flex items-center justify-center mx-auto mb-3 alarm-pulse" style={{ background: 'rgba(220,38,38,0.14)' }}>
          <AlertTriangle size={34} style={{ color: '#dc2626' }} />
        </div>
        <div className="display text-[21px] font-bold" style={{ color: '#b91c1c' }}>ค่าผิดปกติ {alerts.length} รายการ</div>
        <div className="vin text-[13px] mt-1.5 font-bold" style={{ color: 'var(--text)' }}>{vin}</div>
        {model && <div className="text-[12px]" style={{ color: 'var(--muted)' }}>{model}</div>}

        <div className="mt-3 rounded-xl overflow-hidden text-left" style={{ border: '1px solid rgba(220,38,38,0.25)' }}>
          {alerts.map((a, i) => (
            <div key={`${a.kind}${a.wheel ?? ''}`} className="flex items-center gap-2.5 px-3 py-2" data-alert-row={a.kind}
              style={{ background: i % 2 ? 'rgba(220,38,38,0.04)' : 'rgba(220,38,38,0.08)' }}>
              <span className="shrink-0" style={{ color: '#dc2626' }}>{icon(a.kind)}</span>
              <span className="text-[13px] font-semibold flex-1 min-w-0">{a.label}<span className="block text-[11px] font-normal" style={{ color: 'var(--muted)' }}>{a.rule}</span></span>
              <span className="text-[20px] font-black tabular alarm-blink" style={{ color: '#dc2626' }}>{a.value}</span>
            </div>
          ))}
        </div>

        <div className="text-[12.5px] mt-3 leading-relaxed" style={{ color: 'var(--muted)' }}>
          {note ?? 'กรุณาตรวจสอบรถคันนี้ และแจ้งหัวหน้างาน'}
        </div>
        <button className="btn w-full mt-4 py-2.5 font-bold justify-center" data-alert-confirm
          style={{ background: '#dc2626', color: '#fff', border: 'none' }} onClick={onConfirm}>
          {confirmLabel ?? 'รับทราบ'}
        </button>
        {onCancel && (
          <button className="btn btn-ghost w-full mt-2 py-2.5 justify-center" data-alert-cancel onClick={onCancel}>{cancelLabel ?? 'ยกเลิก'}</button>
        )}
      </div>
    </div>
  ), document.body)
}
