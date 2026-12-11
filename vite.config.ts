import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  // build stamp shown in the UI so stale service-worker builds are identifiable.
  // Bangkok time (CI runs in UTC — a stamp 7 h off the wall clock the yard sees
  // is useless for "which build is this phone on") + short commit SHA when CI
  // provides one, so a screenshot maps straight to a PR.
  define: {
    // เวลา build (ms) — แนบไปกับทุกคำขอขึ้นฐานข้อมูล (หัว x-sjwd-build ดู src/lib/supabase.ts) ให้ฐานข้อมูลแยก
    // แอปเวอร์ชันเก่าที่ค้างในเครื่องออกได้ (supabase-client-build-guard.sql)
    __BUILD_AT__: JSON.stringify(Date.now()),
    __BUILD__: JSON.stringify((() => {
      const t = new Date().toLocaleString('en-GB', { timeZone: 'Asia/Bangkok', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
      const sha = (process.env.GITHUB_SHA ?? '').slice(0, 7)
      return sha ? `${t} · ${sha}` : t
    })()),
  },
  // two pages: the app (index.html) and the charger QR page (ev-qr.html — no login, see src/evqr)
  build: { rollupOptions: { input: { main: 'index.html', evqr: 'ev-qr.html' } } },
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      // 'prompt': a new deploy must NOT hard-reload every open device mid-work
      // (it wiped in-progress PDI checklists / defect forms within 60s of every
      // push). main.tsx shows an "อัปเดต" banner instead; the user applies it.
      registerType: 'prompt',
      injectRegister: false,
      includeAssets: ['apple-touch-icon.png', '2ps-logo.png', 'front.png', 'side.png', 'car-top.png', 'wrench.png', 'dash-example.webp'],
      manifest: {
        name: 'SJWD Yard Control',
        short_name: 'SJYMS',
        description: 'ระบบบริหารลานจอดรถ SJWD — Automotive Yard Management System',
        lang: 'th',
        theme_color: '#1B4FA8',
        background_color: '#f0f4fb',
        display: 'standalone',
        orientation: 'any',
        start_url: '/',
        scope: '/',
        icons: [
          { src: 'pwa-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'pwa-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // prompt-mode update: the waiting SW activates only when the user taps
        // the update banner (updateSW → SKIP_WAITING) — no mid-work reloads
        skipWaiting: false,
        clientsClaim: true,
        // precache the app shell (JS/CSS/HTML/fonts/images) → instant cold loads.
        // ttf: the TH Sarabun faces the DN/IR print sheets embed — without them
        // in the precache, printing on yard wifi raced a 480 KB network fetch
        // and lost, falling back to a serif that clipped every table cell.
        // wasm: the ZXing barcode decoder (~1 MB) — every device without a
        // native BarcodeDetector (iOS Safari) fetches it cold on its FIRST scan
        // unless it's precached, racing yard wifi during the exact moment a
        // worker is standing at a car waiting for the camera to open.
        // Skip the lazily-imported Excel engines (~1.4 MB) — they're admin
        // import/export features a field phone never runs; fetched on demand.
        globPatterns: ['**/*.{js,css,html,png,svg,woff2,ttf,wasm}'],
        // skip the Excel engines (admin-only, fetched on demand) and font
        // subsets no screen renders (Thai + Latin are the only scripts used)
        globIgnores: ['**/exceljs*', '**/xlsx-*', '**/*cyrillic*', '**/*greek*', '**/*vietnamese*'],
        maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
        navigateFallback: '/index.html',
        // never cache the Supabase API/realtime — data must stay live
        // /ev-qr: the charger's QR page (no login, its own small entry — ev-qr.html) must never be swapped for the app
        navigateFallbackDenylist: [/^\/rest\//, /^\/realtime\//, /^\/ev-qr/],
        runtimeCaching: [
          {
            urlPattern: /^https:\/\/fonts\.(googleapis|gstatic)\.com\/.*/i,
            handler: 'CacheFirst',
            options: { cacheName: 'google-fonts', expiration: { maxEntries: 24, maxAgeSeconds: 60 * 60 * 24 * 365 } },
          },
          {
            // damage photos on R2 (immutable keys) — cache so previously viewed
            // photos still show offline, like the old inline data-URLs did
            urlPattern: /\/api\/photos\/.+/,
            handler: 'CacheFirst',
            options: { cacheName: 'damage-photos', expiration: { maxEntries: 600, maxAgeSeconds: 60 * 60 * 24 * 90 } },
          },
        ],
      },
    }),
  ],
  // allowedHosts: เปิดผ่าน cloudflared tunnel (*.trycloudflare.com) เพื่อทดสอบกล้องบนมือถือผ่าน HTTPS
  server: { port: 5173, host: true, allowedHosts: ['.trycloudflare.com'] },
})
