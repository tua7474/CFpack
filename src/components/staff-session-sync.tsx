'use client'

import { useEffect } from 'react'

// ผู้จัดการที่ล็อกอินค้างไว้ก่อนระบบใหม่: ออกบัตรผ่านให้อัตโนมัติจากรหัสเดิมในเครื่อง ไม่ต้องล็อกอินใหม่
export async function syncManagerPass(): Promise<boolean> {
  try {
    const raw = localStorage.getItem('branch_session')
    if (!raw) return false
    const s = JSON.parse(raw)
    if (!s?.is_manager || s?.is_admin || !s?.phone) return false
    const cur = await fetch('/api/admin-session').then(r => r.json()).catch(() => ({}))
    if (cur.role === 'manager' || cur.role === 'admin') return true
    const res = await fetch('/api/branches/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: s.phone }),
    })
    if (!res.ok) return false
    const d = await res.json()
    return d.is_manager === true
  } catch { return false }
}

export default function StaffSessionSync() {
  useEffect(() => { syncManagerPass() }, [])
  return null
}
