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

// หน้าที่ผู้จัดการเข้าไม่ได้ (ต้องตรงกับ src/proxy.ts) — ซ่อนแท็บในแถบเมนูให้สะอาดตา
// (ความปลอดภัยจริงอยู่ที่ src/proxy.ts ต่อให้พิมพ์ลิงก์เองก็เข้าไม่ได้)
const ADMIN_ONLY_TABS = ['/', '/stock', '/history', '/stock-history', '/branches', '/delivery', '/withdrawal', '/foy-line',
  '/finance', '/branch-stock', '/branch-foy-stock', '/ocha-import', '/reviews', '/web-orders']

function hideAdminTabsForManager() {
  try {
    const s = JSON.parse(localStorage.getItem('branch_session') ?? 'null')
    if (!s?.is_manager || s?.is_admin) return
    if (document.getElementById('cf-manager-tabs')) return
    const css = ADMIN_ONLY_TABS.map(h => `.border-b.flex.overflow-x-auto > a[href="${h}"]`).join(',\n') + ' { display: none !important; }'
    const el = document.createElement('style')
    el.id = 'cf-manager-tabs'
    el.textContent = css
    document.head.appendChild(el)
  } catch { /* ignore */ }
}

export default function StaffSessionSync() {
  useEffect(() => { hideAdminTabsForManager(); syncManagerPass() }, [])
  return null
}
