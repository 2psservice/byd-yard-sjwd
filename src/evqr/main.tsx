/**
 * /ev-qr — the page a charger's QR sticker opens (07/12). Its own small entry: no login, no app stores,
 * no sync — it only talks to /api/ev-qr (functions/api/ev-qr). See src/lib/evQr.ts for why.
 */
import React from 'react'
import ReactDOM from 'react-dom/client'
import '@fontsource/ibm-plex-sans-thai/400.css'
import '@fontsource/ibm-plex-sans-thai/600.css'
import '@fontsource/ibm-plex-sans-thai/700.css'
import '@fontsource/montserrat/600.css'
import '@fontsource/montserrat/700.css'
import '@fontsource/jetbrains-mono/700.css'
import '../index.css'
import { EvQrPage } from './EvQrPage'

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode><EvQrPage /></React.StrictMode>,
)
