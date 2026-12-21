'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import AdminLogin from '@/components/admin-login'

// ── ออเดอร์จากเว็บไซต์ cf-shop ──────────────────────────────────────────────
// รีเฟรชเองทุก 30 วินาที มีเสียงเตือนเมื่อมีสลิปใหม่ (พนักงานเปิดหน้านี้ค้างไว้ได้ ไม่เปลืองโควตา LINE)

type Item = { item_key: string; title: string; qty: number; unit: string; unit_price: number; total: number; ship_group: string }
type Order = {
  id: number; order_no: string; status: string; name: string; phone: string; address: string; note: string | null
  want_tax_invoice: boolean; tax_name: string | null; tax_id: string | null; tax_branch: string | null; tax_address: string | null
  source: string | null; subtotal: string; ship_total: string; vat: string; total: string
  courier: string | null; tracking: string | null; staff_note: string | null; reject_reason: string | null; stock_deducted: boolean
  created_at: string; slip_at: string | null; paid_at: string | null; shipped_at: string | null
  items: Item[]; slips: { id: number; created_at: string }[]
}

const TABS: [string, string][] = [
  ['/', '📦 สต็อค'], ['/stock', '🌿 สต็อคฝอย'], ['/orders', '📋 ใบจอง'], ['/branches', '🏪 สาขาและตัวแทน'],
  ['/delivery', '🚚 จัดส่ง'], ['/withdrawal', '📤 เบิกของ'], ['/restock', '📥 ใบPO'], ['/suppliers', '🏭 ซัพพลายเออร์'],
  ['/foy-line', '🌀 ไลน์ผลิตกระดาษฝอย'], ['/finance', '💰 การเงิน'], ['/branch-stock', '🏬 สต็อคสาขา'],
  ['/branch-foy-stock', '🌿 สต็อคฝอยสาขา'], ['/ocha-import', '📊 นำเข้า Ocha'], ['/retail-prices', '🏷️ ราคาขายปลีก'], ['/reviews', '⭐ รีวิว'], ['/foy-bot', '🤖 บอทฝอย'],
]
const GROUPS: [string, string][] = [['todo', '🔔 รอตรวจสลิป'], ['work', '📦 ต้องแพ็ค/ส่ง'], ['waiting', '⏳ รอลูกค้าจ่าย'], ['done', '✅ ส่งแล้ว'], ['cancelled', 'ยกเลิก']]
const STATUS: Record<string, string> = {
  awaiting_payment: 'รอจ่าย', slip_uploaded: 'รอตรวจสลิป', rejected: 'สลิปไม่ผ่าน รอแนบใหม่', paid: 'จ่ายแล้ว รอแพ็ค',
  packed: 'แพ็คแล้ว รอส่ง', shipped: 'ส่งแล้ว', cancelled: 'ยกเลิก',
}
const COURIERS = ['Flash Express', 'J&T Express', 'Kerry Express', 'ไปรษณีย์ไทย', 'Best Express', 'Shopee Xpress', 'DHL', 'ส่งเอง/รับที่โกดัง']
const fmt = (n: number | string) => Number(n).toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const dt = (s: string | null) => s ? new Date(s).toLocaleString('th-TH', { dateStyle: 'short', timeStyle: 'short' }) : ''

function beep() {
  try {
    const ctx = new AudioContext()
    for (const [t, f] of [[0, 880], [0.18, 1175]] as const) {
      const o = ctx.createOscillator(), g = ctx.createGain()
      o.frequency.value = f; o.connect(g); g.connect(ctx.destination)
      g.gain.setValueAtTime(0.25, ctx.currentTime + t); g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + t + 0.16)
      o.start(ctx.currentTime + t); o.stop(ctx.currentTime + t + 0.17)
    }
  } catch { /* ignore */ }
}

function flowAccountText(o: Order) {
  const lines = [
    `ออเดอร์เว็บ ${o.order_no}`,
    o.want_tax_invoice ? `ลูกค้า: ${o.tax_name}\nเลขผู้เสียภาษี: ${o.tax_id} (${o.tax_branch})\nที่อยู่: ${o.tax_address}` : `ลูกค้า: ${o.name} (ไม่ขอใบกำกับเต็มรูป)`,
    '', 'รายการ (ราคายังไม่รวม VAT):',
    ...o.items.map(i => `${i.title}\t${i.qty} ${i.unit}\t${fmt(i.unit_price)}\t${fmt(i.total)}`),
    `ค่าขนส่ง\t1\t${fmt(o.ship_total)}\t${fmt(o.ship_total)}`,
    '', `รวมก่อน VAT ${fmt(Number(o.subtotal) + Number(o.ship_total))} · VAT 7% ${fmt(o.vat)} · รวม ${fmt(o.total)}`,
    `ชำระด้วยพร้อมเพย์ ${dt(o.slip_at)}`,
  ]
  return lines.join('\n')
}

function OrderCard({ o, act }: { o: Order; act: (body: Record<string, unknown>) => Promise<boolean> }) {
  const [zoom, setZoom] = useState<number | null>(null)
  const [courier, setCourier] = useState(o.courier ?? COURIERS[0])
  const [tracking, setTracking] = useState(o.tracking ?? '')
  const [note, setNote] = useState(o.staff_note ?? '')
  const [copied, setCopied] = useState(false)
  const [busy, setBusy] = useState(false)
  const run = async (body: Record<string, unknown>) => { setBusy(true); await act({ id: o.id, ...body }); setBusy(false) }

  return (
    <div className={`bg-white rounded-lg shadow-sm p-4 space-y-3 ${o.status === 'slip_uploaded' ? 'ring-2 ring-orange-300' : ''}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-bold text-lg">{o.order_no}</span>
        <span className="text-xs px-2 py-0.5 rounded bg-gray-100">{STATUS[o.status] ?? o.status}</span>
        {o.want_tax_invoice && <span className="text-xs px-2 py-0.5 rounded bg-blue-50 text-blue-700">ขอใบกำกับเต็มรูป</span>}
        {o.source && <span className="text-xs px-2 py-0.5 rounded bg-green-50 text-green-700">มาจาก {o.source}</span>}
        <span className="ml-auto text-xl font-bold text-orange-600">฿{fmt(o.total)}</span>
      </div>
      <div className="grid md:grid-cols-2 gap-3 text-sm">
        <div>
          <div><b>{o.name}</b> · <a href={`tel:${o.phone}`} className="underline">{o.phone}</a></div>
          <div className="text-gray-600 whitespace-pre-wrap">{o.address}</div>
          {o.note && <div className="mt-1 text-amber-700">หมายเหตุลูกค้า: {o.note}</div>}
          <div className="text-gray-400 mt-1">สั่ง {dt(o.created_at)}{o.slip_at && ` · แนบสลิป ${dt(o.slip_at)}`}{o.paid_at && ` · ยืนยัน ${dt(o.paid_at)}`}</div>
        </div>
        <div>
          {o.items.map((i, k) => <div key={k} className="flex justify-between gap-2"><span>{i.title} × {i.qty} {i.unit}</span><span>฿{fmt(i.total)}</span></div>)}
          <div className="flex justify-between text-gray-500 border-t mt-1 pt-1"><span>ค่าส่ง</span><span>฿{fmt(o.ship_total)}</span></div>
          <div className="flex justify-between text-gray-500"><span>VAT 7%</span><span>฿{fmt(o.vat)}</span></div>
        </div>
      </div>
      {o.slips.length > 0 && (
        <div className="flex gap-2 items-end">
          {o.slips.map(s => (
            // eslint-disable-next-line @next/next/no-img-element
            <img key={s.id} src={`/api/web-orders/slip/${s.id}`} alt="สลิป" onClick={() => setZoom(s.id)} className="h-32 border rounded cursor-zoom-in" />
          ))}
          <span className="text-xs text-gray-500">ตรวจในแอปธนาคารบริษัทว่ามีเงินเข้า ฿{fmt(o.total)} จริง ก่อนกดยืนยัน</span>
        </div>
      )}
      {o.reject_reason && <p className="text-sm text-red-600">เหตุผลที่ตีกลับ: {o.reject_reason}</p>}

      <div className="flex flex-wrap gap-2">
        {o.status === 'slip_uploaded' && <>
          <button disabled={busy} onClick={() => confirm(`ยืนยันว่าเงิน ฿${fmt(o.total)} เข้าบัญชีบริษัทแล้ว?\n\nระบบจะตัดสต็อกโกดังตามรายการ`) && run({ action: 'paid' })}
            className="px-3 py-1.5 rounded bg-green-600 text-white text-sm">✓ เงินเข้าแล้ว (ตัดสต็อก)</button>
          <button disabled={busy} onClick={() => { const r = prompt('เหตุผลที่สลิปไม่ผ่าน (ลูกค้าจะเห็น)', 'ไม่พบยอดเงินเข้า'); if (r !== null) run({ action: 'reject', reason: r }) }}
            className="px-3 py-1.5 rounded bg-red-100 text-red-700 text-sm">สลิปไม่ผ่าน</button>
        </>}
        {['paid', 'packed'].includes(o.status) && <>
          <Link href={`/web-orders/print?id=${o.id}`} target="_blank" className="px-3 py-1.5 rounded border text-sm">🖨️ ใบแพ็คของ</Link>
          {o.status === 'paid' && <button disabled={busy} onClick={() => run({ action: 'packed' })} className="px-3 py-1.5 rounded border text-sm">แพ็คเสร็จแล้ว</button>}
        </>}
        {['paid', 'packed', 'shipped'].includes(o.status) && (
          <button onClick={() => { navigator.clipboard.writeText(flowAccountText(o)); setCopied(true) }} className="px-3 py-1.5 rounded border text-sm">
            {copied ? '✓ คัดลอกแล้ว' : '📋 คัดลอกข้อมูลเปิดบิล FlowAccount'}
          </button>
        )}
        {!['shipped', 'cancelled'].includes(o.status) && (
          <button disabled={busy} onClick={() => { const r = prompt(o.stock_deducted ? 'เหตุผลที่ยกเลิก (ระบบจะคืนสต็อก)' : 'เหตุผลที่ยกเลิก'); if (r !== null) run({ action: 'cancel', reason: r }) }}
            className="px-3 py-1.5 rounded text-gray-500 text-sm ml-auto">ยกเลิกออเดอร์</button>
        )}
      </div>
      {['paid', 'packed'].includes(o.status) && (
        <div className="flex flex-wrap gap-2 items-center bg-gray-50 rounded p-2">
          <select value={courier} onChange={e => setCourier(e.target.value)} className="border rounded px-2 py-1.5 text-sm bg-white">
            {COURIERS.map(c => <option key={c}>{c}</option>)}
          </select>
          <input value={tracking} onChange={e => setTracking(e.target.value)} placeholder="เลขพัสดุ" className="border rounded px-2 py-1.5 text-sm flex-1 min-w-40" />
          <button disabled={busy || !tracking.trim()} onClick={() => run({ action: 'shipped', courier, tracking })}
            className="px-3 py-1.5 rounded bg-[#9b9484] text-white text-sm disabled:opacity-40">🚚 ส่งแล้ว</button>
        </div>
      )}
      {o.status === 'shipped' && <p className="text-sm">🚚 {o.courier} · {o.tracking} · {dt(o.shipped_at)}</p>}
      <div className="flex gap-2">
        <input value={note} onChange={e => setNote(e.target.value)} placeholder="โน้ตภายในร้าน (ลูกค้าไม่เห็น)" className="flex-1 border rounded px-2 py-1 text-sm" />
        {note !== (o.staff_note ?? '') && <button onClick={() => run({ action: 'note', note })} className="px-3 rounded bg-gray-200 text-sm">บันทึก</button>}
      </div>
      {zoom !== null && (
        <div onClick={() => setZoom(null)} className="fixed inset-0 bg-black/80 flex items-center justify-center z-50 cursor-zoom-out">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={`/api/web-orders/slip/${zoom}`} alt="สลิป" className="max-w-[95vw] max-h-[95vh]" />
        </div>
      )}
    </div>
  )
}

export default function WebOrdersPage() {
  const [admin, setAdmin] = useState<boolean | null>(null)
  const [group, setGroup] = useState('todo')
  const [data, setData] = useState<{ orders: Order[]; counts: Record<string, number> } | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const lastTodo = useRef<number | null>(null)

  const checkSession = useCallback(async () => {
    const d = await fetch('/api/admin-session').then(r => r.json()).catch(() => ({ admin: false }))
    setAdmin(!!d.admin)
  }, [])
  useEffect(() => { checkSession() }, [checkSession])

  const load = useCallback(async () => {
    const res = await fetch(`/api/web-orders?group=${group}`)
    if (res.status === 401) { setAdmin(false); return }
    const d = await res.json()
    if (lastTodo.current !== null && d.counts.todo > lastTodo.current) beep()
    lastTodo.current = d.counts.todo
    document.title = d.counts.todo ? `(${d.counts.todo}) ออเดอร์เว็บ` : 'ออเดอร์เว็บ'
    setData(d)
  }, [group])
  useEffect(() => {
    if (!admin) return
    load()
    const t = setInterval(load, 30_000)
    return () => clearInterval(t)
  }, [admin, load])

  async function act(body: Record<string, unknown>) {
    const res = await fetch('/api/web-orders', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    if (res.status === 401) { setAdmin(false); return false }
    const d = await res.json().catch(() => ({}))
    setMsg(res.ok ? 'บันทึกแล้ว' : d.error ?? 'ไม่สำเร็จ')
    setTimeout(() => setMsg(null), 3000)
    await load()
    return res.ok
  }

  return (
    <div className="min-h-screen bg-gray-100">
      <header className="bg-[#9b9484] text-white px-6 py-3 shadow flex items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold">CF ระบบจัดการข้อมูล</h1>
          <p className="text-orange-100 text-xs mt-0.5">ออเดอร์จากเว็บไซต์ — รีเฟรชเองทุก 30 วินาที มีเสียงเตือนเมื่อมีสลิปใหม่</p>
        </div>
        {msg && <span className="text-sm px-3 py-1 rounded-full bg-white/20">{msg}</span>}
      </header>
      <div className="bg-white border-b border-gray-200 px-4 shadow-sm flex overflow-x-auto">
        {TABS.map(([href, label]) => (
          <Link key={href} href={href} className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">{label}</Link>
        ))}
        <span className="inline-block px-4 py-3 text-sm font-medium border-b-2 border-gray-500 text-green-400 bg-green-50 whitespace-nowrap">🛒 ออเดอร์เว็บ</span>
      </div>
      {admin === null ? <p className="p-6 text-gray-400">กำลังตรวจสอบ...</p>
        : !admin ? <AdminLogin onDone={checkSession} />
        : (
        <main className="p-4 space-y-3 max-w-5xl">
          <div className="flex flex-wrap gap-2">
            {GROUPS.map(([k, label]) => (
              <button key={k} onClick={() => setGroup(k)} className={`px-4 py-1.5 rounded text-sm ${group === k ? 'bg-[#9b9484] text-white' : 'bg-white border'}`}>
                {label} ({data?.counts[k] ?? 0})
              </button>
            ))}
          </div>
          {!data ? <p className="text-gray-400">กำลังโหลด...</p>
            : data.orders.length === 0 ? <p className="text-gray-400 py-8 text-center">ไม่มีออเดอร์ในหมวดนี้</p>
            : data.orders.map(o => <OrderCard key={`${o.id}-${o.status}`} o={o} act={act} />)}
        </main>
      )}
    </div>
  )
}
