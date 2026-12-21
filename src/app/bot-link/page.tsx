'use client'

import { useEffect, useState } from 'react'

// หน้ายืนยัน ปิด/เปิดบอทกระดาษฝอย สำหรับแชทลูกค้า 1 คน (เปิดจากลิงก์ในแจ้งเตือน LINE แอดมิน)
// ต้องกดปุ่มยืนยันก่อน ระบบถึงจะทำงาน (กัน LINE เปิดลิงก์ดูตัวอย่างเองแล้วสั่งงานโดยไม่ตั้งใจ)
export default function BotLinkPage() {
  const [q, setQ] = useState<{ u: string; a: string; e: string; s: string } | null>(null)
  const [state, setState] = useState<'idle' | 'busy' | 'done' | 'error'>('idle')
  const [msg, setMsg] = useState('')

  useEffect(() => {
    const p = new URLSearchParams(window.location.search)
    setQ({ u: p.get('u') ?? '', a: p.get('a') ?? '', e: p.get('e') ?? '', s: p.get('s') ?? '' })
  }, [])

  if (!q) return null
  const off = q.a === 'off'

  async function go() {
    setState('busy')
    const res = await fetch('/api/foy-bot/link', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(q) })
    const d = await res.json().catch(() => ({}))
    if (res.ok) { setState('done'); setMsg(off ? 'ปิดบอทแชทนี้แล้ว แอดมินตอบลูกค้าเองได้เลย' : 'เปิดบอทแชทนี้แล้ว') }
    else { setState('error'); setMsg(d.error ?? 'ทำรายการไม่สำเร็จ') }
  }

  return (
    <main className="min-h-screen bg-[#E2DECA] flex items-center justify-center p-6">
      <div className="bg-white rounded-xl shadow p-6 max-w-sm w-full text-center space-y-4">
        <h1 className="text-lg font-bold">🤖 บอท LINE กระดาษฝอยไทย</h1>
        {state === 'done' || state === 'error' ? (
          <>
            <p className={state === 'done' ? 'text-green-700' : 'text-red-600'}>{state === 'done' ? '✅ ' : '⚠️ '}{msg}</p>
            <p className="text-xs text-gray-500">ปิดหน้านี้ได้เลย · จัดการบอททั้งหมดได้ที่หน้า &quot;🤖 บอทฝอย&quot; ในระบบ CF</p>
          </>
        ) : (
          <>
            <p className="text-gray-700">{off ? 'ปิดบอทสำหรับแชทลูกค้าคนนี้ จนกว่าจะเปิดกลับ?' : 'เปิดบอทให้ตอบแชทลูกค้าคนนี้อีกครั้ง?'}</p>
            <button type="button" onClick={go} disabled={state === 'busy'}
              className={`w-full py-3 rounded-lg font-semibold text-white ${off ? 'bg-red-600' : 'bg-green-600'} disabled:opacity-50`}>
              {state === 'busy' ? 'กำลังทำรายการ…' : off ? '⏸ ปิดบอทแชทนี้' : '▶️ เปิดบอทกลับ'}
            </button>
            <p className="text-xs text-gray-500">ลูกค้าไม่เห็นหน้านี้ และไม่รู้ว่าปิด/เปิดบอท</p>
          </>
        )}
      </div>
    </main>
  )
}
