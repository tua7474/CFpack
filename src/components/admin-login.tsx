'use client'

import { useState } from 'react'

// ฟอร์มเข้าสู่ระบบผู้ดูแลด้วยรหัส OTP ทาง LINE (ใช้ในหน้ารีวิวและหน้าออเดอร์เว็บ)
export default function AdminLogin({ onDone }: { onDone: () => void }) {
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
