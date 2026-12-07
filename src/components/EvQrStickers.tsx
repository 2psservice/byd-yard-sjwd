import { useEffect, useState } from 'react'
import { BrowserQRCodeSvgWriter } from '@zxing/browser'
import { Loader2, Printer, QrCode } from 'lucide-react'
import { Modal } from './ui'
import { useYard } from '../store/useYard'

/**
 * QR stickers for the chargers (07/12): one per head, for the yard on screen. Staff scan it with the
 * phone camera after unplugging a car and finish the charge without logging in (/ev-qr).
 * The link is made by the server (functions/api/ev-qr/link) — the key in it can't be made on a phone.
 */
export function EvQrStickers({ open, onClose }: { open: boolean; onClose: () => void }) {
  const site = useYard((s) => s.currentSite)
  const siteName = useYard((s) => s.sites.find((x) => x.id === s.currentSite)?.name ?? '')
  const [heads, setHeads] = useState(2)
  const [links, setLinks] = useState<Record<number, string>>({})
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open || !site) return
    let live = true
    setBusy(true); setErr('')
    const token = useYard.getState().sessionToken ?? ''
    Promise.all(Array.from({ length: heads }, (_, i) => i + 1).map(async (head) => {
      const r = await fetch('/api/ev-qr/link', { method: 'POST', headers: { 'content-type': 'application/json', 'x-sjwd-token': token }, body: JSON.stringify({ site, head }) })
      if (!r.ok) throw new Error(r.status === 501 ? 'ยังไม่ได้ตั้งค่า EV_QR_SECRET ใน Cloudflare' : r.status === 401 ? 'ต้องล็อกอินใหม่' : `ทำ QR ไม่สำเร็จ (${r.status})`)
      return [head, ((await r.json()) as { link: string }).link] as const
    })).then((pairs) => { if (live) setLinks(Object.fromEntries(pairs)) })
      .catch((e) => { if (live) setErr(e instanceof Error ? e.message : 'ทำ QR ไม่สำเร็จ') })
      .finally(() => { if (live) setBusy(false) })
    return () => { live = false }
  }, [open, site, heads])

  const svgOf = (link: string, size: number) => {
    try { return new BrowserQRCodeSvgWriter().write(link, size, size).outerHTML } catch { return '' }
  }
  const sticker = (head: number, size: number) => `
    <div class="st"><div class="t">EV Charging</div><div class="h">หัวชาร์จ ${head}</div>
    ${svgOf(links[head], size)}
    <div class="s">${siteName.replace(/[<>&]/g, '')}</div><div class="n">ถอดสายชาร์จแล้ว สแกนเพื่อบันทึกหลังชาร์จ<br>ถ่ายรูปหน้าจอแบต + ใส่ % · ไม่ต้องล็อกอิน</div></div>`
  const print = () => {
    const w = window.open('', '_blank')
    if (!w) return
    w.document.write(`<!doctype html><html lang="th"><head><meta charset="utf-8"><title>QR หัวชาร์จ · ${siteName}</title><style>
      body{margin:0;font-family:'IBM Plex Sans Thai',system-ui,sans-serif;color:#111}
      .st{width:90mm;margin:8mm auto;padding:6mm;border:2px solid #16a34a;border-radius:6mm;text-align:center;page-break-inside:avoid}
      .t{font-size:16pt;font-weight:700;color:#16a34a}.h{font-size:28pt;font-weight:800;margin:1mm 0 2mm}
      .s{font-size:13pt;font-weight:700;margin-top:2mm}.n{font-size:11pt;color:#333;margin-top:1mm;line-height:1.35}
      svg{width:62mm;height:62mm}@media print{.st{margin:6mm auto}}</style></head><body>
      ${Object.keys(links).map((h) => sticker(Number(h), 300)).join('')}
      <script>setTimeout(()=>{print()},300)</script></body></html>`)
    w.document.close()
  }

  return (
    <Modal open={open} onClose={onClose} title={<span className="flex items-center gap-2"><QrCode size={18} /> QR หัวชาร์จ · {siteName || '—'}</span>}
      footer={<button className="btn btn-primary px-4 py-2" disabled={busy || !!err || !Object.keys(links).length} onClick={print} data-evqr-print><Printer size={15} /> พิมพ์ QR</button>}>
      <div className="space-y-3 text-[13px]">
        <div style={{ color: 'var(--muted)' }}>ติด QR ที่หัวชาร์จแต่ละหัว · พนักงานถอดสายแล้วสแกนด้วยกล้องมือถือ เลือกรถ ถ่ายรูปหน้าจอแบต ใส่ % → บันทึกหลังชาร์จ โดยไม่ต้องล็อกอิน (บันทึกเป็น "QR หัวชาร์จ 1")</div>
        <label className="flex items-center gap-2">
          <span className="font-semibold">จำนวนหัวชาร์จ</span>
          <select value={heads} onChange={(e) => setHeads(Number(e.target.value))} className="input py-1 px-2 w-20">
            {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        {!site && <div style={{ color: '#dc2626' }}>เลือกยาร์ดก่อน</div>}
        {err && <div style={{ color: '#dc2626' }} data-evqr-sticker-error>{err}</div>}
        {busy && <div className="flex items-center gap-2" style={{ color: 'var(--muted)' }}><Loader2 size={15} className="animate-spin" /> กำลังทำ QR…</div>}
        <div className="grid grid-cols-2 gap-3">
          {Object.entries(links).map(([h, link]) => (
            <div key={h} className="panel p-3 text-center" data-evqr-sticker={h}>
              <div className="font-bold text-[15px]" style={{ color: '#16a34a' }}>หัวชาร์จ {h}</div>
              <div className="mx-auto mt-1" style={{ width: 150 }} dangerouslySetInnerHTML={{ __html: svgOf(link, 150) }} />
            </div>
          ))}
        </div>
      </div>
    </Modal>
  )
}
