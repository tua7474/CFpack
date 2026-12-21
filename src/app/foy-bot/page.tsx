'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import AdminLogin from '@/components/admin-login'

// ── 🤖 บอท LINE กระดาษฝอยไทย: สวิตช์รวม + ปิด/เปิดบอทรายลูกค้า (ลูกค้าไม่เห็น) ──
type U = { user_id: string; display_name: string | null; last_seen: string; bot_off: boolean; paused_until: string | null; paused: boolean; pronoun: string | null }

const TABS: [string, string][] = [
  ['/', '📦 สต็อค'], ['/stock', '🌿 สต็อคฝอย'], ['/orders', '📋 ใบจอง'], ['/branches', '🏪 สาขาและตัวแทน'],
  ['/delivery', '🚚 จัดส่ง'], ['/withdrawal', '📤 เบิกของ'], ['/restock', '📥 ใบPO'], ['/suppliers', '🏭 ซัพพลายเออร์'],
  ['/foy-line', '🌀 ไลน์ผลิตกระดาษฝอย'], ['/finance', '💰 การเงิน'], ['/branch-stock', '🏬 สต็อคสาขา'],
  ['/branch-foy-stock', '🌿 สต็อคฝอยสาขา'], ['/ocha-import', '📊 นำเข้า Ocha'], ['/retail-prices', '🏷️ ราคาขายปลีก'], ['/reviews', '⭐ รีวิว'],
  ['/web-orders', '🛒 ออเดอร์เว็บ'],
]
const dt = (s: string | null) => s ? new Date(s).toLocaleString('th-TH', { dateStyle: 'short', timeStyle: 'short' }) : ''
const tm = (s: string | null) => s ? new Date(s).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }) : ''

export default function FoyBotPage() {
  const [admin, setAdmin] = useState<boolean | null>(null)
  const [enabled, setEnabled] = useState(true)
  const [users, setUsers] = useState<U[]>([])
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const res = await fetch('/api/foy-bot')
    if (res.status === 401) { setAdmin(false); return }
    if (!res.ok) return
    const d = await res.json()
    setAdmin(true); setEnabled(d.enabled); setUsers(d.users)
  }, [])
  useEffect(() => { load(); const t = setInterval(load, 30000); return () => clearInterval(t) }, [load])

  async function post(body: object) {
    setBusy(true)
    const res = await fetch('/api/foy-bot', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    setBusy(false)
    if (!res.ok) alert('บันทึกไม่สำเร็จ')
    load()
  }

  return (
    <div className="min-h-screen bg-gray-100">
      <header className="bg-[#9b9484] text-white px-6 py-3 shadow">
        <h1 className="text-xl font-bold">CF ระบบจัดการข้อมูล</h1>
      </header>
      <div className="bg-white border-b flex overflow-x-auto">
        {TABS.map(([href, label]) => (
          <Link key={href} href={href} className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">{label}</Link>
        ))}
        <span className="inline-block px-4 py-3 text-sm font-medium border-b-2 border-gray-500 text-green-400 bg-green-50 whitespace-nowrap">🤖 บอทฝอย</span>
      </div>
      {admin === null ? <p className="p-6 text-gray-400">กำลังตรวจสอบ...</p>
        : !admin ? <AdminLogin onDone={load} />
        : (
          <main className="max-w-4xl mx-auto p-4 space-y-4">
            <section className="bg-white rounded shadow p-4 flex flex-wrap items-center gap-4">
              <div className="flex-1 min-w-[220px]">
                <h2 className="text-lg font-bold">🤖 บอท LINE กระดาษฝอยไทย</h2>
                <p className="text-sm text-gray-500">ปิดแล้วบอทจะเงียบทุกแชท แอดมินตอบเองใน LINE OA Manager · ลูกค้าไม่เห็นการตั้งค่านี้</p>
              </div>
              <button type="button" disabled={busy} onClick={() => post({ action: 'enabled', value: !enabled })}
                className={`px-5 py-3 rounded-lg font-bold text-white ${enabled ? 'bg-green-600' : 'bg-gray-500'} disabled:opacity-50`}>
                {enabled ? '✅ บอทเปิดอยู่ (กดเพื่อปิดทั้งหมด)' : '⏸ บอทปิดอยู่ (กดเพื่อเปิด)'}
              </button>
            </section>

            <section className="bg-white rounded shadow">
              <div className="px-4 py-3 border-b">
                <h2 className="font-bold">ลูกค้าที่ทักมาล่าสุด</h2>
                <p className="text-xs text-gray-500">กด &quot;ปิดบอท&quot; เมื่อแอดมินจะคุยกับลูกค้าคนนั้นเอง บอทจะเงียบจนกว่าจะกดเปิดกลับ · รีเฟรชเองทุก 30 วินาที</p>
              </div>
              {!users.length ? <p className="p-4 text-sm text-gray-400">ยังไม่มีลูกค้าทักมา</p> : (
                <ul className="divide-y">
                  {users.map(u => {
                    const status = u.bot_off ? { t: '⏸ ปิดบอท (แอดมินดูแล)', c: 'text-red-600' }
                      : u.paused ? { t: `⏳ ส่งต่อแอดมินแล้ว บอทเงียบถึง ${tm(u.paused_until)}`, c: 'text-amber-700' }
                      : { t: '✅ บอทตอบอยู่', c: 'text-green-700' }
                    return (
                      <li key={u.user_id} className="px-4 py-3 flex flex-wrap items-center gap-3">
                        <div className="flex-1 min-w-[200px]">
                          <div className="font-medium">{u.display_name ?? '(ไม่ทราบชื่อ)'}</div>
                          <div className="text-xs text-gray-500">ทักล่าสุด {dt(u.last_seen)} · บอทตอบเป็น &quot;{u.pronoun ?? 'ครับ'}&quot;</div>
                          <div className={`text-xs ${status.c}`}>{status.t}</div>
                        </div>
                        {u.bot_off || u.paused ? (
                          <button type="button" disabled={busy} onClick={() => post({ action: 'user', user_id: u.user_id, off: false })}
                            className="px-3 py-2 rounded bg-green-600 text-white text-sm disabled:opacity-50">▶️ เปิดบอทกลับ</button>
                        ) : (
                          <button type="button" disabled={busy} onClick={() => post({ action: 'user', user_id: u.user_id, off: true })}
                            className="px-3 py-2 rounded bg-red-600 text-white text-sm disabled:opacity-50">⏸ ปิดบอทคนนี้</button>
                        )}
                      </li>
                    )
                  })}
                </ul>
              )}
            </section>
          </main>
        )}
    </div>
  )
}
