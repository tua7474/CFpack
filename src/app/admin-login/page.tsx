'use client'

import { Suspense, useEffect, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { syncManagerPass } from '@/components/staff-session-sync'

// ── เข้าสู่ระบบ: แอดมิน (OTP ทาง LINE) และผู้จัดการ (รหัสเดิม) ─────────────
// ไม่ต้องกรอกเบอร์: ระบบรู้ว่าเป็นใครจาก LINE ที่ขอรหัส

function safeNext(v: string | null, fallback: string) {
  // กันพาไปเว็บอื่น: รับเฉพาะลิงก์ภายในแอป
  return v && v.startsWith('/') && !v.startsWith('//') ? v : fallback
}

function LoginForm() {
  const params = useSearchParams()
  const next = params.get('next')
  const [checking, setChecking] = useState(true)
  const [otp, setOtp] = useState('')
  const [mgr, setMgr] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    (async () => {
      // ล็อกอินอยู่แล้ว → กลับไปหน้าเดิม
      const cur = await fetch('/api/admin-session').then(r => r.json()).catch(() => ({}))
      if (cur.role === 'admin') {
        // คืนข้อมูลแอดมินในเบราว์เซอร์ด้วย (กรณีถูกลิงก์สาขาเขียนทับ)
        if (cur.session) { try { localStorage.setItem('branch_session', JSON.stringify(cur.session)) } catch { /* ignore */ } }
        window.location.replace(safeNext(next, '/')); return
      }
      if (cur.role === 'manager' && next && !ADMIN_ONLY(next)) { window.location.replace(safeNext(next, '/booking2')); return }
      // ผู้จัดการที่ล็อกอินค้างไว้ในเครื่อง → ออกบัตรผ่านให้อัตโนมัติ
      if (cur.role !== 'manager' && await syncManagerPass() && next && !ADMIN_ONLY(next)) { window.location.replace(safeNext(next, '/booking2')); return }
      setChecking(false)
    })()
  }, [next])

  async function submitOtp(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true); setErr(null)
    const res = await fetch('/api/admin-session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: otp }) })
    const d = await res.json().catch(() => ({}))
    setBusy(false)
    if (!d.ok) return setErr(d.error ?? 'รหัสไม่ถูกต้อง')
    try { localStorage.setItem('branch_session', JSON.stringify(d.session)) } catch { /* ignore */ }
    window.location.replace(safeNext(next, '/'))
  }

  async function submitManager(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true); setErr(null)
    const res = await fetch('/api/branches/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: mgr.trim() }) })
    const d = await res.json().catch(() => ({}))
    setBusy(false)
    if (d.admin_login) return setErr('รหัสนี้เป็นของแอดมิน กรุณาใช้รหัสจาก LINE ด้านบน')
    if (!res.ok) return setErr('ไม่พบรหัสนี้ในระบบ')
    if (!d.is_manager) return setErr('รหัสนี้ไม่มีสิทธิ์เข้าหน้านี้')
    try {
      localStorage.setItem('branch_session', JSON.stringify({
        branch_id: d.branch_id, branch_name: d.branch_name, phone: d.phone, is_admin: false, is_manager: true, allowed_pages: d.allowed_pages ?? [],
      }))
    } catch { /* ignore */ }
    if (next && ADMIN_ONLY(next)) return setErr('หน้านี้สำหรับแอดมินเท่านั้น')
    window.location.replace(safeNext(next, '/booking2'))
  }

  if (checking) return <p className="p-6 text-gray-500">กำลังตรวจสอบ...</p>
  const adminOnly = !!next && ADMIN_ONLY(next)
  return (
    <div className="max-w-sm mx-auto mt-10 space-y-4 px-4">
      <h1 className="text-xl font-bold text-gray-700">เข้าสู่ระบบ CF</h1>
      {err && <p className="text-sm text-red-600 bg-red-50 rounded p-2">{err}</p>}

      <form onSubmit={submitOtp} className="bg-white rounded-lg shadow p-5 space-y-3">
        <h2 className="font-bold">แอดมิน</h2>
        <ol className="text-sm text-gray-600 list-decimal pl-5 space-y-1">
          <li>เปิด LINE → แชทส่วนตัวกับบอทร้าน (ไม่ใช่ในกลุ่ม)</li>
          <li>พิมพ์คำว่า <b>รหัส</b> แล้วส่ง</li>
          <li>ใส่รหัส 6 หลักที่บอทตอบกลับด้านล่าง (ใช้ได้ 5 นาที)</li>
        </ol>
        <input value={otp} onChange={e => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" autoComplete="one-time-code"
          placeholder="รหัส 6 หลัก" className="w-full border rounded px-3 py-2 text-center text-2xl tracking-[0.4em]" />
        <button type="submit" disabled={busy || otp.length !== 6} className="w-full py-2 rounded bg-[#9b9484] text-white disabled:opacity-50">เข้าสู่ระบบแอดมิน</button>
        <p className="text-xs text-gray-400">เข้าแล้วเครื่องนี้จำไว้ 30 วัน</p>
      </form>

      {!adminOnly && (
        <form onSubmit={submitManager} className="bg-white rounded-lg shadow p-5 space-y-3">
          <h2 className="font-bold">ผู้จัดการ</h2>
          <input value={mgr} onChange={e => setMgr(e.target.value)} placeholder="รหัสผู้จัดการ" autoComplete="off"
            className="w-full border rounded px-3 py-2" />
          <button type="submit" disabled={busy || !mgr.trim()} className="w-full py-2 rounded border border-[#9b9484] text-[#7a7466] disabled:opacity-50">เข้าสู่ระบบผู้จัดการ</button>
        </form>
      )}
    </div>
  )
}

// หน้าที่ผู้จัดการเข้าไม่ได้ (ต้องตรงกับ src/proxy.ts)
function ADMIN_ONLY(path: string) {
  const p = path.split('?')[0]
  const staff = ['/restock', '/po', '/retail-prices', '/suppliers', '/booking2', '/booking-foy', '/orders']
  return !staff.some(s => p === s || p.startsWith(s + '/'))
}

export default function AdminLoginPage() {
  return <Suspense fallback={<p className="p-6 text-gray-500">กำลังโหลด...</p>}><LoginForm /></Suspense>
}
