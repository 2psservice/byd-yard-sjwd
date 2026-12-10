import { create } from 'zustand'
import type { DefectRow, DefectSheetInfo, ParseResult } from '../lib/excelTracking'

/**
 * The Co-Inspection file Damages → "เทียบไฟล์ Co" compares against (07/12).
 * Set by Import → นำเข้า Co Inspection when an import is confirmed, so the compare needs no second
 * upload; or picked on the Damages tab itself to see the differences before importing.
 * Kept in memory only — the file is tens of MB; after a reload it is picked again.
 */
export interface CoFile {
  fileName: string
  defects: DefectRow[]
  /** VINs the file's Tracking Status sheet says have left */
  goneVins: string[]
  defectSheets: DefectSheetInfo[]
  /** 'import' = imported into the system at `at` · 'picked' = only read on the Damages tab */
  source: 'import' | 'picked'
  at: number
}

export const coFileFrom = (p: ParseResult, fileName: string, source: CoFile['source']): CoFile => ({
  fileName, defects: p.defects, goneVins: (p.gateOutRows ?? []).map((r) => r.vin), defectSheets: p.defectSheets, source, at: Date.now(),
})

export const useCoFile = create<{ file: CoFile | null; set: (f: CoFile | null) => void }>((set) => ({
  file: null,
  set: (file) => set({ file }),
}))

if (import.meta.env.DEV && typeof window !== 'undefined') (window as any).__coFile = useCoFile
