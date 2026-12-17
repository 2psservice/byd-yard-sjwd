import {
  LayoutDashboard, Upload, FileSpreadsheet, ScanLine, Car, Map, List, SlidersHorizontal,
  Search, Menu, Zap, Globe, Plug, X, Bell, Smartphone, Radar, MapPin, ChevronDown, Settings, ClipboardList, ClipboardCheck, User, ShieldAlert, LogOut, Layers, CalendarClock, History, BatteryCharging,
} from 'lucide-react'
import { BuildStamp } from './BuildStamp'
import { createPortal } from 'react-dom'
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { useYard } from '../store/useYard'
import { useShallow } from 'zustand/react/shallow'
import { useTrackingRows, useTracking } from '../store/useTracking'
import { deriveCarStatus, IN_YARD_STATUSES } from '../lib/carStatus'
import { rowInSite, rowsForSite, whereElse } from '../lib/siteScope'
import { useCloudRows } from '../lib/useCloudRows'
import { makeT } from '../i18n'
import type { View } from '../types'
import { Segmented, cx } from './ui'
import { LogoMark } from './Logo'
import { isTouch } from '../lib/device'
import { InAppBrowserBanner } from './InAppBrowserBanner'

/** color = icon + highlight tint · text = label color when the icon color is too light to read as text */
const NAV: { view: View; icon: ReactNode; color?: string; text?: string }[] = [
  { view: 'dashboard', icon: <LayoutDashboard size={18} /> },
  { view: 'units', icon: <List size={18} />, color: '#2563eb' },
  { view: 'yard', icon: <Map size={18} /> },
  { view: 'tracking', icon: <Radar size={18} /> },
  { view: 'operation', icon: <ClipboardList size={18} /> },
  { view: 'pm', icon: <CalendarClock size={18} /> },
  { view: 'ev', icon: <BatteryCharging size={18} />, color: '#16a34a' },
  { view: 'pdi', icon: <ClipboardCheck size={18} /> },
  { view: 'damages',   icon: <ShieldAlert size={18} /> },
  { view: 'grouping',  icon: <Layers size={18} />, color: '#eab308', text: '#a16207' },
  { view: 'report', icon: <FileSpreadsheet size={18} /> },
  { view: 'report2ps', icon: <History size={18} /> },
  { view: 'gatein', icon: <ScanLine size={18} /> },
  { view: 'driver', icon: <Car size={18} /> },
  { view: 'import', icon: <Upload size={18} /> },
  { view: 'rules', icon: <SlidersHorizontal size={18} /> },
  { view: 'yardops', icon: <Smartphone size={18} /> },
  { view: 'settings', icon: <Settings size={18} /> },
]

const ROLE_LABEL: Record<string, string> = {
  admin: 'Admin', driver: 'Driver', walkAround: 'Walk Around', pmPdiFinal: 'PM/PDI/Final', mechanic: 'ช่างซ่อม',
}

function UserMenu({ onGoSettings }: { onGoSettings: () => void }) {
  const currentUser   = useYard(s => s.currentUser)
  const appUsers      = useYard(s => s.appUsers)
  const loggedInId    = useYard(s => s.loggedInUserId)
  const logout        = useYard(s => s.logout)
  const [open, setOpen] = useState(false)
  const [dropPos, setDropPos] = useState<{ top: number; right: number }>({ top: 0, right: 0 })
  const btnRef = useRef<HTMLButtonElement>(null)
  const ref    = useRef<HTMLDivElement>(null)

  const me = appUsers.find(u => u.id === loggedInId)

  const openMenu = () => {
    if (btnRef.current) {
      const r = btnRef.current.getBoundingClientRect()
      setDropPos({ top: r.bottom + 8, right: window.innerWidth - r.right })
    }
    setOpen(o => !o)
  }

  useEffect(() => {
    const h = (e: MouseEvent | TouchEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node) &&
          btnRef.current && !btnRef.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', h)
    document.addEventListener('touchstart', h) // mobile: mousedown alone left the menu stuck open
    // the dropdown is position:fixed at its open-time coords — close it when the
    // page scrolls/rotates instead of leaving it floating detached
    const close = () => setOpen(false)
    window.addEventListener('scroll', close, true)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('mousedown', h); document.removeEventListener('touchstart', h)
      window.removeEventListener('scroll', close, true); window.removeEventListener('resize', close)
    }
  }, [])

  return (
    <div className="flex items-center gap-2 pl-2.5 ml-0.5 border-l hairline">
      <button
        ref={btnRef}
        onClick={openMenu}
        className="flex items-center gap-2 rounded-xl px-1.5 py-1 transition hover:bg-[var(--chip)]"
      >
        <div className="w-7 h-7 rounded-full flex items-center justify-center text-[12px] font-bold shrink-0"
          style={{ background: 'var(--brand)', color: '#fff' }}>
          {currentUser.slice(0, 1)}
        </div>
        <span className="text-[12.5px] font-medium hidden lg:block">{currentUser}</span>
        <ChevronDown size={12} style={{ color: 'var(--muted)' }} className="hidden lg:block" />
      </button>

      {open && createPortal(
        <div ref={ref}
          className="panel-solid rounded-xl overflow-hidden"
          style={{ position: 'fixed', top: dropPos.top, right: dropPos.right, minWidth: 200, zIndex: 99999, boxShadow: '0 8px 32px -6px rgba(0,0,0,0.22)' }}>
          <div className="px-4 py-3 border-b hairline">
            <div className="font-semibold text-[14px]">{currentUser}</div>
            {me && <div className="text-[12px] mt-0.5" style={{ color: 'var(--muted)' }}>{ROLE_LABEL[me.role] ?? me.role}</div>}
          </div>
          <button className="w-full text-left flex items-center gap-2.5 px-4 py-2.5 text-[13px] hover:bg-[var(--chip)] transition-colors"
            onClick={() => { onGoSettings(); setOpen(false) }}>
            <Settings size={14} style={{ color: 'var(--muted)' }} /> ตั้งค่า
          </button>
          <button className="w-full text-left flex items-center gap-2.5 px-4 py-2.5 text-[13px] border-t hairline hover:bg-[var(--chip)] transition-colors font-semibold"
            style={{ color: '#dc2626' }}
            onClick={() => { logout(); setOpen(false) }}>
            <LogOut size={14} /> ออกจากระบบ
          </button>
        </div>,
        document.body
      )}
    </div>
  )
}

/** pageView = หน้าที่กำลังแสดงจริง (App เลื่อนการสลับไว้ตอนหน้าเดิมจางออก) — ระยะขอบของเนื้อหาตามหน้านั้น
 *  ไม่ใช่ตามเมนูที่เพิ่งกด ไม่งั้นหน้าเดิมขยับระหว่างจางออก */
export function Layout({ children, pageView }: { children: ReactNode; pageView?: View }) {
  // เลือกเฉพาะที่ใช้ — เดิม useYard() ทั้งก้อน ทำให้แถบเมนูวาดใหม่ (และนับรถทั้งบริษัท) ทุกครั้งที่ units/ตำแหน่งเปลี่ยน
  const { lang, view, setView, planMode, setPlanMode, setLang, currentUser, sites, currentSite, openSiteModal, unitsRealtimeConnected } = useYard(useShallow((s) => ({
    lang: s.lang, view: s.view, setView: s.setView, planMode: s.planMode, setPlanMode: s.setPlanMode, setLang: s.setLang,
    currentUser: s.currentUser, sites: s.sites, currentSite: s.currentSite, openSiteModal: s.openSiteModal, unitsRealtimeConnected: s.unitsRealtimeConnected,
  })))
  const siteName = sites.find((s) => s.id === currentSite)?.name ?? null
  const trackingRows = useTrackingRows()
  const trackingRealtimeConnected = useTracking((s) => s.realtimeConnected)
  // an honest signal, not a decoration — this used to be a hardcoded "●
  // Connected" label with no relation to the actual websocket, so a device
  // whose socket silently died (flaky yard wifi) kept showing "Connected"
  // forever while its data quietly drifted out of sync with other devices.
  const realtimeConnected = unitsRealtimeConnected && trackingRealtimeConnected
  const t = makeT(lang)
  const [mobileNav, setMobileNav] = useState(false)
  const [palette, setPalette] = useState(false)
  const [railHover, setRailHover] = useState(false)
  const RAIL = 64
  const FULL = 244
  // the tracking sheet (Car Status) is ground truth for "in yard" everywhere
  // in the app — Dashboard's KPI computes it this exact same way. This used
  // to read the `units` store instead (a different, slower-syncing dataset),
  // which disagreed with Dashboard's number and confused staff.
  // นับครั้งเดียวต่อชุดข้อมูล — เดิมนับใหม่ทุกครั้งที่วาด (ทุกการเปลี่ยนหน้า × ~66k แถว)
  const inYard = useMemo(
    () => trackingRows.filter((r) => rowInSite(r, currentSite, sites) && IN_YARD_STATUSES.has(deriveCarStatus(r.cells))).length,
    [trackingRows, currentSite, sites],
  )
  const today = new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setPalette(true) }
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [])

  const go = (v: View) => { setView(v); setMobileNav(false) }

  // ยุบ / ขยาย: ข้อความกับชื่อแอปอยู่ตลอด แค่จางเข้าออกตามความกว้างของแถบ — ไอคอนกับโลโก้อยู่ที่เดิม ไม่กระโดด
  // (เดิมสลับจัดกลางกับชิดซ้าย และข้อความโผล่ / หายทันที) ระยะซ้ายคงที่ ไอคอนจึงอยู่กลางแถบ 64px พอดีตอนยุบ
  const fadeText = (expanded: boolean): CSSProperties => ({ opacity: expanded ? 1 : 0, transition: 'opacity 0.3s var(--ease-soft)' })
  const renderSidebar = (expanded: boolean) => (
    <aside className="flex flex-col gap-1 p-3 h-full w-full overflow-hidden" data-rail-expanded={expanded || undefined}>
      <div className="flex items-center gap-2.5 py-3 mb-2" style={{ paddingLeft: 2 }}>
        <LogoMark size={36} />
        <div className="min-w-0" style={fadeText(expanded)} aria-hidden={!expanded}>
          <div className="display font-bold text-[15px] leading-none whitespace-nowrap">{t('appName')}</div>
          <div className="text-[11px] mt-0.5 whitespace-nowrap" style={{ color: 'var(--muted)' }}>{t('appSub')}</div>
        </div>
      </div>
      {NAV.map((n) => (
        <div key={n.view} className={cx('nav-item', view === n.view && 'active')}
          onClick={() => go(n.view)} title={!expanded ? t(n.view) : undefined} data-nav={n.view}
          // a colored menu keeps its own color in every state, and its active tint follows it
          style={n.color ? { color: n.text ?? n.color, ...(view === n.view ? { background: `${n.color}24` } : {}) } : undefined}>
          <span className="shrink-0 flex" style={n.color ? { color: n.color } : undefined}>{n.icon}</span>
          <span className="whitespace-nowrap" style={fadeText(expanded)}>{t(n.view)}</span>
        </div>
      ))}
      <div className="mt-auto py-3 text-[11px] whitespace-nowrap" style={{ color: 'var(--faint)', paddingLeft: 9 }}>
        v1.0<span style={fadeText(expanded)}> · 2PS Service</span>
      </div>
    </aside>
  )

  return (
    <div className="flex app-vh app-safe overflow-hidden">
      {/* desktop rail — collapses to icons, expands on hover. A tablet has no
          hover, so the labels would never appear: touch gets the slide-over. */}
      {!isTouch && (
        <div className="hidden lg:block shrink-0 relative" style={{ width: RAIL }}>
          <div
            onMouseEnter={() => setRailHover(true)}
            onMouseLeave={() => setRailHover(false)}
            className="absolute top-0 left-0 h-full border-r hairline overflow-hidden"
            style={{
              width: railHover ? FULL : RAIL, zIndex: 50,
              background: 'var(--glass)', backdropFilter: 'blur(22px) saturate(180%)', WebkitBackdropFilter: 'blur(22px) saturate(180%)',
              transition: 'width 0.3s var(--ease-soft), box-shadow 0.3s var(--ease-soft)',
              boxShadow: railHover ? '0 12px 40px -10px rgba(0,0,0,0.18)' : 'none',
            }}
          >
            {renderSidebar(railHover)}
          </div>
        </div>
      )}

      {/* slide-over nav */}
      {mobileNav && (
        <div className={cx('fixed inset-0 z-50 flex', !isTouch && 'lg:hidden')}>
          <div className="panel-solid h-full overflow-y-auto app-safe" style={{ borderRadius: 0, width: FULL }} onClick={(e) => e.stopPropagation()}>{renderSidebar(true)}</div>
          <div className="flex-1" style={{ background: 'rgba(15,23,42,0.4)' }} onClick={() => setMobileNav(false)} />
        </div>
      )}

      <div className="flex-1 flex flex-col min-w-0">
        <InAppBrowserBanner />
        {/* topbar */}
        <header className="flex items-center gap-2 sm:gap-3 px-3 sm:px-4 h-12 border-b hairline shrink-0" style={{ background: 'var(--glass)', backdropFilter: 'blur(22px) saturate(180%)', WebkitBackdropFilter: 'blur(22px) saturate(180%)' }}>
          <button className={cx('btn btn-ghost p-2 shrink-0', !isTouch && 'lg:hidden')} onClick={() => setMobileNav(true)}><Menu size={18} /></button>

          {/* the search box gives up its width first — every control to its right
              is a live count or a switch and must stay reachable on a tablet */}
          <button className="btn flex-1 min-w-0 max-w-[320px] justify-start text-left overflow-hidden" style={{ color: 'var(--muted)' }} onClick={() => setPalette(true)}>
            <Search size={15} className="shrink-0" /> <span className="text-[13px] clip">{t('search')} VIN…</span>
            <kbd className="k ml-auto hidden xl:inline-block">⌘K</kbd>
          </button>

          <div className="ml-auto flex items-center gap-1.5 sm:gap-2.5 shrink-0">
            {/* site switcher */}
            <button onClick={openSiteModal} title="เปลี่ยน Site งาน"
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[12.5px] font-semibold transition-all hover:shadow-sm whitespace-nowrap shrink-0"
              style={siteName
                ? { background: 'var(--brand-soft, #eef4ff)', color: 'var(--brand)', border: '1px solid rgba(37,99,235,0.2)' }
                : { background: 'rgba(234,179,8,0.12)', color: '#a16207', border: '1px solid rgba(234,179,8,0.3)' }}>
              <MapPin size={14} className="shrink-0" />
              <span className="hidden sm:inline clip" style={{ maxWidth: 120 }}>{siteName ?? 'เลือก Site'}</span>
              <ChevronDown size={13} style={{ opacity: 0.6 }} className="shrink-0" />
            </button>
            {/* the footer carries the same indicator, so this one goes first */}
            <div className="hidden xl:flex items-center gap-1.5 text-[12px] font-medium px-2.5 py-1 rounded-md"
              style={realtimeConnected ? { color: 'var(--st-yard)', background: '#e7f6ec' } : { color: '#a16207', background: 'rgba(234,179,8,0.14)' }}
              title={realtimeConnected ? undefined : 'การเชื่อมต่อสด (Realtime) ขาดหาย — ข้อมูลอาจไม่อัปเดตทันที กำลังลองเชื่อมต่อใหม่'}>
              <span className={realtimeConnected ? 'live' : 'animate-pulse'}>●</span> {realtimeConnected ? 'Connected' : 'กำลังเชื่อมต่อ…'}
            </div>
            <div className="hidden lg:flex items-center gap-1.5 text-[12px] font-medium px-2.5 py-1 rounded-md" style={{ color: 'var(--muted)', background: 'var(--chip)' }}>
              <Plug size={12} /> {inYard.toLocaleString()} In Yard
            </div>
            <Segmented
              value={planMode}
              onChange={setPlanMode}
              options={[
                { value: 'AUTO', label: <span className="flex items-center gap-1"><Zap size={12} /> Auto</span> },
                { value: 'SEMI', label: 'Semi' },
              ]}
            />
            <button className="btn p-2" title="TH / EN" onClick={() => setLang(lang === 'th' ? 'en' : 'th')}>
              <Globe size={15} /> <span className="text-[12px] font-bold">{lang.toUpperCase()}</span>
            </button>
            {/* wrapper, not `hidden` on the button itself: `.btn` sets display
                outside Tailwind's layer and would win — see index.css */}
            <div className="hidden xl:block">
              <button className="btn btn-ghost p-2"><Bell size={16} style={{ color: 'var(--muted)' }} /></button>
            </div>
            <UserMenu onGoSettings={() => go('settings')} />
          </div>
        </header>

        {/* the Unit List is a full-height data grid — give it the padding back
            as table rows (several extra VINs per screen) */}
        <main className={cx('flex-1 overflow-auto', (pageView ?? view) === 'units' ? 'p-2' : 'p-4 md:p-6')} style={{ background: 'var(--app-bg)' }}>{children}</main>

        {/* bottom status bar (TOS chrome) */}
        <footer className="flex items-center gap-4 px-4 h-7 border-t hairline shrink-0 text-[11.5px]" style={{ background: 'var(--glass)', backdropFilter: 'blur(22px) saturate(180%)', WebkitBackdropFilter: 'blur(22px) saturate(180%)', color: 'var(--muted)' }}>
          <span className="flex items-center gap-1.5" style={{ color: realtimeConnected ? 'var(--st-yard)' : '#a16207' }}
            title={realtimeConnected ? undefined : 'การเชื่อมต่อสด (Realtime) ขาดหาย — ข้อมูลอาจไม่อัปเดตทันที กำลังลองเชื่อมต่อใหม่'}>
            <span className={realtimeConnected ? 'live' : 'animate-pulse'}>●</span> {realtimeConnected ? 'Connected' : 'กำลังเชื่อมต่อ…'}
          </span>
          <span>SJWD Yard Control</span>
          <span className="hidden sm:flex items-center gap-1" style={{ color: siteName ? 'var(--brand)' : 'var(--faint)' }}>
            <MapPin size={11} /> {siteName ?? 'ยังไม่เลือก Site'}
          </span>
          <span className="hidden sm:flex items-center gap-1"><User size={11} /> {currentUser}</span>
          {/* เลข build ของเวอร์ชันที่เครื่องนี้รัน — เช็กรายเครื่อง/ถ่ายหน้าจอส่งมาได้ (เดิมเห็นแค่ในหน้า Import) */}
          <span className="ml-auto flex items-center gap-3">
            <BuildStamp className="whitespace-nowrap" />
            <span className="tabular">{today}</span>
          </span>
        </footer>
      </div>

      {palette && <CommandPalette onClose={() => setPalette(false)} onGo={go} />}
    </div>
  )
}

function CommandPalette({ onClose, onGo }: { onClose: () => void; onGo: (v: View) => void }) {
  // selector-scoped subscriptions + memoized t: the old bare useYard() +
  // fresh makeT() per render defeated the results memo and re-scanned all
  // ~15k rows on every store tick while realtime streamed in
  const lang = useYard((s) => s.lang)
  const setFocus = useYard((s) => s.setFocus)
  const allRows = useTrackingRows()
  const sites = useYard((s) => s.sites)
  const currentSite = useYard((s) => s.currentSite)
  // แยกยาร์ด แยกงาน: ค้นได้เฉพาะรถของยาร์ดที่ยืนอยู่ — เลขวินของยาร์ดอื่นตอบแค่
  // ว่า "อยู่ใน Site ไหน" ไม่เปิดข้อมูลให้ (ของเดิมค้นได้ทั้งระบบและเปิดได้เลย)
  const rows = useMemo(() => rowsForSite(allRows, currentSite, sites), [allRows, currentSite, sites])
  const t = useMemo(() => makeT(lang), [lang])
  const [q, setQ] = useState('')
  // โหมด yard_cars: รถของยาร์ดอื่นไม่อยู่ในเครื่อง — ถามคลาวด์ตามเลขที่พิมพ์ (โหมดเดิมได้ [] ใช้แถวในเครื่อง)
  const cloudRows = useCloudRows([q])

  const results = useMemo(() => {
    const query = q.trim().toUpperCase()
    const navMatches = NAV.filter((n) => t(n.view).toUpperCase().includes(query) || n.view.toUpperCase().includes(query))
      .map((n) => ({ kind: 'nav' as const, view: n.view, icon: n.icon, label: t(n.view) }))
    if (!query) return { nav: navMatches, units: [] as { vin: string; model: string; status: string }[], elsewhere: [] as { vin: string; yard: string }[] }
    const unitMatches = rows
      .filter((r) =>
        r.vin.toUpperCase().includes(query) ||
        (r.cells['Model name'] || r.cells['Model'] || '').toUpperCase().includes(query) ||
        (r.cells['Color'] || '').toUpperCase().includes(query))
      .slice(0, 8)
      .map((r) => ({ vin: r.vin, model: r.cells['Model name'] || r.cells['Model'] || '—', status: r.cells['Car Status'] || 'Pre Gate-in' }))
    const elsewhere = currentSite ? whereElse(query, cloudRows.length ? [...cloudRows, ...allRows] : allRows, new Set(rows.map((r) => r.vin)), sites) : []
    return { nav: navMatches, units: unitMatches, elsewhere }
  }, [q, rows, allRows, cloudRows, currentSite, sites, t])

  const openUnit = (vin: string) => { setFocus(vin); onGo('units'); onClose() }

  return (
    <div className="fixed inset-0 z-[70] flex items-start justify-center pt-[12vh] px-4" style={{ background: 'rgba(15,23,42,0.45)', backdropFilter: 'blur(3px)' }} onClick={onClose}>
      <div className="panel-solid glow-ring w-full pop overflow-hidden" style={{ maxWidth: 580 }} onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-2.5 px-4 py-3 border-b hairline">
          <Search size={17} style={{ color: 'var(--muted)' }} />
          <input autoFocus className="flex-1 bg-transparent outline-none text-[15px] uppercase vin" placeholder="VIN / รุ่น / สี / เมนู…" value={q} onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && results.units[0]) openUnit(results.units[0].vin) }} />
          <button className="btn btn-ghost p-1.5" onClick={onClose}><X size={16} /></button>
        </div>
        <div className="max-h-[52vh] overflow-auto p-2">
          {results.units.length > 0 && (
            <>
              <div className="text-[11px] font-bold px-2 py-1.5" style={{ color: 'var(--faint)' }}>VEHICLES</div>
              {results.units.map((u) => (
                <button key={u.vin} className="w-full text-left nav-item flex items-center gap-2" onClick={() => openUnit(u.vin)}>
                  <Car size={14} style={{ color: 'var(--muted)', flex: 'none' }} />
                  <span className="vin text-[13px]">{u.vin}</span>
                  <span className="text-[12px] clip" style={{ color: 'var(--muted)' }}>{u.model}</span>
                  <span className="badge ml-auto shrink-0" style={{ background: 'var(--chip)', color: 'var(--muted)' }}>{u.status}</span>
                </button>
              ))}
            </>
          )}
          {results.elsewhere.length > 0 && (
            <div className="px-2 py-2 text-[12.5px]" style={{ color: 'var(--muted)' }}>
              {results.elsewhere.map((e) => (
                <div key={e.vin} className="flex items-center gap-2 py-0.5">
                  <span className="vin text-[12.5px]">{e.vin}</span>
                  <span className="badge ml-auto shrink-0" style={{ background: 'rgba(234,179,8,0.14)', color: 'var(--st-pending)' }}>ไม่พบในยาร์ดนี้ — อยู่ใน Site {e.yard}</span>
                </div>
              ))}
            </div>
          )}
          {q.trim() && results.units.length === 0 && results.elsewhere.length === 0 && (
            <div className="text-[12.5px] px-2 py-3 text-center" style={{ color: 'var(--faint)' }}>ไม่พบ VIN ที่ตรงกับ “{q.trim()}”</div>
          )}
          <div className="text-[11px] font-bold px-2 py-1.5 mt-1" style={{ color: 'var(--faint)' }}>MENU</div>
          {results.nav.map((n) => (
            <button key={n.view} className="w-full text-left nav-item" onClick={() => { onGo(n.view); onClose() }}>
              {n.icon}<span>{n.label}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
