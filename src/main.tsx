import React from 'react'
import ReactDOM from 'react-dom/client'
import { registerSW } from 'virtual:pwa-register'
// self-hosted fonts (bundled + precached by the PWA) — replaces the Google
// Fonts stylesheet that render-blocked the first paint for 10s+ whenever the
// yard network was slow or the CDN unreachable
// ตัวอักษรอังกฤษ/ตัวเลขทั้งแอป: Montserrat — ทรงเรขาคณิตแบบ Gotham (Gotham ตัวจริงต้องซื้อลิขสิทธิ์) · ภาษาไทยใช้ IBM Plex Sans Thai / ฟอนต์ระบบเหมือนเดิม
import '@fontsource/montserrat/400.css'
import '@fontsource/montserrat/500.css'
import '@fontsource/montserrat/600.css'
import '@fontsource/montserrat/700.css'
import '@fontsource/montserrat/800.css'
import '@fontsource/ibm-plex-sans-thai/300.css'
import '@fontsource/ibm-plex-sans-thai/400.css'
import '@fontsource/ibm-plex-sans-thai/500.css'
import '@fontsource/ibm-plex-sans-thai/600.css'
import '@fontsource/ibm-plex-sans-thai/700.css'
import '@fontsource/jetbrains-mono/400.css'
import '@fontsource/jetbrains-mono/500.css'
import '@fontsource/jetbrains-mono/700.css'
import App from './App'
import { ErrorBoundary } from './components/ErrorBoundary'
import { installRipple } from './lib/ripple'
import { installInvisibleCharGuard } from './lib/invisibleChars'
import { escapeInAppBrowser } from './lib/inAppBrowser'
import { reloadForChunkError } from './lib/chunkReload'
import { markAutoUpdate, readLastAutoUpdate, shouldAutoUpdate, shouldAutoUpdateOnLogin, shouldAutoUpdateOnResume, trackInteraction } from './lib/autoUpdate'
import { isLiteFx } from './lib/device'
import { driveInProgress } from './lib/driveSession'
import { armAlarmSound } from './lib/alarm'
import { belowMinBuild, mayForceReload, markForce, readLastForce, MIN_BUILD_POLL_MS, type BuildGuard } from './lib/minBuild'
import { supabase, isConfigured } from './lib/supabase'
import './index.css'
armAlarmSound() // the readings warning can beep: phones need one tap first to allow sound (07/12)
// the charger QR page (/ev-qr, its own ev-qr.html) must never open as the app with its login screen — if the host ever
// hands /ev-qr to the app instead, hop to the page itself once (07/12)
if (location.pathname.replace(/\/$/, '') === '/ev-qr') {
  try { if (!sessionStorage.getItem('sjwd-evqr-hop')) { sessionStorage.setItem('sjwd-evqr-hop', '1'); location.replace(`/ev-qr.html${location.search}`) } } catch { /* stay */ }
}

// เปิดจากลิงก์ใน LINE/โซเชียล → เด้งไป Chrome ก่อนเริ่มทำงาน (เบราว์เซอร์ฝังตัวบล็อกกล้อง)
escapeInAppBrowser()
// โหลดไฟล์หน้าไม่ได้ (deploy ใหม่กลางกะ / สัญญาณสะดุด) → รีโหลดเองครั้งเดียว ได้ไฟล์ชุดล่าสุด (ดู lib/chunkReload)
// ไม่ preventDefault: ถ้ารีโหลดไม่ได้ (เพิ่งรีโหลดไป) ข้อผิดพลาดไปถึง ErrorBoundary ตามเดิม
window.addEventListener('vite:preloadError', (e) => { reloadForChunkError(); void e })
if (isLiteFx) document.documentElement.classList.add('lite-fx')
// VIN ที่คัดลอกมาจาก Excel / LINE มักมีตัวอักษรล่องหนติดมา ค้นแล้วไม่เจอ → ตัดทิ้งทุกช่องข้อความ (ดู lib/invisibleChars)
installInvisibleCharGuard()

// PWA update flow: poll for a new deploy every 60s, but NEVER force-reload an
// open session (the old auto-reload wiped in-progress checklists/forms within
// a minute of every push). Instead show a small banner; the operator applies
// the update when they're between tasks.
// ข้อยกเว้นเดียว: ตอน "เพิ่งเปิดแอป และผู้ใช้ยังไม่แตะอะไรเลย" ยังไม่มีงานค้างให้หาย → อัปเดตเอง (ดู lib/autoUpdate)
// เครื่องที่ไม่กดแถบจะไม่ค้างเวอร์ชันเก่าเป็นวัน
const pageLoadedAt = Date.now()
const userTouched = trackInteraction()
// กลับมาเปิดแอปหลังทิ้งเบื้องหลังนาน (หน้าค้างในหน่วยความจำข้ามวัน): จดว่าซ่อนเมื่อไหร่/กลับมาเมื่อไหร่ และมีเวอร์ชันใหม่รออยู่หรือยัง
let hiddenAt: number | null = null
let resumedAt: number | null = null
let updateWaiting = false
const autoOnResume = (now: number) => resumedAt != null && shouldAutoUpdateOnResume({
  now, hiddenAt, resumedAt, interactedSinceResume: userTouched(), lastAutoAt: readLastAutoUpdate(),
})
document.addEventListener('visibilitychange', () => {
  const now = Date.now()
  if (document.visibilityState === 'hidden') { hiddenAt = now; return }
  resumedAt = now
  userTouched.reset() // นับการแตะตั้งแต่กลับมา ไม่ใช่การแตะก่อนทิ้งแอปไว้
  if (updateWaiting && !driveInProgress(now) && autoOnResume(now)) { markAutoUpdate(now); showUpdateBanner(true) }
})
// หน้า login (LoginScreen ยิงอีเวนต์ตอนแสดง): ยังไม่ล็อกอิน = ไม่มีงานค้าง → ถ้ามีเวอร์ชันใหม่รออยู่ อัปเดตเลย
const autoOnLoginScreen = () => {
  const now = Date.now()
  if (!updateWaiting || !shouldAutoUpdateOnLogin({ now, lastAutoAt: readLastAutoUpdate() })) return
  markAutoUpdate(now)
  const bar = document.getElementById('sw-update-banner')
  if (bar) bar.querySelector('button')?.click() // แถบรออยู่แล้ว → กดปุ่มอัปเดตแทน
  else showUpdateBanner(true)
}
window.addEventListener('sjwd-login-shown', autoOnLoginScreen)
const updateSW = registerSW({
  immediate: true,
  onRegisteredSW(_url, registration) {
    if (!registration) return
    setInterval(() => registration.update(), 60_000)
    // หน้างานสลับแอปบ่อย (LINE ↔ แอปนี้) — ตอนกลับมาให้เช็กเวอร์ชันใหม่ทันที
    // ไม่ต้องรอรอบ 60 วิ ซึ่งเบราว์เซอร์มักหน่วงไว้ตอนแท็บอยู่เบื้องหลัง
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') registration.update().catch(() => {})
    })
  },
  onNeedRefresh() {
    const now = Date.now()
    updateWaiting = true
    // a driver in the middle of a drive (screen locked, app just came back) is never reloaded under —
    // the update waits behind the banner until the car is parked
    const auto = !driveInProgress(now) && (shouldAutoUpdate({ now, loadedAt: pageLoadedAt, interacted: userTouched(), lastAutoAt: readLastAutoUpdate() })
      || autoOnResume(now)
      || (!!document.querySelector('[data-login-screen]') && shouldAutoUpdateOnLogin({ now, lastAutoAt: readLastAutoUpdate() })))
    if (auto) markAutoUpdate(now)
    showUpdateBanner(auto)
  },
})

// กด "อัปเดตเลย" แล้วต้องได้ของใหม่จริง ไม่ใช่ค้าง "กำลังอัปเดต…" ตลอดไป —
// ที่หน้างานเจอ: เราปล่อยหลายรอบต่อวัน service worker ตัวที่ "รอ" ตอนแถบขึ้น
// ถูกแทนด้วยตัวใหม่กว่าไปแล้ว ข้อความ SKIP_WAITING จากทางปกติจึงส่งไปหาตัวที่
// ตายแล้ว ไม่มีอะไรเกิดขึ้น เครื่องนั้นเลยค้างอยู่ที่บิลด์เก่าเป็นวัน (และทุก
// แพตช์กล้องหลังจากนั้นไม่เคยไปถึงเครื่องเลย) — จึงยิงซ้ำหาตัวที่รออยู่ "ตอนนี้"
// และถ้า 5 วิแล้วยังไม่รีโหลด ก็ล้างแคช ถอด SW แล้วโหลดใหม่จากเซิร์ฟเวอร์ตรงๆ
async function applyUpdate(btn: HTMLButtonElement) {
  btn.textContent = 'กำลังอัปเดต…'; btn.disabled = true
  let reloading = false
  const reload = () => { if (reloading) return; reloading = true; window.location.reload() }
  navigator.serviceWorker?.addEventListener('controllerchange', reload, { once: true })
  updateSW(true) // ทางปกติของ workbox
  try {
    const reg = await navigator.serviceWorker?.getRegistration()
    await reg?.update().catch(() => {})
    reg?.waiting?.postMessage({ type: 'SKIP_WAITING' })
  } catch { /* ไปทางสุดท้าย */ }
  setTimeout(async () => {
    if (reloading) return
    btn.textContent = 'โหลดใหม่ทั้งหมด…'
    try {
      const regs = await navigator.serviceWorker.getRegistrations()
      await Promise.all(regs.map(r => r.unregister()))
      const keys = await caches.keys()
      await Promise.all(keys.map(k => caches.delete(k)))
    } catch { /* ยังไงก็รีโหลด */ }
    reload()
  }, 5000)
}

function showUpdateBanner(auto = false) {
  if (document.getElementById('sw-update-banner')) return
  const bar = document.createElement('div')
  bar.id = 'sw-update-banner'
  bar.style.cssText = 'position:fixed;left:12px;right:12px;bottom:16px;z-index:100000;display:flex;align-items:center;gap:12px;padding:12px 16px;background:#0f172a;color:#fff;border-radius:16px;box-shadow:0 10px 32px -8px rgba(0,0,0,.4);font-family:inherit;font-size:14px'
  // บอกด้วยว่าเครื่องนี้อยู่บิลด์ไหน — คนหน้างานถ่ายจอส่งมาจะได้รู้ทันที
  bar.innerHTML = `<span style="flex:1">🚀 มีเวอร์ชันใหม่พร้อมใช้งาน<br><span style="font-size:11px;opacity:.6;font-family:monospace">เครื่องนี้: build ${__BUILD__}</span></span>`
  const btn = document.createElement('button')
  btn.textContent = 'อัปเดตเลย'
  btn.style.cssText = 'padding:8px 16px;border:none;border-radius:10px;background:#2563eb;color:#fff;font-weight:700;font-size:13.5px;cursor:pointer'
  btn.onclick = () => { void applyUpdate(btn) }
  const later = document.createElement('button')
  later.textContent = 'ไว้ก่อน'
  later.style.cssText = 'padding:8px 12px;border:none;border-radius:10px;background:rgba(255,255,255,.14);color:#fff;font-size:13px;cursor:pointer'
  later.onclick = () => bar.remove()
  bar.append(btn, later)
  document.body.appendChild(bar)
  if (auto) {
    // อัปเดตอัตโนมัติ (เพิ่งเปิดแอป ยังไม่แตะอะไร): ใช้ทางเดียวกับการกดปุ่ม รวมทางถอยล้างแคชถ้ารีโหลดไม่ทัน
    const label = bar.querySelector('span')
    if (label) label.firstChild!.textContent = '🚀 กำลังอัปเดตเป็นเวอร์ชันใหม่…'
    later.remove()
    void applyUpdate(btn)
  }
}

// เครื่องต่ำกว่า build ขั้นต่ำ (ผู้ดูแลระบบยก min_build) = ฐานข้อมูลไม่รับการบันทึกแล้ว → ปิดหน้าจอแล้วโหลดเวอร์ชันใหม่ทันที (lib/minBuild)
// เช็กตอนเปิดแอป · ทุก 3 นาที · ทุกครั้งที่กลับมาที่แอป
async function checkMinBuild() {
  if (!isConfigured() || document.getElementById('sw-force-update')) return
  try {
    const { data, error } = await supabase.from('app_config').select('value').eq('id', 'client_build_guard').maybeSingle()
    if (error || !belowMinBuild(__BUILD_AT__, data?.value as BuildGuard | undefined)) return
  } catch { return }
  showForcedUpdate()
}

function showForcedUpdate() {
  if (document.getElementById('sw-force-update')) return
  document.getElementById('sw-update-banner')?.remove()
  const wall = document.createElement('div')
  wall.id = 'sw-force-update'
  wall.style.cssText = 'position:fixed;inset:0;z-index:100001;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;padding:24px;background:#0f172a;color:#fff;text-align:center;font-family:inherit;font-size:16px'
  wall.innerHTML = `<div style="font-size:40px">🚀</div><div style="font-weight:700;font-size:18px">แอปเวอร์ชันเก่า กำลังอัปเดตเป็นเวอร์ชันใหม่…</div><div style="font-size:13px;opacity:.7">ระบบไม่รับการบันทึกจากเวอร์ชันนี้แล้ว รอสักครู่ แอปจะเปิดใหม่เอง</div><div style="font-size:11px;opacity:.5;font-family:monospace">เครื่องนี้: build ${__BUILD__}</div>`
  const btn = document.createElement('button')
  btn.textContent = 'อัปเดตเลย'
  btn.style.cssText = 'padding:12px 24px;border:none;border-radius:12px;background:#2563eb;color:#fff;font-weight:700;font-size:15px;cursor:pointer'
  btn.onclick = () => { markForce(Date.now()); void applyUpdate(btn) }
  wall.append(btn)
  document.body.appendChild(wall)
  const now = Date.now()
  // เพิ่งบังคับไปแล้วยังเก่า (ไฟล์ชุดใหม่ยังไม่ถึง) → ไม่รีโหลดวน ให้กดปุ่มเอง
  if (mayForceReload(now, readLastForce())) { markForce(now); void applyUpdate(btn) }
}
void checkMinBuild()
setInterval(() => { void checkMinBuild() }, MIN_BUILD_POLL_MS)
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void checkMinBuild() })

// คลื่นตอนกดปุ่มทั้งแอป (lib/ripple.ts)
installRipple()

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
)
