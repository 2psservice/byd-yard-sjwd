import { lazy, Suspense, useState, type ReactNode } from 'react'

/**
 * Open a car's full popup (the one Units shows on double-click) from any VIN table (07/12).
 * The Units page is loaded only when someone actually opens a car, so report pages stay light.
 */
const RowDetail = lazy(() => import('../pages/Units').then((m) => ({ default: m.RowDetail })))

export function CarDetailPopup({ vin, onClose }: { vin: string | null; onClose: () => void }) {
  if (!vin) return null
  return (
    <Suspense fallback={null}>
      <RowDetail vin={vin} onClose={onClose} />
    </Suspense>
  )
}

/** true while the person is highlighting text — that click is the end of a copy, not "open the car" */
export const selectingText = () => {
  try { return (window.getSelection()?.toString() ?? '').trim().length > 0 } catch { return false }
}

/** One open-a-car state for a table: rowProps(vin) on each <tr>, then render {popup}. */
export function useCarDetail(): { rowProps: (vin: string) => { onClick: () => void; style: { cursor: string }; title: string }; popup: ReactNode } {
  const [vin, setVin] = useState<string | null>(null)
  return {
    rowProps: (v: string) => ({
      onClick: () => { if (!selectingText()) setVin(v) },
      style: { cursor: 'pointer' },
      title: 'คลิกเพื่อดูข้อมูลรถ · ลากคลุมเพื่อคัดลอก',
    }),
    popup: <CarDetailPopup vin={vin} onClose={() => setVin(null)} />,
  }
}
