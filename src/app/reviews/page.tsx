'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'

// ── หน้าตรวจรีวิวจากเว็บไซต์ (cf-shop) ───────────────────────────────────────
// เข้าได้เฉพาะแอดมินที่ยืนยันรหัส OTP ทาง LINE (ล็อกอินฝั่งเซิร์ฟเวอร์)

type Review = {
  id: number; product: string; name: string; rating: number; model: string | null; width: string | null; color: string | null
  body: string; status: string; verified: boolean; reply: string | null; created_at: string; images: number[]
}

const TABS: [string, string][] = [
  ['/', '📦 สต็อค'], ['/stock', '🌿 สต็อคฝอย'], ['/orders', '📋 ใบจอง'], ['/branches', '🏪 สาขาและตัวแทน'],
  ['/delivery', '🚚 จัดส่ง'], ['/withdrawal', '📤 เบิกของ'], ['/restock', '📥 ใบPO'], ['/suppliers', '🏭 ซัพพลายเออร์'],
  ['/foy-line', '🌀 ไลน์ผลิตกระดาษฝอย'], ['/finance', '💰 การเงิน'], ['/branch-stock', '🏬 สต็อคสาขา'],
  ['/branch-foy-stock', '🌿 สต็อคฝอยสาขา'], ['/ocha-import', '📊 นำเข้า Ocha'], ['/retail-prices', '🏷️ ราคาขายปลีก'],
]
const STATUS: [string, string][] = [['pending', 'รอตรวจ'], ['approved', 'แสดงบนเว็บ'], ['hidden', 'ซ่อนแล้ว']]
const stars = (n: number) => '★★★★★'.slice(0, n) + '☆☆☆☆☆'.slice(0, 5 - n)

function AdminLogin({ onDone }: { onDone: () => void }) {
  const [phone, setPhone] = useState('')
  const [code, setCode] = useState('')
  const [sent, setSent] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function send() {
    setBusy(true); setErr(null)
    const res = await fetch('/api/branches/otp', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'send', phone, purpose: 'admin_login' }) })
    const d = await res.json().catch(() => ({}))
    setBusy(false)
    if (d.ok) setSent(true)
    else setErr(d.error === 'not_admin' ? 'เบอร์นี้ไม่ใช่แอดมิน' : d.error === 'line_not_linked' ? 'เบอร์นี้ยังไม่ได้ผูก LINE จึงส่งรหัสไม่ได้' : 'ส่งรหัสไม่สำเร็จ ลองใหม่อีกครั้ง')
  }
  async function verify() {
    setBusy(true); setErr(null)
    const res = await fetch('/api/branches/otp', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'verify', phone, code }) })
    const d = await res.json().catch(() => ({}))
    setBusy(false)
    if (d.valid) onDone()
    else setErr(d.error === 'too_many_attempts' ? 'ใส่รหัสผิดหลายครั้ง รอ 5 นาทีแล้วลองใหม่' : 'รหัสไม่ถูกต้องหรือหมดอายุ')
  }

  return (
    <div className="max-w-sm mx-auto mt-10 bg-white rounded-lg shadow p-5 space-y-3">
      <h2 className="font-bold text-lg">เข้าสู่ระบบผู้ดูแล</h2>
      <p className="text-sm text-gray-500">ระบบจะส่งรหัส 6 หลักไปที่ LINE ของเบอร์แอดมิน ใช้ได้ 5 นาที เข้าแล้วจำไว้ 30 วันในเครื่องนี้</p>
      <input value={phone} onChange={e => setPhone(e.target.value)} placeholder="เบอร์โทรแอดมิน" inputMode="tel"
        className="w-full border rounded px-3 py-2" disabled={sent} />
      {sent && <input value={code} onChange={e => setCode(e.target.value)} placeholder="รหัส 6 หลักจาก LINE" inputMode="numeric"
        className="w-full border rounded px-3 py-2" />}
      {err && <p className="text-sm text-red-600">{err}</p>}
      {!sent
        ? <button onClick={send} disabled={busy || !phone} className="w-full py-2 rounded bg-[#9b9484] text-white disabled:opacity-50">ส่งรหัสทาง LINE</button>
        : <button onClick={verify} disabled={busy || code.length < 6} className="w-full py-2 rounded bg-[#9b9484] text-white disabled:opacity-50">ยืนยันรหัส</button>}
    </div>
  )
}

export default function ReviewsPage() {
  const [admin, setAdmin] = useState<boolean | null>(null)
  const [status, setStatus] = useState('pending')
  const [data, setData] = useState<{ reviews: Review[]; counts: Record<string, number> } | null>(null)
  const [replyDraft, setReplyDraft] = useState<Record<number, string>>({})
  const [zoom, setZoom] = useState<number | null>(null)

  const checkSession = useCallback(async () => {
    const d = await fetch('/api/admin-session').then(r => r.json()).catch(() => ({ admin: false }))
    setAdmin(!!d.admin)
  }, [])
  useEffect(() => { checkSession() }, [checkSession])

  const load = useCallback(async () => {
    const res = await fetch(`/api/reviews-admin?status=${status}`)
    if (res.status === 401) { setAdmin(false); return }
    setData(await res.json())
  }, [status])
  useEffect(() => { if (admin) load() }, [admin, load])

  async function patch(body: Record<string, unknown>) {
    const res = await fetch('/api/reviews-admin', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    if (res.status === 401) { setAdmin(false); return }
    load()
  }

  return (
    <div className="min-h-screen bg-gray-100">
      <header className="bg-[#9b9484] text-white px-6 py-3 shadow flex items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold">CF ระบบจัดการข้อมูล</h1>
          <p className="text-orange-100 text-xs mt-0.5">รีวิวจากเว็บไซต์ — ตรวจก่อนแสดง ลูกค้าเห็นเฉพาะรีวิวที่อนุมัติแล้ว</p>
        </div>
        {admin && <button onClick={async () => { await fetch('/api/admin-session', { method: 'DELETE' }); setAdmin(false) }}
          className="text-sm px-3 py-1 rounded bg-white/20 hover:bg-white/30">ออกจากระบบผู้ดูแล</button>}
      </header>
      <div className="bg-white border-b border-gray-200 px-4 shadow-sm flex overflow-x-auto">
        {TABS.map(([href, label]) => (
          <Link key={href} href={href} className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">{label}</Link>
        ))}
        <span className="inline-block px-4 py-3 text-sm font-medium border-b-2 border-gray-500 text-green-400 bg-green-50 whitespace-nowrap">⭐ รีวิว</span>
      </div>

      {admin === null ? <p className="p-6 text-gray-400">กำลังตรวจสอบ...</p>
        : !admin ? <AdminLogin onDone={checkSession} />
        : (
        <main className="p-4 space-y-3 max-w-4xl">
          <div className="flex gap-2">
            {STATUS.map(([k, label]) => (
              <button key={k} onClick={() => setStatus(k)}
                className={`px-4 py-1.5 rounded text-sm ${status === k ? 'bg-[#9b9484] text-white' : 'bg-white border'}`}>
                {label} ({data?.counts[k] ?? 0})
              </button>
            ))}
          </div>
          {status === 'pending' && <p className="text-sm text-gray-500">ตรวจรูปทุกรูปก่อนอนุมัติ: ไม่มีหน้าคนที่ไม่ยินยอม ไม่มีชื่อ ที่อยู่ หรือเบอร์บนใบปะหน้า</p>}
          {!data ? <p className="text-gray-400">กำลังโหลด...</p>
            : data.reviews.length === 0 ? <p className="text-gray-400 py-8 text-center">ไม่มีรีวิวในหมวดนี้</p>
            : data.reviews.map(r => (
            <div key={r.id} className="bg-white rounded-lg shadow-sm p-4 space-y-2">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-semibold">{r.name}</span>
                <span className="text-amber-500">{stars(r.rating)}</span>
                {r.verified && <span className="text-xs px-2 py-0.5 rounded bg-green-100 text-green-700">✓ ซื้อแล้ว</span>}
                <span className="text-gray-400">{new Date(r.created_at).toLocaleString('th-TH')}</span>
              </div>
              {(r.model || r.width || r.color) && <p className="text-xs text-gray-500">{[r.model, r.width, r.color && `สี ${r.color}`].filter(Boolean).join(' · ')}</p>}
              <p className="whitespace-pre-wrap">{r.body}</p>
              {r.images.length > 0 && (
                <div className="flex gap-2">
                  {r.images.map(id => (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img key={id} src={`/api/reviews-admin/img/${id}`} alt="" onClick={() => setZoom(id)}
                      className="w-24 h-24 object-cover rounded border cursor-zoom-in" />
                  ))}
                </div>
              )}
              <div className="flex flex-wrap gap-2 pt-1">
                {r.status !== 'approved' && <button onClick={() => patch({ id: r.id, status: 'approved' })} className="px-3 py-1 rounded bg-green-600 text-white text-sm">✓ อนุมัติ แสดงบนเว็บ</button>}
                {r.status !== 'hidden' && <button onClick={() => patch({ id: r.id, status: 'hidden' })} className="px-3 py-1 rounded bg-gray-200 text-sm">ซ่อน</button>}
                <button onClick={() => patch({ id: r.id, verified: !r.verified })} className="px-3 py-1 rounded border text-sm">
                  {r.verified ? 'เอาป้าย "ซื้อแล้ว" ออก' : 'ติดป้าย "✓ ซื้อแล้ว" (ตรวจแล้วว่าซื้อจริง)'}
                </button>
              </div>
              <div className="flex gap-2">
                <textarea value={replyDraft[r.id] ?? r.reply ?? ''} onChange={e => setReplyDraft(d => ({ ...d, [r.id]: e.target.value }))}
                  placeholder="ตอบกลับจากร้าน (แสดงใต้รีวิว)" rows={2} className="flex-1 border rounded px-2 py-1 text-sm" />
                <button onClick={() => patch({ id: r.id, reply: replyDraft[r.id] ?? r.reply ?? '' })} className="px-3 rounded bg-[#9b9484] text-white text-sm">บันทึกคำตอบ</button>
              </div>
            </div>
          ))}
        </main>
      )}
      {zoom !== null && (
        <div onClick={() => setZoom(null)} className="fixed inset-0 bg-black/80 flex items-center justify-center z-50 cursor-zoom-out">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={`/api/reviews-admin/img/${zoom}`} alt="" className="max-w-[95vw] max-h-[95vh]" />
        </div>
      )}
    </div>
  )
}
