import { useEffect, useState } from 'react'
import { Eye, EyeOff, AlertCircle, Lock, User, ShieldCheck, Wifi, WifiOff } from 'lucide-react'
import { useYard } from '../store/useYard'
import { isConfigured } from '../lib/supabase'
import { LogoLoaderOverlay } from './LogoLoader'
import { InAppBrowserBanner } from './InAppBrowserBanner'
import { BuildStamp } from './BuildStamp'

/**
 * Login (09/12 redesign): a split screen — the port photo on one side, the sign-in form on the other —
 * so the first screen reads as the company's own system. On a phone (or any narrow / portrait screen)
 * the photo becomes a header band and the form sits under it.
 * Signing in itself is unchanged (useYard.login).
 */
const CSS = `
.lg-root { min-height: 100vh; min-height: 100dvh; display: flex; flex-direction: column; background: #f4f6fa; color: #0f172a;
  font-family: var(--ios-font, 'Montserrat', 'IBM Plex Sans Thai', system-ui, sans-serif); }
.lg-body { flex: 1; display: grid; grid-template-columns: minmax(0, 1.2fr) minmax(400px, 0.8fr); min-height: 0; }
.lg-hero { position: relative; overflow: hidden; background: linear-gradient(150deg, #0b2a5b, #123d7e 55%, #1b4fa8); min-height: 240px; }
.lg-hero img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; object-position: 85% 50%; }
.lg-hero::after { content: ''; position: absolute; inset: 0;
  background: linear-gradient(180deg, rgba(8,24,54,0.42) 0%, rgba(8,24,54,0) 26%, rgba(8,24,54,0) 52%, rgba(8,24,54,0.86) 100%); }
/* the page draws under the status bar / notch in the installed app: the photo fills that area, the texts keep clear of it */
.lg-hero-top { position: absolute; top: 0; left: 0; right: 0; z-index: 1; padding: calc(28px + env(safe-area-inset-top)) 36px 28px calc(36px + env(safe-area-inset-left)); display: flex; align-items: center; gap: 10px;
  color: #fff; font-size: 12px; font-weight: 700; letter-spacing: 0.14em; text-transform: uppercase; text-shadow: 0 1px 3px rgba(8,24,54,0.65); }
.lg-hero-top i { display: block; width: 28px; height: 2px; background: #e85d1e; }
.lg-hero-foot { position: absolute; left: 0; right: 0; bottom: 0; z-index: 1; padding: 0 36px calc(34px + env(safe-area-inset-bottom)) calc(36px + env(safe-area-inset-left)); color: #fff; text-shadow: 0 1px 3px rgba(8,24,54,0.6); }
.lg-hero-foot h2 { margin: 0; font-size: clamp(24px, 2.6vw, 36px); font-weight: 800; letter-spacing: -0.02em; line-height: 1.15; text-wrap: balance; }
.lg-hero-foot p { margin: 8px 0 0; font-size: 15px; line-height: 1.5; color: rgba(255,255,255,0.82); max-width: 46ch; }
.lg-tags { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 16px; }
.lg-tags span { font-size: 11.5px; font-weight: 600; letter-spacing: 0.04em; padding: 5px 11px; border-radius: 999px;
  border: 1px solid rgba(255,255,255,0.34); background: rgba(255,255,255,0.1); backdrop-filter: blur(4px); }
.lg-panel { background: #fff; display: flex; flex-direction: column; justify-content: center;
  padding: calc(40px + env(safe-area-inset-top)) calc(clamp(28px, 4.2vw, 64px) + env(safe-area-inset-right)) calc(40px + env(safe-area-inset-bottom)) clamp(28px, 4.2vw, 64px);
  border-left: 1px solid #e2e8f2; position: relative; overflow: hidden; isolation: isolate; }
/* the yard at sunset, faint behind the form (09/12): a white wash keeps every label and field readable —
   strongest over the fields, lighter towards the bottom where the row of cars shows */
.lg-panel::before { content: ''; position: absolute; inset: 0; z-index: -2; background: url(/login-panel.webp) 28% 100% / cover no-repeat; }
.lg-panel::after { content: ''; position: absolute; inset: 0; z-index: -1;
  background: linear-gradient(180deg, rgba(255,255,255,0.8) 0%, rgba(255,255,255,0.84) 30%, rgba(255,255,255,0.8) 62%, rgba(255,255,255,0.56) 100%); }
.lg-form { width: 100%; max-width: 380px; margin: 0 auto; position: relative; }
.lg-logo { height: 62px; max-width: 220px; object-fit: contain; object-position: left center; display: block; }
.lg-title { margin: 30px 0 0; font-size: 28px; font-weight: 800; letter-spacing: -0.02em; line-height: 1.2; }
.lg-sub { margin: 6px 0 0; font-size: 14px; color: #5b6779; line-height: 1.5; }
.lg-sub b { color: #1b4fa8; font-weight: 700; }
.lg-field { margin-top: 18px; }
.lg-field label { display: block; font-size: 13px; font-weight: 600; color: #334155; margin-bottom: 7px; }
.lg-input { position: relative; }
.lg-input svg.lg-ic { position: absolute; left: 14px; top: 50%; transform: translateY(-50%); color: #8693a6; pointer-events: none; }
.lg-input input { width: 100%; box-sizing: border-box; height: 50px; padding: 0 44px; font-size: 16px; font-family: inherit; color: #0f172a;
  background: rgba(255,255,255,0.94); border: 1.5px solid #c9d3e2; border-radius: 10px; outline: none; transition: border-color .15s, box-shadow .15s, background .15s; }
.lg-input input::placeholder { color: #9aa6b8; }
.lg-input input:focus { border-color: #1b4fa8; background: #fff; box-shadow: 0 0 0 4px rgba(27,79,168,0.13); }
.lg-input input[aria-invalid='true'] { border-color: #dc2626; }
.lg-eye { position: absolute; right: 6px; top: 50%; transform: translateY(-50%); width: 38px; height: 38px; display: flex; align-items: center; justify-content: center;
  background: none; border: none; border-radius: 8px; cursor: pointer; color: #7a8799; }
.lg-eye:focus-visible, .lg-btn:focus-visible { outline: 3px solid #1b4fa8; outline-offset: 2px; }
.lg-err { display: flex; align-items: center; gap: 8px; margin-top: 18px; padding: 11px 14px; border-radius: 10px; font-size: 13.5px; font-weight: 600;
  background: #fef2f2; color: #b91c1c; border: 1px solid #fecaca; }
.lg-btn { width: 100%; height: 52px; margin-top: 24px; border: none; border-radius: 10px; cursor: pointer; font-family: inherit; font-size: 16px; font-weight: 700;
  letter-spacing: 0.01em; color: #fff; background: #1b4fa8; box-shadow: 0 8px 20px -8px rgba(27,79,168,0.65); transition: background .15s, transform .1s; }
.lg-btn:hover { background: #163f88; }
.lg-btn:active { transform: scale(0.985); }
/* connection + version on one row right under the button — both stay on the first screen of a small phone */
.lg-status { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: 14px; --faint: #475569; }
.lg-net { display: flex; align-items: center; gap: 7px; font-size: 12.5px; font-weight: 600; white-space: nowrap; }
.lg-status [data-testid='build-stamp'] { text-align: right; }
.lg-note { display: flex; align-items: flex-start; gap: 8px; margin-top: 26px; padding-top: 18px; border-top: 1px solid rgba(100,116,139,0.28); font-size: 12px; line-height: 1.55; color: #475569; }
.lg-note svg { flex-shrink: 0; margin-top: 1px; color: #1b4fa8; }
.lg-foot { margin-top: 14px; font-size: 11.5px; color: #475569; line-height: 1.6; }

/* phone / portrait tablet: photo on top, form under it */
@media (max-width: 899px), (orientation: portrait) and (max-width: 1100px) {
  .lg-body { grid-template-columns: 1fr; grid-template-rows: auto 1fr; }
  /* the photo takes what the form leaves over, so the button, connection and version fit the first screen */
  .lg-hero { height: clamp(120px, 30vh, 340px); height: clamp(120px, calc(100dvh - 600px), 340px); min-height: 0; }
  .lg-hero img { object-position: 70% 40%; }
  .lg-hero-top { padding: calc(16px + env(safe-area-inset-top)) 20px 16px calc(20px + env(safe-area-inset-left)); font-size: 10.5px; }
  .lg-hero-foot { padding: 0 20px 32px calc(20px + env(safe-area-inset-left)); }
  .lg-hero-foot h2 { font-size: 18px; }
  .lg-hero-foot p { display: none; }
  .lg-tags { display: none; }
  .lg-panel { border-left: none; justify-content: flex-start;
    padding: 24px calc(22px + env(safe-area-inset-right)) calc(26px + env(safe-area-inset-bottom)) calc(22px + env(safe-area-inset-left)); margin-top: -18px; border-radius: 20px 20px 0 0; z-index: 2;
    box-shadow: 0 -10px 30px -18px rgba(8,24,54,0.5); }
  .lg-logo { height: 46px; }
  .lg-title { margin-top: 18px; font-size: 24px; }
  .lg-hero::after { background: linear-gradient(180deg, rgba(8,24,54,0.5) 0%, rgba(8,24,54,0.05) 30%, rgba(8,24,54,0.25) 55%, rgba(8,24,54,0.92) 100%); }
}
/* portrait tablet: a taller photo, so the form does not float over an empty page */
@media (orientation: portrait) and (min-width: 600px) and (max-width: 1100px) {
  .lg-hero { height: clamp(240px, 40vh, 560px); height: clamp(240px, calc(100dvh - 640px), 560px); }
  /* caption and form share a left edge */
  .lg-hero-foot { padding: 0 34px 46px max(34px, calc((100% - 380px) / 2)); }
  .lg-hero-foot h2 { font-size: 30px; }
  .lg-hero-foot p { display: block; font-size: 15px; margin-top: 6px; }
  .lg-hero-top { padding: calc(26px + env(safe-area-inset-top)) 34px 26px max(34px, calc((100% - 380px) / 2)); font-size: 12px; }
  .lg-panel { padding-top: 40px; }
  .lg-logo { height: 56px; }
}
/* a PC / laptop window that is not tall (1366x768 with browser bars): tighten the form column so nothing scrolls */
@media (min-width: 900px) and (max-height: 700px) {
  .lg-panel { padding-top: 20px; padding-bottom: 20px; }
  .lg-logo { height: 46px; }
  .lg-title { margin-top: 18px; font-size: 24px; }
  .lg-note { margin-top: 16px; padding-top: 12px; }
  .lg-tags { display: none; }
}
/* a phone held sideways: no room for the photo above the form, and a compact form */
@media (max-height: 560px) {
  .lg-hero-foot p, .lg-tags, .lg-note, .lg-sub { display: none; }
  .lg-logo { height: 32px; }
  .lg-title { margin-top: 8px; font-size: 20px; }
  .lg-field { margin-top: 10px; }
  .lg-field label { margin-bottom: 4px; }
  .lg-input input { height: 44px; }
  .lg-btn { margin-top: 14px; height: 46px; }
  .lg-status { margin-top: 10px; }
  .lg-foot { margin-top: 8px; }
  .lg-panel { padding-top: calc(14px + env(safe-area-inset-top)); padding-bottom: calc(14px + env(safe-area-inset-bottom)); }
}
@media (max-height: 560px) and (max-width: 899px) { .lg-hero { display: none; } .lg-panel { margin-top: 0; border-radius: 0; box-shadow: none; } }
@media (prefers-reduced-motion: reduce) { .lg-btn, .lg-input input { transition: none; } }
`

export function LoginScreen() {
  const login = useYard((s) => s.login)

  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [showPw, setShowPw]     = useState(false)
  const [err, setErr]           = useState('')
  const [loading, setLoading]   = useState(false)
  const [online, setOnline]     = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine))

  // บอก main.tsx ว่าอยู่หน้า login (ไม่มีงานค้าง) → อัปเดตเวอร์ชันใหม่ได้เลย
  useEffect(() => { window.dispatchEvent(new Event('sjwd-login-shown')) }, [])
  useEffect(() => {
    const on = () => setOnline(true), off = () => setOnline(false)
    window.addEventListener('online', on); window.addEventListener('offline', off)
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off) }
  }, [])

  const doLogin = () => {
    if (!username.trim()) { setErr('กรุณาใส่ชื่อผู้ใช้'); return }
    // no network: say so here — the sign-in would fail and read as a wrong password
    if (isConfigured() && typeof navigator !== 'undefined' && navigator.onLine === false) { setErr('ไม่มีอินเทอร์เน็ต — เชื่อมต่อแล้วลองใหม่'); return }
    setLoading(true)
    setTimeout(async () => {
      const ok = await login(username.trim(), password)
      if (!ok) { setLoading(false); setErr('ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง') }
      // on success: keep the loader up — App takes over with the same brand overlay
    }, 700)
  }

  // branded fill loader while signing in
  if (loading) return <LogoLoaderOverlay label="กำลังเข้าสู่ระบบ" />

  const hide = (e: React.SyntheticEvent<HTMLImageElement>) => { e.currentTarget.style.display = 'none' }
  return (
    <div className="lg-root" data-login-screen>
      <style>{CSS}</style>
      <InAppBrowserBanner />

      <div className="lg-body">
        {/* ── the port photo ── */}
        <div className="lg-hero" aria-hidden>
          <img src="/login-hero.webp" alt="" onError={hide} />
          <div className="lg-hero-top"><i />2PS Services Co., Ltd.</div>
          <div className="lg-hero-foot">
            <h2>Automotive Yard Management</h2>
            <p>ระบบบริหารลานรถยนต์ · รับรถเข้า ตรวจสภาพ จัดเก็บ และส่งมอบ</p>
            <div className="lg-tags"><span>Gate-in / Gate-out</span><span>PDI · PM · Final Check</span><span>Yard Location</span></div>
          </div>
        </div>

        {/* ── sign in ── */}
        <div className="lg-panel">
          <form className="lg-form" noValidate onSubmit={(e) => { e.preventDefault(); doLogin() }}>
            <img className="lg-logo" src="/2ps-logo.png" alt="2PS Services Co., Ltd." onError={hide} />
            <h1 className="lg-title">เข้าสู่ระบบ</h1>
            <p className="lg-sub"><b>2PS YMS</b> · SJWD Yard Control</p>

            {err && <div className="lg-err" role="alert"><AlertCircle size={16} style={{ flexShrink: 0 }} /> {err}</div>}

            <div className="lg-field">
              <label htmlFor="lg-user">ชื่อผู้ใช้</label>
              <div className="lg-input">
                <User className="lg-ic" size={18} />
                <input id="lg-user" placeholder="username" autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} autoFocus
                  aria-invalid={!!err && !username.trim()}
                  value={username} onChange={(e) => { setUsername(e.target.value); setErr('') }} />
              </div>
            </div>

            <div className="lg-field">
              <label htmlFor="lg-pass">รหัสผ่าน</label>
              <div className="lg-input">
                <Lock className="lg-ic" size={18} />
                <input id="lg-pass" type={showPw ? 'text' : 'password'} placeholder="••••••••" autoComplete="current-password" autoCapitalize="none" autoCorrect="off" spellCheck={false}
                  value={password} onChange={(e) => { setPassword(e.target.value); setErr('') }} />
                <button type="button" className="lg-eye" onClick={() => setShowPw((v) => !v)} aria-label={showPw ? 'ซ่อนรหัสผ่าน' : 'แสดงรหัสผ่าน'}>
                  {showPw ? <EyeOff size={18} /> : <Eye size={18} />}
                </button>
              </div>
            </div>

            <button type="submit" className="lg-btn">เข้าสู่ระบบ</button>

            <div className="lg-status">
              {/* what the device reports — not a check of the server, so it only says online / no internet */}
              <div className="lg-net" role="status" style={{ color: online ? '#15803d' : '#b91c1c' }} data-login-net={online ? 'online' : 'offline'}>
                {online ? <Wifi size={14} /> : <WifiOff size={14} />}
                {online ? 'ออนไลน์' : 'ไม่มีอินเทอร์เน็ต'}
              </div>
              <BuildStamp />
            </div>

            <div className="lg-note">
              <ShieldCheck size={15} />
              <span>สำหรับพนักงานและผู้ที่ได้รับอนุญาตเท่านั้น · รายการที่บันทึกจะระบุชื่อผู้ทำรายการ</span>
            </div>
            <div className="lg-foot">
              © {new Date().getFullYear()} 2PS Services Co., Ltd.
            </div>
          </form>
        </div>
      </div>
    </div>
  )
}
