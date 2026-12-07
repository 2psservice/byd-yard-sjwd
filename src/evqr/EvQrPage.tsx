import { useEffect, useMemo, useRef, useState } from 'react'
import { BatteryCharging, Camera, CheckCircle2, ChevronLeft, Loader2, PauseCircle, RefreshCw, Search } from 'lucide-react'
import { compressToDataUrl } from '../lib/photo'
import { fmtDuration } from '../lib/evCharging'

/** A round still charging at this yard, as /api/ev-qr lists it. */
interface QrCharge { id: string; vin: string; model: string; color: string; beforePct: number | null; beforeAt: number; paused: boolean }
interface QrList { site: { id: string; name: string }; head: number; charging: QrCharge[] }
type Done = { vin: string; beforePct: number | null; afterPct: number; chargedMs: number }

const ACCENT = '#16a34a'
const params = new URLSearchParams(location.search)
const S = params.get('s') ?? '', H = params.get('h') ?? '', K = params.get('k') ?? ''
const hhmm = (t: number) => new Date(t).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' })
const ddmm = (t: number) => new Date(t).toLocaleDateString('th-TH', { day: '2-digit', month: 'short' })

export function EvQrPage() {
  const [list, setList] = useState<QrList | null>(null)
  const [err, setErr] = useState('')
  const [loading, setLoading] = useState(true)
  const [pick, setPick] = useState<QrCharge | null>(null)
  const [done, setDone] = useState<Done | null>(null)
  const [q, setQ] = useState('')
  const [now, setNow] = useState(Date.now())
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(t) }, [])

  const load = async () => {
    if (!S || !H || !K) { setErr('ลิงก์ไม่ครบ — สแกน QR ที่หัวชาร์จอีกครั้ง'); setLoading(false); return }
    setLoading(true); setErr('')
    try {
      const r = await fetch(`/api/ev-qr?s=${encodeURIComponent(S)}&h=${encodeURIComponent(H)}&k=${encodeURIComponent(K)}`, { cache: 'no-store' })
      const body = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(body.error || (r.status === 401 ? 'QR ไม่ถูกต้อง — แจ้งแอดมินพิมพ์ QR ใหม่' : 'โหลดไม่สำเร็จ'))
      setList(body as QrList)
    } catch (e) { setErr(e instanceof Error ? e.message : 'โหลดไม่สำเร็จ — เช็กสัญญาณแล้วลองใหม่') }
    setLoading(false)
  }
  useEffect(() => { void load() }, [])

  const shown = useMemo(() => {
    const needle = q.trim().toUpperCase()
    return (list?.charging ?? []).filter((c) => !needle || c.vin.includes(needle))
  }, [list, q])

  return (
    <div className="min-h-[100dvh]" style={{ background: 'var(--app-bg, #f2f4f7)', userSelect: 'none' }}>
      <header className="px-4 pt-[calc(env(safe-area-inset-top,0px)+14px)] pb-3 text-white" style={{ background: `linear-gradient(135deg,${ACCENT},#15803d)` }}>
        <div className="flex items-center gap-2.5 max-w-[560px] mx-auto">
          <BatteryCharging size={26} />
          <div className="min-w-0 flex-1">
            <div className="text-[19px] font-bold leading-tight">EV Charging · บันทึกหลังชาร์จ</div>
            <div className="text-[13px] opacity-90 truncate">{list ? `${list.site.name} · หัวชาร์จ ${list.head}` : `หัวชาร์จ ${H || '—'}`}</div>
          </div>
          {!pick && !done && (
            <button onClick={() => void load()} className="w-10 h-10 rounded-xl flex items-center justify-center" style={{ background: 'rgba(255,255,255,0.18)' }} aria-label="โหลดใหม่">
              <RefreshCw size={18} className={loading ? 'animate-spin' : ''} />
            </button>
          )}
        </div>
      </header>

      <main className="max-w-[560px] mx-auto px-4 py-4 space-y-3 pb-[calc(env(safe-area-inset-bottom,0px)+24px)]">
        {err && <div className="panel p-4 text-center text-[14px] font-semibold" style={{ color: '#dc2626' }} data-evqr-error>{err}</div>}

        {done ? (
          <DoneCard done={done} onNext={() => { setDone(null); setPick(null); void load() }} />
        ) : pick ? (
          <FinishForm c={pick} onBack={() => setPick(null)} onDone={(d) => setDone(d)} />
        ) : loading && !list ? (
          <div className="panel p-8 flex items-center justify-center gap-2 text-[14px]" style={{ color: 'var(--muted)' }}><Loader2 size={18} className="animate-spin" /> กำลังโหลด…</div>
        ) : list && (
          <>
            <div className="text-[14px] font-semibold" style={{ color: 'var(--muted)' }}>เลือกรถที่เพิ่งถอดสายชาร์จ · {list.charging.length} คันกำลังชาร์จ</div>
            {list.charging.length > 4 && (
              <label className="panel flex items-center gap-2 px-3 py-2.5">
                <Search size={18} style={{ color: 'var(--muted)' }} />
                <input value={q} onChange={(e) => setQ(e.target.value.toUpperCase())} placeholder="ค้นหา VIN / 5 ตัวท้าย"
                  className="flex-1 min-w-0 bg-transparent outline-none text-[16px] vin" inputMode="text" autoCapitalize="characters" />
              </label>
            )}
            {shown.map((c) => (
              <button key={c.id} onClick={() => setPick(c)} data-evqr-car={c.vin}
                className="panel w-full text-left p-3.5 flex items-center gap-3 active:scale-[0.99] transition">
                <div className="min-w-0 flex-1">
                  <div className="vin text-[15px] font-bold tracking-tight">{c.vin.slice(0, -6)}<span className="text-[19px]" style={{ color: ACCENT }}>{c.vin.slice(-6)}</span></div>
                  <div className="text-[13px] mt-0.5" style={{ color: 'var(--muted)' }}>{c.model || '—'} · เริ่ม {ddmm(c.beforeAt)} {hhmm(c.beforeAt)} · {c.beforePct ?? '—'}%</div>
                </div>
                <div className="text-right shrink-0">
                  {c.paused
                    ? <span className="inline-flex items-center gap-1 text-[12.5px] font-bold" style={{ color: '#d97706' }}><PauseCircle size={14} /> หยุดพัก</span>
                    : <span className="text-[14px] font-bold tabular" style={{ color: ACCENT }}>{fmtDuration(Math.max(0, now - c.beforeAt))}</span>}
                </div>
              </button>
            ))}
            {list.charging.length === 0 && <div className="panel p-6 text-center text-[14px]" style={{ color: 'var(--muted)' }}>ไม่มีรถที่กำลังชาร์จในยาร์ดนี้</div>}
            {list.charging.length > 0 && shown.length === 0 && <div className="panel p-6 text-center text-[14px]" style={{ color: 'var(--muted)' }}>ไม่พบ VIN นี้ในรถที่กำลังชาร์จ</div>}
          </>
        )}
      </main>
    </div>
  )
}

function FinishForm({ c, onBack, onDone }: { c: QrCharge; onBack: () => void; onDone: (d: Done) => void }) {
  const [photo, setPhoto] = useState('')
  const [busy, setBusy] = useState(false)
  const [pct, setPct] = useState('')
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState('')
  const [lowOk, setLowOk] = useState(false)
  const fileRef = useRef<HTMLInputElement | null>(null)
  const n = /^\d{1,3}$/.test(pct.trim()) ? Number(pct.trim()) : null
  const pctOk = n != null && n >= 0 && n <= 100
  const lower = pctOk && c.beforePct != null && n! < c.beforePct

  const onFile = async (f?: File) => {
    if (fileRef.current) fileRef.current.value = ''
    if (!f) return
    setBusy(true); setErr('')
    try { setPhoto(await compressToDataUrl(f, 900)) } catch { setErr('อ่านรูปไม่ได้ — ถ่ายใหม่') }
    setBusy(false)
  }
  const save = async () => {
    if (!photo || !pctOk || saving) return
    if (lower && !lowOk) { setLowOk(true); return }
    setSaving(true); setErr('')
    try {
      const r = await fetch('/api/ev-qr', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ s: S, h: H, k: K, id: c.id, pct: n, photo }) })
      const body = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(body.error || 'บันทึกไม่สำเร็จ ลองใหม่')
      onDone({ vin: body.vin, beforePct: body.beforePct, afterPct: body.afterPct, chargedMs: body.chargedMs })
    } catch (e) { setErr(e instanceof Error ? e.message : 'บันทึกไม่สำเร็จ — เช็กสัญญาณแล้วลองใหม่'); setSaving(false) }
  }

  return (
    <div className="space-y-3" data-evqr-form>
      <button onClick={onBack} className="flex items-center gap-1 text-[14px] font-semibold" style={{ color: 'var(--muted)' }}><ChevronLeft size={18} /> เลือกคันอื่น</button>
      <div className="panel p-4">
        <div className="vin text-[16px] font-bold">{c.vin.slice(0, -6)}<span className="text-[21px]" style={{ color: ACCENT }}>{c.vin.slice(-6)}</span></div>
        <div className="text-[13px] mt-0.5" style={{ color: 'var(--muted)' }}>{c.model || '—'} {c.color && `· ${c.color}`} · เริ่ม {ddmm(c.beforeAt)} {hhmm(c.beforeAt)} · ก่อนชาร์จ <b>{c.beforePct ?? '—'}%</b></div>
      </div>

      <div className="panel p-4 space-y-3">
        <div className="text-[15px] font-bold">1. ถ่ายรูปหน้าจอแบต หลังชาร์จ</div>
        <input ref={fileRef} type="file" accept="image/*" capture="environment" hidden onChange={(e) => void onFile(e.target.files?.[0])} data-evqr-photo />
        {photo ? (
          <div className="flex items-center gap-3">
            <img src={photo} alt="หน้าจอแบต" className="rounded-xl object-cover" style={{ width: 132, height: 96, border: '1px solid var(--line)' }} />
            <button onClick={() => fileRef.current?.click()} className="btn px-4 py-2.5 text-[14px] font-bold"><Camera size={16} /> ถ่ายใหม่</button>
          </div>
        ) : (
          <button onClick={() => fileRef.current?.click()} disabled={busy}
            className="w-full py-5 rounded-2xl text-[17px] font-bold text-white flex items-center justify-center gap-2" style={{ background: ACCENT }}>
            {busy ? <Loader2 size={20} className="animate-spin" /> : <Camera size={22} />} ถ่ายรูปหน้าจอแบต
          </button>
        )}
      </div>

      <div className="panel p-4 space-y-2">
        <div className="text-[15px] font-bold">2. % แบตหลังชาร์จ</div>
        <label className="flex items-center w-full rounded-2xl overflow-hidden text-[36px] leading-none"
          style={{ border: `3px solid ${pctOk || !pct ? ACCENT : '#dc2626'}`, background: 'rgba(22,163,74,0.05)' }}>
          <span aria-hidden className="pl-5 text-[26px] font-extrabold invisible">%</span>
          <input value={pct} onChange={(e) => { setPct(e.target.value); setLowOk(false) }} inputMode="numeric" pattern="[0-9]*" enterKeyHint="done" data-evqr-pct
            className="flex-1 min-w-0 w-full px-2 py-3 text-[1em] font-extrabold tabular text-center bg-transparent outline-none" aria-label="% แบตหลังชาร์จ" />
          <span className="pr-5 text-[26px] font-extrabold" style={{ color: ACCENT }}>%</span>
        </label>
        {pct && !pctOk && <div className="text-[13px] font-semibold" style={{ color: '#dc2626' }}>ใส่ตัวเลข 0–100</div>}
        {lowOk && lower && <div className="text-[13px] font-semibold" style={{ color: '#d97706' }}>หลังชาร์จ {n}% น้อยกว่าก่อนชาร์จ {c.beforePct}% — ถ้าถูกต้องกดบันทึกอีกครั้ง</div>}
      </div>

      {err && <div className="text-[14px] font-semibold text-center" style={{ color: '#dc2626' }} data-evqr-error>{err}</div>}
      <button onClick={() => void save()} disabled={!photo || !pctOk || saving || busy} data-evqr-save
        className="w-full py-4 rounded-2xl text-[18px] font-bold text-white flex items-center justify-center gap-2 disabled:opacity-40"
        style={{ background: ACCENT, boxShadow: '0 10px 24px -10px rgba(22,163,74,0.7)' }}>
        {saving ? <Loader2 size={20} className="animate-spin" /> : <CheckCircle2 size={22} />} {lowOk && lower ? 'ยืนยันบันทึก' : 'บันทึกหลังชาร์จ'}
      </button>
      {(!photo || !pctOk) && <div className="text-[12.5px] text-center" style={{ color: 'var(--muted)' }}>ต้องมีรูปหน้าจอแบต และ % หลังชาร์จ</div>}
    </div>
  )
}

function DoneCard({ done, onNext }: { done: Done; onNext: () => void }) {
  return (
    <div className="panel p-6 text-center space-y-3" data-evqr-done>
      <CheckCircle2 size={56} className="mx-auto" style={{ color: ACCENT }} />
      <div className="text-[21px] font-bold">บันทึกหลังชาร์จแล้ว</div>
      <div className="vin text-[15px] font-bold">{done.vin}</div>
      <div className="text-[17px] font-bold tabular" style={{ color: ACCENT }}>{done.beforePct ?? '—'}% → {done.afterPct}% · {fmtDuration(done.chargedMs)}</div>
      <button onClick={onNext} className="w-full py-3.5 rounded-2xl text-[16px] font-bold text-white" style={{ background: ACCENT }}>บันทึกคันอื่น</button>
    </div>
  )
}
