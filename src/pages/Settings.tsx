/**
 * Settings — admin site management + general app preferences.
 * Sites created/deleted here feed the post-login "Select Site" modal.
 */
import { useMemo, useState } from 'react'
import {
  Settings as SettingsIcon, MapPin, Plus, Trash2, Check, Building2,
  Car, Hash, Search, ChevronLeft, ChevronRight, AlertCircle, Pencil, X,
  ShieldCheck, Wrench, ScanLine, ClipboardCheck,
  Users, ArrowLeftRight, ListChecks, MapPinOff, CalendarX, Layers, Database,
} from 'lucide-react'
import { useYard, useUnits } from '../store/useYard'
import * as db from '../lib/db'
import type { UserRole } from '../types'
import { useTracking, useTrackingRows } from '../store/useTracking'
import { repairMissingStationDates } from '../store/useOps'
import { PageHead, cx } from '../components/ui'

const VIN_RE = /^[A-HJ-NPR-Z0-9]{17}$/i

// readable status for yard-unit-only VINs (mirrors tracking "Car Status" wording)
const UNIT_STATUS_LABEL: Record<string, string> = {
  EXPECTED: 'Pre Gate-in', GATE_IN: 'In Yard', ASSIGNED: 'Moving',
  PARKED: 'Parked', LOADED: 'Loaded', DEPARTED: 'Gate-out',
}

type VinRow = { vin: string; model: string; color: string; status: string }

/**
 * ซ่อมข้อมูล — งานครั้งเดียวที่แอดมินสั่งเอง (ไม่ใช่ตัวกวาดอัตโนมัติ: การเขียนทั้งแถว
 * จากหลายเครื่องพร้อมกันคือต้นเหตุที่ #518 ทำข้อมูลเพี้ยน ดู revertAutoInspectionWrites)
 */
function DataRepair() {
  const { currentSite, sites, toast } = useYard()
  const [busy, setBusy] = useState(false)
  const siteName = sites.find((s) => s.id === currentSite)?.name ?? '—'
  const run = async () => {
    if (!currentSite || busy) return
    if (!window.confirm(`ล้างค่า Final Status / Vin Of Status ที่ตัวเติมอัตโนมัติ (#518) เขียนไว้ ในรถของ ${siteName}?\n(คืนค่าก่อนหน้า — ค่าจากไฟล์ Co และที่คนแก้เองไม่ถูกแตะ)`)) return
    setBusy(true)
    try {
      const n = await useTracking.getState().revertAutoInspectionWrites(currentSite)
      toast('ok', n ? `คืนค่า ${n.toLocaleString()} ช่องในรถของ ${siteName} แล้ว` : `ไม่พบค่าที่ตัวเติมอัตโนมัติเขียนไว้ใน ${siteName}`)
    } finally { setBusy(false) }
  }
  return (
    <section className="panel overflow-hidden mb-4">
      <div className="px-4 py-3 border-b hairline flex items-center gap-2">
        <Wrench size={16} style={{ color: 'var(--brand)' }} />
        <span className="font-semibold text-[14.5px]">ซ่อมข้อมูล</span>
      </div>
      <div className="p-4 flex flex-wrap items-center gap-3">
        <div className="text-[13px] leading-relaxed flex-1" style={{ minWidth: 260, color: 'var(--muted)' }}>
          <b>ล้างค่าที่ตัวเติมสถานะอัตโนมัติ (#518) เขียนไว้</b> — Final Status "Waiting Repair" / Vin Of Status "NG" ที่ถูกเขียนให้รถที่มีแค่ของหาย/ของไม่ครบ
          คืนค่าก่อนหน้าให้รถของยาร์ดที่เลือกอยู่ (<b>{siteName}</b>) ทำทีละยาร์ด
        </div>
        <button id="repair-auto-status" className="btn btn-ghost py-2" disabled={!currentSite || busy} onClick={run}>
          <Wrench size={14} /> {busy ? 'กำลังทำ…' : `ล้างค่าใน ${siteName}`}
        </button>
      </div>
    </section>
  )
}

/**
 * ซ่อมรถ 24 คันที่ 60 RAI ถูกบั๊ก "ไฟล์ระบบกลางประกาศ Gate-out เอง" (แก้ไปแล้ว
 * — ดู repairWrongTransfer) ย้ายเป็น Pre Gate-in ที่ 3D LCB ผิดๆ ทั้งที่ไม่เคย
 * ขยับจริง กดครั้งเดียวคืนค่ารอบเดิมกลับให้ — กดซ้ำได้ ไม่กระทบคันที่แก้ไปแล้ว
 */
function WrongTransferRepair() {
  const { toast } = useYard()
  const [busy, setBusy] = useState(false)
  const run = async () => {
    if (busy) return
    if (!window.confirm('คืนค่ารถ 24 คันที่ 60 RAI ที่ถูกย้ายเป็น Pre Gate-in ที่ 3D LCB ผิดๆ กลับเป็น In Yard ที่ 60 RAI?\n(คืนข้อมูล Gate-in ของรอบเดิมให้ครบ — คันที่แก้ไปแล้วหรือถูก Gate-in จริงที่ 3D LCB ไปแล้วจะไม่ถูกแตะ)')) return
    setBusy(true)
    try {
      const { fixed, skipped } = await useTracking.getState().repairWrongTransfer()
      toast('ok', fixed ? `คืนค่ารถ ${fixed} คันกลับ 60 RAI แล้ว${skipped ? ` · ข้าม ${skipped} คัน (แก้ไปแล้ว/ไม่พบ)` : ''}` : 'ไม่พบคันที่ต้องแก้ (แก้ไปแล้วทั้งหมด หรือไม่พบยาร์ด 60 RAI)')
    } finally { setBusy(false) }
  }
  return (
    <section className="panel overflow-hidden mb-4">
      <div className="px-4 py-3 border-b hairline flex items-center gap-2">
        <Wrench size={16} style={{ color: 'var(--brand)' }} />
        <span className="font-semibold text-[14.5px]">ซ่อมรถที่ย้ายยาร์ดผิด (60 RAI → 3D LCB)</span>
      </div>
      <div className="p-4 flex flex-wrap items-center gap-3">
        <div className="text-[13px] leading-relaxed flex-1" style={{ minWidth: 260, color: 'var(--muted)' }}>
          <b>คืนค่ารถ 24 คันที่ 60 RAI</b> ที่เคยถูกไฟล์ระบบกลางบีบเป็น Gate-out เองแล้วโดนย้ายเป็น Pre Gate-in ที่ 3D LCB ทั้งที่ไม่เคยขยับจริง — กดครั้งเดียวคืนค่ากลับเป็น In Yard ที่ 60 RAI พร้อมข้อมูล Gate-in เดิม
        </div>
        <button id="repair-wrong-transfer" className="btn btn-ghost py-2" disabled={busy} onClick={run}>
          <Wrench size={14} /> {busy ? 'กำลังทำ…' : 'คืนค่า 24 คัน'}
        </button>
      </div>
    </section>
  )
}

/**
 * ซ่อมรถที่ถูกย้ายยาร์ดผิด — แบบวางรายชื่อเอง (ชุด 79 คันที่ 60 RAI และชุดต่อ ๆ ไป)
 * แอดมินวาง VIN ทีละบรรทัด + เลือกยาร์ดที่รถ "ยังจอดอยู่จริง" → คืนรอบของยาร์ดนั้น
 * จาก __trips ลบรอบปลอม/คิวผีที่ปลายทาง ตั้งเป็น In Yard (ดู repairTransfersFor)
 * แล้วถ้ายาร์ดที่เลือกอยู่คือยาร์ดเดียวกัน คืนตำแหน่งจอดจากประวัติการสแกนล่าสุด
 * ต่อให้เลย (repairOrphanPositions) — ไม่ต้องยิงใหม่ทั้งล็อต
 */
function TransferRepairByList() {
  const { currentSite, sites, toast } = useYard()
  const [vinText, setVinText] = useState('')
  const [origin, setOrigin] = useState('')
  const [busy, setBusy] = useState(false)
  const originId = origin || currentSite || ''
  const originName = sites.find((s) => s.id === originId)?.name ?? '—'
  const vins = useMemo(() => [...new Set(vinText.split(/[\s,;]+/).map((v) => v.trim().toUpperCase()).filter((v) => VIN_RE.test(v)))], [vinText])
  const run = async () => {
    if (busy || !originId || !vins.length) return
    if (!window.confirm(`คืนรถ ${vins.length} คัน กลับเป็น In Yard ที่ ${originName}?\n(คืนรอบของ ${originName} จากประวัติ · ลบรอบปลอม/คิวรับรถผีที่ยาร์ดปลายทาง · คันที่ถูกต้องอยู่แล้วจะไม่ถูกแตะ)`)) return
    setBusy(true)
    try {
      const { fixed, skipped } = await useTracking.getState().repairTransfersFor(vins, originId)
      let msg = fixed ? `คืนค่ารถ ${fixed} คันกลับ ${originName} แล้ว${skipped ? ` · ข้าม ${skipped} คัน (ถูกต้องอยู่แล้ว/ไม่พบ)` : ''}` : 'ไม่พบคันที่ต้องแก้ (ถูกต้องอยู่แล้ว หรือไม่พบ VIN)'
      if (fixed && currentSite === originId) {
        const pos = useTracking.getState().repairOrphanPositions()
        msg += ` · คืนตำแหน่งจอด ${pos.fixed} คัน${pos.collided.length ? ` (ชนกัน ${pos.collided.length} คัน)` : ''}`
        if (pos.collided.length) window.alert(`ช่องปลายทางมีรถคันอื่นจอดอยู่แล้ว ต้องแก้เอง:\n\n${pos.collided.map((c) => `${c.vin} → ${c.want}`).join('\n')}`)
      } else if (fixed) {
        msg += ` · สลับไปยาร์ด ${originName} แล้วกด "ซ่อมตำแหน่งที่ไม่มีการสแกน" เพื่อคืนตำแหน่งจอด`
      }
      toast('ok', msg)
      if (fixed) setVinText('')
    } finally { setBusy(false) }
  }
  return (
    <section className="panel overflow-hidden mb-4">
      <div className="px-4 py-3 border-b hairline flex items-center gap-2">
        <Wrench size={16} style={{ color: 'var(--brand)' }} />
        <span className="font-semibold text-[14.5px]">ซ่อมรถที่ถูกย้ายยาร์ดผิด (วางรายชื่อเอง)</span>
      </div>
      <div className="p-4 space-y-3">
        <div className="text-[13px] leading-relaxed" style={{ color: 'var(--muted)' }}>
          รถที่ "เด้ง" เป็น Gate-out ที่ยาร์ดเดิมและไปโผล่เป็น Pre Gate-in ที่ยาร์ดอื่นเองโดยไม่มีใครยิง — วาง VIN ทีละบรรทัด เลือกยาร์ดที่รถยังจอดอยู่จริง แล้วกดคืนค่า
          ถ้ายาร์ดที่เลือกอยู่ตอนนี้คือยาร์ดนั้น จะคืนตำแหน่งจอดจากประวัติการสแกนล่าสุดให้ด้วย
        </div>
        <textarea id="repair-transfer-vins" className="input w-full font-mono text-[12.5px]" rows={5}
          placeholder={'LGXCE4CC3T2265292\nLGXCE4CC0T2265315\n…'} value={vinText} onChange={(e) => setVinText(e.target.value)} />
        <div className="flex flex-wrap items-center gap-3">
          <label className="text-[12.5px] flex items-center gap-2" style={{ color: 'var(--muted)' }}>
            ยาร์ดที่รถยังจอดอยู่จริง
            <select id="repair-transfer-origin" className="input py-1.5" value={originId} onChange={(e) => setOrigin(e.target.value)}>
              {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>
          <span className="text-[12.5px]" style={{ color: 'var(--muted)' }}>{vins.length ? `${vins.length} VIN` : 'ยังไม่มี VIN'}</span>
          <button id="repair-transfer-list" className="btn btn-ghost py-2 ml-auto" disabled={busy || !vins.length || !originId} onClick={run}>
            <Wrench size={14} /> {busy ? 'กำลังทำ…' : `คืนค่า ${vins.length} คันกลับ ${originName}`}
          </button>
        </div>
      </div>
    </section>
  )
}

/**
 * แยกยาร์ดขั้นที่ 1 — ตรวจว่าตาราง station_checks (ช่องร่วมต่อคัน: PDI/PM/FINAL/ค่าวัด) ตรงกับ
 * ช่องในชีตของยาร์ดที่เลือกอยู่หรือยัง (อ่านอย่างเดียว ไม่แก้อะไร) ใช้ยืนยันก่อนสลับการอ่าน
 * ไปใช้ตารางในขั้นถัดไป · "ไม่มีในตาราง" > 0 หลัง backfill = ยังไม่ได้รัน SQL หรือรันไม่ครบ
 */
function StationChecksAudit() {
  const { currentSite, sites } = useYard()
  const [busy, setBusy] = useState(false)
  const [res, setRes] = useState<Awaited<ReturnType<ReturnType<typeof useTracking.getState>['auditStationChecks']>> | null>(null)
  const [err, setErr] = useState('')
  const siteName = sites.find((s) => s.id === currentSite)?.name ?? '—'
  const run = async () => {
    if (busy) return
    setBusy(true); setErr(''); setRes(null)
    try { setRes(await useTracking.getState().auditStationChecks()) }
    catch { setErr('อ่านตารางไม่สำเร็จ — ตรวจสอบว่ารัน supabase-station-checks.sql แล้ว และการเชื่อมต่อปกติ') }
    finally { setBusy(false) }
  }
  return (
    <section className="panel overflow-hidden mb-4">
      <div className="px-4 py-3 border-b hairline flex items-center gap-2">
        <ClipboardCheck size={16} style={{ color: 'var(--brand)' }} />
        <span className="font-semibold text-[14.5px]">ตรวจตาราง station_checks (แยกยาร์ด ขั้นที่ 1)</span>
      </div>
      <div className="p-4 space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="text-[13px] leading-relaxed flex-1" style={{ minWidth: 260, color: 'var(--muted)' }}>
            เทียบช่องร่วมต่อคัน (PDI/RE-PDI · PM · Final check · ค่าวัด · สถานะตรวจ) ในชีตของ <b>{siteName}</b> กับตาราง <code>station_checks</code> — อ่านอย่างเดียว ไม่แก้อะไร
          </div>
          <button id="audit-station-checks" className="btn btn-ghost py-2" disabled={busy || !currentSite} onClick={run}>
            <ClipboardCheck size={14} /> {busy ? 'กำลังตรวจ…' : `ตรวจ ${siteName}`}
          </button>
        </div>
        {err && <div className="text-[12.5px]" style={{ color: '#b91c1c' }}>{err}</div>}
        {res && (
          <div data-testid="station-checks-audit" className="text-[12.5px] space-y-1">
            <div>แถวชีต {res.rows.toLocaleString()} · ช่องร่วมที่มีค่า {res.sheetCells.toLocaleString()} · <b style={{ color: '#15803d' }}>ตรงกัน {res.equal.toLocaleString()}</b> · <b style={{ color: res.missingInTable ? '#b91c1c' : 'inherit' }}>ไม่มีในตาราง {res.missingInTable.toLocaleString()}</b> · <b style={{ color: res.differ ? '#b91c1c' : 'inherit' }}>ค่าต่าง {res.differ.toLocaleString()}</b> · มีเฉพาะในตาราง {res.onlyInTable.toLocaleString()}</div>
            {res.samples.length > 0 && (
              <div className="max-h-48 overflow-y-auto border hairline rounded-lg p-2 font-mono text-[11.5px]">
                {res.samples.map((x, i) => <div key={i}>{x.vin} · {x.key}: ชีต "{x.sheet}" / ตาราง "{x.table}"</div>)}
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  )
}

/**
 * ซ่อมรถที่ตำแหน่งในผัง (block/row/slot) ไม่ตรงกับบรรทัดประวัติ "Location"
 * ล่าสุดของคันนั้น — เช่นรถที่เคยถูกปุ่ม "จัดจอดอัตโนมัติ" (ลบไปแล้ว) ย้ายไปโดย
 * ไม่บันทึกประวัติ ดู repairOrphanPositions ทำทีละไซต์ (ไซต์ที่เลือกอยู่)
 */
function OrphanPositionRepair() {
  const { currentSite, sites, toast } = useYard()
  const [busy, setBusy] = useState(false)
  const siteName = sites.find((s) => s.id === currentSite)?.name ?? '—'
  const run = async () => {
    if (!currentSite || busy) return
    if (!window.confirm(`ถอยตำแหน่งรถของ ${siteName} ที่ไม่ตรงกับประวัติการสแกนล่าสุด กลับไปตำแหน่งที่มีคนบันทึกไว้จริง?\n(ไม่นับรถที่บล็อก WCL · คันที่ช่องปลายทางมีรถอื่นจอดอยู่แล้วจะไม่ถูกแตะ)`)) return
    setBusy(true)
    try {
      const { fixed, collided, skipped } = useTracking.getState().repairOrphanPositions()
      toast('ok', fixed
        ? `ถอยตำแหน่งรถ ${fixed} คันใน ${siteName} กลับแล้ว${collided.length ? ` · ชนกัน ${collided.length} คัน (ดูรายละเอียด)` : ''}`
        : `ไม่พบตำแหน่งที่ต้องแก้ใน ${siteName}${collided.length ? ` · ชนกัน ${collided.length} คัน (ดูรายละเอียด)` : ''}`)
      if (collided.length) {
        window.alert(`ช่องปลายทางมีรถคันอื่นจอดอยู่แล้ว ต้องแก้เอง:\n\n${collided.map((c) => `${c.vin} → ${c.want}`).join('\n')}`)
      }
    } finally { setBusy(false) }
  }
  return (
    <section className="panel overflow-hidden mb-4">
      <div className="px-4 py-3 border-b hairline flex items-center gap-2">
        <Wrench size={16} style={{ color: 'var(--brand)' }} />
        <span className="font-semibold text-[14.5px]">ซ่อมตำแหน่งที่ไม่มีการสแกน</span>
      </div>
      <div className="p-4 flex flex-wrap items-center gap-3">
        <div className="text-[13px] leading-relaxed flex-1" style={{ minWidth: 260, color: 'var(--muted)' }}>
          <b>ถอยตำแหน่งรถของ {siteName}</b> ที่ตำแหน่งปัจจุบันในผังไม่ตรงกับประวัติการสแกนย้ายล่าสุด (เช่น เคยถูกปุ่มจัดจอดอัตโนมัติที่ถูกลบไปแล้วย้ายโดยไม่บันทึก) กลับไปตำแหน่งที่มีคนบันทึกไว้จริง — ไม่แตะรถที่บล็อก WCL หรือช่องปลายทางมีรถอื่นจอดอยู่แล้ว
        </div>
        <button id="repair-orphan-positions" className="btn btn-ghost py-2" disabled={!currentSite || busy} onClick={run}>
          <Wrench size={14} /> {busy ? 'กำลังทำ…' : `ซ่อมตำแหน่งใน ${siteName}`}
        </button>
      </div>
    </section>
  )
}

/**
 * ซ่อมวันที่ตรวจ PDI/PM/FINAL ที่หายไปเงียบๆ ตอนแถวชีต tracking ของรถคันนั้น
 * ยังไม่ทันซิงก์มาที่เครื่องที่บันทึก (checkedAt/result ยังอยู่ในคิวงานครบ
 * แต่วันที่ไม่เคยถูกเขียนลงชีต) ดู repairMissingStationDates — ทำทุกไซต์พร้อมกัน
 * (คิวงานไม่ได้แยกไซต์ชัดเจนเท่าตำแหน่งจอด) ค่าที่วัดได้ (SOC/แรงดัน/เลขไมล์/
 * ลมยาง) กู้คืนไม่ได้ด้วยเครื่องมือนี้ — ไม่เคยถูกเก็บไว้ที่ไหนอื่นนอกจากชีตที่
 * เขียนไม่สำเร็จ ต้องแจ้งทีมวัดค่าใหม่แยกต่างหาก
 */
function StationDateRepair() {
  const { toast } = useYard()
  const [busy, setBusy] = useState(false)
  const run = () => {
    if (busy) return
    if (!window.confirm('ซ่อมวันที่ตรวจ PDI/PM/FINAL ที่หายไป (ตรวจจริงแล้วแต่วันที่ไม่ถูกบันทึก) ทุกไซต์?\n(คืนเฉพาะวันที่ตรวจ + ผล — ค่า SOC/แรงดัน/เลขไมล์/ลมยางกู้คืนไม่ได้ ต้องวัดใหม่)')) return
    setBusy(true)
    try {
      const { fixed, skipped } = repairMissingStationDates()
      toast('ok', fixed ? `คืนวันที่ตรวจ ${fixed} คันแล้ว${skipped ? ` · ข้าม ${skipped} คัน (แถวชีตยังไม่มา/แก้ไปแล้ว)` : ''}` : 'ไม่พบคันที่ต้องแก้ (แก้ไปแล้วทั้งหมด หรือแถวชีตยังไม่ซิงก์มา)')
    } finally { setBusy(false) }
  }
  return (
    <section className="panel overflow-hidden mb-4">
      <div className="px-4 py-3 border-b hairline flex items-center gap-2">
        <Wrench size={16} style={{ color: 'var(--brand)' }} />
        <span className="font-semibold text-[14.5px]">ซ่อมวันที่ตรวจ PDI/PM/FINAL ที่หายไป</span>
      </div>
      <div className="p-4 flex flex-wrap items-center gap-3">
        <div className="text-[13px] leading-relaxed flex-1" style={{ minWidth: 260, color: 'var(--muted)' }}>
          <b>คืนวันที่ตรวจ + ผล (OK/NG)</b> ให้รถที่ตรวจ PDI/PM/FINAL จริงแล้ว (มี Defect/Event log ยืนยัน) แต่วันที่ตรวจในชีตหาย เพราะเครื่องที่บันทึกยังไม่ได้โหลดแถวชีตของคันนั้นตอนกด Save — ทำทุกไซต์พร้อมกัน
          <br /><span style={{ color: '#dc2626' }}>ค่า SOC / แรงดัน / เลขไมล์ / ลมยาง กู้คืนไม่ได้ ต้องแจ้งทีมวัดใหม่</span>
        </div>
        <button id="repair-station-dates" className="btn btn-ghost py-2" disabled={busy} onClick={run}>
          <Wrench size={14} /> {busy ? 'กำลังทำ…' : 'ซ่อมวันที่ตรวจ'}
        </button>
      </div>
    </section>
  )
}

/**
 * รถซ้อนช่องกัน (สองคันถูกบันทึกไว้ที่บล็อก/แถว/ช่องเดียวกัน) — เคยมีตัวกวาด
 * อัตโนมัติรันเองทุกครั้งที่ units เปลี่ยน แต่ส่วนใหญ่ที่ "ดูเหมือน" ชนกันไม่ใช่
 * การชนกันจริง (เครื่องแค่ยังไม่รู้ว่ารถถูกย้ายไปที่อื่นแล้ว) รันเองเงียบๆ จึง
 * เขียนรถกลับเข้าเลนที่มันออกไปแล้วจริง — ตำแหน่ง/โลเคชั่นต้องมาจากข้อมูลที่
 * กรอกเข้าไปจริงเท่านั้น ตอนนี้ต้องกดเองเท่านั้น ดู dedupeSlots ใน useYard.ts
 * (ยังยืนยันกับคลาวด์ก่อนขยับเหมือนเดิมทุกประการ)
 */
function StackedSlotRepair() {
  const { toast } = useYard()
  const [busy, setBusy] = useState(false)
  const run = async () => {
    if (busy) return
    if (!window.confirm('ตรวจรถที่ถูกบันทึกจอดซ้อนช่องกัน (บล็อก/แถว/ช่องเดียวกัน) ทุกไซต์ แล้วจัดคันที่ใหม่ในแถวเดิมให้?\n(ยืนยันกับคลาวด์ก่อนขยับทุกครั้ง — ไม่ย้ายคันที่ไม่ได้ซ้อนกันจริง)')) return
    setBusy(true)
    try {
      const n = await useYard.getState().dedupeSlots()
      toast('ok', n ? `จัดคันที่ใหม่ให้รถซ้อนช่องกัน ${n} คันแล้ว` : 'ไม่พบรถที่ซ้อนช่องกัน')
    } finally { setBusy(false) }
  }
  return (
    <section className="panel overflow-hidden mb-4">
      <div className="px-4 py-3 border-b hairline flex items-center gap-2">
        <Wrench size={16} style={{ color: 'var(--brand)' }} />
        <span className="font-semibold text-[14.5px]">ซ่อมรถซ้อนช่องกัน</span>
      </div>
      <div className="p-4 flex flex-wrap items-center gap-3">
        <div className="text-[13px] leading-relaxed flex-1" style={{ minWidth: 260, color: 'var(--muted)' }}>
          <b>จัดคันที่ใหม่ในแถวเดิม</b> ให้รถที่ถูกบันทึกจอดช่องเดียวกันซ้อนกัน (เช่น สองเครื่องยิงช่องเดียวกันตอนข้อมูลยังไม่ทันซิงก์) ทุกไซต์ — ยืนยันกับคลาวด์ก่อนขยับทุกครั้ง คันที่ไม่ได้ซ้อนกันจริงจะไม่ถูกแตะ
        </div>
        <button id="repair-stacked-slots" className="btn btn-ghost py-2" disabled={busy} onClick={run}>
          <Wrench size={14} /> {busy ? 'กำลังทำ…' : 'ซ่อมรถซ้อนช่องกัน'}
        </button>
      </div>
    </section>
  )
}

function VinManager() {
  const trackingRows = useTrackingRows()
  const units = useUnits()
  const { addRow, deleteRows } = useTracking()
  const removeUnit = useYard(s => s.removeUnit)

  // merge VINs from tracking rows AND yard units so anything in the system is listed
  const rows = useMemo<VinRow[]>(() => {
    const map = new Map<string, VinRow>()
    for (const r of trackingRows) {
      map.set(r.vin, {
        vin: r.vin,
        model: r.cells['Model name'] ?? r.cells['Model'] ?? '—',
        color: r.cells['Color'] ?? '—',
        status: r.cells['Car Status'] ?? 'Pre Gate-in',
      })
    }
    for (const u of units) {
      if (map.has(u.vin)) continue
      map.set(u.vin, {
        vin: u.vin,
        model: u.modelName || u.model || '—',
        color: u.color || '—',
        status: UNIT_STATUS_LABEL[u.status] ?? u.status,
      })
    }
    return [...map.values()]
  }, [trackingRows, units])
  const [q, setQ] = useState('')
  const [newVin, setNewVin] = useState('')
  const [newModel, setNewModel] = useState('')
  const [newColor, setNewColor] = useState('')
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [err, setErr] = useState('')
  const PAGE = 15

  const filtered = useMemo(() => {
    const qs = q.trim().toUpperCase()
    if (!qs) return rows
    return rows.filter(r =>
      r.vin.includes(qs) ||
      r.model.toUpperCase().includes(qs) ||
      r.color.toUpperCase().includes(qs),
    )
  }, [rows, q])

  const searching = q.trim().length > 0 // show the list only while searching, to save space
  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE))
  const pageRows = filtered.slice((page - 1) * PAGE, page * PAGE)

  const vinInput = newVin.trim().toUpperCase()
  const vinValid = VIN_RE.test(vinInput)

  const yardMode = db.getCarsMode() === 'yard_cars'
  const sites = useYard(s => s.sites)
  const doAdd = async () => {
    if (!vinInput) { setErr('กรุณาใส่เลข VIN'); return }
    if (!vinValid) { setErr('VIN ต้องเป็นตัวอักษร/ตัวเลข 17 หลัก'); return }
    // yard_cars: รายการนี้มีแค่รถของยาร์ดนี้ — ถามคลาวด์ก่อนว่ารถมีอยู่ที่ยาร์ดอื่นไหม (กันสร้างคันซ้ำ)
    if (yardMode) {
      let found: Awaited<ReturnType<typeof db.fetchTrackingRowsByVins>>
      try { found = await db.fetchTrackingRowsByVins([vinInput]) } catch { setErr('ตรวจกับระบบไม่ได้ (ออฟไลน์?) ลองใหม่'); return }
      const live = found.find(r => !r.deletedAt)
      if (live) { setErr(`VIN ${vinInput} มีในระบบแล้ว (${sites.find(x => x.id === live.site)?.name ?? live.site ?? 'ไม่รู้ยาร์ด'})`); return }
    }
    const ok = addRow(vinInput, {
      ...(newModel.trim() ? { 'Model name': newModel.trim() } : {}),
      ...(newColor.trim() ? { 'Color': newColor.trim() } : {}),
    })
    if (!ok) { setErr(`VIN ${vinInput} มีในระบบแล้ว`); return }
    setNewVin(''); setNewModel(''); setNewColor(''); setErr('')
  }

  const doDelete = (vin: string) => {
    if (!confirm(`ลบ VIN ${vin} ออกจากระบบ?`)) return
    deleteRows([vin])      // tracking store + IndexedDB
    removeUnit(vin)        // yard units + trips
    setSelected(s => { const n = new Set(s); n.delete(vin); return n })
  }

  const doDeleteSelected = () => {
    if (!selected.size) return
    if (!confirm(`ลบ ${selected.size} VIN ที่เลือก?`)) return
    const vins = [...selected]
    deleteRows(vins)
    vins.forEach(removeUnit)
    setSelected(new Set())
  }

  const toggleSelect = (vin: string) =>
    setSelected(s => { const n = new Set(s); n.has(vin) ? n.delete(vin) : n.add(vin); return n })

  const toggleAll = () => {
    if (pageRows.every(r => selected.has(r.vin)))
      setSelected(s => { const n = new Set(s); pageRows.forEach(r => n.delete(r.vin)); return n })
    else
      setSelected(s => { const n = new Set(s); pageRows.forEach(r => n.add(r.vin)); return n })
  }

  const allChecked = pageRows.length > 0 && pageRows.every(r => selected.has(r.vin))

  return (
    <section className="panel overflow-hidden mb-4">
      <div className="px-4 py-3 border-b hairline flex items-center gap-2">
        <Hash size={16} style={{ color: 'var(--brand)' }} />
        <span className="font-semibold text-[14.5px]">จัดการ VIN</span>
        <span className="badge ml-auto" style={{ color: 'var(--brand)', background: 'var(--brand-soft, #eef4ff)' }}>{rows.length} รายการ{yardMode ? ' (ยาร์ดนี้)' : ''}</span>
      </div>

      {/* add new VIN */}
      <div className="p-4 border-b hairline" style={{ background: 'var(--app-bg)' }}>
        <div className="text-[11px] font-bold uppercase tracking-wider mb-2" style={{ color: 'var(--muted)' }}>เพิ่ม VIN ใหม่</div>
        <div className="flex flex-wrap gap-2 items-start">
          <div className="flex-1" style={{ minWidth: 200 }}>
            <input
              className="input py-2 text-[13.5px] w-full vin uppercase"
              placeholder="เลข VIN 17 หลัก"
              maxLength={17}
              value={newVin}
              onChange={e => { setNewVin(e.target.value); setErr('') }}
              onKeyDown={e => e.key === 'Enter' && void doAdd()}
            />
            {newVin.trim() && !vinValid && (
              <div className="text-[11.5px] mt-1 flex items-center gap-1" style={{ color: '#dc2626' }}>
                <AlertCircle size={11} /> ต้องเป็นตัวอักษร/ตัวเลข 17 หลัก (ไม่รวม I, O, Q)
              </div>
            )}
          </div>
          <input className="input py-2 text-[13.5px]" style={{ width: 150 }} placeholder="รุ่น (ถ้ามี)" value={newModel} onChange={e => setNewModel(e.target.value)} onKeyDown={e => e.key === 'Enter' && void doAdd()} />
          <input className="input py-2 text-[13.5px]" style={{ width: 120 }} placeholder="สี (ถ้ามี)" value={newColor} onChange={e => setNewColor(e.target.value)} onKeyDown={e => e.key === 'Enter' && void doAdd()} />
          <button className="btn btn-primary px-4 py-2 shrink-0" onClick={() => void doAdd()} disabled={!vinInput}>
            <Plus size={15} /> เพิ่ม VIN
          </button>
        </div>
        {err && <div className="text-[12px] mt-2 flex items-center gap-1" style={{ color: '#dc2626' }}><AlertCircle size={13} />{err}</div>}
      </div>

      {/* search + bulk delete */}
      <div className="px-4 py-3 border-b hairline flex items-center gap-3" style={{ background: 'var(--app-bg)' }}>
        <div className="relative flex-1 max-w-xs">
          <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--muted)' }} />
          <input className="input py-1.5 text-[13px] w-full" style={{ paddingLeft: 30 }} placeholder="ค้นหา VIN / รุ่น / สี…"
            value={q} onChange={e => { setQ(e.target.value); setPage(1) }} />
        </div>
        <div className="text-[12.5px]" style={{ color: 'var(--muted)' }}>{filtered.length} รายการ</div>
        {selected.size > 0 && (
          <button className="btn px-3 py-1.5 text-[12.5px] font-semibold" onClick={doDeleteSelected}
            style={{ background: 'rgba(220,38,38,0.08)', color: '#dc2626', border: '1px solid rgba(220,38,38,0.2)' }}>
            <Trash2 size={13} /> ลบ {selected.size} รายการ
          </button>
        )}
      </div>

      {/* VIN list — shown only while searching, to save space */}
      {searching ? (
      <>
      <div className="overflow-x-auto">
        <table className="w-full text-[12.5px]">
          <thead>
            <tr style={{ background: 'var(--chip)' }}>
              <th className="px-4 py-2.5 w-10">
                <input type="checkbox" checked={allChecked} onChange={toggleAll} className="cursor-pointer" />
              </th>
              {['VIN', 'รุ่น', 'สี', 'Car Status', ''].map(h => (
                <th key={h} className="text-left px-3 py-2.5 font-bold text-[11.5px]" style={{ color: 'var(--muted)' }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {pageRows.length === 0 ? (
              <tr><td colSpan={6} className="text-center py-10" style={{ color: 'var(--faint)' }}>ไม่พบข้อมูล</td></tr>
            ) : pageRows.map((r, i) => (
              <tr key={r.vin} className="border-t hover:bg-chip transition-colors" style={{ borderColor: 'var(--line)', background: selected.has(r.vin) ? 'var(--brand-soft,#eef4ff)' : i % 2 === 1 ? 'var(--panel-2)' : undefined }}>
                <td className="px-4 py-2.5">
                  <input type="checkbox" checked={selected.has(r.vin)} onChange={() => toggleSelect(r.vin)} className="cursor-pointer" />
                </td>
                <td className="px-3 py-2.5 font-mono font-semibold" style={{ color: 'var(--brand)', letterSpacing: '0.03em' }}>{r.vin}</td>
                <td className="px-3 py-2.5" style={{ color: 'var(--text)' }}>{r.model}</td>
                <td className="px-3 py-2.5" style={{ color: 'var(--muted)' }}>{r.color}</td>
                <td className="px-3 py-2.5">
                  <span className="badge text-[11px]" style={{ background: 'var(--chip)', color: 'var(--muted)' }}>
                    {r.status}
                  </span>
                </td>
                <td className="px-3 py-2.5">
                  <button onClick={() => doDelete(r.vin)} className="btn p-1.5" title="ลบ VIN นี้"
                    style={{ color: '#dc2626', background: 'rgba(220,38,38,0.07)' }}>
                    <Trash2 size={13} />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* pagination */}
      <div className="flex items-center justify-between px-4 py-3 border-t hairline">
        <div className="text-[12px]" style={{ color: 'var(--muted)' }}>แสดง {Math.min(PAGE, pageRows.length)} จาก {filtered.length} รายการ</div>
        <div className="flex items-center gap-2">
          <button className="btn p-1.5" disabled={page <= 1} onClick={() => setPage(p => p - 1)}><ChevronLeft size={14} /></button>
          <span className="text-[12.5px] font-semibold px-1">{page} / {totalPages}</span>
          <button className="btn p-1.5" disabled={page >= totalPages} onClick={() => setPage(p => p + 1)}><ChevronRight size={14} /></button>
        </div>
      </div>
      </>
      ) : (
        <div className="px-4 py-12 text-center">
          <Search size={30} className="mx-auto mb-2.5" style={{ color: 'var(--faint)', opacity: 0.6 }} />
          <div className="text-[14px] font-semibold" style={{ color: 'var(--muted)' }}>พิมพ์ในช่องค้นหาเพื่อแสดงรายการ VIN</div>
          <div className="text-[12.5px] mt-1" style={{ color: 'var(--faint)' }}>ค้นหาด้วยเลข VIN · รุ่น · สี — มีทั้งหมด {rows.length.toLocaleString()} รายการ</div>
        </div>
      )}
    </section>
  )
}

// ── Role metadata ──────────────────────────────────────────────
const ROLES: { value: UserRole; label: string; desc: string; icon: React.ReactNode; color: string; bg: string }[] = [
  { value: 'admin',      label: 'Admin',       desc: 'เข้าถึงทุกหน้า ตั้งค่าระบบได้',           icon: <ShieldCheck size={14} />,    color: '#7c3aed', bg: '#ede9fe' },
  { value: 'driver',     label: 'Driver',      desc: 'หน้า YardOps + ประวัติการขับ',            icon: <Car size={14} />,            color: '#2563eb', bg: '#dbeafe' },
  { value: 'walkAround', label: 'Walk Around', desc: 'Gate In/Out และตรวจสภาพรถ',              icon: <ScanLine size={14} />,       color: '#0d9488', bg: '#ccfbf1' },
  { value: 'pmPdiFinal', label: 'PM/PDI/Final',desc: 'ตรวจคุณภาพ PDI และอนุมัติ Final',        icon: <ClipboardCheck size={14} />, color: '#d97706', bg: '#fef3c7' },
  { value: 'mechanic',   label: 'ช่างซ่อม',    desc: 'รับงานซ่อม บันทึก Damage',               icon: <Wrench size={14} />,         color: '#dc2626', bg: '#fee2e2' },
]
const roleOf = (v: UserRole) => ROLES.find(r => r.value === v) ?? ROLES[1]

/** Password strength, WordPress-style: one label + a coloured bar under the box. */
function pwStrength(p: string): { label: string; pct: number; color: string; bg: string } {
  if (!p) return { label: '', pct: 0, color: 'var(--muted)', bg: 'var(--chip)' }
  let score = 0
  if (p.length >= 8) score++
  if (p.length >= 12) score++
  if (/[a-z]/.test(p) && /[A-Z]/.test(p)) score++
  if (/\d/.test(p)) score++
  if (/[^A-Za-z0-9]/.test(p)) score++
  if (score <= 1) return { label: 'อ่อนมาก', pct: 25, color: '#b91c1c', bg: '#fee2e2' }
  if (score === 2) return { label: 'อ่อน',    pct: 45, color: '#b45309', bg: '#fef3c7' }
  if (score === 3) return { label: 'ปานกลาง', pct: 70, color: '#a16207', bg: '#fef9c3' }
  return { label: 'แข็งแรง', pct: 100, color: '#15803d', bg: '#dcfce7' }
}

/** A password the yard can actually read off a screen and type on a phone —
 *  no 0/O, 1/l/I lookalikes, and drawn from the OS random source. */
function makePassword(len = 12): string {
  const set = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789@#%'
  const buf = new Uint32Array(len)
  crypto.getRandomValues(buf)
  return [...buf].map(n => set[n % set.length]).join('')
}

type BulkAction = '' | 'delete' | 'activate' | 'deactivate'

/**
 * Users — laid out like the WordPress Users screen the office already knows:
 * a title with "Add New" beside it, role filter links carrying live counts,
 * bulk actions over a checkbox table, and per-row Edit/Delete links that
 * appear under the name on hover. Adding and editing open the same full form
 * (WordPress's "Add New User" screen), so every field has a real label instead
 * of a placeholder that vanishes the moment you type.
 */
function UserManager() {
  const appUsers        = useYard(s => s.appUsers)
  const addAppUser      = useYard(s => s.addAppUser)
  const updateAppUser   = useYard(s => s.updateAppUser)
  const removeAppUser   = useYard(s => s.removeAppUser)
  const meId            = useYard(s => s.loggedInUserId)

  // 'list' = the table · 'form' = add/edit screen (editId null ⇒ adding)
  const [screen, setScreen] = useState<'list' | 'form'>('list')
  const [editId, setEditId] = useState<string | null>(null)
  const [fName, setFName]   = useState('')
  const [fUser, setFUser]   = useState('')
  const [fPass, setFPass]   = useState('')
  const [fRole, setFRole]   = useState<UserRole>('driver')
  const [showPw, setShowPw] = useState(false)
  const [err, setErr]       = useState('')
  const [notice, setNotice] = useState<{ text: string; linkId?: string } | null>(null)

  const [filter, setFilter] = useState<'all' | UserRole>('all')
  const [q, setQ]           = useState('')
  const [sel, setSel]       = useState<Set<string>>(new Set())
  const [bulk, setBulk]     = useState<BulkAction>('')
  const [bulkRole, setBulkRole] = useState<UserRole | ''>('')

  // usernames are login identities — compare case-insensitively so "TEST" and
  // "test" are treated as the same account, not two different (one unreachable)
  const sameUsername = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

  const shown = useMemo(() => {
    const s = q.trim().toLowerCase()
    return appUsers.filter(u =>
      (filter === 'all' || u.role === filter) &&
      (!s || u.name.toLowerCase().includes(s) || (u.username || '').toLowerCase().includes(s)),
    )
  }, [appUsers, filter, q])

  const openAdd = () => {
    setEditId(null); setFName(''); setFUser(''); setFPass(''); setFRole('driver')
    setShowPw(false); setErr(''); setNotice(null); setScreen('form')
  }
  const openEdit = (id: string) => {
    const u = appUsers.find(x => x.id === id)
    if (!u) return
    // the password box starts EMPTY — what is stored is a hash, never shown;
    // leaving it blank keeps the current password
    setEditId(u.id); setFName(u.name); setFUser(u.username); setFPass(''); setFRole(u.role)
    setShowPw(false); setErr(''); setNotice(null); setScreen('form')
  }

  const submit = async () => {
    const n = fName.trim(), un = fUser.trim()
    if (!un) { setErr('กรุณาใส่ Username'); return }
    if (!n)  { setErr('กรุณาใส่ชื่อ-นามสกุล'); return }
    if (appUsers.some(u => u.id !== editId && sameUsername(u.username, un))) { setErr(`Username "${un}" ถูกใช้แล้ว`); return }
    if (appUsers.some(u => u.id !== editId && u.name === n)) { setErr(`มีชื่อ "${n}" อยู่แล้ว`); return }
    if (editId) {
      updateAppUser(editId, {
        name: n, role: fRole, username: un,
        ...(fPass ? { password: fPass } : {}), // blank = keep current · เซิร์ฟเวอร์ hash ให้
      })
      setNotice({ text: `บันทึกผู้ใช้ "${n}" แล้ว`, linkId: editId })
    } else {
      if (!fPass) { setErr('กรุณาตั้งรหัสผ่าน'); return }
      addAppUser(n, fRole, un, fPass) // ส่งผ่าน HTTPS ไปฟังก์ชันที่เซิร์ฟเวอร์ ซึ่ง hash ก่อนเก็บ
      setNotice({ text: `สร้างผู้ใช้ "${n}" แล้ว` })
    }
    setErr(''); setScreen('list')
  }

  const doDelete = (u: { id: string; name: string }) => {
    if (u.id === meId) return // guarded in the UI too — this is the last line
    if (!confirm(`ลบผู้ใช้ "${u.name}" ?\n\nบัญชีนี้จะเข้าสู่ระบบไม่ได้อีก`)) return
    removeAppUser(u.id)
    setSel(s => { const x = new Set(s); x.delete(u.id); return x })
    setNotice({ text: `ลบผู้ใช้ "${u.name}" แล้ว` })
  }

  const selectable = shown.filter(u => u.id !== meId) // your own row is never bulk-actionable
  const allChecked = selectable.length > 0 && selectable.every(u => sel.has(u.id))
  const toggleAll = () => setSel(s => {
    const x = new Set(s)
    if (allChecked) selectable.forEach(u => x.delete(u.id))
    else selectable.forEach(u => x.add(u.id))
    return x
  })

  const applyBulk = () => {
    const ids = [...sel]
    if (!bulk || !ids.length) return
    if (bulk === 'delete') {
      if (!confirm(`ลบผู้ใช้ ${ids.length} คนที่เลือก?`)) return
      ids.forEach(removeAppUser)
      setNotice({ text: `ลบผู้ใช้ ${ids.length} คนแล้ว` })
    } else {
      const active = bulk === 'activate'
      ids.forEach(id => updateAppUser(id, { active }))
      setNotice({ text: `${active ? 'เปิด' : 'ปิด'}ใช้งาน ${ids.length} บัญชีแล้ว` })
    }
    setSel(new Set()); setBulk('')
  }

  const applyRole = () => {
    const ids = [...sel]
    if (!bulkRole || !ids.length) return
    ids.forEach(id => updateAppUser(id, { role: bulkRole }))
    setNotice({ text: `เปลี่ยนสิทธิ ${ids.length} บัญชีเป็น ${roleOf(bulkRole).label} แล้ว` })
    setSel(new Set()); setBulkRole('')
  }

  const countAll = appUsers.length
  const countOf = (r: UserRole) => appUsers.filter(u => u.role === r).length

  // ── Add / Edit screen ───────────────────────────────────────────────────
  if (screen === 'form') {
    const st = pwStrength(fPass)
    const editing = !!editId
    return (
      <section className="panel overflow-hidden mb-4">
        <div className="px-5 pt-4 pb-3 border-b hairline">
          <button className="btn btn-ghost px-2.5 py-1.5 text-[12.5px] mb-2" onClick={() => { setScreen('list'); setErr('') }}>
            <ChevronLeft size={14} /> กลับไปรายชื่อผู้ใช้
          </button>
          <h2 className="text-[20px] font-bold leading-tight">{editing ? 'แก้ไขผู้ใช้' : 'เพิ่มผู้ใช้ใหม่'}</h2>
          <div className="text-[12.5px] mt-0.5" style={{ color: 'var(--muted)' }}>
            {editing ? 'แก้ไขข้อมูลบัญชีและสิทธิการใช้งาน' : 'สร้างบัญชีใหม่สำหรับเข้าใช้งานระบบ'}
          </div>
        </div>

        <div className="p-5">
          {err && (
            <div className="mb-4 px-4 py-2.5 text-[13px] flex items-center gap-2 rounded-md"
              style={{ background: '#fef2f2', color: '#b91c1c', borderLeft: '4px solid #dc2626' }}>
              <AlertCircle size={14} /> {err}
            </div>
          )}

          <FormRow label="Username" required>
            <input className="input py-2 text-[13.5px] w-full" style={{ maxWidth: 340 }} autoFocus
              value={fUser} onChange={e => { setFUser(e.target.value); setErr('') }}
              onKeyDown={e => e.key === 'Enter' && submit()} />
            <div className="text-[11.5px] mt-1" style={{ color: 'var(--muted)' }}>ชื่อที่ใช้เข้าสู่ระบบ (ตัวพิมพ์เล็ก-ใหญ่ถือว่าเหมือนกัน)</div>
          </FormRow>

          <FormRow label="ชื่อ-นามสกุล" required>
            <input className="input py-2 text-[13.5px] w-full" style={{ maxWidth: 340 }}
              value={fName} onChange={e => { setFName(e.target.value); setErr('') }}
              onKeyDown={e => e.key === 'Enter' && submit()} />
            <div className="text-[11.5px] mt-1" style={{ color: 'var(--muted)' }}>ชื่อที่แสดงในระบบ เช่น ผู้บันทึก Gate-in / ผู้ตรวจ PDI</div>
          </FormRow>

          <FormRow label="รหัสผ่าน" required={!editing}>
            <button className="btn px-3 py-1.5 text-[12.5px] mb-2" onClick={() => { setFPass(makePassword()); setShowPw(true) }}>
              สร้างรหัสผ่านให้อัตโนมัติ
            </button>
            <div className="flex items-stretch gap-2" style={{ maxWidth: 340 }}>
              <input className="input py-2 text-[13.5px] flex-1" type={showPw ? 'text' : 'password'}
                placeholder={editing ? 'เว้นว่าง = ใช้รหัสเดิม' : ''}
                value={fPass} onChange={e => { setFPass(e.target.value); setErr('') }}
                onKeyDown={e => e.key === 'Enter' && submit()} />
              <button className="btn px-3 text-[12.5px] shrink-0" onClick={() => setShowPw(v => !v)}>
                {showPw ? 'ซ่อน' : 'แสดง'}
              </button>
            </div>
            {fPass && (
              <div className="mt-1.5" style={{ maxWidth: 340 }}>
                <div className="h-[6px] rounded-full overflow-hidden" style={{ background: 'var(--chip)' }}>
                  <div className="h-full rounded-full transition-all" style={{ width: `${st.pct}%`, background: st.color }} />
                </div>
                <div className="text-[11.5px] mt-1 font-semibold" style={{ color: st.color }}>ความปลอดภัย: {st.label}</div>
              </div>
            )}
            {editing && !fPass && (
              <div className="text-[11.5px] mt-1" style={{ color: 'var(--muted)' }}>เว้นว่างไว้ถ้าไม่ต้องการเปลี่ยนรหัสผ่าน</div>
            )}
          </FormRow>

          <FormRow label="สิทธิการใช้งาน">
            <select className="input py-2 text-[13.5px] w-full" style={{ maxWidth: 340 }}
              value={fRole} onChange={e => setFRole(e.target.value as UserRole)}>
              {ROLES.map(r => <option key={r.value} value={r.value}>{r.label}</option>)}
            </select>
            <div className="text-[11.5px] mt-1" style={{ color: 'var(--muted)' }}>{roleOf(fRole).desc}</div>
          </FormRow>

          <div className="flex items-center gap-2 pt-1" style={{ paddingLeft: 0 }}>
            <button className="btn btn-primary px-4 py-2" onClick={submit}>
              {editing ? <><Check size={15} /> บันทึกการแก้ไข</> : <><Plus size={15} /> เพิ่มผู้ใช้ใหม่</>}
            </button>
            <button className="btn px-4 py-2" onClick={() => { setScreen('list'); setErr('') }}>ยกเลิก</button>
          </div>
        </div>
      </section>
    )
  }

  // ── List screen ─────────────────────────────────────────────────────────
  return (
    <section className="panel overflow-hidden mb-4">
      {/* title + Add New, WordPress-style */}
      <div className="px-5 pt-4 pb-3 flex items-center gap-3 flex-wrap">
        <h2 className="text-[20px] font-bold leading-none flex items-center gap-2">
          <ShieldCheck size={19} style={{ color: 'var(--brand)' }} /> ผู้ใช้งาน
        </h2>
        <button className="btn px-3 py-1 text-[12.5px] font-semibold"
          style={{ color: 'var(--brand)', borderColor: 'var(--brand)' }} onClick={openAdd}>
          เพิ่มผู้ใช้ใหม่
        </button>
      </div>

      {/* action notice */}
      {notice && (
        <div className="mx-5 mb-3 px-4 py-2.5 text-[13px] flex items-center gap-2 rounded-md"
          style={{ background: '#f0fdf4', color: '#166534', borderLeft: '4px solid #22c55e' }}>
          <Check size={14} /> {notice.text}
          {notice.linkId && (
            <button className="underline font-semibold" onClick={() => openEdit(notice.linkId!)}>แก้ไขผู้ใช้</button>
          )}
          <button className="ml-auto p-0.5" title="ปิด" onClick={() => setNotice(null)}><X size={14} /></button>
        </div>
      )}

      {/* role filter links with live counts */}
      <div className="px-5 pb-3 flex items-center gap-1.5 flex-wrap text-[12.5px]">
        <FilterLink label="ทั้งหมด" count={countAll} active={filter === 'all'} onClick={() => setFilter('all')} />
        {ROLES.map(r => (
          <span key={r.value} className="flex items-center gap-1.5">
            <span style={{ color: 'var(--line-strong, var(--line))' }}>|</span>
            <FilterLink label={r.label} count={countOf(r.value)} active={filter === r.value} onClick={() => setFilter(r.value)} />
          </span>
        ))}
      </div>

      {/* bulk actions + search */}
      <div className="px-5 pb-3 flex items-end gap-2 flex-wrap">
        <div className="flex items-center gap-1.5">
          <select className="input py-1.5 text-[12.5px]" style={{ minWidth: 130 }}
            value={bulk} onChange={e => setBulk(e.target.value as BulkAction)}>
            <option value="">ดำเนินการกับที่เลือก</option>
            <option value="activate">เปิดใช้งาน</option>
            <option value="deactivate">ปิดใช้งาน</option>
            <option value="delete">ลบ</option>
          </select>
          <button className="btn px-3 py-1.5 text-[12.5px]" disabled={!bulk || !sel.size} onClick={applyBulk}>ทำ</button>
        </div>
        <div className="flex items-center gap-1.5">
          <select className="input py-1.5 text-[12.5px]" style={{ minWidth: 140 }}
            value={bulkRole} onChange={e => setBulkRole(e.target.value as UserRole | '')}>
            <option value="">เปลี่ยนสิทธิเป็น…</option>
            {ROLES.map(r => <option key={r.value} value={r.value}>{r.label}</option>)}
          </select>
          <button className="btn px-3 py-1.5 text-[12.5px]" disabled={!bulkRole || !sel.size} onClick={applyRole}>เปลี่ยน</button>
        </div>
        <div className="relative ml-auto" style={{ minWidth: 190 }}>
          <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--muted)' }} />
          {/* padding inline, not `pl-8`: .input is declared outside Tailwind's
              cascade layers, so it beats the utility and the icon lands on top
              of the placeholder text */}
          <input className="input py-1.5 text-[12.5px] w-full" style={{ paddingLeft: 30 }} placeholder="ค้นหาผู้ใช้…"
            value={q} onChange={e => setQ(e.target.value)} />
        </div>
      </div>

      {/* the table */}
      <div className="overflow-x-auto border-t hairline">
        <table className="w-full text-[13px]" style={{ minWidth: 620 }}>
          <thead>
            <tr style={{ background: 'var(--chip)' }}>
              <th className="px-4 py-2.5 w-10">
                <input type="checkbox" checked={allChecked} onChange={toggleAll} className="cursor-pointer"
                  disabled={!selectable.length} />
              </th>
              {['ชื่อผู้ใช้', 'ชื่อ-นามสกุล', 'สิทธิ', 'สถานะ'].map(h => (
                <th key={h} className="text-left px-3 py-2.5 font-bold text-[11.5px]" style={{ color: 'var(--muted)' }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.length === 0 ? (
              <tr><td colSpan={5} className="text-center py-12 text-[13px]" style={{ color: 'var(--faint)' }}>
                {appUsers.length === 0 ? 'ยังไม่มีผู้ใช้ในระบบ' : 'ไม่พบผู้ใช้ที่ค้นหา'}
              </td></tr>
            ) : shown.map((u, i) => {
              const meta = roleOf(u.role)
              const isMe = u.id === meId
              return (
                <tr key={u.id} className="group border-t transition-colors"
                  style={{ borderColor: 'var(--line)', background: sel.has(u.id) ? 'var(--brand-soft,#eef4ff)' : i % 2 === 1 ? 'var(--panel-2)' : undefined }}>
                  <td className="px-4 py-2.5 align-top">
                    <input type="checkbox" className="cursor-pointer mt-1.5" checked={sel.has(u.id)} disabled={isMe}
                      title={isMe ? 'บัญชีที่กำลังใช้งานอยู่ — เลือกไม่ได้' : ''}
                      onChange={() => setSel(s => { const x = new Set(s); x.has(u.id) ? x.delete(u.id) : x.add(u.id); return x })} />
                  </td>
                  <td className="px-3 py-2.5">
                    <div className="flex items-start gap-2.5">
                      <div className="w-8 h-8 rounded-full flex items-center justify-center font-bold text-[14px] shrink-0"
                        style={{ background: meta.bg, color: meta.color }}>{(u.name || u.username || '?').slice(0, 1)}</div>
                      <div className="min-w-0">
                        <button className="font-bold text-[13.5px] text-left hover:underline" style={{ color: 'var(--brand)' }}
                          onClick={() => openEdit(u.id)}>{u.username || '—'}</button>
                        {isMe && <span className="badge text-[10px] ml-1.5" style={{ background: 'var(--chip)', color: 'var(--muted)' }}>คุณ</span>}
                        {/* row actions: always shown on touch, on hover for a mouse */}
                        <div className="flex items-center gap-1.5 text-[12px] mt-0.5 transition-opacity
                                        opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100">
                          <button className="hover:underline" style={{ color: 'var(--brand)' }} onClick={() => openEdit(u.id)}>แก้ไข</button>
                          <span style={{ color: 'var(--faint)' }}>|</span>
                          <button className="hover:underline" style={{ color: 'var(--brand)' }}
                            onClick={() => updateAppUser(u.id, { active: !u.active })}>{u.active ? 'ปิดใช้งาน' : 'เปิดใช้งาน'}</button>
                          {!isMe && <>
                            <span style={{ color: 'var(--faint)' }}>|</span>
                            <button className="hover:underline" style={{ color: '#dc2626' }} onClick={() => doDelete(u)}>ลบ</button>
                          </>}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="px-3 py-2.5 align-top" style={{ color: 'var(--text)' }}>
                    <span className="inline-block mt-1">{u.name || '—'}</span>
                  </td>
                  <td className="px-3 py-2.5 align-top">
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11.5px] font-semibold mt-0.5"
                      style={{ background: meta.bg, color: meta.color }}>{meta.icon} {meta.label}</span>
                  </td>
                  <td className="px-3 py-2.5 align-top">
                    <span className="badge text-[11px] mt-1 inline-block" style={u.active
                      ? { background: 'rgba(34,197,94,0.12)', color: '#16a34a' }
                      : { background: 'var(--chip)', color: 'var(--faint)' }}>
                      {u.active ? 'ใช้งานอยู่' : 'ปิดใช้งาน'}
                    </span>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      <div className="px-5 py-2.5 border-t hairline text-[12px]" style={{ color: 'var(--muted)' }}>
        {sel.size > 0 ? `เลือกไว้ ${sel.size} รายการ · ` : ''}แสดง {shown.length} จาก {countAll} ผู้ใช้
      </div>
    </section>
  )
}

/** One "All (6) | Administrator (1)" style filter link. */
function FilterLink({ label, count, active, onClick }: { label: string; count: number; active: boolean; onClick: () => void }) {
  return (
    <button onClick={onClick} className="hover:underline"
      style={{ color: active ? 'var(--text)' : 'var(--brand)', fontWeight: active ? 700 : 500 }}>
      {label} <span style={{ color: 'var(--muted)', fontWeight: 500 }}>({count})</span>
    </button>
  )
}

/** Label-left / field-right row, the shape of every WordPress settings form. */
function FormRow({ label, required, children }: { label: string; required?: boolean; children: React.ReactNode }) {
  return (
    <div className="flex flex-col md:flex-row md:items-start gap-1.5 md:gap-4 mb-4">
      <div className="md:w-[170px] md:text-right md:pt-2 shrink-0 font-semibold text-[13.5px]">
        {label}{required && <span style={{ color: '#dc2626' }}> *</span>}
      </div>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  )
}

/** หน้า ตั้งค่า: เมนูด้านซ้ายแบ่งเป็นหมวด เปิดทีละหน้า (มือถือ = แถบเลื่อนด้านบน)
 *  เดิมทุกส่วนต่อกันยาวหน้าเดียว ผู้ใช้ VIN เครื่องมือซ่อม 7 ตัว แล้ว Site งานไปอยู่ท้ายสุด
 *  งานประจำ (ผู้ใช้ / Site / VIN) ปนกับเครื่องมือซ่อมข้อมูลที่ใช้ครั้งเดียว */
type SettingsTab = 'users' | 'sites' | 'vins' | 'fix-auto' | 'fix-60rai' | 'fix-list' | 'fix-orphan' | 'fix-dates' | 'fix-stacked' | 'fix-audit'
const SETTINGS_TAB_KEY = 'sjwd-settings-tab'
const SETTINGS_GROUPS: { title: string; hint?: string; items: { id: SettingsTab; label: string; desc: string; icon: React.ReactNode }[] }[] = [
  { title: 'ทั่วไป', items: [
    { id: 'users', label: 'ผู้ใช้งาน', desc: 'บัญชี รหัสผ่าน และสิทธิ์การใช้งาน', icon: <Users size={16} /> },
    { id: 'sites', label: 'Site งาน', desc: 'ยาร์ดที่ใช้งาน เพิ่ม / แก้ชื่อ / ลบ', icon: <Building2 size={16} /> },
    { id: 'vins', label: 'จัดการ VIN', desc: 'เพิ่ม / ลบ VIN ของยาร์ดที่เลือก', icon: <Hash size={16} /> },
  ] },
  { title: 'ซ่อมข้อมูล', hint: 'ใช้เมื่อได้รับแจ้งเท่านั้น', items: [
    { id: 'fix-auto', label: 'ล้างสถานะที่ระบบเติมเอง', desc: 'Final Status / Vin Of Status จากตัวเติมอัตโนมัติ (#518)', icon: <Wrench size={16} /> },
    { id: 'fix-60rai', label: 'ย้ายยาร์ดผิด 60 RAI → 3D LCB', desc: 'คืนรอบเดิมให้รถที่ถูกย้ายผิด', icon: <ArrowLeftRight size={16} /> },
    { id: 'fix-list', label: 'ย้ายยาร์ดผิด (วางรายชื่อ)', desc: 'วาง VIN ที่ถูกย้ายยาร์ดผิดเอง', icon: <ListChecks size={16} /> },
    { id: 'fix-orphan', label: 'ตำแหน่งที่ไม่มีการสแกน', desc: 'ล้างตำแหน่งที่ไม่มีใครสแกนจริง', icon: <MapPinOff size={16} /> },
    { id: 'fix-dates', label: 'วันที่ตรวจ PDI/PM/FINAL หาย', desc: 'เติมวันที่ตรวจคืนจากคิวงาน', icon: <CalendarX size={16} /> },
    { id: 'fix-stacked', label: 'รถซ้อนช่องกัน', desc: 'แยกรถที่ลงช่องจอดเดียวกัน', icon: <Layers size={16} /> },
    { id: 'fix-audit', label: 'ตรวจตาราง station_checks', desc: 'ตรวจผลตรวจแยกยาร์ด อ่านอย่างเดียว', icon: <Database size={16} /> },
  ] },
]
const SETTINGS_ITEMS = SETTINGS_GROUPS.flatMap((g) => g.items)
const readSettingsTab = (): SettingsTab => {
  try { const v = localStorage.getItem(SETTINGS_TAB_KEY) as SettingsTab | null; return v && SETTINGS_ITEMS.some((i) => i.id === v) ? v : 'users' } catch { return 'users' }
}

export function Settings() {
  const appUsers = useYard((s) => s.appUsers)
  const sites = useYard((s) => s.sites)
  const [tab, setTabState] = useState<SettingsTab>(readSettingsTab)
  const setTab = (t: SettingsTab) => { setTabState(t); try { localStorage.setItem(SETTINGS_TAB_KEY, t) } catch { /* private mode */ } }
  const counts: Partial<Record<SettingsTab, number>> = { users: appUsers.length, sites: sites.length }
  const current = SETTINGS_ITEMS.find((i) => i.id === tab) ?? SETTINGS_ITEMS[0]
  const isFix = tab.startsWith('fix-')

  return (
    <div className="w-full">
      <PageHead
        title={<span className="flex items-center gap-2"><SettingsIcon size={20} style={{ color: 'var(--brand)' }} /> ตั้งค่า</span>}
        sub="ผู้ใช้งาน · Site งาน · VIN และเครื่องมือซ่อมข้อมูลสำหรับแอดมิน"
      />

      {/* มือถือ / จอแคบ: เมนูเป็นแถบเลื่อนแนวนอน */}
      <nav className="lg:hidden -mx-1 mb-3 overflow-x-auto" aria-label="หมวดการตั้งค่า">
        <div className="flex gap-1.5 px-1 pb-1 w-max">
          {SETTINGS_GROUPS.map((g, gi) => (
            <div key={g.title} className="flex gap-1.5 items-center">
              {gi > 0 && <span className="text-[10.5px] font-bold uppercase tracking-wider px-1.5 whitespace-nowrap" style={{ color: 'var(--faint)' }}>{g.title}</span>}
              {g.items.map((it) => {
                const on = it.id === tab
                return (
                  <button key={it.id} data-settings-tab={it.id} onClick={() => setTab(it.id)}
                    className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-[12.5px] font-semibold whitespace-nowrap transition"
                    style={on ? { background: 'var(--brand)', color: '#fff' } : { background: 'var(--panel)', color: 'var(--text)', border: '1px solid var(--line)' }}>
                    <span style={{ color: on ? '#fff' : 'var(--muted)' }}>{it.icon}</span>{it.label}
                    {counts[it.id] != null && <span className="tabular text-[11px] opacity-80">{counts[it.id]}</span>}
                  </button>
                )
              })}
            </div>
          ))}
        </div>
      </nav>

      <div className="flex gap-5 items-start">
        {/* เดสก์ท็อป: เมนูด้านซ้าย ติดอยู่กับที่ */}
        <nav className="hidden lg:block w-[264px] shrink-0 sticky top-4" aria-label="หมวดการตั้งค่า">
          <div className="panel p-2">
            {SETTINGS_GROUPS.map((g, gi) => (
              <div key={g.title} className={gi > 0 ? 'mt-2 pt-2 border-t hairline' : ''}>
                <div className="px-2.5 pt-1.5 pb-1 flex items-baseline gap-2">
                  <span className="text-[10.5px] font-bold uppercase tracking-wider" style={{ color: 'var(--faint)' }}>{g.title}</span>
                  {g.hint && <span className="text-[10.5px]" style={{ color: 'var(--faint)' }}>· {g.hint}</span>}
                </div>
                {g.items.map((it) => {
                  const on = it.id === tab
                  return (
                    <button key={it.id} data-settings-tab={it.id} onClick={() => setTab(it.id)} aria-current={on ? 'page' : undefined}
                      className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-left transition"
                      style={on ? { background: 'var(--brand-soft, #eef4ff)', color: 'var(--brand)' } : { color: 'var(--text)' }}>
                      <span className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0"
                        style={on ? { background: 'var(--brand)', color: '#fff' } : { background: 'var(--chip)', color: 'var(--muted)' }}>{it.icon}</span>
                      <span className="min-w-0 flex-1 text-[13px] font-semibold leading-tight">{it.label}</span>
                      {counts[it.id] != null && (
                        <span className="tabular text-[11px] font-bold px-1.5 py-0.5 rounded-md"
                          style={on ? { background: 'var(--brand)', color: '#fff' } : { background: 'var(--chip)', color: 'var(--muted)' }}>{counts[it.id]}</span>
                      )}
                    </button>
                  )
                })}
              </div>
            ))}
          </div>
        </nav>

        <main className="min-w-0 flex-1" data-settings-view={tab}>
          {isFix && (
            <div className="mb-3 px-4 py-3 rounded-xl flex items-start gap-2.5 text-[12.5px] leading-relaxed"
              style={{ background: 'rgba(217,119,6,0.08)', border: '1px solid rgba(217,119,6,0.25)', color: 'var(--text)' }}>
              <AlertCircle size={16} className="shrink-0 mt-0.5" style={{ color: '#d97706' }} />
              <div><b>{current.label}</b> · {current.desc}<br />
                <span style={{ color: 'var(--muted)' }}>เครื่องมือซ่อมข้อมูลเป็นงานครั้งเดียว ใช้เมื่อได้รับแจ้งว่าข้อมูลเพี้ยนเท่านั้น กดซ้ำได้ ไม่กระทบรถที่ถูกต้องอยู่แล้ว</span></div>
            </div>
          )}
          {tab === 'users' && <UserManager />}
          {tab === 'sites' && <SiteManager />}
          {tab === 'vins' && <VinManager />}
          {tab === 'fix-auto' && <DataRepair />}
          {tab === 'fix-60rai' && <WrongTransferRepair />}
          {tab === 'fix-list' && <TransferRepairByList />}
          {tab === 'fix-orphan' && <OrphanPositionRepair />}
          {tab === 'fix-dates' && <StationDateRepair />}
          {tab === 'fix-stacked' && <StackedSlotRepair />}
          {tab === 'fix-audit' && <StationChecksAudit />}
        </main>
      </div>
    </div>
  )
}

function SiteManager() {
  const {
    sites, currentSite, addSite, updateSite, removeSite, setCurrentSite, toast,
  } = useYard()

  const [name, setName] = useState('')
  const [code, setCode] = useState('')
  const [editId, setEditId] = useState<string | null>(null)
  const [editName, setEditName] = useState('')
  const [editCode, setEditCode] = useState('')

  const startEdit = (s: { id: string; name: string; code?: string }) => { setEditId(s.id); setEditName(s.name); setEditCode(s.code ?? '') }
  const cancelEdit = () => { setEditId(null); setEditName(''); setEditCode('') }
  const saveEdit = (id: string) => {
    const n = editName.trim()
    if (!n) { toast('err', 'กรุณาใส่ชื่อ Site'); return }
    if (sites.some((x) => x.id !== id && x.name.toLowerCase() === n.toLowerCase())) { toast('err', `มี Site "${n}" อยู่แล้ว`); return }
    updateSite(id, { name: n, code: editCode })
    toast('ok', `บันทึก Site "${n}" แล้ว`)
    cancelEdit()
  }

  const add = () => {
    const n = name.trim()
    if (!n) return
    if (sites.some((s) => s.name.toLowerCase() === n.toLowerCase())) { toast('err', `มี Site "${n}" อยู่แล้ว`); return }
    addSite(n, code)
    setName(''); setCode('')
    toast('ok', `เพิ่ม Site "${n}" แล้ว`)
  }
  const del = (id: string, nm: string) => {
    if (window.confirm(`ลบ Site "${nm}" ?`)) { removeSite(id); toast('ok', `ลบ Site "${nm}" แล้ว`) }
  }

  return (
      <section className="panel overflow-hidden mb-4">
        <div className="px-4 py-3 border-b hairline flex items-center gap-2">
          <Building2 size={16} style={{ color: 'var(--brand)' }} />
          <span className="font-semibold text-[14.5px]">จัดการ Site งาน</span>
          <span className="badge ml-auto" style={{ color: 'var(--brand)', background: 'var(--brand-soft, #eef4ff)' }}>{sites.length} Site</span>
        </div>

        {/* add new */}
        <div className="p-4 border-b hairline" style={{ background: 'var(--app-bg)' }}>
          <div className="text-[11px] font-bold uppercase tracking-wider mb-2" style={{ color: 'var(--muted)' }}>เพิ่ม Site ใหม่</div>
          <div className="flex flex-wrap items-center gap-2">
            <input className="input py-2 text-[13.5px] flex-1" style={{ minWidth: 180 }} placeholder="ชื่อ Site (เช่น A5, ลานระยอง)"
              value={name} onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') add() }} />
            <input className="input py-2 text-[13.5px]" style={{ width: 170 }} placeholder="รหัส / โซน (ไม่บังคับ)"
              value={code} onChange={(e) => setCode(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') add() }} />
            <button className="btn btn-primary px-4 py-2" onClick={add} disabled={!name.trim()}>
              <Plus size={16} /> เพิ่ม Site
            </button>
          </div>
        </div>

        {/* list */}
        <div className="divide-y" style={{ borderColor: 'var(--line)' }}>
          {sites.map((s) => {
            const active = currentSite === s.id
            const editing = editId === s.id
            return (
              <div key={s.id} className="px-4 py-3">
                {editing ? (
                  // ── edit mode: rename + delete are only reachable here (avoids mis-clicks) ──
                  <div className="flex items-center gap-2 flex-wrap">
                    <div className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0" style={{ background: 'var(--brand-soft, #eef4ff)' }}>
                      <MapPin size={16} style={{ color: 'var(--brand)' }} />
                    </div>
                    <input className="input py-2 text-[13.5px] flex-1" style={{ minWidth: 130 }} placeholder="ชื่อ Site" autoFocus
                      value={editName} onChange={(e) => setEditName(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter') saveEdit(s.id); if (e.key === 'Escape') cancelEdit() }} />
                    <input className="input py-2 text-[13.5px]" style={{ width: 140 }} placeholder="รหัส / โซน"
                      value={editCode} onChange={(e) => setEditCode(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter') saveEdit(s.id) }} />
                    <button className="btn btn-primary px-3 py-2 text-[12.5px]" onClick={() => saveEdit(s.id)}><Check size={14} /> บันทึก</button>
                    <button className="btn px-3 py-2 text-[12.5px]" onClick={cancelEdit}><X size={14} /> ยกเลิก</button>
                    <button className="btn px-3 py-2 text-[12.5px] font-semibold" title="ลบ Site"
                      style={{ color: 'var(--st-damage)', background: 'rgba(220,38,38,0.08)', border: '1px solid rgba(220,38,38,0.2)' }}
                      onClick={() => del(s.id, s.name)}><Trash2 size={14} /> ลบ Site</button>
                  </div>
                ) : (
                  <div className="flex items-center gap-3">
                    <div className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0"
                      style={active ? { background: 'var(--brand)' } : { background: 'var(--chip)' }}>
                      <MapPin size={16} style={{ color: active ? '#fff' : 'var(--brand)' }} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="font-semibold text-[14px] flex items-center gap-2">
                        {s.name}
                        {active && <span className="badge" style={{ color: 'var(--st-yard)', background: 'rgba(34,197,94,0.12)' }}><span className="live">●</span> ใช้งานอยู่</span>}
                      </div>
                      <div className="text-[11.5px]" style={{ color: 'var(--muted)' }}>
                        {s.code ? `${s.code} · ` : ''}{s.custom ? 'สร้างโดยแอดมิน' : 'ค่าเริ่มต้น'}
                      </div>
                    </div>
                    {!active && (
                      <button className="btn btn-ghost px-3 py-1.5 text-[12.5px]" onClick={() => { setCurrentSite(s.id); toast('ok', `สลับไป Site ${s.name}`) }}>
                        <Check size={14} /> ใช้งาน
                      </button>
                    )}
                    <button className="btn btn-ghost px-3 py-1.5 text-[12.5px]" title="แก้ไข Site" onClick={() => startEdit(s)}>
                      <Pencil size={14} /> แก้ไข
                    </button>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </section>
  )
}

function Field({ icon, label, desc, children }: { icon: React.ReactNode; label: string; desc?: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-3 px-4 py-3.5">
      <div className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0" style={{ background: 'var(--chip)', color: 'var(--muted)' }}>{icon}</div>
      <div className="min-w-0 flex-1">
        <div className="font-semibold text-[13.5px]">{label}</div>
        {desc && <div className="text-[11.5px]" style={{ color: 'var(--muted)' }}>{desc}</div>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  )
}

function Seg<T extends string>({ value, onChange, options }: { value: T; onChange: (v: T) => void; options: [T, string][] }) {
  return (
    <div className="inline-flex p-1 rounded-xl gap-1" style={{ background: 'var(--chip)', border: '1px solid var(--line)' }}>
      {options.map(([v, l]) => (
        <button key={v} onClick={() => onChange(v)}
          className={cx('px-3.5 py-1.5 rounded-lg text-[13px] font-semibold transition')}
          style={value === v
            ? { background: '#fff', color: 'var(--brand)', boxShadow: '0 0 0 1px var(--line-strong), 0 1px 2px rgba(16,24,40,0.12)' }
            : { color: 'var(--muted)' }}>
          {l}
        </button>
      ))}
    </div>
  )
}
