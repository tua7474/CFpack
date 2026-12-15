'use client'

import { useEffect } from 'react'

// หน้าที่ต้องล็อกอินแอดมิน: พาไปหน้า /admin-login แล้วกลับมาหน้านี้เมื่อเข้าสู่ระบบเสร็จ
export default function AdminLogin({ onDone }: { onDone?: () => void }) {
  void onDone
  useEffect(() => {
    window.location.href = '/admin-login?next=' + encodeURIComponent(window.location.pathname + window.location.search)
  }, [])
  return <p className="p-6 text-gray-500">กำลังไปหน้าเข้าสู่ระบบ...</p>
}
