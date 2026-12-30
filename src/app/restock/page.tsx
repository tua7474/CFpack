'use client'

import { useState, useEffect, useCallback, useRef } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'

interface POOrder {
  id:            number
  po_no:         string
  status:        'pending' | 'received'
  supplier:      string | null
  notes:         string | null
  total_amount:  string
  factory_total: string | null
  quantities:    Record<string, number>
  created_at:    string
  received_at:    string | null
  ordered_at:     string | null
  delivery_due:   string | null
  delivery_point: string | null
}

interface SessionInfo { branch_name: string; phone: string; is_admin: boolean; is_manager?: boolean }

function fmt(n: number) {
  return n.toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

function fmtDate(iso: string) {
  return new Date(iso).toLocaleDateString('th-TH', {
    year: 'numeric', month: 'short', day: 'numeric',
    timeZone: 'Asia/Bangkok',
  })
}

export default function RestockPage() {
  const router = useRouter()
  const [session, setSession]   = useState<SessionInfo | null>(null)
  const [orders, setOrders]     = useState<POOrder[]>([])
  const [loading, setLoading]   = useState(true)
  const [busy, setBusy]         = useState<Record<number, boolean>>({})
  const [suppliers, setSuppliers] = useState<{ id: number; name: string }[]>([])

  // Inline edit buffers (keyed by order id)
  const [editSupplier, setEditSupplier]         = useState<Record<number, string>>({})
  const [editFactoryTotal, setEditFactoryTotal] = useState<Record<number, string>>({})
  const [editDeliveryDue, setEditDeliveryDue]   = useState<Record<number, string>>({})

  useEffect(() => {
    try {
      const s = localStorage.getItem('branch_session')
      if (s) {
        const parsed: SessionInfo = JSON.parse(s)
        // ผู้จัดการใช้หน้านี้ได้ทุกปุ่มเหมือนแอดมิน
        if (!parsed.is_admin && !parsed.is_manager) { window.location.replace('/booking2'); return }
        setSession(parsed)
      }
    } catch { /* ignore */ }
  }, [])

  const handleLogout = () => {
    localStorage.removeItem('branch_session')
    router.replace('/branches')
  }

  const fetchOrders = useCallback(async () => {
    setLoading(true)
    const res  = await fetch('/api/po')
    const data = await res.json() as POOrder[]
    setOrders(data)
    setLoading(false)
  }, [])

  useEffect(() => {
    fetch('/api/suppliers')
      .then(r => r.json())
      .then((data: { id: number; name: string }[]) => setSuppliers(Array.isArray(data) ? data : []))
      .catch(() => {})
  }, [])

  useEffect(() => { fetchOrders() }, [fetchOrders])

  async function patchOrder(id: number, patch: Record<string, unknown>) {
    await fetch('/api/po', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, ...patch }),
    })
    await fetchOrders()
  }

  // รีเซ็ตรับของ: หักสต็อคที่เคยเพิ่มคืน → กลับเป็น "รอรับสินค้า" เพื่อแก้จำนวนตามที่โรงงานส่งจริง
  async function handleUnreceive(id: number, poNo: string) {
    if (!confirm(`รีเซ็ตรับของ ใบPO ${poNo}?\n\nสต็อคที่เพิ่มไปตอนรับของจะถูกหักคืน\nแล้วใบPO กลับเป็น "รอรับสินค้า" เพื่อแก้จำนวนให้ถูกต้อง`)) return
    setBusy(prev => ({ ...prev, [id]: true }))
    try {
      const res = await fetch('/api/po', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, action: 'unreceive' }),
      })
      const data = await res.json().catch(() => null)
      if (!res.ok) { alert(data?.message ?? 'รีเซ็ตไม่สำเร็จ (ต้องเป็นแอดมินหรือผู้จัดการ)'); return }
      await fetchOrders()
      if (data?.warning) alert(`⚠️ ${data.warning}`)
    } finally {
      setBusy(prev => ({ ...prev, [id]: false }))
    }
  }

  async function handleReceive(id: number) {
    if (!confirm('ยืนยันว่ารับสินค้าแล้ว? สต็อคจะถูกอัพเดทอัตโนมัติ')) return
    setBusy(prev => ({ ...prev, [id]: true }))
    try {
      const res = await fetch('/api/po', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, status: 'received' }),
      })
      const data = await res.json()
      await fetchOrders()
      if (data?.warning) {
        alert(`⚠️ ${data.warning}`)
      }
    } finally {
      setBusy(prev => ({ ...prev, [id]: false }))
    }
  }

  async function handleDelete(id: number) {
    if (!confirm('ลบใบPO นี้?')) return
    setBusy(prev => ({ ...prev, [id]: true }))
    try {
      await fetch('/api/po', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      })
      await fetchOrders()
    } finally {
      setBusy(prev => ({ ...prev, [id]: false }))
    }
  }

  function supplierValue(order: POOrder) {
    return editSupplier[order.id] !== undefined ? editSupplier[order.id] : (order.supplier ?? '')
  }

  function factoryValue(order: POOrder) {
    return editFactoryTotal[order.id] !== undefined ? editFactoryTotal[order.id] : (order.factory_total ?? '')
  }

  async function blurSupplier(order: POOrder) {
    const val = editSupplier[order.id]
    if (val === undefined) return // never edited
    if (val === (order.supplier ?? '')) return
    setBusy(prev => ({ ...prev, [order.id]: true }))
    try {
      await patchOrder(order.id, { supplier: val || null })
    } finally {
      setBusy(prev => ({ ...prev, [order.id]: false }))
      setEditSupplier(prev => { const n = { ...prev }; delete n[order.id]; return n })
    }
  }

  async function blurFactoryTotal(order: POOrder) {
    const val = editFactoryTotal[order.id]
    if (val === undefined) return
    if (val === (order.factory_total ?? '')) return
    setBusy(prev => ({ ...prev, [order.id]: true }))
    try {
      await patchOrder(order.id, { factory_total: val ? parseFloat(val) : null })
    } finally {
      setBusy(prev => ({ ...prev, [order.id]: false }))
      setEditFactoryTotal(prev => { const n = { ...prev }; delete n[order.id]; return n })
    }
  }

  async function handleToggleOrdered(order: POOrder) {
    setBusy(prev => ({ ...prev, [order.id]: true }))
    try {
      await patchOrder(order.id, { ordered_at: order.ordered_at ? null : 'now' })
    } finally {
      setBusy(prev => ({ ...prev, [order.id]: false }))
    }
  }

  function deliveryDueValue(order: POOrder) {
    return editDeliveryDue[order.id] !== undefined ? editDeliveryDue[order.id] : (order.delivery_due ? order.delivery_due.slice(0, 10) : '')
  }

  async function blurDeliveryDue(order: POOrder) {
    const val = editDeliveryDue[order.id]
    if (val === undefined) return
    const cur = order.delivery_due ? order.delivery_due.slice(0, 10) : ''
    if (val === cur) return
    setBusy(prev => ({ ...prev, [order.id]: true }))
    try {
      await patchOrder(order.id, { delivery_due: val || null })
    } finally {
      setBusy(prev => ({ ...prev, [order.id]: false }))
      setEditDeliveryDue(prev => { const n = { ...prev }; delete n[order.id]; return n })
    }
  }

  return (
    <div className="min-h-screen bg-green-50">
      {/* Header */}
      <header className="bg-[#9b9484] text-white px-6 py-3 shadow flex items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold">CF ระบบจัดการข้อมูล</h1>
          {session && <p className="text-orange-200 text-xs mt-0.5">เข้าสู่ระบบ: {session.branch_name} · {session.phone}</p>}
        </div>
        {session && (
          <button onClick={handleLogout}
            className="px-3 py-1.5 text-sm rounded bg-white/20 hover:bg-white/30 text-white border border-white/30 transition-colors whitespace-nowrap">
            ออกจากระบบ
          </button>
        )}
      </header>

      {/* Tab bar */}
      <div className="bg-white border-b border-gray-200 px-4 shadow-sm flex overflow-x-auto">
        <Link href="/"
          className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">
          📦 สต็อค
        </Link>
        <Link href="/stock"
          className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">
          🌿 สต็อคฝอย
        </Link>
        <Link href="/orders"
          className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">
          📋 ใบจอง
        </Link>
        <Link href="/branches"
          className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">
          🏪 สาขาและตัวแทน
        </Link>
        <Link href="/delivery"
          className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">
          🚚 จัดส่ง
        </Link>
        <Link href="/withdrawal"
          className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">
          📤 เบิกของ
        </Link>
        <span className="inline-block px-4 py-3 text-sm font-medium border-b-2 border-gray-500 text-green-400 bg-green-50 whitespace-nowrap">
          📥 ใบPO
        </span>
        <Link href="/suppliers"
          className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">
          🏭 ซัพพลายเออร์
        </Link>
        <Link href="/foy-line"
          className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">
          🌀 ไลน์ผลิตกระดาษฝอย
        </Link>
        <Link href="/finance"
          className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">
          💰 การเงิน
        </Link>
        <Link href="/branch-stock"
          className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">
          🏬 สต็อคสาขา
        </Link>
        <Link href="/branch-foy-stock"
          className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">
          🌿 สต็อคฝอยสาขา
        </Link>
        <Link href="/ocha-import" className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">📊 นำเข้า Ocha</Link>
        <Link href="/retail-prices" className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">🏷️ ราคาขายปลีก</Link>
        <Link href="/reviews" className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">⭐ รีวิว</Link>
        <Link href="/web-orders" className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">🛒 ออเดอร์เว็บ</Link>
        <Link href="/foy-bot" className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">🤖 บอทฝอย</Link>
      </div>

      <div className="max-w-7xl mx-auto px-4 py-4">
        {/* Top bar */}
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-base font-bold text-gray-700">ประวัติใบPO</h2>
          <Link href="/po"
            className="bg-green-600 hover:bg-green-700 text-white text-sm font-medium px-4 py-2 rounded shadow">
            ➕ สร้างใบPO
          </Link>
        </div>

        {loading ? (
          <div className="text-center py-12 text-gray-400">กำลังโหลด...</div>
        ) : orders.length === 0 ? (
          <div className="text-center py-12 text-gray-400">ยังไม่มีใบPO กดสร้างใบPO เพื่อเพิ่ม</div>
        ) : (
          <div className="bg-white rounded-lg shadow overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-[#4e7a5e] text-white">
                  <th className="px-2 py-2 text-left whitespace-nowrap font-semibold">เลขที่ใบPO</th>
                  <th className="px-2 py-2 text-left whitespace-nowrap font-semibold">ชื่อโรงงาน</th>
                  <th className="px-2 py-2 text-right whitespace-nowrap font-semibold">ยอดรวม (เรา)</th>
                  <th className="px-2 py-2 text-right whitespace-nowrap font-semibold">ยอดรวม (โรงงาน)</th>
                  <th className="px-2 py-2 text-right whitespace-nowrap font-semibold">ส่วนต่าง</th>
                  <th className="px-2 py-2 text-center whitespace-nowrap font-semibold">สั่ง</th>
                  <th className="px-2 py-2 text-center whitespace-nowrap font-semibold">กำหนดส่ง</th>
                  <th className="px-2 py-2 text-center whitespace-nowrap font-semibold">จุดลงสินค้า</th>
                  <th className="px-2 py-2 text-center whitespace-nowrap font-semibold">สถานะ</th>
                  <th className="px-2 py-2 text-center whitespace-nowrap font-semibold"></th>
                </tr>
              </thead>
              <tbody>
                {orders.map((order, idx) => {
                  const ourTotal     = parseFloat(order.total_amount) || 0
                  const factoryTotal = order.factory_total ? parseFloat(order.factory_total) : null
                  const diff         = factoryTotal !== null ? ourTotal - factoryTotal : null
                  const isPending    = order.status === 'pending'

                  return (
                    <tr key={order.id}
                      className={`border-b border-gray-100 ${idx % 2 === 0 ? 'bg-white' : 'bg-gray-50'}`}>

                      {/* เลขที่ใบPO */}
                      <td className="px-2 py-2">
                        <Link href={`/po/detail?no=${encodeURIComponent(order.po_no)}`}
                          className="font-semibold text-green-700 hover:text-green-900 hover:underline whitespace-nowrap text-xs">
                          {order.po_no}
                        </Link>
                        <div className="text-xs text-gray-400 mt-0.5 whitespace-nowrap">{fmtDate(order.created_at)}</div>
                        {order.notes && (
                          <div className="text-xs text-gray-400 mt-0.5 max-w-[100px] truncate" title={order.notes}>
                            {order.notes}
                          </div>
                        )}
                      </td>

                      {/* ชื่อโรงงาน — dropdown */}
                      <td className="px-2 py-2">
                        <select
                          value={supplierValue(order)}
                          onChange={e => setEditSupplier(prev => ({ ...prev, [order.id]: e.target.value }))}
                          onBlur={() => blurSupplier(order)}
                          disabled={busy[order.id]}
                          className="border border-gray-200 rounded px-1 py-1 text-xs w-24 focus:outline-none focus:border-green-400 focus:ring-1 focus:ring-green-300 disabled:opacity-50">
                          <option value="">— เลือก —</option>
                          {suppliers.map(s => <option key={s.id} value={s.name}>{s.name}</option>)}
                        </select>
                      </td>

                      {/* ยอดรวมPO (เรา) */}
                      <td className="px-2 py-2 text-right font-medium text-gray-700 whitespace-nowrap text-xs">
                        {fmt(ourTotal)}
                      </td>

                      {/* ยอดรวมPO (โรงงาน) — editable */}
                      <td className="px-2 py-2 text-right">
                        <input
                          type="text"
                          inputMode="decimal"
                          value={factoryValue(order)}
                          onChange={e => setEditFactoryTotal(prev => ({ ...prev, [order.id]: e.target.value }))}
                          onBlur={() => blurFactoryTotal(order)}
                          disabled={busy[order.id]}
                          placeholder="กรอกยอด"
                          className="border border-gray-200 rounded px-1 py-1 text-xs w-24 text-right focus:outline-none focus:border-green-400 focus:ring-1 focus:ring-green-300 disabled:opacity-50"
                        />
                      </td>

                      {/* ส่วนต่าง */}
                      <td className="px-2 py-2 text-right font-bold whitespace-nowrap text-xs">
                        {diff === null ? (
                          <span className="text-gray-300 font-normal">-</span>
                        ) : diff > 0 ? (
                          <span className="text-green-600">+{fmt(diff)}</span>
                        ) : diff === 0 ? (
                          <span className="text-yellow-500">0</span>
                        ) : (
                          <span className="text-red-600">{fmt(diff)}</span>
                        )}
                      </td>

                      {/* สั่ง */}
                      <td className="px-2 py-2 text-center">
                        <button
                          onClick={() => handleToggleOrdered(order)}
                          disabled={busy[order.id]}
                          className={`text-xs px-2 py-0.5 rounded-full font-medium whitespace-nowrap border transition-colors disabled:opacity-40 ${
                            order.ordered_at
                              ? 'bg-green-100 text-green-700 border-green-300 hover:bg-green-200'
                              : 'bg-red-100 text-red-600 border-red-300 hover:bg-red-200'
                          }`}>
                          {order.ordered_at ? 'สั่งแล้ว' : 'ยังไม่สั่ง'}
                        </button>
                        {order.ordered_at && (
                          <div className="text-xs text-gray-400 mt-0.5 whitespace-nowrap">{fmtDate(order.ordered_at)}</div>
                        )}
                      </td>

                      {/* กำหนดส่ง */}
                      <td className="px-2 py-2 text-center">
                        <input
                          type="date"
                          value={deliveryDueValue(order)}
                          onChange={e => setEditDeliveryDue(prev => ({ ...prev, [order.id]: e.target.value }))}
                          onBlur={() => blurDeliveryDue(order)}
                          disabled={busy[order.id]}
                          className="border border-gray-200 rounded px-1 py-1 text-xs w-28 focus:outline-none focus:border-green-400 focus:ring-1 focus:ring-green-300 disabled:opacity-50"
                        />
                      </td>

                      {/* จุดลงสินค้า */}
                      <td className="px-2 py-2 text-center whitespace-nowrap text-xs text-gray-600">
                        {order.delivery_point ?? <span className="text-gray-300">—</span>}
                      </td>

                      {/* สถานะ */}
                      <td className="px-2 py-2 text-center">
                        {!order.ordered_at ? (
                          <span className="text-xs px-2 py-0.5 rounded-full font-medium whitespace-nowrap bg-red-100 text-red-600">
                            รอสั่ง
                          </span>
                        ) : isPending ? (
                          <span className="text-xs px-2 py-0.5 rounded-full font-medium whitespace-nowrap bg-orange-100 text-orange-700">
                            รอรับสินค้า
                          </span>
                        ) : (
                          <>
                            <span className="text-xs px-2 py-0.5 rounded-full font-medium whitespace-nowrap bg-green-100 text-green-700">
                              รับสินค้าแล้ว
                            </span>
                            {order.received_at && (
                              <div className="text-xs text-gray-400 mt-0.5 whitespace-nowrap">{fmtDate(order.received_at)}</div>
                            )}
                          </>
                        )}
                      </td>

                      {/* Actions */}
                      <td className="px-2 py-2">
                        <div className="flex items-center gap-1 justify-center">
                          <Link
                            href={`/po/print?no=${encodeURIComponent(order.po_no)}`}
                            target="_blank"
                            className="bg-[#4e7a5e] hover:bg-[#3d6149] text-white text-xs font-medium px-2 py-1 rounded shadow transition-colors whitespace-nowrap">
                            🖨️ พิมพ์
                          </Link>
                          {isPending && (
                            <button
                              onClick={() => handleReceive(order.id)}
                              disabled={busy[order.id]}
                              className="bg-green-600 hover:bg-green-700 disabled:bg-gray-300 text-white text-xs font-medium px-2 py-1 rounded shadow transition-colors whitespace-nowrap">
                              {busy[order.id] ? '...' : '📥 สต็อค'}
                            </button>
                          )}
                          {!isPending && (
                            <button
                              onClick={() => handleUnreceive(order.id, order.po_no)}
                              disabled={busy[order.id]}
                              title="หักสต็อคคืน แล้วกลับเป็นรอรับสินค้า เพื่อแก้จำนวน"
                              className="bg-white hover:bg-orange-50 disabled:opacity-40 text-orange-700 border border-orange-300 text-xs font-medium px-2 py-1 rounded transition-colors whitespace-nowrap">
                              {busy[order.id] ? '...' : '↩ รีเซ็ตรับของ'}
                            </button>
                          )}
                          <button
                            onClick={() => handleDelete(order.id)}
                            disabled={busy[order.id]}
                            title="ลบ"
                            className="text-red-400 hover:text-red-600 px-1 transition-colors disabled:opacity-30">
                            🗑️
                          </button>
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}
